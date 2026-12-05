// Where the session tools find the manager and which token they call it with, and the calls
// themselves, with errors an agent (and the person reading over its shoulder) can act on.
//
//   SM_URL             the manager, e.g. https://manager.example.ts.net (default: this machine's manager.json)
//   SM_TOKEN_FILE      a file holding the token, read again on each call (an app's token, kept by
//                      `session-manager mcp install`; or a session's own, which its worker keeps and
//                      removes when the owner takes the tools back)
//   SM_TOKEN           the token itself
//   SM_CLIENT          the name the dashboard shows next to what these tools do (with the dashboard token)
//   SM_SESSION_ID      set by the worker in a session it started: which session these tools are in
//   SM_ALLOW_INSECURE  1: send the token over plain http to an address outside this machine and the tailnet
//
// On the manager's own machine and account none are needed: manager.json gives the port and the
// dashboard token. That token is only ever sent to this machine.
import { readFile } from 'node:fs/promises';
import { addressProblem, failureReason, isLoopbackUrl, safeUrl, tokenFromText, TOKEN_PATTERN } from '../shared/address.ts';
import { managerConfigPath, readConfigFile } from '../shared/config.ts';
import type { Api } from './tools/common.ts';
import { ApiError } from './tools/common.ts';

type Env = Record<string, string | undefined>;

export interface ToolSettings {
  url: string;
  /** The token given in SM_TOKEN or read from manager.json. */
  token?: string;
  /** Read again on each call; wins over `token`. */
  tokenFile?: string;
  client: string;
  session?: string;
  /** Why no call may be made with these settings (an address a token must not go to). */
  problem?: string;
}

export const DEFAULT_CLIENT = 'Session tools';
const SESSION = /^[\w-]{1,80}$/;
/** A call that takes longer than this has failed (a whole-chat part can take a device a while). */
export const CALL_TIMEOUT_MS = 120_000;

/** The manager's address from manager.json's host and port: loopback for one that listens everywhere. */
export function managerAddress(file: Record<string, unknown>): string {
  const port = typeof file.port === 'number' ? file.port : 7400;
  const host = typeof file.host === 'string' && file.host && !['0.0.0.0', '::', '[::]'].includes(file.host) ? file.host : '127.0.0.1';
  return `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`;
}

/** The settings from the environment, with manager.json on this machine filling in what is not given. */
export async function toolSettings(env: Env = process.env): Promise<ToolSettings> {
  const given = env.SM_URL?.trim();
  const tokenFile = env.SM_TOKEN_FILE?.trim();
  const envToken = env.SM_TOKEN?.trim();
  let file: Record<string, unknown> = {};
  if (!given || (!envToken && !tokenFile)) file = await readConfigFile(managerConfigPath(env)).catch(() => ({}));
  const url = (given || managerAddress(file)).replace(/\/+$/, '');
  // manager.json's token is the owner's master key: only for the manager it describes, on this machine.
  const fileToken = typeof file.dashboardToken === 'string' && (!given || isLoopbackUrl(given)) ? file.dashboardToken : undefined;
  const session = env.SM_SESSION_ID?.trim();
  const problem = addressProblem(url, env.SM_ALLOW_INSECURE === '1')
    ?? (envToken && !tokenFile && !TOKEN_PATTERN.test(envToken) ? 'SM_TOKEN does not hold a token (it has spaces or other characters a token never has): copy it again.' : undefined);
  return {
    url,
    ...(tokenFile ? { tokenFile } : { token: envToken || fileToken }),
    client: (env.SM_CLIENT?.trim() || DEFAULT_CLIENT).replace(/[^\w .@-]/g, '').slice(0, 40) || DEFAULT_CLIENT,
    ...(session && SESSION.test(session) ? { session } : {}),
    ...(problem ? { problem } : {}),
  };
}

/** The token to call with now: the file's first line (gone once taken back), else the one given. */
async function currentToken(s: ToolSettings): Promise<string | undefined> {
  if (!s.tokenFile) return s.token;
  let text: string;
  try {
    text = await readFile(s.tokenFile, 'utf8');
  } catch {
    return undefined;
  }
  if (!text.trim()) return undefined;
  const token = tokenFromText(text);
  if (!token) throw new ApiError(401, `${s.tokenFile} (SM_TOKEN_FILE) does not hold a token on its first line. Run \`session-manager mcp install\` again.`);
  return token;
}

function noToken(s: ToolSettings): string {
  if (s.tokenFile) {
    return s.session
      ? 'This session has no token for the session tools: the owner has not given it them, or took them back (on its page in the dashboard).'
      : `There is no token in ${s.tokenFile} (SM_TOKEN_FILE). Run \`session-manager mcp install\` again.`;
  }
  return 'No token for the session manager: run `session-manager mcp install` for this app (or set SM_TOKEN to an AI app token made under Access in the dashboard). ' +
    'Only on the manager\'s own machine and account do the tools use its manager.json.';
}

function refused(s: ToolSettings): string {
  if (s.tokenFile && s.session) {
    return 'The session manager did not take this session\'s token for the session tools: the owner took them back. ' +
      'Only the owner can give them again, on this session\'s page in the dashboard.';
  }
  return 'The session manager did not take this token: it was taken back (under Access in the dashboard), mistyped, or is from another manager. ' +
    'Run `session-manager mcp install` again for this app (it makes a new one).';
}

/** Calls the manager's API as these settings say; errors carry the manager's own words and the status. */
export function createApi(s: ToolSettings, fetcher: typeof fetch = fetch): Api {
  const base = safeUrl(s.url);
  return async (method, path, body, options) => {
    if (s.problem) throw new ApiError(0, s.problem);
    const token = await currentToken(s);
    if (!token) throw new ApiError(401, noToken(s));
    const timeout = AbortSignal.timeout(options?.timeoutMs ?? CALL_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetcher(s.url + path, {
        method,
        redirect: 'error',
        headers: {
          authorization: `Bearer ${token}`, 'x-sm-client': s.client, ...(s.session ? { 'x-sm-session': s.session } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: options?.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
      });
    } catch (e) {
      // Never the error's own message: a request that could not be built can quote its headers.
      throw new ApiError(0, `The session manager at ${base} did not answer (${failureReason(e)}). Is it running, and can this computer reach it (is Tailscale up)?`);
    }
    const data: any = await res.json().catch(() => ({}));
    const said = typeof data?.error === 'string' ? data.error.slice(0, 2_000) : undefined;
    if (res.status === 401) throw new ApiError(401, refused(s));
    if (res.status === 421) {
      throw new ApiError(421, `The session manager does not answer to the name in ${base}. Use the address the dashboard is opened at, or add this name to "publicNames" in its manager.json.`);
    }
    if (!res.ok) throw new ApiError(res.status, said ?? `The session manager answered HTTP ${res.status}.`);
    return data;
  };
}
