// The remote access listener: the only part of the manager reachable from the internet, when the
// owner turns it on. It serves /mcp, the two .well-known documents, /oauth/* and the consent page
// with its stylesheet, and nothing else: never the dashboard, its API, /ui or /worker (sockets are
// refused outright). Every request must name the public address's host; each address and each
// connection has a rate limit; bodies are small; answers carry strict security headers and only
// the CORS an MCP client needs.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { RemoteConfig } from '../../shared/remoteconfig.ts';
import { isRemoteScope } from '../../shared/protocol/index.ts';
import { safeEqual } from '../auth/compare.ts';
import { bearer, grantOf } from '../auth/grant.ts';
import { clientAddress, fromLoopback, splitHost } from '../auth/hosts.ts';
import { HubError } from '../hub/errors.ts';
import { SECURITY_HEADERS, readBody } from '../http/respond.ts';
import { CONSENT_CSS, consentPage, problemPage } from './consent.ts';
import type { RemoteAccess } from './index.ts';
import { handleMcp } from './mcphttp.ts';
import type { OAuth } from './oauth.ts';
import { OAuthError, basicAuth } from './oauth.ts';
import { RateLimiter } from './ratelimit.ts';

const FORM_LIMIT = 16 * 1024;
/** Sign-in, registration and token requests a minute from one address. */
const SENSITIVE_PER_MINUTE = 20;

type Headers = Record<string, string>;

const BASE: Headers = { ...SECURITY_HEADERS, 'strict-transport-security': 'max-age=31536000', 'cache-control': 'no-store' };
const CORS_ALLOW = {
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id',
  'access-control-max-age': '600',
};

function send(res: ServerResponse, status: number, headers: Headers, body: string, type: string): void {
  res.writeHead(status, { ...headers, 'content-type': type, 'content-length': String(Buffer.byteLength(body)) });
  res.end(body);
}
const sendJson = (res: ServerResponse, status: number, headers: Headers, value: unknown) => send(res, status, headers, JSON.stringify(value), 'application/json; charset=utf-8');

const contentType = (req: IncomingMessage) => String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  if (contentType(req) !== 'application/x-www-form-urlencoded') throw new OAuthError('invalid_request', 'Expected application/x-www-form-urlencoded', 415);
  return new URLSearchParams((await readBody(req, FORM_LIMIT)).toString('utf8'));
}

async function jsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (contentType(req) !== 'application/json') throw new OAuthError('invalid_client_metadata', 'Expected application/json', 415);
  const text = (await readBody(req, FORM_LIMIT)).toString('utf8');
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new OAuthError('invalid_client_metadata', 'Invalid JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new OAuthError('invalid_client_metadata', 'Expected a JSON object');
  return value as Record<string, unknown>;
}

