// When a session was last active: when its conversation last had a message, whether given in the
// app or typed in its own window. Terminal redraws and restarts do not count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionInfo } from '../src/shared/protocol/index.ts';
import { Store } from '../src/manager/store/index.ts';
import { device, makeHub, sid, worker } from './manager-helpers.ts';

const laptop = device({ id: 'pc', name: 'laptop', hostname: 'laptop', platform: 'win32', roots: ['C:\\work'], clis: [] });
const app: SessionInfo = {
  id: sid(1), deviceId: 'pc', provider: 'claude', cwd: 'C:\\work\\example-project', status: 'running', createdAt: '2026-11-01T10:00:00.000Z',
  startedBy: 'dashboard', lastActivityAt: '2026-11-01T10:00:00.000Z',
};
const local: SessionInfo = { ...app, id: 'ext-claude-1', external: { match: 'exact', busy: false, source: 'cli' }, startedBy: 'outside the app' };

test('a session is last active when its conversation last had a message, given in the app or typed in its own window', () => {
  const store = new Store(':memory:');
  const hub = makeHub({}, store);
  const w = worker(hub);
  w.hello(laptop, [app, local]);
  const lastMessageAt = (id: string) => hub.state().sessions.find(s => s.id === id)?.lastMessageAt;
  assert.equal(lastMessageAt(app.id), undefined, 'no conversation yet');

  // A prompt and its reply, with the CLI's own times; the session found running outside the app too.
  hub.workerMessage(w.link, { type: 'messages', sessionId: app.id, messages: [
    { role: 'user', text: 'Fix it', timestamp: '2026-11-12T20:00:00Z' }, { role: 'assistant', text: 'Done', timestamp: '2026-11-12T20:01:30Z' },
  ] });
  hub.workerMessage(w.link, { type: 'messages', sessionId: local.id, messages: [{ role: 'user', text: 'Typed at its own window', timestamp: '2026-11-12T21:00:00Z' }] });
  assert.equal(lastMessageAt(app.id), '2026-11-12T20:01:30.000Z');
  assert.equal(lastMessageAt(local.id), '2026-11-12T21:00:00.000Z');

  // A restart brings it back and its terminal redraws: activity, but no message, so it stays.
  hub.workerMessage(w.link, { type: 'session', session: { ...app, lastActivityAt: new Date().toISOString() } });
  hub.workerMessage(w.link, { type: 'messages', sessionId: app.id, replace: true, messages: [
    { role: 'user', text: 'Fix it', timestamp: '2026-11-12T20:00:00Z' }, { role: 'assistant', text: 'Done', timestamp: '2026-11-12T20:01:30Z' },
  ] });
  assert.equal(lastMessageAt(app.id), '2026-11-12T20:01:30.000Z');

  // A message without a time of its own counts from when it came; one from a clock ahead counts as now.
  const before = Date.now();
  hub.workerMessage(w.link, { type: 'messages', sessionId: app.id, messages: [{ role: 'user', text: 'And this' }] });
  assert.ok(Date.parse(lastMessageAt(app.id)!) >= before);
  hub.workerMessage(w.link, { type: 'messages', sessionId: local.id, messages: [{ role: 'assistant', text: 'From the future', timestamp: '2099-01-01T00:00:00Z' }] });
  assert.ok(Date.parse(lastMessageAt(local.id)!) <= Date.now());

  // Kept with the session, and worked out from its messages for one kept from before it was noted.
  const kept = lastMessageAt(app.id);
  hub.ctx.save();
  const restarted = makeHub({}, store);
  assert.equal(restarted.state().sessions.find(s => s.id === app.id)?.lastMessageAt, kept);
  restarted.close();
  hub.close();

  const old = new Store(':memory:');
  old.sessions.saveSessions([{ info: { ...app, id: sid(2) } }]);
  old.chat.take(sid(2), [{ role: 'user', text: 'Long ago', timestamp: '2026-10-01T08:00:00Z' }]);
  const fromOld = makeHub({}, old);
  assert.equal(fromOld.state().sessions.find(s => s.id === sid(2))?.lastMessageAt, '2026-10-01T08:00:00.000Z');
  fromOld.close();
});
