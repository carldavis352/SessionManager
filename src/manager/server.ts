// The manager's HTTP server: the API (every route signed in, scoped, JSON only for what changes
// something, from this site only for a browser), the web app's files, the sign-in page, and the
// worker and page sockets.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { bearer, grantOf, sameOrigin } from './auth/grant.ts';
import type { Grant } from './auth/tokens.ts';
import { HubError } from './hub/errors.ts';
import type { Hub } from './hub/index.ts';
import type { Caller } from './hub/types.ts';
import { BY_DASHBOARD, OWNER } from './hub/types.ts';
import { isPage, login, loginPage, logout, pageToReturnTo, sendLoginPage } from './http/login.ts';
import { SECURITY_HEADERS, json } from './http/respond.ts';
import { ANSWERED, Router } from './http/router.ts';
import { accessRoutes } from './http/routes/access.ts';
import { readingRoutes } from './http/routes/reading.ts';
import { guardTerminals, sessionRoutes } from './http/routes/sessions.ts';
import { workRoutes } from './http/routes/work.ts';
import { StaticFiles } from './http/static.ts';
import { attachSockets } from './ws/sockets.ts';

export interface ServerOptions {
  workerToken: string;
  dashboardToken: string;
  /** The built web app. Default: web/dist in the project. */
  webDir?: string;
}

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
/** Files a browser needs before it is signed in: the sign-in page's look and the app's install details. */
const PUBLIC = /^\/(style\.css|manifest\.webmanifest|favicon\.ico|icons\/[\w.-]+)$/;

const NOT_BUILT = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Session Manager</title></head>
<body><p>The manager is running, but its web app has not been built yet. The API is at /api.</p></body></html>`;

/** Who is asking, as the hub records it. */
function callerOf(hub: Hub, grant: Grant, req: IncomingMessage): Caller {
  if (grant.kind === 'browser') return OWNER;
  if (grant.kind === 'session') return hub.tools.caller(grant);
  // The session whose tools ask, as its worker told it (only a session that exists).
  const said = String(req.headers['x-sm-session'] ?? '');
  const from = hub.ctx.sessions.has(said) ? { from: said } : {};
  if (grant.kind === 'ai') return { by: grant.name, ...from };
  const client = String(req.headers['x-sm-client'] ?? '').replace(/[^\w .@-]/g, '').trim().slice(0, 40);
  return { by: client || BY_DASHBOARD, ...from };
}

export function createManagerServer(hub: Hub, options: ServerOptions): { server: Server; close: () => Promise<void> } {
  const router = new Router();
  readingRoutes(router);
  sessionRoutes(router);
  workRoutes(router);
  accessRoutes(router, options.dashboardToken);
  const files = new StaticFiles(options.webDir ?? join(projectRoot, 'web', 'dist'));

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const grant = grantOf(req, options.dashboardToken, hub.tokens);
    if (!grant) return json(req, res, 401, { error: 'Sign in required' });
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      // CSRF: a browser's request must come from this site. A sign-in in a cookie (not a header) must say where it came from.
      if (!sameOrigin(req)) throw new HubError('Not from this page', 403);
      if (!bearer(req) && req.headers.origin === undefined && req.headers['sec-fetch-site'] !== 'same-origin') throw new HubError('Not from this page', 403);
    }
    const caller = callerOf(hub, grant, req);
    guardTerminals(url.pathname, grant, hub);
    const { status, value } = await router.run(hub, req, res, url, grant, caller);
    if (value === ANSWERED) return;
    return json(req, res, status, value ?? { ok: true });
  }

  async function page(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const grant = grantOf(req, options.dashboardToken, hub.tokens);
    if (!grant) return sendLoginPage(res, 200, loginPage('', pageToReturnTo(url.pathname + url.search), hub.password.isSet()));
    if (!(await files.serve(req, res, '/index.html', 'no-cache'))) {
      res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(NOT_BUILT);
    }
  }

  const server = createServer(async (req, res) => {
    let url: URL;
    try { url = new URL(req.url ?? '/', 'http://x'); } catch { return void json(req, res, 400, { error: 'Bad address' }); }
    const path = url.pathname;
    try {
      if (path === '/login' && req.method === 'POST') return await login(hub, options.dashboardToken, req, res);
      if (path === '/logout' && req.method === 'POST') return await logout(hub, options.dashboardToken, req, res);
      if (path.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return await json(req, res, 405, { error: 'Method not allowed' });
      if (isPage(path)) return await page(req, res, url);
      if (PUBLIC.test(path) || grantOf(req, options.dashboardToken, hub.tokens)) {
        if (await files.serve(req, res, path)) return;
      }
      return await json(req, res, 404, { error: 'Not found' });
    } catch (e) {
      const status = e instanceof HubError ? e.status : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) await json(req, res, status, { error: status === 500 ? 'Something went wrong in the manager' : (e as Error).message });
      else res.end();
    }
  });
  server.headersTimeout = 20_000;
  server.requestTimeout = 10 * 60_000;

  const sockets = attachSockets(server, hub, options);
  return {
    server,
    // Sockets first (the server waits for them); an answer still being worked out does not hold it up for long.
    close: () => new Promise<void>(resolve => {
      sockets.close();
      server.close(() => resolve());
      server.closeIdleConnections();
      setTimeout(() => server.closeAllConnections(), 2_000).unref();
    }),
  };
}
