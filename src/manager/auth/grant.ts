// Who a request is: the dashboard token (the master key, from manager.json), a browser's sign-in
// (its cookie), an AI app's token or a session's tools token (a bearer header). And whether a
// browser request comes from the dashboard's own page (CSRF), as the browser itself says.
import type { IncomingMessage } from 'node:http';
import { safeEqual } from './compare.ts';
import { fromLoopback, fromProxy } from './hosts.ts';
import type { Grant, Tokens } from './tokens.ts';

/** The sign-in cookie: `__Host-` over HTTPS (the browser keeps it to this exact site, secure only); plain over HTTP. */
export const COOKIE_SECURE = '__Host-sm';
export const COOKIE_PLAIN = 'sm';

export const bearer = (req: IncomingMessage): string | undefined => req.headers.authorization?.match(/^Bearer\s+(\S{1,4096})$/i)?.[1];

export function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** The sign-in a browser sent, if any. */
export const signInOf = (req: IncomingMessage): string | undefined => cookie(req, COOKIE_SECURE) ?? cookie(req, COOKIE_PLAIN);

export function grantOf(req: IncomingMessage, dashboardToken: string, tokens: Tokens): Grant | undefined {
  const token = bearer(req) ?? signInOf(req) ?? '';
  if (!token) return undefined;
  if (safeEqual(token, dashboardToken)) return { kind: 'master' };
  return tokens.verify(token);
}

/** The host the browser asked for: Host, or X-Forwarded-Host when a proxy on this machine (`tailscale serve`) or a listed one sent it. */
export function requestedHost(req: IncomingMessage): string {
  const forwarded = fromProxy(req) ? String(req.headers['x-forwarded-host'] ?? '').split(',')[0]?.trim() : '';
  return (forwarded || req.headers.host || '').toLowerCase();
}

/** Whether the request came over HTTPS (directly, or through a proxy on this machine or a listed one that says so). */
export function secure(req: IncomingMessage): boolean {
  if ((req.socket as { encrypted?: boolean }).encrypted === true) return true;
  return fromProxy(req) && String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim() === 'https';
}

/** No Origin (a program, not a browser page) is fine; a browser's must be this very site: scheme, host and port. */
export function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  let url: URL;
  try { url = new URL(origin); } catch { return false; }
  if (url.host.toLowerCase() !== requestedHost(req)) return false;
  if (url.protocol === (secure(req) ? 'https:' : 'http:')) return true;
  // A proxy on this machine that does not say how the browser came (no X-Forwarded-Proto) may well serve HTTPS.
  return url.protocol === 'https:' && fromLoopback(req) && req.headers['x-forwarded-proto'] === undefined;
}

/** A browser's sign-in, kept as long as the sign-in lasts. Only the server reads it (HttpOnly). */
export function signInCookie(token: string, maxAgeSeconds: number, https: boolean): string {
  return `${https ? COOKIE_SECURE : COOKIE_PLAIN}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${https ? '; Secure' : ''}`;
}

export const signOutCookie = (https: boolean): string => `${https ? COOKIE_SECURE : COOKIE_PLAIN}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${https ? '; Secure' : ''}`;
