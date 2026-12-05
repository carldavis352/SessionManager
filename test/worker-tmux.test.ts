// The tmux sessions on a device: listed for choosing one, ended, and never handed a name the app cannot use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkWorkerMessage } from '../src/shared/protocol/index.ts';
import { captureTmux, endTmuxSession, listTmuxSessions, parseTmuxSessions } from '../src/worker/tmux.ts';

test('tmux session lists are read, leaving out names the app cannot use', () => {
  const sessions = parseTmuxSessions('RocketLab\t2\t1\t1781798434\nclaude\t1\t0\t1779111058\nmy notes\t1\t0\t1779111058\n\n');
  assert.deepEqual(sessions, [
    { name: 'claude', windows: 1, attached: false, createdAt: '2026-05-18T13:30:58.000Z' },
    { name: 'my notes', windows: 1, attached: false, createdAt: '2026-05-18T13:30:58.000Z' },
    { name: 'RocketLab', windows: 2, attached: true, createdAt: '2026-06-18T16:00:34.000Z' },
  ]);
  assert.deepEqual(parseTmuxSessions(''), []);
  // A name tmux gives meaning to (: .), or one starting with -, is left out here rather than sent.
  const listed = parseTmuxSessions('-x\t1\t0\t1779111058\na:b\t1\t0\t1779111058\nweb(1)\t1\t0\t1779111058\nwork\t1\t0\t1779111058\n');
  assert.deepEqual(listed.map(s => s.name), ['web(1)', 'work']);
  for (const s of listed) assert.equal(checkWorkerMessage({ type: 'reply', requestId: 'r', ok: true, terminals: [s] }, 'message'), undefined);
});

test('only names the app can use are ever handed to tmux', async () => {
  for (const bad of ['a:b', 'x.y', '-t', 'line\nbreak', '']) {
    await assert.rejects(endTmuxSession('/usr/bin/tmux', bad), /not a tmux session name/, bad);
    await assert.rejects(captureTmux('/usr/bin/tmux', bad), /not a tmux session name/, bad);
  }
  // A usable name does reach tmux, as one argument (tmux is not at this made-up path).
  await assert.rejects(endTmuxSession('/nonexistent/tmux', 'my notes'), /tmux could not end my notes/);
  await assert.rejects(captureTmux('/nonexistent/tmux', 'work'), /tmux could not read work/);
});

test('no tmux to ask is an empty list', async () => {
  assert.deepEqual(await listTmuxSessions('/nonexistent/tmux'), []);
});
