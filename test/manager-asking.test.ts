// Sessions whose terminal waits for the owner to press a key: the pages are told, so the list can
// say a session needs them and Chat can show the question with its choices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser, device, makeHub, session, sid, worker } from './manager-helpers.ts';

const approval = '\x1b[2J\x1b[HBash command\r\n  rm -rf build\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. Yes, and don\'t ask again for rm commands\r\n   3. No, and tell Claude what to do differently (esc)\r\n';
const S1 = sid(1);

test('a session whose terminal asks the owner for a key is marked in the state the pages get, until it is answered', () => {
  const hub = makeHub({ askQuietMs: 0 });
  const w = worker(hub);
  w.hello(device({ clis: [] }), [
    session(),
    session({ id: 'found', external: { match: 'exact' } }),
    session({ id: sid(2), provider: 'tmux', cwd: '' }),
  ]);
  const asking = () => Object.fromEntries(hub.state().sessions.filter(s => s.asking).map(s => [s.id, s.asking]));

  hub.workerMessage(w.link, { type: 'output', sessionId: S1, data: 'Reading the build folder…\r\n' });
  hub.asking.check();
  assert.deepEqual(asking(), {});

  for (const id of [S1, 'found', sid(2)]) hub.workerMessage(w.link, { type: 'output', sessionId: id, data: approval });
  hub.asking.check();
  // Found sessions are not the app's to type into, and a terminal is the owner's own command line.
  assert.deepEqual(asking(), { [S1]: 'an approval' });

  // Answered: the work goes on after it.
  hub.workerMessage(w.link, { type: 'output', sessionId: S1, data: '\x1b[2J\x1b[H● Bash(rm -rf build)\r\n  ⎿  (No content)\r\n\r\n● Removed the build folder; now running the tests.\r\n' });
  hub.asking.check();
  assert.deepEqual(asking(), {});

  // Asked again, then the device goes away: nobody can answer it there now.
  hub.workerMessage(w.link, { type: 'snapshot', sessionId: S1, data: approval });
  hub.asking.check();
  assert.deepEqual(asking(), { [S1]: 'an approval' });
  hub.workerClosed(w.link);
  hub.asking.check();
  assert.deepEqual(asking(), {});
  hub.close();
});

test('a terminal is read only once it has been quiet a moment, and the pages get the change as a patch', () => {
  const hub = makeHub({ askQuietMs: 1_000 });
  const w = worker(hub);
  w.hello(device(), [session()]);
  const page = browser();
  hub.addBrowser(page.link);
  hub.workerMessage(w.link, { type: 'output', sessionId: S1, data: approval });
  // Still drawing: not read yet.
  hub.asking.check(Date.now());
  assert.equal(hub.state().sessions[0]!.asking, undefined);
  hub.asking.check(Date.now() + 5_000);
  assert.equal(hub.state().sessions[0]!.asking, 'an approval');
  hub.flush();
  const patch = page.of('patch').at(-1)!;
  assert.deepEqual(patch.sessions.map(s => [s.id, s.asking]), [[S1, 'an approval']]);
  hub.close();
});

test('keys typed into a session that asks are followed by another look, drawn or not, and Needs you goes with the question', () => {
  const hub = makeHub({ askQuietMs: 0, askSettleMs: 1_000 });
  const w = worker(hub);
  w.hello(device(), [session()]);
  const page = browser();
  hub.addBrowser(page.link);
  hub.workerMessage(w.link, { type: 'output', sessionId: S1, data: approval });
  hub.asking.check();
  assert.equal(hub.state().sessions[0]!.asking, 'an approval');
  // The answer: the CLI erases its question and draws a line in its place.
  hub.browserMessage(page.link, { type: 'input', sessionId: S1, data: '1' });
  assert.equal(w.of('input').at(-1)!.data, '1', 'the key went first');
  hub.workerMessage(w.link, { type: 'output', sessionId: S1, data: `${'\x1b[2K\x1b[1A'.repeat(4)}\x1b[2K\x1b[G● Ran it\r\n` });
  hub.asking.check();
  assert.equal(hub.state().sessions[0]!.asking, undefined);

  // Typed into while it asks, with nothing drawn since: read again a moment later.
  hub.workerMessage(w.link, { type: 'output', sessionId: S1, data: approval });
  hub.asking.check();
  const read = hub.asking.waitsForKey.bind(hub.asking);
  let reads = 0;
  hub.asking.waitsForKey = id => { reads++; return read(id); };
  hub.browserMessage(page.link, { type: 'input', sessionId: S1, data: '\x1b[B' });
  const now = Date.now();
  hub.asking.check(now);
  assert.equal(reads, 1, 'once it is quiet');
  hub.asking.check(now + 100);
  assert.equal(reads, 1);
  hub.asking.check(now + 1_500);
  assert.equal(reads, 2, 'and once more after a moment');
  hub.close();
});
