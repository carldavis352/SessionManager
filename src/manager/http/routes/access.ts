// The password, the browsers signed in and the AI apps connected: the owner's alone (no AI app's
// or session's token reaches these).
import { safeEqual } from '../../auth/compare.ts';
import { PASSWORD_MIN } from '../../auth/password.ts';
import { HubError } from '../../hub/errors.ts';
import type { Router } from '../router.ts';

const SMALL = 16 * 1024;

export function accessRoutes(router: Router, dashboardToken: string): void {
  router.get('/api/access', r => ({
    password: r.hub.password.isSet(), passwordMin: PASSWORD_MIN,
    tokens: r.hub.tokens.list().filter(t => t.kind !== 'session' || r.hub.ctx.sessions.has(t.sessionId ?? '')),
    ...(r.grant.kind === 'browser' ? { current: r.grant.id } : {}),
  }), { scope: 'owner' });

  router.put('/api/access/password', async r => {
    const body = await r.body(SMALL);
    if (r.hub.password.isSet()) {
      const current = typeof body.current === 'string' ? body.current : '';
      const check = safeEqual(current, dashboardToken) ? 'right' : await r.hub.password.check(current, r.req.socket.remoteAddress ?? '');
      if (check === 'too many') throw new HubError('Too many wrong passwords: wait a few minutes', 429);
      if (check !== 'right') throw new HubError('The current password did not match', 403);
    }
    try { await r.hub.password.set(body.password); } catch (e) { throw new HubError((e as Error).message); }
    return { ok: true };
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
