// The remote access listener: the only part of the manager reachable from the internet, when the
// owner turns it on. It serves /mcp, the two .well-known documents, /oauth/* and the page an app
// opens while the owner approves in the dashboard, and nothing else: never the dashboard, its API,
// /ui or /worker (sockets are refused outright). Nothing here asks for or takes a password, a
// dashboard token or a dashboard sign-in. Every request must name the public address's host;
// addresses (IPv6 by /64) and connections have rate limits and caps on requests at once; bodies are
// small and must arrive on time; answers carry strict security headers and only the CORS an MCP
// client needs.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { Socket } from 'node:net';
import type { RemoteConfig } from '../../shared/remoteconfig.ts';
import { bearer } from '../auth/grant.ts';
import { clientAddress, fromLoopback, splitHost } from '../auth/hosts.ts';
import { HubError } from '../hub/errors.ts';
import { SECURITY_HEADERS } from '../http/respond.ts';
import { SMALL_BODY, isAbort, readWithin } from './body.ts';
import { CONSENT_CSS, POLL_SECONDS, problemPage, waitingPage } from './consent.ts';
import type { RemoteAccess } from './index.ts';
import { handleMcp } from './mcphttp.ts';
import type { OAuth } from './oauth.ts';
import { OAuthError, basicAuth } from './oauth.ts';
import { RateLimiter, addressKey } from './ratelimit.ts';

/** Registration, authorization and token requests a minute from one address. */
const SENSITIVE_PER_MINUTE = 20;
/** Requests at once from one address, and connections in all (and per address, with its own TLS). */
const REQUESTS_AT_ONCE = 16;
const MAX_CONNECTIONS = 512;
const CONNECTIONS_PER_ADDRESS = 32;

type Headers = Record<string, string>;

const BASE: Headers = { ...SECURITY_HEADERS, 'strict-transport-security': 'max-age=31536000', 'cache-control': 'no-store' };
const CORS_ALLOW = {
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id',
  'access-control-max-age': '600',
};
const HTML = 'text/html; charset=utf-8';

function send(res: ServerResponse, status: number, headers: Headers, body: string, type: string): void {
  res.writeHead(status, { ...headers, 'content-type': type, 'content-length': String(Buffer.byteLength(body)) });
  res.end(body);
}
const sendJson = (res: ServerResponse, status: number, headers: Headers, value: unknown) => send(res, status, headers, JSON.stringify(value), 'application/json; charset=utf-8');

const contentType = (req: IncomingMessage) => String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  if (contentType(req) !== 'application/x-www-form-urlencoded') throw new OAuthError('invalid_request', 'Expected application/x-www-form-urlencoded', 415);
  return new URLSearchParams((await readWithin(req, SMALL_BODY)).toString('utf8'));
}

async function jsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (contentType(req) !== 'application/json') throw new OAuthError('invalid_client_metadata', 'Expected application/json', 415);
  const text = (await readWithin(req, SMALL_BODY)).toString('utf8');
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
  if (path === '/oauth/authorize' || path === '/oauth/wait' || path === '/oauth/consent.css') return 'page';
  return undefined;
}

export interface RemoteServer {
  server: Server;
  /** Stops its timers. */
  stop(): void;
}

