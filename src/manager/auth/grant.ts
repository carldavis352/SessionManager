// Who a request is: the dashboard token (the master key, from manager.json), a browser's sign-in
// (its cookie), an AI app's token or a session's tools token (a bearer header). And whether a
// browser request comes from the dashboard's own page (CSRF).
import type { IncomingMessage } from 'node:http';
import { safeEqual } from './compare.ts';
import type { Grant, Tokens } from './tokens.ts';

export const COOKIE = 'sm';

export const bearer = (req: IncomingMessage): string | undefined => req.headers.authorization?.match(/^Bearer\s+(\S{1,4096})$/i)?.[1];

export function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

export function grantOf(req: IncomingMessage, dashboardToken: string, tokens: Tokens): Grant | undefined {
  const token = bearer(req) ?? cookie(req, COOKIE) ?? '';
  if (!token) return undefined;
  if (safeEqual(token, dashboardToken)) return { kind: 'master' };
  return tokens.verify(token);
}

/**
 * No Origin (a program, not a browser page) is fine; a browser's must be this host. Behind
 * `tailscale serve` the host the browser used arrives as X-Forwarded-Host, which only a proxy on
 * this machine can add (the manager listens on 127.0.0.1 behind it).
 */
export function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  let host: string;
  try { host = new URL(origin).host; } catch { return false; }
  const forwarded = String(req.headers['x-forwarded-host'] ?? '').split(',').map(h => h.trim()).filter(Boolean);
  return [req.headers.host, ...forwarded].includes(host);
}

/** Whether the request came over HTTPS (directly, or through a proxy in front that says so). */
export function secure(req: IncomingMessage): boolean {
  return (req.socket as { encrypted?: boolean }).encrypted === true || String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim() === 'https';
}

/** A browser's sign-in, kept as long as the sign-in lasts. Only the server reads it (HttpOnly). */
export function signInCookie(token: string, maxAgeSeconds: number, https: boolean): string {
  return `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${https ? '; Secure' : ''}`;
}

export const signOutCookie = (https: boolean) => `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${https ? '; Secure' : ''}`;
