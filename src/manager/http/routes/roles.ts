// Roles, the owner's alone: their standing instructions for how a session works, with the skills
// and session tools it needs. A role can give the tools, so it is written only from the page, signed
// in (as the tools are given); the dashboard token reads them. Giving one to a session is under
// sessions (PUT /api/sessions/:id/role).
import type { Router } from '../router.ts';

const owner = { scope: 'owner' as const };
const browser = { scope: 'browser' as const };
const LIMIT = 64 * 1024;

export function roleRoutes(router: Router): void {
  router.get('/api/roles', r => r.hub.roles.list(), owner);
  router.post('/api/roles', async r => r.hub.roles.add(await r.body(LIMIT)), { ...browser, status: 201, limit: LIMIT });
  router.patch('/api/roles/:id', async r => r.hub.roles.update(r.params[0]!, await r.body(LIMIT)), browser);
  router.delete('/api/roles/:id', r => { r.hub.roles.delete(r.params[0]!); return { ok: true }; }, browser);
}
