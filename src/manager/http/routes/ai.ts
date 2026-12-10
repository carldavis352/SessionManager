// What the manager's AI does: a session's summary, questions about one session or all of them,
// skill drafts, where repositories belong, and the owner's claude.ai artifacts. What an AI answers is
// data for the page to show; nothing it says is run. Each use of the model is limited (hub/ai.ts).
//
// Who may: reading a summary, asking and filing suggestions are open to any token (an AI app or a
// session's tools sees the same through the session routes); drafting a skill and reading the
// owner's list on claude.ai (which starts Claude Code here) are the owner's.
import { OWNER } from '../../ai/limits.ts';
import type { Who } from '../../ai/limits.ts';
import { allowed } from '../router.ts';
import type { Request, Router } from '../router.ts';

/** Whose budget a call is counted against: the owner's, or the token's own (an AI app, a session's tools). */
const whoIs = (r: Request): Who => (allowed('owner', r.grant) ? OWNER : { key: `${r.grant.kind}:${'id' in r.grant ? r.grant.id : ''}` });

export function aiRoutes(router: Router): void {
  router.get('/api/sessions/:id/summary', r => ({ summary: r.hub.ai.summary(r.params[0]!) }));
  router.post('/api/sessions/:id/summary', async r => { await r.body(); return { summary: await r.hub.ai.updateSummary(whoIs(r), r.params[0]!) }; });
  router.post('/api/sessions/:id/ask', async r => r.hub.ai.askSession(whoIs(r), r.params[0]!, await r.body()));
  router.post('/api/ask', async r => r.hub.ai.askAll(whoIs(r), await r.body()));

  router.post('/api/roles/draft', async r => r.hub.ai.draftRole(whoIs(r), await r.body(128 * 1024)), { scope: 'owner' });
  router.post('/api/skills/draft', async r => r.hub.ai.draftSkill(whoIs(r), await r.body(256 * 1024)), { scope: 'owner' });
  router.post('/api/tasks/suggest-repos', async r => r.hub.filing.suggestForTask(whoIs(r), await r.body(64 * 1024)));
  router.post('/api/repos/suggest', async r => r.hub.filing.suggest(whoIs(r), await r.body()));
  router.post('/api/repos/file', async r => r.hub.filing.file(await r.body(2 * 1024 * 1024), r.caller));

  // Whether summaries are made on their own, and whether they replace the messages they cover: the owner's choice.
  router.put('/api/assistant', async r => r.hub.ai.setFlags(await r.body()), { scope: 'owner' });

  router.get('/api/artifacts', r => r.hub.artifacts.list());
  router.post('/api/artifacts/refresh', async r => { await r.body(); return r.hub.artifacts.refresh(); }, { scope: 'owner' });
}
