// Reading sessions and devices: messages, steps, the whole chat, the screen, sub-agents,
// documents; folders and files on a device; and pictures and files for sessions.
import { HubError } from '../../hub/errors.ts';
import { send } from '../respond.ts';
import type { Router } from '../router.ts';
import { ANSWERED } from '../router.ts';

/** 20 MB of file is about 27 MB of base64, with room for the rest. */
const UPLOAD_LIMIT = 28 * 1024 * 1024;

export function readingRoutes(router: Router): void {
  router.get('/api/state', r => r.hub.state());
  router.get('/api/sessions/:id/messages', r => r.hub.chat.messages(r.params[0]!));
  router.get('/api/sessions/:id/steps/:step', r => r.hub.chat.step(r.params[0]!, r.params[1]!));
  router.get('/api/sessions/:id/screen', r => ({ text: r.hub.chat.screen(r.params[0]!) }));
  router.get('/api/sessions/:id/text', async r => ({ text: await r.hub.chat.terminalText(r.params[0]!, Number(r.query('lines')) || undefined) }), { scope: 'owner' });
  router.get('/api/sessions/:id/agents', async r => ({ agents: await r.hub.chat.subagents(r.params[0]!) }));
  router.get('/api/sessions/:id/agents/:agent', r => r.hub.chat.subagentChat(r.params[0]!, r.params[1]!));
  router.get('/api/sessions/:id/doc', r => r.hub.chat.doc(r.params[0]!, r.query('path')));
  router.get('/api/sessions/:id/chat', r => r.hub.chat.part(r.params[0]!, Number(r.query('part') ?? 1), r.query('tz')));
  router.get('/api/sessions/:id/chat.md', async r => {
    const { text, fileName, whole, count, why } = await r.hub.chat.export(r.params[0]!, r.query('tz'));
    await send(r.req, r.res, 200, Buffer.from(text), {
      'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store',
      'x-chat-whole': whole ? '1' : '0', 'x-chat-count': String(count), ...(why ? { 'x-chat-why': encodeURIComponent(why) } : {}),
      ...(r.url.searchParams.has('download') ? { 'content-disposition': `attachment; filename="${fileName.replace(/[^\w.-]/g, '_')}"` } : {}),
    });
    return ANSWERED;
  });

  router.get('/api/devices/:id/folders', r => r.hub.devices.folders(r.params[0]!, r.query('path'), r.query('q')));
  router.get('/api/devices/:id/files', r => r.hub.devices.files(r.params[0]!, r.query('path'), r.query('q'), r.query('hidden') === '1'));
  router.get('/api/devices/:id/terminals', r => r.hub.devices.terminals(r.params[0]!), { scope: 'owner' });
  router.delete('/api/devices/:id/terminals/:name', async r => {
    await r.hub.devices.endTerminal(r.params[0]!, r.params[1]!);
    return { ok: true };
  }, { scope: 'owner' });
  router.post('/api/clis/check', async r => {
    const { deviceId } = await r.body();
    return r.hub.devices.checkClis(typeof deviceId === 'string' ? deviceId : undefined);
  });

  // Where pictures and files go: only the owner chooses, and only inside what the device reported.
  router.put('/api/devices/:id/uploads', async r => ({ folder: r.hub.uploads.setDeviceFolder(r.params[0]!, (await r.body()).folder) ?? null }), { scope: 'owner' });
  router.put('/api/sessions/:id/uploads', async r => r.hub.uploads.setSessionFolder(r.params[0]!, (await r.body()).folder), { scope: 'owner' });
  router.post('/api/sessions/:id/files', async r => ({ path: await r.hub.uploads.add(r.params[0]!, await r.body()) }), { status: 201, limit: UPLOAD_LIMIT });
  // A paste into a terminal's input line is keys typed: the owner's alone.
  router.post('/api/sessions/:id/input-line', async r => r.hub.uploads.placeInInput(r.params[0]!, await r.body()), { scope: 'owner' });

  router.get('/api/artifacts', r => r.hub.artifacts.list());
  router.post('/api/artifacts/refresh', async r => { await r.body(); return r.hub.artifacts.refresh(); });

  // Summaries, questions and drafts by the manager's AI come in a later version.
  const later = () => { throw new HubError('Not available yet: the manager\'s AI comes in a later version.', 503); };
  router.get('/api/sessions/:id/summary', r => { r.hub.ctx.session(r.params[0]!); return { summary: null }; });
  for (const path of ['/api/sessions/:id/summary', '/api/sessions/:id/ask', '/api/ask', '/api/skills/draft', '/api/repos/suggest',
    '/api/repos/file', '/api/tasks/suggest-repos', '/api/tasks/overseer', '/api/tasks/:id/ask-report', '/api/tasks/:id/continue']) router.post(path, later);
  // The Repos view (git on the devices) comes in a later version too.
  const reposLater = () => { throw new HubError('Not available yet: repositories come in a later version.', 503); };
  router.get('/api/repos', reposLater);
  router.get('/api/sessions/:id/changes', reposLater);
  router.get('/api/devices/:id/repo', reposLater);
  router.put('/api/devices/:id/repo/file', reposLater, { scope: 'owner' });
  router.post('/api/devices/:id/repo/:action', reposLater, { scope: 'owner' });
}
