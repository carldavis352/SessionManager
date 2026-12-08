// The API's routes: each a method, a path with :parameters, who may use it, and a handler that
// returns what to answer (as JSON). Every route checks sign-in; the narrowest tokens reach least:
// - 'any': the dashboard token, a browser's sign-in, an AI app's token, a session's tools token.
// - 'owner': the dashboard token or a browser's sign-in: terminals, keys, the password and tokens,
//   where files go on a device. No AI app or session reaches these.
// - 'browser': a browser signed in by the owner, and nothing else (giving a session the tools).
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Grant } from '../auth/tokens.ts';
import type { Hub } from '../hub/index.ts';
import { HubError } from '../hub/errors.ts';
import type { Caller } from '../hub/types.ts';
import { BODY_LIMIT, readJson } from './respond.ts';
import { limitTo } from './toolaccess.ts';

export type Scope = 'any' | 'owner' | 'browser';

export interface Request {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  /** The :parameters, in order. */
  params: string[];
  grant: Grant;
  caller: Caller;
  hub: Hub;
  /** The JSON body (an object), read once. */
  body(limit?: number): Promise<Record<string, unknown>>;
  query(name: string): string | undefined;
}

/** Returned by a handler that wrote its own answer. */
export const ANSWERED = Symbol('answered');

export type Handler = (r: Request) => unknown;

interface Route {
  method: string;
  pattern: RegExp;
  scope: Scope;
  status: number;
  limit?: number;
  handler: Handler;
}

/** A path parameter: an id, a name or a number, never a slash. */
const PARAM = '([\\w.~-]{1,200})';

const method = (req: IncomingMessage) => req.method ?? 'GET';

export const SCOPE_REFUSED = 'This token cannot do that: it is for the owner, signed in on the dashboard.';

export function allowed(scope: Scope, grant: Grant): boolean {
  if (scope === 'any') return true;
  if (scope === 'browser') return grant.kind === 'browser';
  return grant.kind === 'master' || grant.kind === 'browser';
}

export class Router {
  private routes: Route[] = [];

  add(method: string, path: string, handler: Handler, options: { scope?: Scope; status?: number; limit?: number } = {}): this {
    const pattern = new RegExp(`^${path.replace(/[.]/g, '\\.').replace(/:\w+/g, PARAM)}$`);
    this.routes.push({ method, pattern, handler, scope: options.scope ?? 'any', status: options.status ?? 200, limit: options.limit });
    return this;
  }

  get(path: string, handler: Handler, options?: { scope?: Scope }): this { return this.add('GET', path, handler, options); }
  post(path: string, handler: Handler, options?: { scope?: Scope; status?: number; limit?: number }): this { return this.add('POST', path, handler, options); }
  put(path: string, handler: Handler, options?: { scope?: Scope; limit?: number }): this { return this.add('PUT', path, handler, options); }
  patch(path: string, handler: Handler, options?: { scope?: Scope }): this { return this.add('PATCH', path, handler, options); }
  delete(path: string, handler: Handler, options?: { scope?: Scope }): this { return this.add('DELETE', path, handler, options); }

  /** The route for a request, with its parameters and status, or why there is none (404, 405). */
  match(method: string, path: string): { route: Route; params: string[] } {
    let pathMatched = false;
    for (const route of this.routes) {
      const m = route.pattern.exec(path);
      if (!m) continue;
      pathMatched = true;
      if (route.method !== method) continue;
      try {
        return { route, params: m.slice(1).map(p => decodeURIComponent(p)) };
      } catch {
        throw new HubError('Bad address');
      }
    }
    throw new HubError(pathMatched ? 'Method not allowed' : 'Not found', pathMatched ? 405 : 404);
  }

  /** Runs the route: scope first, then the handler. Returns its status and value. */
  async run(hub: Hub, req: IncomingMessage, res: ServerResponse, url: URL, grant: Grant, caller: Caller): Promise<{ status: number; value: unknown }> {
    const { route, params } = this.match(req.method ?? 'GET', url.pathname);
    if (!allowed(route.scope, grant)) throw new HubError(SCOPE_REFUSED, 403);
    let body: Promise<Record<string, unknown>> | undefined;
    const r: Request = {
      req, res, url, params, grant, caller, hub,
      body: limit => (body ??= readJson(req, limit ?? route.limit ?? BODY_LIMIT)),
      query: name => url.searchParams.get(name) ?? undefined,
    };
    // What an AI app or a session's tools change is written down with who did it.
    // A session's tools given less than everything: only what they reach (toolaccess.ts).
    const cut = await limitTo(r, grant);
    if (method(req) !== 'GET' && (grant.kind === 'ai' || grant.kind === 'session')) hub.ctx.store.audit.note(caller.by, method(req), url.pathname);
    const value = await route.handler(r);
    return { status: route.status, value: cut ? cut(value) : value };
  }
}
