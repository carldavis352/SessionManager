// The session tools' API client inside the manager: for remote access the tools call the manager's
// own routes in-process (no HTTP, no token in transit), as an AI app's token would, with the same
// scope rules (no owner-only route, no terminals). On top of those a remote connection reaches only
// the routes the tools use, and of those only what its scopes cover.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { Api } from '../../mcp/tools/common.ts';
import { ApiError } from '../../mcp/tools/common.ts';
import type { RemoteScope } from '../../shared/protocol/index.ts';
import type { Grant } from '../auth/tokens.ts';
import { HubError } from '../hub/errors.ts';
import type { Hub } from '../hub/index.ts';
import type { Caller } from '../hub/types.ts';
import type { Router } from '../http/router.ts';
import { ANSWERED } from '../http/router.ts';
import { guardTerminals } from '../http/routes/sessions.ts';

/** Who is calling over remote access: an approved connection (OAuth) or an AI app's token allowed for it. */
export interface Principal {
  kind: 'oauth' | 'token';
  /** The grant's id, or the token's. */
  id: string;
  /** As the dashboard shows what it did. */
  name: string;
  scopes: RemoteScope[];
  clientId?: string;
}

const R: RemoteScope = 'sessions:read';
const C: RemoteScope = 'sessions:control';
const T: RemoteScope = 'tasks:write';
const ID = '[\\w.~-]{1,200}';
const re = (pattern: string) => new RegExp(`^${pattern}$`);

/** Every route the tools call, and the scopes it needs. Anything else is refused. */
const ROUTES: [method: string, path: RegExp, scopes: RemoteScope[]][] = [
  ['GET', re('/api/me'), []],
  ['GET', re('/api/(state|repos|work|skills)'), [R]],
  ['GET', re(`/api/sessions/${ID}/(messages|summary|screen|chat)`), [R]],
  ['GET', re(`/api/devices/${ID}/folders`), [R]],
  ['POST', re('/api/sessions'), [C]],
  ['POST', re(`/api/sessions/${ID}/(prompt|stop|resume|restart|move|skills)`), [C]],
  ['POST', re('/api/tasks'), [T]],
  ['PATCH', re(`/api/tasks/${ID}`), [T]],
  ['POST', re(`/api/tasks/${ID}/notes`), [T]],
  ['POST', re(`/api/tasks/${ID}/continue`), [T, C]],
  ['POST', re('/api/(companies|projects|skills)'), [T]],
  ['POST', re(`/api/(companies|projects)/${ID}/repos`), [T]],
  ['PATCH', re(`/api/skills/${ID}`), [T]],
];

/** Why a remote connection may not make this call; undefined when it may. */
export function routeRefusal(method: string, pathname: string, scopes: readonly RemoteScope[]): string | undefined {
  const route = ROUTES.find(([m, p]) => m === method && p.test(pathname));
  if (!route) return 'Remote access does not reach that.';
  const missing = route[2].filter(s => !scopes.includes(s));
  return missing.length ? `This connection was not given ${missing.join(' and ')}.` : undefined;
}

/** A request as the router reads it: method, headers, a JSON body to stream, and who sent it. */
function requestOf(method: string, url: URL, body: unknown, address: string): IncomingMessage {
  const data = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
  const req = Readable.from(data.length ? [data] : []) as unknown as IncomingMessage;
  Object.assign(req, {
    method, url: url.pathname + url.search,
    headers: { 'content-type': 'application/json', 'content-length': String(data.length) },
    socket: { remoteAddress: address },
  });
  return req;
}

/** Waits for `work`, or stops waiting when the call is cancelled or takes too long. */
function bounded<T>(work: Promise<T>, signal: AbortSignal | undefined, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new ApiError(504, 'The session manager took too long to answer.')), timeoutMs);
    const stop = () => reject(new ApiError(0, 'The call was cancelled.'));
    if (signal?.aborted) stop();
    signal?.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => { clearTimeout(timer); signal?.removeEventListener('abort', stop); });
  });
}

/** The tools' API for one remote principal, run against the manager's own router. */
export function inProcessApi(hub: Hub, router: Router, principal: Principal, address: string, timeoutMs = 120_000): Api {
  const grant: Grant = { kind: 'ai', id: principal.id, name: principal.name, remote: true };
  const caller: Caller = { by: principal.name };
  return async (method, path, body, options) => {
    const url = new URL(path, 'http://in-process');
    const refusal = routeRefusal(method, url.pathname, principal.scopes);
    if (refusal) throw new ApiError(403, refusal);
    try {
      guardTerminals(url.pathname, grant, hub);
      const run = router.run(hub, requestOf(method, url, body, address), {} as ServerResponse, url, grant, caller);
      const { value } = await bounded(run, options?.signal, options?.timeoutMs ?? timeoutMs);
      if (value === ANSWERED) throw new ApiError(500, 'That answer is not available over remote access.');
      // As over HTTP: plain data, never the hub's own objects.
      return JSON.parse(JSON.stringify(value ?? { ok: true }));
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (e instanceof HubError) throw new ApiError(e.status, e.message);
      console.error(e);
      throw new ApiError(500, 'Something went wrong in the manager.');
    }
  };
}
