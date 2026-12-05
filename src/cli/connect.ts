// Which manager to connect an AI app to and with which token: as given, else this computer's own
// settings (manager.json on the manager's machine, worker.json on a worker's). Given the dashboard
// token, a token of the app's own is made (Access → AI apps), so each app can be taken back alone.
import { join } from 'node:path';
import { dataDir, managerConfigPath, readConfigFile, workerConfigPath } from '../shared/config.ts';
import { managerAddress } from '../mcp/client.ts';
import type { Args } from './args.ts';
import { UsageError } from './args.ts';
import type { CliContext } from './context.ts';

export interface Connection {
  url: string;
  token: string;
  /** Where each came from, for what is printed. */
  urlFrom: string;
  tokenFrom: string;
}

/** The manager's web address from a worker's address for it (ws://host:7400/worker). */
export function httpFromWorkerUrl(workerUrl: string): string | undefined {
  try {
    const url = new URL(workerUrl);
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return undefined;
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
    return url.origin;
  } catch {
    return undefined;
  }
}

/** The environment with the data folder made explicit from the context's home (not this process's). */
export const dataEnv = (ctx: CliContext): Record<string, string | undefined> =>
  ({ ...ctx.env, SM_DATA_DIR: ctx.env.SM_DATA_DIR?.trim() || join(ctx.home, '.session-manager') });

const readSettings = (path: string) => readConfigFile(path).catch(() => ({} as Record<string, unknown>));

/** The address and token to use, from the options, the environment, then this computer's settings. */
export async function connection(args: Args, ctx: CliContext, needToken = true): Promise<Connection> {
  const env = dataEnv(ctx);
  const manager = await readSettings(managerConfigPath(env));
  const worker = await readSettings(workerConfigPath(env));
  const isManager = typeof manager.dashboardToken === 'string';
  const fromWorker = typeof worker.managerUrl === 'string' ? httpFromWorkerUrl(worker.managerUrl) : undefined;
  const given = args.options.get('url') ?? ctx.env.SM_URL;
  const url = (given ?? (isManager ? managerAddress(manager) : fromWorker))?.trim().replace(/\/+$/, '');
  if (!url) throw new UsageError('Which manager? Give its address with --url (e.g. --url https://manager.example.ts.net), as the dashboard is opened.');
  if (!/^https?:\/\/[^\s/]+/.test(url)) throw new UsageError(`--url must start with http:// or https:// (not ${JSON.stringify(url.slice(0, 80))}).`);

  let token: string | undefined;
  let tokenFrom = '';
  if (args.switches.has('token-stdin')) {
    token = (await ctx.readStdin()).trim().split(/\r?\n/)[0]?.trim();
    tokenFrom = 'stdin';
  } else if (args.options.has('token')) {
    token = args.options.get('token')!.trim();
    tokenFrom = '--token';
  } else if (ctx.env.SM_TOKEN?.trim()) {
    token = ctx.env.SM_TOKEN.trim();
    tokenFrom = 'SM_TOKEN';
  } else if (isManager) {
    token = manager.dashboardToken as string;
    tokenFrom = managerConfigPath(env);
  }
  if (!token && !needToken) return { url, token: '<token>', tokenFrom: 'nowhere (dry run)', urlFrom: '' };
  if (!token) {
    throw new UsageError('No token: give the dashboard token or an AI app token (Access → AI apps in the dashboard) with --token-stdin (piped in, so it is not kept in your shell history), or --token.');
  }
  if (/\s/.test(token) || token.length > 4096) throw new UsageError('That token has spaces in it or is far too long: copy it again.');
  return {
    url, token, tokenFrom,
    urlFrom: args.options.has('url') ? '--url' : ctx.env.SM_URL ? 'SM_URL' : isManager ? managerConfigPath(env) : workerConfigPath(env),
  };
}

export interface Answer { status: number; json: any }

/** One call to the manager, with the reason in words when it cannot be reached. */
export async function ask(ctx: CliContext, c: { url: string; token: string }, method: string, path: string, body?: unknown, client = 'session-manager setup'): Promise<Answer> {
  let res: Response;
  try {
    res = await ctx.fetch(c.url + path, {
      method,
      headers: { authorization: `Bearer ${c.token}`, 'x-sm-client': client, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    const err = e as Error & { cause?: { code?: string; message?: string } };
    throw new Error(`The manager at ${c.url} did not answer (${err.cause?.code ?? err.cause?.message ?? err.message}). Is it running, and can this computer reach it (is Tailscale up)?`);
  }
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

/** What a 401 or 421 means for the person setting things up. */
export function refusal(a: Answer, url: string): string {
  if (a.status === 401) return 'The manager did not take this token: it was taken back, mistyped, or is from another manager.';
  if (a.status === 421) return `The manager does not answer to the name in ${url}: use the address the dashboard is opened at, or add the name to "publicNames" in its manager.json.`;
  return a.json?.error ?? `The manager answered HTTP ${a.status}.`;
}

export type TokenKind = 'owner' | 'app';

/** Whether a token is the owner's (dashboard token or a sign-in) or an AI app's / a session's. */
export async function tokenKind(ctx: CliContext, c: { url: string; token: string }): Promise<TokenKind> {
  const a = await ask(ctx, c, 'GET', '/api/access');
  if (a.status === 200) return 'owner';
  if (a.status === 403) return 'app';
  throw new Error(refusal(a, c.url));
}

/**
 * The token the app should get: given the owner's, a new AI app token named after it (unless
 * `keep`); an AI app's is used as it is. Says what it did.
 */
export async function appToken(ctx: CliContext, c: Connection, name: string, keep: boolean): Promise<string> {
  const kind = await tokenKind(ctx, c);
  if (kind === 'app') {
    ctx.out(`Using the AI app token given (${c.tokenFrom}).`);
    return c.token;
  }
  if (keep) {
    ctx.out('Using the dashboard token itself (--keep-token): it can do everything the owner can. An AI app token of its own is safer.');
    return c.token;
  }
  const made = await ask(ctx, c, 'POST', '/api/access/tokens', { name });
  if (made.status !== 201 || typeof made.json?.token !== 'string') throw new Error(`The manager did not make a token: ${refusal(made, c.url)}`);
  ctx.out(`Made an AI app token "${name}" for it; take it back any time under Access → AI apps in the dashboard.`);
  return made.json.token;
}

/** Checks a token works: the devices and sessions the manager has, in a line. */
export async function check(ctx: CliContext, c: { url: string; token: string }): Promise<string> {
  const a = await ask(ctx, c, 'GET', '/api/state');
  if (a.status !== 200) throw new Error(refusal(a, c.url));
  const devices: { connected?: boolean }[] = Array.isArray(a.json?.devices) ? a.json.devices : [];
  const sessions = Array.isArray(a.json?.sessions) ? a.json.sessions.length : 0;
  return `${devices.length} device(s) (${devices.filter(d => d.connected).length} connected), ${sessions} session(s)`;
}

/** Where tokens for apps whose settings must not hold one (a project's files, a command line) are kept. */
export const tokenFolder = (ctx: CliContext): string => join(dataDir(dataEnv(ctx)), 'tokens');
