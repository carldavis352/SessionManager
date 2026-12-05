// Remote access (experimental, off by default): cloud AI apps (a Claude custom connector, a ChatGPT
// connector, any remote MCP client) reach the session tools over the internet, on a listener of its
// own that serves nothing of the dashboard. This puts its parts together: what is kept, who a
// bearer token speaks for, the tools' API in-process, approvals, and what the owner sees and changes
// under Access (on the dashboard's own listener only). What gives an app access (opening an approval
// window, approving a request, adding an app, allowing a token) needs the owner signed in on the
// page itself ('browser'): not the dashboard token, which an overseer session's tools hold.
import type { Api } from '../../mcp/tools/common.ts';
import type { RemoteConfig } from '../../shared/remoteconfig.ts';
import { callbackProblem } from '../../shared/remoteconfig.ts';
import type { RemoteScope, RemoteView } from '../../shared/protocol/index.ts';
import { isRemoteScope } from '../../shared/protocol/index.ts';
import { HubError } from '../hub/errors.ts';
import type { Hub } from '../hub/index.ts';
import type { Router } from '../http/router.ts';
import type { Principal } from './inprocess.ts';
import { inProcessApi } from './inprocess.ts';
import type { KeyRing } from './keys.ts';
import { OAuth, OAuthError, cleanName } from './oauth.ts';
import { Approvals } from './approvals.ts';
import { RemoteStore } from './store.ts';

export type { Principal } from './inprocess.ts';

const SMALL = 16 * 1024;
const FLUSH_MS = 60_000;
const asHubError = (e: unknown): HubError => (e instanceof OAuthError ? new HubError(e.message, 400) : e instanceof HubError ? e : new HubError('Could not do that', 400));
const redirectHost = (uri: string): string => { try { return new URL(uri).host; } catch { return uri; } };

export class RemoteAccess {
  readonly hub: Hub;
  readonly store: RemoteStore;
  readonly config: RemoteConfig;
  readonly approvals: Approvals;
  /** Set once the listener starts (keys loaded). */
  oauth?: OAuth;
  /** Why it is on in manager.json but not running. */
  problem?: string;
  private router?: Router;
  /** Remote calls in progress, by connection and request id, so a client can cancel one. */
  readonly running = new Map<string, AbortController>();
  private clock: () => number = Date.now;
  /** Refusals counted since the last write, by minute and reason. */
  private refused = new Map<string, number>();
  private flusher: ReturnType<typeof setInterval>;

  constructor(hub: Hub, config: RemoteConfig) {
    this.hub = hub;
    this.store = new RemoteStore(hub.ctx.store.db);
    this.config = config;
    this.approvals = new Approvals(() => this.clock());
    this.approvals.onDecision = (r, outcome) => this.note(r.clientName, 'consent', r.address, outcome);
    this.flusher = setInterval(() => this.flush(), FLUSH_MS);
    this.flusher.unref();
    // An AI app's token taken back under Access is not allowed remotely any more either.
    hub.tokens.onRevoke.push(id => this.store.setTokenScopes(id, []));
  }

  /** The dashboard's routes for it (owner only), and the router the tools call in-process. */
  mount(router: Router): void {
    this.router = router;
    router.get('/api/remote', () => this.view(), { scope: 'owner' });
    router.delete('/api/remote/grants/:id', r => {
      if (!this.store.removeGrant(r.params[0]!)) throw new HubError('No such connection', 404);
      return { ok: true };
    }, { scope: 'owner' });
    router.post('/api/remote/window', async r => {
      const body = await r.body(SMALL);
      this.started();
      const redirectUri = typeof body.redirectUri === 'string' && body.redirectUri.trim() ? body.redirectUri.trim() : undefined;
      const bad = redirectUri ? callbackProblem(redirectUri) : undefined;
      if (bad) throw new HubError(`The callback address: ${bad}`);
      try { return this.approvals.open({ minutes: body.minutes, app: body.app, ...(redirectUri ? { redirectUri } : {}) }); } catch (e) { throw asHubError(e); }
    }, { scope: 'browser', status: 201 });
    router.delete('/api/remote/window', () => { this.approvals.close(); return { ok: true }; }, { scope: 'owner' });
    router.post('/api/remote/requests/:id/approve', async r => {
      const { scopes } = await r.body(SMALL);
      if (!Array.isArray(scopes) || !scopes.every(isRemoteScope)) throw new HubError('scopes is a list of sessions:read, sessions:control and tasks:write');
      try { this.approvals.approve(r.params[0]!, scopes as RemoteScope[]); } catch (e) { throw asHubError(e); }
      return { ok: true };
    }, { scope: 'browser' });
    router.post('/api/remote/requests/:id/deny', async r => {
      await r.body(SMALL);
      try { this.approvals.deny(r.params[0]!); } catch (e) { throw asHubError(e); }
      return { ok: true };
    }, { scope: 'owner' });
    router.post('/api/remote/clients', async r => {
      const body = await r.body(SMALL);
      const oauth = this.started();
      const redirect = typeof body.redirectUri === 'string' ? body.redirectUri.trim() : '';
      try {
        const { client, secret } = oauth.register({
          client_name: cleanName(body.name), redirect_uris: [redirect], token_endpoint_auth_method: body.confidential === true ? 'client_secret_post' : 'none',
        }, 'owner');
        return { client: { ...client, secretHash: undefined }, ...(secret ? { secret } : {}) };
      } catch (e) {
        throw asHubError(e);
      }
    }, { scope: 'browser', status: 201 });
    router.delete('/api/remote/clients/:id', r => {
      if (!this.store.removeClient(r.params[0]!)) throw new HubError('No such app', 404);
      return { ok: true };
    }, { scope: 'owner' });
    router.put('/api/remote/tokens/:id', async r => {
      const { scopes } = await r.body(SMALL);
      if (!Array.isArray(scopes) || !scopes.every(isRemoteScope)) throw new HubError('scopes is a list of sessions:read, sessions:control and tasks:write');
      if (scopes.length && !scopes.includes('sessions:read')) throw new HubError('A token allowed remotely needs sessions:read too');
      if (this.hub.tokens.get(r.params[0]!)?.kind !== 'ai') throw new HubError('No such AI app token', 404);
      this.store.setTokenScopes(r.params[0]!, [...new Set(scopes as RemoteScope[])]);
      return { ok: true };
    }, { scope: 'browser' });
  }