export function createRemoteServer(remote: RemoteAccess, oauth: OAuth, config: RemoteConfig, tls?: { cert: Buffer; key: Buffer }): RemoteServer {
  const origin = oauth.issuer;
  const publicHost = splitHost(new URL(origin).host)!;
  const origins = new Set([origin, ...config.allowedRedirectUris.map(u => new URL(u).origin)]);
  const perAddress = new RateLimiter(config.rateLimit.perMinute);
  const perClient = new RateLimiter(config.rateLimit.perClientPerMinute);
  const sensitive = new RateLimiter(SENSITIVE_PER_MINUTE);
  const atOnce = new Map<string, number>();
  const resourceMetadata = `${origin}/.well-known/oauth-protected-resource/mcp`;
  // In 'proxy' mode the listener is on this machine only: whatever reaches it came through the proxy,
  // so its X-Forwarded-For and -Proto are believed. X-Forwarded-Host only when the owner says so.
  const proxyMode = config.tls === 'proxy';
  const viaProxy = (req: IncomingMessage) => proxyMode && fromLoopback(req);

  /** Whether the request names the public address (Host, or X-Forwarded-Host from a proxy trusted for it). */
  function rightHost(req: IncomingMessage): boolean {
    const forwarded = viaProxy(req) && config.trustProxy ? String(req.headers['x-forwarded-host'] ?? '').split(',')[0]?.trim() : '';
    const h = splitHost(forwarded || req.headers.host || '');
    return !!h && h.name === publicHost.name && (h.port ?? '443') === (publicHost.port ?? '443');
  }

  /** CORS for a browser-based client: public documents to anyone; the rest to the public address and the allowed apps' origins. Undefined: refused. */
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

  /** The page an app opens: its request is checked, then waits for the owner in the dashboard. */
  async function page(req: IncomingMessage, res: ServerResponse, url: URL, headers: Headers, address: string): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ...headers, allow: 'GET' }, { error: 'Method not allowed' });
    if (url.pathname === '/oauth/consent.css') return send(res, 200, { ...headers, 'cache-control': 'max-age=3600' }, CONSENT_CSS, 'text/css; charset=utf-8');
    const pageHeaders = { ...headers, 'content-security-policy': "default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'" };
    if (url.pathname === '/oauth/wait') {
      const state = remote.approvals.poll(url.searchParams.get('request') ?? '');
      if (!state) return send(res, 400, pageHeaders, problemPage('This request ran out or was answered already: start again from the app.'), HTML);
      if ('redirect' in state) return void res.writeHead(303, { ...pageHeaders, location: state.redirect }).end();
      return send(res, 200, { ...pageHeaders, refresh: String(POLL_SECONDS) }, waitingPage(state.code, state.clientName), HTML);
    }
    if (limited(res, headers, sensitive.take(`authorize:${address}`))) return;
    if (!remote.approvals.window()) {
      remote.refuse('authorize: no approval window open');
      return send(res, 403, pageHeaders, problemPage('No connection is being allowed now. In the dashboard, open Access → Remote AI connections and allow a new connection, then try again.'), HTML);
    }
    const asked = oauth.request(url.searchParams);
    if ('show' in asked) {
      remote.refuse('authorize: unknown app or callback');
      return send(res, 400, pageHeaders, problemPage(asked.show), HTML);
    }
    if ('redirect' in asked) return void res.writeHead(302, { ...pageHeaders, location: asked.redirect }).end();
    const poll = remote.approvals.add(asked.request, address);
    if (!poll) return send(res, 403, pageHeaders, problemPage('The approval window closed: open it again in the dashboard.'), HTML);
    res.writeHead(303, { ...pageHeaders, location: `/oauth/wait?request=${encodeURIComponent(poll)}` }).end();
  }

  async function client(req: IncomingMessage, res: ServerResponse, path: string, headers: Headers, address: string): Promise<void> {
    if (req.method !== 'POST') return sendJson(res, 405, { ...headers, allow: 'POST' }, { error: 'Method not allowed' });
    if (limited(res, headers, sensitive.take(`${path}:${address}`))) return;
    try {
      if (path === '/oauth/register') {
        if (!config.registration) throw new OAuthError('access_denied', 'Apps cannot register themselves here: the owner adds them under Access in the dashboard.', 403);
        const closed = remote.approvals.register(address);
        if (closed) throw new OAuthError('access_denied', closed, 403);
        const { client: c, secret } = oauth.register(await jsonBody(req), 'self');
        remote.note(c.name, 'register', address, `registered for ${c.redirectUris.join(' ')}`);
        return sendJson(res, 201, headers, oauth.registration(c, secret));
      }
      const auth = { basic: basicAuth(req.headers.authorization) };
      const f = await form(req);
      // Limited by the app's stored id: an id it makes up shares one count with every other unknown one.
      const known = remote.store.client(auth.basic?.id ?? f.get('client_id') ?? '');
      if (limited(res, headers, perClient.take(`client:${known?.id ?? 'unknown'}`))) return;
      if (path === '/oauth/revoke') {
        oauth.revoke(f, auth);
        return sendJson(res, 200, headers, {});
      }
      const answer = oauth.token(f, auth);
      remote.note(known!.name, `token ${f.get('grant_type')}`, address, 'ok');
      return sendJson(res, 200, { ...headers, pragma: 'no-cache' }, answer);
    } catch (e) {
      if (!(e instanceof OAuthError)) throw e;
      remote.refuse(`${path}: ${e.code}`);
      const extra: Headers = e.code === 'invalid_client' && req.headers.authorization ? { 'www-authenticate': 'Basic realm="session-manager"' } : {};
      return sendJson(res, e.status, { ...headers, ...extra }, { error: e.code, error_description: e.message });
    }
  }

  async function mcp(req: IncomingMessage, res: ServerResponse, headers: Headers, address: string): Promise<void> {
    const token = bearer(req);
    const principal = token ? remote.authenticate(token) : undefined;
    if (!principal) {
      if (token) remote.refuse('/mcp: invalid token');
      const challenge = `Bearer resource_metadata="${resourceMetadata}"${token ? ', error="invalid_token"' : ''}`;
      return sendJson(res, 401, { ...headers, 'www-authenticate': challenge }, { error: token ? 'invalid_token' : 'Sign-in required' });
    }
    if (limited(res, headers, perClient.take(`principal:${principal.id}`))) return;
    return handleMcp(req, res, remote, principal, address, headers);
  }

  async function handle(req: IncomingMessage, res: ServerResponse, address: string): Promise<void> {
    if (!rightHost(req)) return sendJson(res, 421, BASE, { error: 'Not a name this server answers to' });
    // Behind a proxy that says the browser came over plain http: refused, never served unencrypted.
    if (viaProxy(req) && String(req.headers['x-forwarded-proto'] ?? 'https').split(',')[0]!.trim() !== 'https') return sendJson(res, 403, BASE, { error: 'HTTPS only' });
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
    if (kind === 'page') return page(req, res, url, headers, address);
    if (kind === 'client') return client(req, res, url.pathname, headers, address);
    return mcp(req, res, headers, address);
  }

  const listener = (req: IncomingMessage, res: ServerResponse) => {
    const address = addressKey(clientAddress(req, proxyMode, false));
    // Requests at once from one address: a client cannot hold every connection with slow calls.
    const now = (atOnce.get(address) ?? 0) + 1;
    if (now > REQUESTS_AT_ONCE) return sendJson(res, 429, { ...BASE, 'retry-after': '5' }, { error: 'Too many requests at once' });
    atOnce.set(address, now);
    res.once('close', () => {
      const left = (atOnce.get(address) ?? 1) - 1;
      if (left > 0) atOnce.set(address, left);
      else atOnce.delete(address);
    });
    handle(req, res, address).catch((e: unknown) => {
      // A client that went away: nothing to answer, nothing to log.
      if (isAbort(e) || req.destroyed) return void res.destroy();
      const status = e instanceof HubError || e instanceof OAuthError ? e.status : 500;
      if (status === 500) console.error('Remote access:', (e as Error)?.message ?? e);
      if (res.headersSent) return void res.destroy();
      // A body too slow is not waited for any longer: the connection goes once this is said.
      const closing = status === 408;
      if (closing) res.once('finish', () => req.socket.destroy());
      sendJson(res, status, closing ? { ...BASE, connection: 'close' } : BASE, { error: status === 500 ? 'Something went wrong' : (e as Error).message });
    });
  };
  const server = tls ? createHttpsServer({ cert: tls.cert, key: tls.key, minVersion: 'TLSv1.2' }, listener) : createServer(listener);
  server.maxConnections = MAX_CONNECTIONS;
  // With its own TLS the peer is the client: no one address may hold many connections. (Behind a
  // proxy every peer is the proxy; the proxy limits connections, and requests are capped above.)
  if (!proxyMode) {
    const open = new Map<string, number>();
    server.on('connection', (socket: Socket) => {
      const key = addressKey(socket.remoteAddress ?? '');
      const n = (open.get(key) ?? 0) + 1;
      if (n > CONNECTIONS_PER_ADDRESS) return void socket.destroy();
      open.set(key, n);
      socket.once('close', () => {
        const left = (open.get(key) ?? 1) - 1;
        if (left > 0) open.set(key, left);
        else open.delete(key);
      });
    });
  }
  // No sockets here: the dashboard's and the workers' stay on the tailnet listener.
  server.on('upgrade', (_req, socket) => socket.destroy());
  server.on('clientError', (_e, socket) => socket.destroy());
  server.headersTimeout = 10_000;
  // send_prompt waits up to nine minutes for a session's reply.
  server.requestTimeout = 11 * 60_000;
  server.maxHeadersCount = 64;
  return { server, stop: () => { perAddress.stop(); perClient.stop(); sensitive.stop(); } };
}
