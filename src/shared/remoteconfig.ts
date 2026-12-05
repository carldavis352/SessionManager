// Remote access settings (experimental): manager.json's "remote" block. Off unless the owner turns
// it on (`session-manager remote enable`). When on, the manager opens a second listener that serves
// only the remote session tools (/mcp), its OAuth server and the consent page, never the dashboard.
//
//   "remote": {
//     "enabled": false,
//     "port": 7445,
//     "host": "0.0.0.0",
//     "publicUrl": "https://session.example.com",
//     "tls": { "cert": "/etc/ssl/session.pem", "key": "/etc/ssl/session.key" }   or   "proxy",
//     "trustProxy": false,
//     "allowedRedirectUris": ["https://claude.ai/api/mcp/auth_callback", …],
//     "registration": true,
//     "rateLimit": { "perMinute": 120, "perClientPerMinute": 60 }
//   }
//
// Problems are collected, not thrown: a remote block that is wrong keeps remote access off (and says
// why) without stopping the dashboard.
import { isLoopbackHost } from './address.ts';
import { isFullPath } from './executables.ts';

export type RemoteTls = { cert: string; key: string } | 'proxy';

export interface RemoteRateLimit {
  /** Requests a minute from one address. */
  perMinute: number;
  /** Requests a minute by one connection (an OAuth client, or a token). */
  perClientPerMinute: number;
}

export interface RemoteConfig {
  enabled: boolean;
  port: number;
  host: string;
  /** The https address cloud apps reach this listener at (an origin: no path). */
  publicUrl?: string;
  /** Its own certificate files, or 'proxy': plain http on this machine only, behind a TLS proxy (Caddy, Cloudflare Tunnel). */
  tls?: RemoteTls;
  /**
   * Believe X-Forwarded-Host from the proxy ('proxy' mode only). X-Forwarded-For and -Proto are
   * always believed in 'proxy' mode: the listener is on this machine only, so only the proxy reaches it.
   */
  trustProxy: boolean;
  /** The exact callback addresses apps may send the owner back to (more for one approval window). */
  allowedRedirectUris: string[];
  /** Apps may register themselves (OAuth dynamic client registration). */
  registration: boolean;
  rateLimit: RemoteRateLimit;
  /** What is wrong with the settings: remote access stays off while there is anything. */
  problems: string[];
}

export const REMOTE_PORT = 7445;
/**
 * The callbacks the known apps documented when this was written. Verify against their current docs:
 * an app whose callback differs cannot connect until it is added here (or given for one window).
 */
export const DEFAULT_REDIRECT_URIS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  'https://chatgpt.com/connector_platform_oauth_redirect',
];
export const DEFAULT_RATE_LIMIT: RemoteRateLimit = { perMinute: 120, perClientPerMinute: 60 };
const HOST_NAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,62})(?:\.[a-z0-9](?:[a-z0-9-]{0,62}))*$/;
/** https, a host name without port, a path; nothing else (no query, fragment, user, backslash or space). */
const CALLBACK = /^https:\/\/([a-z0-9.-]+)(\/[A-Za-z0-9._~!$&'()*+,;=:@%\/-]*)?$/;

/** Why this is not a callback address an app may be sent back to; undefined when it is one. */
export function callbackProblem(uri: unknown): string | undefined {
  if (typeof uri !== 'string' || !uri || uri.length > 300) return 'a callback address is text of at most 300 characters';
  const m = CALLBACK.exec(uri);
  if (!m || !HOST_NAME.test(m[1]!)) return `${JSON.stringify(uri.slice(0, 80))} is not an https address with a host name and path only (no port, query, fragment or backslash)`;
  let url: URL;
  try { url = new URL(uri); } catch { return `${JSON.stringify(uri.slice(0, 80))} is not an address`; }
  // Written as a browser would go there: no ../, no encoded variants of the same place.
  if (url.href !== uri && url.href !== `${uri}/`) return `${JSON.stringify(uri.slice(0, 80))} is not written plainly (it would be read as ${url.href})`;
  return undefined;
}

/** publicUrl as an origin ("https://session.example.com" or with a port), or why it is not one. */
export function publicOrigin(text: string): { origin?: string; problem?: string } {
  let url: URL;
  try { url = new URL(text.trim()); } catch { return { problem: '"remote.publicUrl" is not an address (like https://session.example.com)' }; }
  if (url.protocol !== 'https:') return { problem: '"remote.publicUrl" must start with https://' };
  if (url.username || url.password) return { problem: '"remote.publicUrl" must not hold a user name or password' };
  if (url.pathname !== '/' || url.search || url.hash) return { problem: '"remote.publicUrl" is the address alone, with no path (like https://session.example.com)' };
  return { origin: url.origin };
}

const record = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined);

function whole(value: unknown, fallback: number, min: number, max: number, name: string, problems: string[]): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    problems.push(`"${name}" must be a whole number from ${min} to ${max}`);
    return fallback;
  }
  return value;
}

