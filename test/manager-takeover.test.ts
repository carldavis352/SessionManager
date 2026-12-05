// Taking over a session that was started outside the app: the manager asks its device to reopen the
// conversation in a terminal the worker owns, and swaps the found entry for the new session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionInfo } from '../src/shared/protocol/index.ts';
import type { HubError } from '../src/manager/hub/index.ts';
import { device, makeHub, sid, worker } from './manager-helpers.ts';

const BY = { by: 'dashboard' };
const claudeId = '11111111-1111-4111-8111-111111111111';
const laptop = device({ name: 'laptop', hostname: 'laptop', platform: 'win32', clis: [], roots: ['C:\\work'] });
const external: SessionInfo = {
  id: `ext-claude-${claudeId}`, deviceId: 'dev-1', provider: 'claude', providerSessionId: claudeId, cwd: 'C:\\work\\example-project', status: 'running',
  createdAt: '2026-10-04T10:00:00Z', startedBy: 'outside the app', external: { match: 'exact', busy: false },
};
const managed: SessionInfo = { ...external, id: sid(1), external: undefined, startedBy: 'dashboard' };
const conflict = (re: RegExp) => (e: unknown) => (e as HubError).status === 409 && re.test((e as Error).message);

test('the manager asks the device to take over and swaps the found entry for the new session', async () => {
  const hub = makeHub({ requestTimeoutMs: 200 });
  const w = worker(hub, m => (m.type === 'takeover' ? managed : undefined));
  w.hello(laptop, [external]);

  await assert.rejects(hub.move.takeOver(external.id, false, BY), conflict(/still open in its own window/));
  assert.equal(w.received.length, 0, 'the device is not asked to close anything without the go-ahead');

  const taken = await hub.move.takeOver(external.id, true, BY);
  assert.equal(taken.id, managed.id);
  assert.deepEqual(w.of('takeover').map(m => [m.type, m.sessionId, m.endOriginal, m.startedBy]), [['takeover', external.id, true, 'dashboard']]);
  assert.deepEqual(hub.state().sessions.map(s => s.id), [managed.id], 'one session, now controllable');
  await assert.rejects(hub.move.takeOver(managed.id, true, BY), /already controlled by the app/);
  hub.close();
});

test('an ended found session can be resumed without the go-ahead; a background run or an offline device cannot', async () => {
  const hub = makeHub({ requestTimeoutMs: 200 });
  const w = worker(hub, m => (m.type === 'takeover' ? managed : undefined));
  w.hello(laptop, [{ ...external, status: 'exited' }]);
  assert.equal((await hub.move.takeOver(external.id, false, BY)).id, managed.id);

  hub.workerMessage(w.link, { type: 'session', session: external });
  const backgroundRun: SessionInfo = { ...external, id: 'ext-claude-run', external: { match: 'exact', source: 'sdk-ts', background: true } };
  hub.workerMessage(w.link, { type: 'session', session: backgroundRun });
  await assert.rejects(hub.move.takeOver(backgroundRun.id, true, BY), conflict(/background run/));
  hub.workerClosed(w.link);
  await assert.rejects(hub.move.takeOver(external.id, true, BY), /offline/);
  hub.close();
});
