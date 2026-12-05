// The tmux sessions on a device: listed for choosing one, ended, and never handed a name the app cannot use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkWorkerMessage } from '../src/shared/protocol/index.ts';
import { captureTmux, endTmuxSession, listTmuxSessions, parseTmuxSessions } from '../src/worker/tmux.ts';

test('tmux session lists are read, leaving out names the app cannot use', () => {
  const sessions = parseTmuxSessions('RocketLab\t2\t1\t1781798434\nclaude\t1\t0\t1779111058\nmy notes\t1\t0\t1779111058\n\n');
  assert.deepEqual(sessions, [
    { name: 'claude', windows: 1, attached: false, createdAt: '2026-05-18T13:30:58.000Z' },
    { name: 'RocketLab', windows: 2, attached: true, createdAt: '2026-06-18T16:00:34.000Z' },
  ]);
  assert.deepEqual(parseTmuxSessions(''), []);
  // A name the manager's check would refuse is left out here, not sent to make the whole reply fail.
  const listed = parseTmuxSessions('-x\t1\t0\t1779111058\nwork\t1\t0\t1779111058\n');
  assert.deepEqual(listed.map(s => s.name), ['work']);
  for (const s of listed) assert.equal(checkWorkerMessage({ type: 'reply', requestId: 'r', ok: true, terminals: [s] }, 'message'), undefined);
});

test('only names the app can use are ever handed to tmux', async () => {
  await assert.rejects(endTmuxSession('/usr/bin/tmux', 'work; rm -rf ~'), /not a tmux session name/);
  await assert.rejects(endTmuxSession('/usr/bin/tmux', 'my notes'), /not a tmux session name/);
  await assert.rejects(captureTmux('/usr/bin/tmux', 'a:b'), /not a tmux session name/);
  // A usable name does reach tmux (which is not at this made-up path).
  await assert.rejects(endTmuxSession('/nonexistent/tmux', 'work'), /tmux could not end work/);
  await assert.rejects(captureTmux('/nonexistent/tmux', 'work'), /tmux could not read work/);
});

test('no tmux to ask is an empty list', async () => {
  assert.deepEqual(await listTmuxSessions('/nonexistent/tmux'), []);
});