/** The remote block of manager.json, read and checked. */
export function remoteSettings(value: unknown): RemoteConfig {
  const problems: string[] = [];
  const r = value === undefined ? {} : record(value);
  if (!r) problems.push('"remote" must be an object');
  const v = r ?? {};
  const bool = (key: string, fallback: boolean): boolean => {
    if (v[key] === undefined) return fallback;
    if (typeof v[key] === 'boolean') return v[key];
    problems.push(`"remote.${key}" must be true or false`);
    return fallback;
  };
  const enabled = bool('enabled', false);
  const port = whole(v.port, REMOTE_PORT, 1, 65_535, 'remote.port', problems);
  const host = typeof v.host === 'string' && v.host.trim() ? v.host.trim() : '0.0.0.0';
  if (v.host !== undefined && typeof v.host !== 'string') problems.push('"remote.host" must be text');

  let publicUrl: string | undefined;
  if (v.publicUrl !== undefined) {
    const p = typeof v.publicUrl === 'string' ? publicOrigin(v.publicUrl) : { problem: '"remote.publicUrl" must be text' };
    if (p.problem) problems.push(p.problem);
    publicUrl = p.origin;
  }

  let tls: RemoteTls | undefined;
  const t = v.tls;
  if (t === 'proxy') tls = 'proxy';
  else if (t !== undefined) {
    const files = record(t);
    if (files && typeof files.cert === 'string' && typeof files.key === 'string' && isFullPath(files.cert) && isFullPath(files.key)) tls = { cert: files.cert, key: files.key };
    else problems.push('"remote.tls" must be "proxy" or { "cert": <full path>, "key": <full path> }');
  }

  let allowedRedirectUris = DEFAULT_REDIRECT_URIS;
  if (v.allowedRedirectUris !== undefined) {
    const list = v.allowedRedirectUris;
    const bad = Array.isArray(list) ? list.map(callbackProblem).find(Boolean) : 'it is not a list';
    if (bad) problems.push(`"remote.allowedRedirectUris" must be a list of exact callback addresses: ${bad}`);
    else allowedRedirectUris = [...new Set(list as string[])];
  }

  const limits = v.rateLimit === undefined ? {} : record(v.rateLimit);
  if (!limits) problems.push('"remote.rateLimit" must be an object');
  const rateLimit: RemoteRateLimit = {
    perMinute: whole(limits?.perMinute, DEFAULT_RATE_LIMIT.perMinute, 1, 100_000, 'remote.rateLimit.perMinute', problems),
    perClientPerMinute: whole(limits?.perClientPerMinute, DEFAULT_RATE_LIMIT.perClientPerMinute, 1, 100_000, 'remote.rateLimit.perClientPerMinute', problems),
  };

  const config: RemoteConfig = {
    enabled, port, host, ...(publicUrl ? { publicUrl } : {}), ...(tls ? { tls } : {}),
    trustProxy: bool('trustProxy', false), allowedRedirectUris, registration: bool('registration', true), rateLimit, problems,
  };
  if (enabled) problems.push(...startProblems(config));
  return config;
}

/** What stops remote access from starting: it never serves plain http to the network. */
export function startProblems(c: Pick<RemoteConfig, 'publicUrl' | 'tls' | 'host'>): string[] {
  const out: string[] = [];
  if (!c.publicUrl) out.push('"remote.publicUrl" is missing (the https address cloud apps reach it at)');
  if (!c.tls) out.push('"remote.tls" is missing: give certificate files, or "proxy" behind a TLS proxy on this machine');
  if (c.tls === 'proxy' && !isLoopbackHost(c.host)) {
    out.push(`"remote.tls" is "proxy", so it serves plain http: it listens on this machine only (set "remote.host" to 127.0.0.1, not ${c.host})`);
  }
  return out;
}