/** The pages of this listener; anything else is 404. */
type Kind = 'public' | 'client' | 'page' | 'mcp';
function kindOf(path: string): Kind | undefined {
  if (path === '/mcp') return 'mcp';
  if (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp' || path === '/.well-known/oauth-authorization-server') return 'public';
  if (path === '/oauth/register' || path === '/oauth/token' || path === '/oauth/revoke') return 'client';
  if (path === '/oauth/authorize' || path === '/oauth/consent.css') return 'page';
  return undefined;
}

export function createRemoteServer(remote: RemoteAccess, oauth: OAuth, config: RemoteConfig, tls?: { cert: Buffer; key: Buffer }): Server {
  const origin = oauth.issuer;
  const publicHost = splitHost(new URL(origin).host)!;
  const origins = new Set([origin, ...config.allowedRedirectHosts.map(h => `https://${h}`)]);
  const perAddress = new RateLimiter(config.rateLimit.perMinute);
  const perClient = new RateLimiter(config.rateLimit.perClientPerMinute);
  const sensitive = new RateLimiter(SENSITIVE_PER_MINUTE);
  const resourceMetadata = `${origin}/.well-known/oauth-protected-resource/mcp`;
  const proxied = (req: IncomingMessage) => config.trustProxy && fromLoopback(req);

  /** Whether the request names the public address (Host, or X-Forwarded-Host from a trusted proxy here). */
  function rightHost(req: IncomingMessage): boolean {
    const forwarded = proxied(req) ? String(req.headers['x-forwarded-host'] ?? '').split(',')[0]?.trim() : '';
    const h = splitHost(forwarded || req.headers.host || '');
    return !!h && h.name === publicHost.name && (h.port ?? '443') === (publicHost.port ?? '443');
  }

  /** CORS for a browser-based client: public documents to anyone; the rest to the public address and the allowed app hosts. Undefined: refused. */
  function cors(req: IncomingMessage, kind: Kind): Headers | undefined {
    const from = req.headers.origin;
    if (from === undefined) return {};
    if (kind === 'public') return { 'access-control-allow-origin': '*' };
    if (kind === 'page') return from === origin ? {} : undefined;
    return origins.has(from) ? { 'access-control-allow-origin': from, vary: 'Origin', 'access-control-expose-headers': 'WWW-Authenticate, MCP-Protocol-Version' } : undefined;
  }

  function limited(res: ServerResponse, headers: Headers, result: ReturnType<RateLimiter['take']>): boolean {
    if (result.ok) return false;
    sendJson(res, 429, { ...headers, 'retry-after': String(result.retryAfter) }, { error: 'Too many requests: slow down' });
    return true;
  }

  /** The owner, as the consent page needs: a sign-in this browser has, or the password (or dashboard token) typed there. */
  async function owner(req: IncomingMessage, password: string | null, address: string): Promise<'right' | 'wrong' | 'too many'> {
    const grant = grantOf(req, remote.dashboardToken, remote.hub.tokens);
    if (grant?.kind === 'browser' || grant?.kind === 'master') return 'right';
    if (!password) return 'wrong';
    if (safeEqual(password, remote.dashboardToken)) return 'right';
    return remote.hub.password.check(password, address);
  }

  async function authorize(req: IncomingMessage, res: ServerResponse, url: URL, headers: Headers, address: string): Promise<void> {
    if (req.method === 'GET') {
      if (limited(res, headers, sensitive.take(address))) return;
      const begun = oauth.begin(url.searchParams);
      if ('show' in begun) return send(res, 400, headers, problemPage(begun.show), 'text/html; charset=utf-8');
      if ('redirect' in begun) return void res.writeHead(302, { ...headers, location: begun.redirect }).end();
      const signedIn = (await owner(req, null, address)) === 'right';
      return send(res, 200, pageHeaders(headers, begun.pending.redirectUri), consentPage(begun.pending, { signedIn, password: remote.hub.password.isSet() }), 'text/html; charset=utf-8');
    }
    if (req.method !== 'POST') return sendJson(res, 405, { ...headers, allow: 'GET, POST' }, { error: 'Method not allowed' });
    // A form from any other page must not approve anything.
    if (req.headers.origin !== origin) return send(res, 403, headers, problemPage('This form must be sent from its own page.'), 'text/html; charset=utf-8');
    if (limited(res, headers, sensitive.take(address))) return;
    const f = await form(req);
    const pending = oauth.waiting(f.get('request') ?? '');
    if (!pending) return send(res, 400, headers, problemPage('This request ran out or was answered already: start again from the app.'), 'text/html; charset=utf-8');
    const page = pageHeaders(headers, pending.redirectUri);
    if (f.get('decision') !== 'approve') {
      remote.note(pending.clientName, 'consent', address, 'denied');
      return void res.writeHead(303, { ...page, location: oauth.deny(pending.id)! }).end();
    }
    const ticked = f.getAll('scope').filter(isRemoteScope);
    const check = await owner(req, f.get('password'), address);
    if (check !== 'right') {
      remote.note(pending.clientName, 'consent', address, check === 'too many' ? 'refused: too many wrong passwords' : 'refused: wrong password');
      const problem = check === 'too many' ? 'Too many wrong tries: wait a few minutes.' : 'That did not match.';
      return send(res, check === 'too many' ? 429 : 401, page, consentPage(pending, { signedIn: false, password: remote.hub.password.isSet(), problem, ticked }), 'text/html; charset=utf-8');
    }
    try {
      const location = oauth.approve(pending.id, ticked);
      remote.note(pending.clientName, 'consent', address, `approved: ${ticked.filter(s => pending.offered.includes(s)).join(' ')}`);
      res.writeHead(303, { ...page, location }).end();
    } catch (e) {
      if (!(e instanceof OAuthError)) throw e;
      send(res, 400, page, consentPage(pending, { signedIn: true, password: remote.hub.password.isSet(), problem: e.message, ticked }), 'text/html; charset=utf-8');
    }
  }

  /** The consent page may post only to itself, and send the browser on only to the app's own host. */
  function pageHeaders(headers: Headers, redirectUri: string): Headers {
    return {
      ...headers,
      'content-security-policy': `default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' ${new URL(redirectUri).origin}`,
    };
  }

  async function client(req: IncomingMessage, res: ServerResponse, path: string, headers: Headers, address: string): Promise<void> {
    if (req.method !== 'POST') return sendJson(res, 405, { ...headers, allow: 'POST' }, { error: 'Method not allowed' });
    if (limited(res, headers, sensitive.take(address))) return;
    try {
      if (path === '/oauth/register') {
        const { client: c, secret } = oauth.register(await jsonBody(req), 'self');
        remote.note(c.name, 'register', address, `registered for ${c.redirectHosts.join(', ')}`);
        return sendJson(res, 201, headers, oauth.registration(c, secret));
      }
      const auth = { basic: basicAuth(req.headers.authorization) };
      const f = await form(req);
      const who = auth.basic?.id ?? f.get('client_id') ?? 'unknown';
      if (limited(res, headers, perClient.take(`client:${who}`))) return;
      if (path === '/oauth/revoke') {
        oauth.revoke(f, auth);
        return sendJson(res, 200, headers, {});
      }
      const answer = oauth.token(f, auth);
      remote.note(remote.store.client(who)?.name ?? who, `token ${f.get('grant_type')}`, address, 'ok');
      return sendJson(res, 200, { ...headers, pragma: 'no-cache' }, answer);
    } catch (e) {
      if (!(e instanceof OAuthError)) throw e;
      if (path !== '/oauth/register') remote.note('unknown', `${path} ${e.code}`, address, e.message);
      const extra: Headers = e.code === 'invalid_client' && req.headers.authorization ? { 'www-authenticate': 'Basic realm="session-manager"' } : {};
      return sendJson(res, e.status, { ...headers, ...extra }, { error: e.code, error_description: e.message });
    }
  }

  async function mcp(req: IncomingMessage, res: ServerResponse, headers: Headers, address: string): Promise<void> {
    const token = bearer(req);
    const principal = token ? remote.authenticate(token) : undefined;
    if (!principal) {
      if (token) remote.note('unknown', 'mcp', address, 'refused: invalid token');
      const challenge = `Bearer resource_metadata="${resourceMetadata}"${token ? ', error="invalid_token"' : ''}`;
      return sendJson(res, 401, { ...headers, 'www-authenticate': challenge }, { error: token ? 'invalid_token' : 'Sign-in required' });
    }
    if (limited(res, headers, perClient.take(`principal:${principal.id}`))) return;
    return handleMcp(req, res, remote, principal, address, headers);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!rightHost(req)) return sendJson(res, 421, BASE, { error: 'Not a name this server answers to' });
    // Behind a proxy that says the browser came over plain http: refused, never served unencrypted.
    if (proxied(req) && String(req.headers['x-forwarded-proto'] ?? 'https').split(',')[0]!.trim() !== 'https') return sendJson(res, 403, BASE, { error: 'HTTPS only' });
    const address = clientAddress(req, config.trustProxy);
    if (limited(res, BASE, perAddress.take(`address:${address}`))) return;
    let url: URL;
    try { url = new URL(req.url ?? '/', origin); } catch { return sendJson(res, 400, BASE, { error: 'Bad address' }); }
    if (url.origin !== origin) return sendJson(res, 400, BASE, { error: 'Bad address' });
    const kind = kindOf(url.pathname);
    if (!kind) return sendJson(res, 404, BASE, { error: 'Not found' });
    const allowed = cors(req, kind);
    if (!allowed) return sendJson(res, 403, BASE, { error: 'Not from an allowed origin' });
    const headers = { ...BASE, ...allowed };
    if (req.method === 'OPTIONS') {
      if (kind === 'page') return sendJson(res, 405, headers, { error: 'Method not allowed' });
      res.writeHead(204, { ...headers, ...CORS_ALLOW }).end();
      return;
    }
    if (kind === 'public') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ...headers, allow: 'GET' }, { error: 'Method not allowed' });
      return sendJson(res, 200, headers, url.pathname.endsWith('authorization-server') ? oauth.metadata() : oauth.resourceMetadata());
    }
    if (url.pathname === '/oauth/consent.css') return send(res, 200, { ...headers, 'cache-control': 'max-age=3600' }, CONSENT_CSS, 'text/css; charset=utf-8');
    if (kind === 'page') return authorize(req, res, url, headers, address);
    if (kind === 'client') return client(req, res, url.pathname, headers, address);
    return mcp(req, res, headers, address);
  }

  const listener = (req: IncomingMessage, res: ServerResponse) => {
    handle(req, res).catch((e: unknown) => {
      const status = e instanceof HubError || e instanceof OAuthError ? e.status : 500;
      if (status === 500) console.error(e);
      if (res.headersSent) return void res.destroy();
      sendJson(res, status, BASE, { error: status === 500 ? 'Something went wrong' : (e as Error).message });
    });
  };
  const server = tls ? createHttpsServer({ cert: tls.cert, key: tls.key, minVersion: 'TLSv1.2' }, listener) : createServer(listener);
  // No sockets here: the dashboard's and the workers' stay on the tailnet listener.
  server.on('upgrade', (_req, socket) => socket.destroy());
  server.on('clientError', (_e, socket) => socket.destroy());
  server.headersTimeout = 10_000;
  // send_prompt waits up to nine minutes for a session's reply.
  server.requestTimeout = 11 * 60_000;
  server.maxHeadersCount = 64;
  return server;
}
