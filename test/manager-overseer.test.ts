// The overseer: an AI session in the folder set up for it on the manager's machine. agy can be any
// session, from the dashboard or any session tools, but never the overseer itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionInfo } from '../src/shared/protocol/index.ts';
import { device, makeHub, session, sid, until, worker } from './manager-helpers.ts';
import { startServer } from './manager-server-helpers.ts';

const FOLDER = '/home/alex/projects/session-overseer';

function join(hub: ReturnType<typeof makeHub>, id: string, name: string, clis = device().clis) {
  let n = 0;
  const w = worker(hub, m => (m.type === 'start'
    ? session({ id: sid(200 + ++n + (id === 'pc' ? 50 : 0)), deviceId: id, provider: m.provider, cwd: m.cwd, startedBy: m.startedBy, createdAt: new Date().toISOString() }) : undefined));
  w.hello(device({ id, name, hostname: name, clis }));
  return { ...w, prompts: () => w.of('prompt').map(m => m.text) };
}

test('agy is a session like any other, for the dashboard and the session tools alike, but never the overseer', async () => {
  const hub = makeHub();
  hub.useOverseer({ deviceId: 'host', folder: FOLDER });
  join(hub, 'host', 'workstation', [{ provider: 'claude', path: '/usr/bin/claude' }, { provider: 'agy', path: '/usr/bin/agy' }]);
  join(hub, 'pc', 'laptop', [{ provider: 'agy', path: 'agy.exe' }, { provider: 'claude', path: 'claude.exe' }]);
  // Not as the overseer, whoever asks.
  await assert.rejects(hub.sessions.start('host', { provider: 'agy', cwd: FOLDER, startedBy: '' }), /agy is not the overseer: choose Claude, Codex or Grok/);
  await assert.rejects(hub.sessions.start('host', { provider: 'agy', cwd: `${FOLDER}/`, startedBy: '' }, {}, { by: 'Claude overseer' }), /agy is not the overseer/);
  // The overseer itself is Claude (or Codex, or Grok) there.
  const overseer = await hub.sessions.start('host', { provider: 'claude', cwd: FOLDER, startedBy: '' });
  assert.ok(hub.ctx.isOverseerSession(overseer));
  // Any other session can be agy: from the dashboard, the overseer's tools or Hermes's, and in another folder on that machine.
  const sessions: SessionInfo[] = [
    await hub.sessions.start('pc', { provider: 'agy', cwd: '/home/alex/projects/db', prompt: 'Do it', startedBy: '' }),
    await hub.sessions.start('pc', { provider: 'agy', cwd: '/home/alex/projects/api', prompt: 'Look', startedBy: '' }, {}, { by: 'Claude overseer', from: overseer.id }),
    await hub.sessions.start('pc', { provider: 'agy', cwd: '/home/alex/projects/web', startedBy: '' }, {}, { by: 'Hermes on Telegram' }),
    await hub.sessions.start('host', { provider: 'agy', cwd: '/home/alex/projects/web', startedBy: '' }),
  ];
  assert.deepEqual(sessions.map(s => [s.provider, s.startedBy]), [['agy', 'dashboard'], ['agy', 'Claude overseer'], ['agy', 'Hermes on Telegram'], ['agy', 'dashboard']]);
  hub.close();
});

test('the session tools prompt an agy session through the manager as the dashboard does, named after their client', async () => {
  const s = await startServer();
  try {
    const pc = join(s.hub, 'pc', 'laptop', [{ provider: 'agy', path: 'agy.exe' }]);
    const own = await s.hub.sessions.start('pc', { provider: 'agy', cwd: '/home/alex/projects/db', prompt: 'Do it', startedBy: '' });
    s.hub.workerMessage(pc.link, { type: 'snapshot', sessionId: own.id, data: '' });
    for (const [text, client] of [['Go on', 'Claude overseer'], ['Carry on', 'Hermes on Telegram'], ['And on', undefined]] as const) {
      const res = await s.api('POST', `/api/sessions/${own.id}/prompt`, { text }, undefined, client ? { 'x-sm-client': client } : {});
      assert.equal(res.status, 200, res.text);
    }
    await until(() => pc.prompts().includes('And on'));
    assert.deepEqual(pc.prompts().slice(-3), ['Go on', 'Carry on', 'And on']);
    assert.ok(pc.of('prompt').every(m => m.source === 'tool'), 'none of them is the owner typing');
  } finally { await s.close(); }
});
