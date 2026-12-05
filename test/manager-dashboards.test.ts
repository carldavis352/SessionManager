// What pages are sent: the whole state once, then patches of only what changed; nothing while out
// of sight; and tasks without their notes, which a page fetches for the task it opens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BoardTask } from '../src/shared/protocol/index.ts';
import { browser, device, makeHub, session, sid, worker } from './manager-helpers.ts';

const page = () => {
  const p = browser();
  return { ...p, types: () => p.got.map(m => m.type), clear: () => { p.got.length = 0; } };
};
const workOf = (p: ReturnType<typeof page>) => p.of('work').at(-1)!.work;

test('pages get the whole state once, then only what changed, and nothing while out of sight', () => {
  const hub = makeHub();
  const w = worker(hub);
  // The first was found running outside the app: it goes when the worker says it has.
  const found = session({ id: 'found', external: { match: 'exact' } });
  const S2 = sid(2);
  w.hello(device(), [found, session({ id: S2 })]);
  hub.flush();
  const a = page();
  hub.addBrowser(a.link);
  assert.deepEqual(a.types(), ['state', 'work']);
  assert.equal(a.of('state')[0]!.state.sessions.length, 2);
  a.clear();

  // A session that did a little more work: that session only.
  const busier = { ...found, lastActivityAt: '2026-10-16T10:05:00Z' };
  hub.workerMessage(w.link, { type: 'session', session: busier });
  hub.flush();
  assert.deepEqual(a.got, [{ type: 'patch', sessions: [busier], removed: [], set: {}, unset: [] }]);
  a.clear();
  // Another part of the state (the groups, with the pins beside them) is sent whole; nothing changed is nothing sent.
  const group = hub.groups.add({ name: 'Release' });
  hub.flush();
  assert.deepEqual(a.got, [{ type: 'patch', sessions: [], removed: [], set: { groups: [group], pinned: [] }, unset: [] }]);
  a.clear();
  hub.workerMessage(w.link, { type: 'session', session: busier });
  hub.flush();
  assert.deepEqual(a.got, []);

  // A second page gets the whole state; the first, which has it, nothing more.
  const b = page();
  hub.addBrowser(b.link);
  assert.deepEqual([a.types(), b.types()], [[], ['state', 'work']]);
  b.clear();

  // Out of sight, the first page is sent nothing: not the state, nor the screen of the session it shows.
  hub.browserMessage(a.link, { type: 'subscribe', sessionId: S2 });
  a.clear();
  hub.browserMessage(a.link, { type: 'away', away: true });
  hub.workerMessage(w.link, { type: 'session', session: session({ id: S2, lastActivityAt: '2026-10-16T10:06:00Z' }) });
  hub.workerMessage(w.link, { type: 'output', sessionId: S2, data: 'working…' });
  hub.workerMessage(w.link, { type: 'gone', sessionId: 'found' });
  hub.flush();
  assert.deepEqual(a.got, []);
  assert.deepEqual(b.got.map(m => m.type === 'patch' ? [m.sessions.map(s => s.id), m.removed] : m.type), [[[S2], ['found']]]);

  // Back in sight: the work and what its session drew meanwhile at once, the state as it is now with
  // the next patch (its chat had nothing new, so it is not sent again); then patches again.
  hub.browserMessage(a.link, { type: 'away', away: false });
  assert.deepEqual(a.types(), ['work', 'snapshot']);
  assert.equal(a.of('snapshot')[0]!.data, 'working…');
  hub.flush();
  assert.deepEqual(a.types(), ['work', 'snapshot', 'state']);
  assert.deepEqual(a.of('state')[0]!.state.sessions.map(s => [s.id, s.lastActivityAt]), [[S2, '2026-10-16T10:06:00Z']]);
  a.clear();
  hub.workerMessage(w.link, { type: 'session', session: session({ id: S2, status: 'exited' }) });
  hub.flush();
  assert.deepEqual(a.types(), ['patch']);
  // Saying the same twice changes nothing.
  a.clear();
  hub.browserMessage(a.link, { type: 'away', away: false });
  hub.flush();
  assert.deepEqual(a.got, []);
  hub.close();
});

test('pages get tasks without their notes, with what the board shows of them, and fetch the notes of the task they open', () => {
  const hub = makeHub();
  const acme = hub.tasks.addCompany({ name: 'Acme Co' });
  const task = hub.tasks.addTask({ companyId: acme.id, title: 'Role names' }, 'dashboard');
  const report = hub.tasks.addNote(task.id, { text: '## Task report\nStatus: blocked\nWhich names should the roles have?' }, 'claude');
  const board = page();
  hub.addBrowser(board.link);
  const first = workOf(board).tasks[0] as BoardTask;
  assert.equal('notes' in first, false);
  assert.deepEqual([first.title, first.noteCount, first.blocked], ['Role names', 1, true]);
  // The page fetches them for the task it opens.
  assert.deepEqual(hub.tasks.notes(task.id), [report]);
  assert.throws(() => hub.tasks.notes(99), /Unknown task/);

  // Any change to them changes their key, so a page showing them fetches them again.
  const keys = [first.notesKey];
  hub.tasks.updateNote(task.id, report.id, { text: '## Task report\nStatus: review\nCalled them Viewer and Editor.' });
  hub.flush();
  const answered = workOf(board).tasks[0] as BoardTask;
  assert.deepEqual([answered.noteCount, answered.blocked], [1, undefined], 'it no longer waits for the owner');
  keys.push(answered.notesKey);
  hub.tasks.addNote(task.id, { text: 'Looks right.' }, 'dashboard');
  hub.flush();
  keys.push((workOf(board).tasks[0] as BoardTask).notesKey);
  assert.equal(new Set(keys).size, 3);
  assert.equal((workOf(board).tasks[0] as BoardTask).noteCount, 2);

  // Back in sight, it gets them the same way.
  board.clear();
  hub.browserMessage(board.link, { type: 'away', away: true });
  hub.browserMessage(board.link, { type: 'away', away: false });
  assert.equal('notes' in workOf(board).tasks[0]!, false);
  hub.close();
});

