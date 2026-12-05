// Where the session tools find the manager and which token they call it with, and the calls
// themselves, with errors an agent (and the person reading over its shoulder) can act on.
//
//   SM_URL         the manager, e.g. https://manager.example.ts.net (default: this machine's manager.json)
//   SM_TOKEN_FILE  a file holding the token, read again on each call (a session's own token, which its
//                  worker keeps and removes when the owner takes the tools back; or an AI app's)
//   SM_TOKEN       the token itself (an AI app's token from Access, or the dashboard token)
//   SM_CLIENT      the name the dashboard shows next to what these tools start and write
//   SM_SESSION_ID  set by the worker in a session it started: which session these tools are in
//
// On the manager's own machine and account none are needed: manager.json gives the port and the
// dashboard token.
import { readFile } from 'node:fs/promises';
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
  /** Where the address and token came from, for messages. */
  from: 'environment' | 'manager.json';
}

export const DEFAULT_CLIENT = 'Session tools';
const SESSION = /^[\w-]{1,80}$/;
/** A call that takes longer than this has failed (a whole-chat part can take a device a while). */
const CALL_TIMEOUT_MS = 120_000;

/** The manager's address from manager.json's host and port: loopback for one that listens everywhere. */
export function managerAddress(file: Record<string, unknown>): string {
  const port = typeof file.port === 'number' ? file.port : 7400;
  const host = typeof file.host === 'string' && file.host && !['0.0.0.0', '::', '[::]'].includes(file.host) ? file.host : '127.0.0.1';
  return `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`;
}

/** The settings from the environment, with manager.json on this machine filling in what is not given. */
export async function toolSettings(env: Env = process.env): Promise<ToolSettings> {
  let file: Record<string, unknown> = {};
  if (!env.SM_URL?.trim() || (!env.SM_TOKEN?.trim() && !env.SM_TOKEN_FILE?.trim())) {
    file = await readConfigFile(managerConfigPath(env)).catch(() => ({}));
  }
  const url = (env.SM_URL?.trim() || managerAddress(file)).replace(/\/+$/, '');
  const fileToken = typeof file.dashboardToken === 'string' ? file.dashboardToken : undefined;
  const session = env.SM_SESSION_ID?.trim();
  return {
    url,
    token: env.SM_TOKEN?.trim() || (env.SM_TOKEN_FILE?.trim() ? undefined : fileToken),
    ...(env.SM_TOKEN_FILE?.trim() ? { tokenFile: env.SM_TOKEN_FILE.trim() } : {}),
    client: (env.SM_CLIENT?.trim() || DEFAULT_CLIENT).replace(/[^\w .@-]/g, '').slice(0, 40) || DEFAULT_CLIENT,
    ...(session && SESSION.test(session) ? { session } : {}),
    from: env.SM_URL?.trim() || env.SM_TOKEN?.trim() || env.SM_TOKEN_FILE?.trim() ? 'environment' : 'manager.json',
  };
}

/** The token to call with now: the file's (gone once taken back), else the one given. */
async function currentToken(s: ToolSettings): Promise<string | undefined> {
  if (s.tokenFile) {
    try {
      return (await readFile(s.tokenFile, 'utf8')).trim() || undefined;
    } catch {
      return undefined;
    }
  }
  return s.token;
}

function noToken(s: ToolSettings): string {
  if (s.tokenFile) {
    return s.session
      ? 'This session has no token for the session tools: the owner has not given it them, or took them back (on its page in the dashboard).'
      : `There is no token in ${s.tokenFile} (SM_TOKEN_FILE). Run \`session-manager mcp install\` again, or set SM_TOKEN.`;
  }
  return `No token for the session manager: set SM_TOKEN (an AI app token made under Access in the dashboard), or run these tools on the manager's own machine and account, where ${managerConfigPath()} has one.`;
}

function refused(s: ToolSettings): string {
  if (s.tokenFile && s.session) {
    return 'The session manager did not take this session\'s token for the session tools: the owner took them back. ' +
      'Only the owner can give them again, on this session\'s page in the dashboard.';
  }
  return 'The session manager did not take this token: it was taken back (under Access in the dashboard), mistyped, or is from another manager. ' +
    'Make a new one under Access, AI apps, and run `session-manager mcp install` again (or put it in SM_TOKEN).';
}

/** Why a request could not be made, in words: the cause's code (ECONNREFUSED) rather than "fetch failed". */
function unreachable(base: string, e: unknown): string {
  const err = e as Error & { cause?: { code?: string; message?: string } };
  const why = err.name === 'TimeoutError' ? `no answer within ${CALL_TIMEOUT_MS / 1000} s` : err.cause?.code ?? err.cause?.message ?? err.message;
  return `The session manager at ${base} did not answer (${why}). Is it running, and can this computer reach it (is Tailscale up)?`;
}

/** Calls the manager's API as these settings say; errors carry the manager's own words and the status. */
export function createApi(s: ToolSettings, fetcher: typeof fetch = fetch): Api {
  return async (method, path, body) => {
    const token = await currentToken(s);
    if (!token) throw new ApiError(401, noToken(s));
    let res: Response;
    try {
      res = await fetcher(s.url + path, {
        method,
        headers: {
          authorization: `Bearer ${token}`, 'x-sm-client': s.client, ...(s.session ? { 'x-sm-session': s.session } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (e) {
      throw new ApiError(0, unreachable(s.url, e));
    }
    const data: any = await res.json().catch(() => ({}));
    const said = typeof data?.error === 'string' ? data.error : undefined;
    if (res.status === 401) throw new ApiError(401, refused(s));
    if (res.status === 421) {
      throw new ApiError(421, `The session manager does not answer to the name in ${s.url}. Use the address the dashboard is opened at, or add this name to "publicNames" in its manager.json.`);
    }
    if (!res.ok) throw new ApiError(res.status, said ?? `The session manager answered HTTP ${res.status}.`);
    return data;
  };
}
