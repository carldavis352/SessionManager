// The password, the browsers signed in and the AI apps connected: the owner's alone (no AI app's
// or session's token reaches these).
import { safeEqual } from '../../auth/compare.ts';
import { clientAddress } from '../../auth/hosts.ts';
import { PASSWORD_MIN } from '../../auth/password.ts';
import { HubError } from '../../hub/errors.ts';
import type { AccessAnswer, WhoAmI } from '../../../shared/protocol/index.ts';
import type { Router } from '../router.ts';

const SMALL = 16 * 1024;

export function accessRoutes(router: Router, dashboardToken: string): void {
  // Who this token is; for a session's tools, which session and what they reach (everything when absent).
  router.get('/api/me', (r): WhoAmI => {
    const g = r.grant;
    if (g.kind === 'master') return { kind: 'master' };
    if (g.remote) return { kind: 'remote', name: g.name };
    if (g.kind === 'session') return { kind: 'session', name: g.name, ...(g.sessionId ? { sessionId: g.sessionId } : {}), ...(g.access ? { access: g.access } : {}) };
    return { kind: g.kind, name: g.name };
  });

  router.get('/api/access', (r): AccessAnswer => ({
    password: r.hub.password.isSet(), passwordMin: PASSWORD_MIN,
    tokens: r.hub.tokens.list().filter(t => t.kind !== 'session' || r.hub.ctx.sessions.has(t.sessionId ?? '')),
    ...(r.grant.kind === 'browser' ? { current: r.grant.id } : {}),
    // Each computer's own worker token (only when it was made and last used; never the token).
    computers: r.hub.ctx.deviceTokens.list().map(c => ({ ...c, name: r.hub.ctx.deviceName(c.deviceId) })),
    // What AI apps and sessions' tools changed lately.
    changes: r.hub.ctx.store.audit.list(100),
  }), { scope: 'owner' });

  // A computer waiting with the shared token: approved (it gets its own token) or turned away.
  router.post('/api/access/computers/:id/approve', async r => { await r.body(); r.hub.enrollment.approve(r.params[0]!); return { ok: true }; }, { scope: 'owner' });
  router.post('/api/access/computers/:id/reject', async r => { await r.body(); r.hub.enrollment.reject(r.params[0]!); return { ok: true }; }, { scope: 'owner' });

  // Takes a computer's token back: its worker is cut off, and has to enroll again with the shared token.
  router.delete('/api/access/computers/:id', r => {
    if (!r.hub.ctx.deviceTokens.revoke(r.params[0]!)) throw new HubError('That computer has no token', 404);
    r.hub.ctx.workers.get(r.params[0]!)?.close();
    return { ok: true };
  }, { scope: 'owner' });

  router.put('/api/access/password', async r => {
    const body = await r.body(SMALL);
    if (r.hub.password.isSet()) {
      const current = typeof body.current === 'string' ? body.current : '';
      const check = safeEqual(current, dashboardToken) ? 'right' : await r.hub.password.check(current, clientAddress(r.req));
      if (check === 'too many') throw new HubError('Too many wrong passwords: wait a few minutes', 429);
      if (check !== 'right') throw new HubError('The current password did not match', 403);
    }
    try { await r.hub.password.set(body.password); } catch (e) { throw new HubError((e as Error).message); }
    // Anyone signed in with the old password is signed out (all but this browser).
    const signedOut = r.hub.tokens.revokeBrowsers(r.grant.kind === 'browser' ? r.grant.id : undefined);
    return { ok: true, signedOut };
  }, { scope: 'owner' });

  router.post('/api/access/tokens', async r => {
    const { name } = await r.body(SMALL);
    try { return r.hub.tokens.issue('ai', name); } catch (e) { throw new HubError((e as Error).message); }
  }, { scope: 'owner', status: 201 });

  router.delete('/api/access/tokens/:id', r => {
    if (!r.hub.tools.takeBack(r.params[0]!)) throw new HubError('No such token', 404);
    return { ok: true };
  }, { scope: 'owner' });
}