  private started(): OAuth {
    if (this.oauth) return this.oauth;
    throw new HubError('Remote access is not running: turn it on with `session-manager remote enable`, then restart the manager.', 409);
  }

  /** Starts the OAuth server with these keys (the listener calls this). */
  useKeys(keys: KeyRing, now?: () => number): OAuth {
    const { publicUrl, allowedRedirectUris, registration } = this.config;
    if (!publicUrl) throw new Error('remote.publicUrl is missing');
    if (now) this.clock = now;
    this.oauth = new OAuth(this.store, keys, { issuer: publicUrl, allowedRedirectUris, registration, windowRedirect: () => this.approvals.windowRedirect() }, now);
    this.approvals.use(this.oauth);
    return this.oauth;
  }

  /**
   * Who a bearer token speaks for: an access token this server issued (for a connection still
   * there), or an AI app's token the owner allowed over remote access. Never the dashboard token,
   * a browser's sign-in or a session's token.
   */
  authenticate(token: string): Principal | undefined {
    const viaOAuth = this.oauth?.verify(token);
    if (viaOAuth) return viaOAuth;
    const grant = this.hub.tokens.verify(token);
    if (grant?.kind !== 'ai') return undefined;
    const scopes = this.store.tokenScopes(grant.id);
    return scopes?.length ? { kind: 'token', id: grant.id, name: `${grant.name} (remote)`.slice(0, 40), scopes } : undefined;
  }

  /** The session tools' API for this caller, run in-process. */
  api(principal: Principal, address: string): Api {
    if (!this.router) throw new Error('Remote access is not mounted');
    return inProcessApi(this.hub, this.router, principal, address);
  }

  /** A call made with valid credentials (or the owner's decision): logged one by one. */
  note(who: string, call: string, address: string, outcome: string): void {
    this.store.note({ who, call, address, outcome });
  }

  /** A request refused without valid credentials: only counted, per minute, so a flood cannot fill the log or the disk. */
  refuse(reason: string): void {
    const key = `${new Date(this.clock()).toISOString().slice(0, 16)}\n${reason.slice(0, 80)}`;
    if (this.refused.size < 1000 || this.refused.has(key)) this.refused.set(key, (this.refused.get(key) ?? 0) + 1);
  }

  /** Writes the counted refusals. */
  flush(): void {
    const counts = [...this.refused].map(([key, count]) => {
      const [minute, reason] = key.split('\n') as [string, string];
      return { minute, reason, count };
    });
    this.refused.clear();
    this.store.addRefusals(counts);
  }

  close(): void {
    clearInterval(this.flusher);
    this.flush();
  }

  view(): RemoteView {
    this.flush();
    const clients = this.store.clients();
    const names = new Map(clients.map(c => [c.id, c.name]));
    const aiTokens = new Map(this.hub.tokens.list().filter(t => t.kind === 'ai').map(t => [t.id, t.name]));
    const { enabled, publicUrl, registration, allowedRedirectUris } = this.config;
    const window = this.approvals.window();
    return {
      enabled, ...(this.problem ? { problem: this.problem } : {}),
      ...(publicUrl ? { publicUrl, mcpUrl: `${publicUrl}/mcp` } : {}),
      registration, allowedRedirectUris, ...(window ? { window } : {}), requests: this.approvals.list(),
      clients: clients.map(({ id, name, redirectHosts, registeredBy, confidential, createdAt }) => ({ id, name, redirectHosts, registeredBy, confidential, createdAt })),
      grants: this.store.grants().map(g => ({
        id: g.id, clientId: g.clientId, clientName: names.get(g.clientId) ?? 'Removed app', redirectHost: redirectHost(g.redirectUri),
        scopes: g.scopes, createdAt: g.createdAt, ...(g.lastUsedAt ? { lastUsedAt: g.lastUsedAt } : {}),
      })),
      tokens: this.store.tokens().filter(t => aiTokens.has(t.tokenId)).map(t => ({ ...t, name: aiTokens.get(t.tokenId)! })),
      calls: this.store.calls(100),
      refusals: this.store.refusals(60),
    };
  }
}
