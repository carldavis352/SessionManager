// Which manager to connect an AI app to and with which token: as given, else this computer's own
// settings (manager.json on the manager's machine, worker.json on a worker's). Given the dashboard
// token, a token of the app's own is made (Access → AI apps), so each app can be taken back alone.
//
// manager.json's dashboard token is only ever sent to the manager it belongs to, on this machine,
// and no token goes over plain http outside this machine and the tailnet unless the person says so.
import { join } from 'node:path';
import { addressProblem, failureReason, isLoopbackUrl, safeUrl, tokenFromText } from '../shared/address.ts';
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
  const given = (args.options.get('url') ?? ctx.env.SM_URL)?.trim();
  const url = (given || (isManager ? managerAddress(manager) : fromWorker))?.replace(/\/+$/, '');
  if (!url) throw new UsageError('Which manager? Give its address with --url (e.g. --url https://manager.example.ts.net), as the dashboard is opened.');
  const problem = addressProblem(url, args.switches.has('allow-insecure') || ctx.env.SM_ALLOW_INSECURE === '1');
  if (problem) throw new UsageError(problem);

  let token: string | undefined;
  let tokenFrom = '';
  if (args.switches.has('token-stdin')) {
    token = tokenFromText(await ctx.readStdin());
    tokenFrom = 'stdin';
    if (!token) throw new UsageError('What came in on stdin is not a token: its first line should be the token alone.');
  } else if (args.options.has('token')) {
    token = args.options.get('token')!.trim();
    tokenFrom = '--token';
  } else if (ctx.env.SM_TOKEN?.trim()) {
    token = ctx.env.SM_TOKEN.trim();
    tokenFrom = 'SM_TOKEN';
  } else if (isManager && (!given || isLoopbackUrl(url))) {
    // The owner's master key, only for the manager it belongs to: this machine's.
    token = manager.dashboardToken as string;
    tokenFrom = managerConfigPath(env);
  }
  if (!token && !needToken) return { url, token: '', tokenFrom: '', urlFrom: '' };
  if (!token) {
    throw new UsageError('No token: give the dashboard token or an AI app token (Access → AI apps in the dashboard) with --token-stdin (piped in, so it is not kept in your shell history), or --token.');
  }
  if (!tokenFromText(token)) throw new UsageError('That is not a token (it has spaces or other characters a token never has): copy it again.');
  return {
    url, token, tokenFrom,
    urlFrom: args.options.has('url') ? '--url' : ctx.env.SM_URL ? 'SM_URL' : isManager ? managerConfigPath(env) : workerConfigPath(env),
  };
}

export interface Answer { status: number; json: any }

/** One call to the manager, with the reason in words when it cannot be reached (never the request itself). */
export async function ask(ctx: CliContext, c: { url: string; token: string }, method: string, path: string, body?: unknown, client = 'session-manager setup'): Promise<Answer> {
  let res: Response;
  try {
    res = await ctx.fetch(c.url + path, {
      method,
      redirect: 'error',
      headers: { authorization: `Bearer ${c.token}`, 'x-sm-client': client, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw new Error(`The manager at ${safeUrl(c.url)} did not answer (${failureReason(e)}). Is it running, and can this computer reach it (is Tailscale up)?`);
  }
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

/** What a refusal means for the person setting things up. */
export function refusal(a: Answer, url: string): string {
  if (a.status === 401) return 'The manager did not take this token: it was taken back, mistyped, or is from another manager.';
  if (a.status === 421) return `The manager does not answer to the name in ${safeUrl(url)}: use the address the dashboard is opened at, or add the name to "publicNames" in its manager.json.`;
  return typeof a.json?.error === 'string' ? a.json.error.slice(0, 500) : `The manager answered HTTP ${a.status}.`;
}

export type TokenKind = 'owner' | 'app';

/** Whether a token is the owner's (dashboard token or a sign-in) or an AI app's / a session's. */
export async function tokenKind(ctx: CliContext, c: { url: string; token: string }): Promise<TokenKind> {
  const a = await ask(ctx, c, 'GET', '/api/access');
  if (a.status === 200) return 'owner';
  if (a.status === 403) return 'app';
  throw new Error(refusal(a, c.url));
}

/** Checks a token works: the devices and sessions the manager has, in a line. */
export async function check(ctx: CliContext, c: { url: string; token: string }): Promise<string> {
  const a = await ask(ctx, c, 'GET', '/api/state');
  if (a.status !== 200) throw new Error(refusal(a, c.url));
  const devices: { connected?: boolean }[] = Array.isArray(a.json?.devices) ? a.json.devices : [];
  const sessions = Array.isArray(a.json?.sessions) ? a.json.sessions.length : 0;
  return `${devices.length} device(s) (${devices.filter(d => d.connected).length} connected), ${sessions} session(s)`;
}

/** Makes an AI app token named `name` with the owner's token. */
export async function makeAppToken(ctx: CliContext, owner: Connection, name: string): Promise<{ token: string; id: string }> {
  const made = await ask(ctx, owner, 'POST', '/api/access/tokens', { name });
  if (made.status !== 201 || typeof made.json?.token !== 'string' || typeof made.json?.info?.id !== 'string') {
    throw new Error(`The manager did not make a token: ${refusal(made, owner.url)}`);
  }
  return { token: made.json.token, id: made.json.info.id };
}

/** Takes back the AI app tokens called `name`, but `keep`; how many. */
export async function revokeAppTokens(ctx: CliContext, owner: Connection, name: string, keep?: string): Promise<number> {
  const listed = await ask(ctx, owner, 'GET', '/api/access');
  if (listed.status !== 200) throw new Error(refusal(listed, owner.url));
  const tokens: { id?: unknown; kind?: unknown; name?: unknown }[] = Array.isArray(listed.json?.tokens) ? listed.json.tokens : [];
  let n = 0;
  for (const t of tokens) {
    if (t.kind !== 'ai' || t.name !== name || typeof t.id !== 'string' || t.id === keep) continue;
    if ((await ask(ctx, owner, 'DELETE', `/api/access/tokens/${encodeURIComponent(t.id)}`)).status === 200) n++;
  }
  return n;
}

/** Where apps' tokens are kept (this account only): their settings name the file, never the token. */
export const tokenFolder = (ctx: CliContext): string => join(dataDir(dataEnv(ctx)), 'tokens');
/** Where settings files are kept as they were before Session Manager first changed them. */
export const backupFolder = (ctx: CliContext): string => join(dataDir(dataEnv(ctx)), 'backups');
