// Signing in and out: the owner's password (or the dashboard token, the master key for when the
// password is forgotten) gives this browser a sign-in of its own, kept in an HttpOnly,
// SameSite=Strict cookie for a year, which the owner can take back under Access.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { safeEqual } from '../auth/compare.ts';
import { grantOf, sameOrigin, secure, signInCookie, signOutCookie } from '../auth/grant.ts';
import { clientAddress } from '../auth/hosts.ts';
import { BROWSER_DAYS, browserName } from '../auth/tokens.ts';
import type { Hub } from '../hub/index.ts';
import { SECURITY_HEADERS, json, readBody } from './respond.ts';

/** The places in the page that have an address of their own; each is the same page. */
export const isPage = (path: string): boolean => path === '/' || /^\/(sessions|repos|companies|artifacts|explorer|work|skills|access|clis)(\/|$)/.test(path);

/** Where to go once signed in: a place in this app and nowhere else, whatever the form says. */
export function pageToReturnTo(next: string | null | undefined): string {
  if (!next?.startsWith('/') || next.startsWith('//')) return '/';
  let url: URL;
  try { url = new URL(next, 'http://x'); } catch { return '/'; }
  return url.origin === 'http://x' && isPage(url.pathname) ? url.pathname + url.search : '/';
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

/** The sign-in form: plain HTML, no script, styled by the app's own stylesheet. */
export function loginPage(problem: string, next = '/', password = false): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Session Manager</title>
<link rel="manifest" href="/manifest.webmanifest"><link rel="stylesheet" href="/style.css"></head><body class="login">
<form method="post" action="/login" class="login-card"><h1>Session Manager</h1>
${next === '/' ? '' : `<input type="hidden" name="next" value="${escapeHtml(next)}">`}<label for="password">${password ? 'Password' : 'Dashboard token'}</label>
<input id="password" name="password" type="password" autocomplete="current-password" autofocus required>
${problem ? `<p class="error">${escapeHtml(problem)}</p>` : ''}<button type="submit">Sign in</button></form></body></html>`;
}

export function sendLoginPage(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(html);
}

export async function login(hub: Hub, dashboardToken: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  // A form from another site must not sign this browser in (login CSRF).
  if (!sameOrigin(req)) return json(req, res, 403, { error: 'Not from this page' });
  const form = new URLSearchParams((await readBody(req, 16 * 1024)).toString('utf8'));
  const next = pageToReturnTo(form.get('next'));
  const given = form.get('password') ?? '';
  const check = safeEqual(given, dashboardToken) ? 'right'
    : await hub.password.check(given, clientAddress(req));
  if (check !== 'right') {
    const why = check === 'too many' ? 'Too many wrong tries: wait a few minutes, or sign in with the dashboard token.'
      : hub.password.isSet() ? 'That password did not match.' : 'That token did not match.';
    return sendLoginPage(res, check === 'too many' ? 429 : 401, loginPage(why, next, hub.password.isSet()));
  }
  const { token } = hub.tokens.issue('browser', browserName(req.headers['user-agent']));
  res.writeHead(303, { ...SECURITY_HEADERS, location: next, 'set-cookie': signInCookie(token, BROWSER_DAYS * 86_400, secure(req)), 'cache-control': 'no-store' });
  res.end();
}

export function logout(hub: Hub, dashboardToken: string, req: IncomingMessage, res: ServerResponse): Promise<void> | void {
  if (!sameOrigin(req)) return json(req, res, 403, { error: 'Not from this page' });
  const grant = grantOf(req, dashboardToken, hub.tokens);
  if (grant?.kind === 'browser') hub.tokens.revoke(grant.id);
  res.writeHead(303, { ...SECURITY_HEADERS, location: '/login', 'set-cookie': signOutCookie(secure(req)) });
  res.end();
}
