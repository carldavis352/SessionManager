// Notes on tasks: the owner adds several with titles, rewrites or deletes any, and marks the ones a
// session for the task is given in the prompt it starts with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ManagerMessage, SessionInfo } from '../src/shared/protocol/index.ts';
import { device, makeHub, sid, worker } from './manager-helpers.ts';
import { startServer } from './manager-server-helpers.ts';

const REPO = '/home/alex/projects/db';

function setup() {
  const hub = makeHub({ restartPauseMs: 0 });
  let n = 0;
  const w = worker(hub, (m: ManagerMessage) => m.type === 'start'
    ? { id: sid(++n), deviceId: 'dev-1', provider: m.provider, cwd: m.cwd, status: 'running', createdAt: new Date().toISOString(), startedBy: m.startedBy } as SessionInfo
    : undefined);
  w.hello(device(), []);
  const acme = hub.tasks.addCompany({ name: 'Acme Co' });
  const task = hub.tasks.addTask({ companyId: acme.id, title: 'Index the orders table' }, 'dashboard');
  const other = hub.tasks.addTask({ companyId: acme.id, title: 'Renew the certificate' }, 'dashboard');
  const start = (prompt: string, taskIds: number[]) => hub.sessions.start('dev-1', { provider: 'claude', cwd: REPO, prompt, startedBy: '' }, { taskIds });
  return { hub, task, other, start, starts: () => w.of('start'), notes: (id = task.id) => hub.tasks.work().tasks.find(t => t.id === id)!.notes };
}

test('the owner adds several notes with titles, rewrites any note and deletes one', () => {
  const { hub, task, other, notes } = setup();
  const t = hub.tasks;
  const first = t.addNote(task.id, { title: 'Where it runs', text: 'Postgres 17 on pi-kitchen.', context: true }, 'dashboard');
  const second = t.addNote(task.id, { text: 'Ask before dropping columns.' }, 'dashboard');
  assert.deepEqual(notes().map(n => [n.title, n.text, n.context, n.by]),
    [['Where it runs', 'Postgres 17 on pi-kitchen.', true, 'dashboard'], [undefined, 'Ask before dropping columns.', undefined, 'dashboard']]);
  assert.ok(first.id !== second.id);
  assert.deepEqual(t.notes(task.id).map(n => n.id), [first.id, second.id]);

  // Rewritten: a title added, and given to its sessions; marked as edited.
  const changed = t.updateNote(task.id, second.id, { title: 'Columns', text: 'Ask the owner before dropping columns.', context: true });
  assert.deepEqual([changed.title, changed.text, changed.context, !!changed.editedAt], ['Columns', 'Ask the owner before dropping columns.', true, true]);
  // A title taken away, and no longer given to them.
  assert.deepEqual([t.updateNote(task.id, first.id, { title: '', context: false }).title, notes()[0]!.context], [undefined, undefined]);

  t.deleteNote(task.id, first.id);
  assert.deepEqual(notes().map(n => n.id), [second.id]);
  assert.throws(() => t.deleteNote(task.id, first.id), /no such note/);
  assert.throws(() => t.updateNote(other.id, second.id, { text: 'x' }), /no such note/, 'a note is changed only through its own task');
  assert.throws(() => t.updateNote(task.id + 10, second.id, { text: 'x' }), /Unknown task/);
  assert.throws(() => t.addNote(task.id, { text: ' ' }, 'dashboard'), /The note is required/);
  assert.throws(() => t.addNote(task.id, { text: 'x', context: 'yes' }, 'dashboard'), /context is true or false/);
  assert.throws(() => t.addNote(task.id, { text: 'x'.repeat(10_001) }, 'dashboard'), /too long/);
  assert.throws(() => t.updateNote(task.id, second.id, { text: '' }), /The note is required/);
  hub.close();
});

test('notes given to its sessions go into the prompt a session for the task starts with', async () => {
  const { hub, task, other, start, starts } = setup();
  hub.tasks.addNote(task.id, { title: 'Where it runs', text: 'Postgres 17 on pi-kitchen.', context: true }, 'dashboard');
  hub.tasks.addNote(task.id, { text: 'Only a reminder for me.' }, 'dashboard');
  await start('Index the orders table', [task.id]);
  const prompt = starts().at(-1)!.prompt!;
  assert.match(prompt, /^Index the orders table\n\nThe owner's notes on task #1 \(context for the work\):\n\n### Where it runs\nPostgres 17 on pi-kitchen\.\n\n/);
  assert.doesNotMatch(prompt, /Only a reminder/);
  // Before the task instructions and the report form.
  assert.ok(prompt.indexOf('Postgres 17') < prompt.indexOf('## Task report'));

  // Several tasks: each note says which it is for. A task without notes adds nothing.
  hub.tasks.addNote(other.id, { title: 'Certificate', text: 'It is in the vault.', context: true }, 'dashboard');
  await start('Both', [task.id, other.id]);
  assert.match(starts().at(-1)!.prompt!, /The owner's notes on tasks #1, #2 \(context for the work\):\n\n### Where it runs \(task #1\)\n[\s\S]*### Certificate \(task #2\)\nIt is in the vault\./);
  const third = hub.tasks.addTask({ companyId: task.companyId, title: 'Nothing noted' }, 'dashboard');
  await start('Plain', [third.id]);
  assert.doesNotMatch(starts().at(-1)!.prompt!, /owner's notes/);
  hub.close();
});

test('notes over the API: who wrote them is recorded, and a note is found only on its own task', async () => {
  const s = await startServer();
  try {
    const acme = (await s.api('POST', '/api/companies', { name: 'Acme Co' })).json;
    const task = (await s.api('POST', '/api/tasks', { companyId: acme.id, title: 'One' })).json;
    const other = (await s.api('POST', '/api/tasks', { companyId: acme.id, title: 'Two' })).json;
    const made = await s.api('POST', `/api/tasks/${task.id}/notes`, { title: 'Found', text: 'The cause is the index.' }, undefined, { 'x-sm-client': 'Hermes' });
    assert.equal(made.status, 201);
    assert.deepEqual([made.json.by, made.json.title, made.json.text], ['Hermes', 'Found', 'The cause is the index.']);
    assert.deepEqual((await s.api('GET', `/api/tasks/${task.id}/notes`)).json.map((n: { id: number }) => n.id), [made.json.id]);
    assert.equal((await s.api('PATCH', `/api/tasks/${task.id}/notes/${made.json.id}`, { context: true })).json.context, true);
    assert.equal((await s.api('PATCH', `/api/tasks/${other.id}/notes/${made.json.id}`, { text: 'x' })).status, 404);
    assert.equal((await s.api('DELETE', `/api/tasks/${other.id}/notes/${made.json.id}`)).status, 404);
    assert.equal((await s.api('GET', '/api/tasks/99/notes')).status, 404);
    // The board shows how many notes a task has, not the notes themselves.
    const board = s.hub.tasks.board().tasks.find(t => t.id === task.id)!;
    assert.equal(board.noteCount, 1);
    assert.equal('notes' in board, false);
    assert.equal((await s.api('DELETE', `/api/tasks/${task.id}/notes/${made.json.id}`)).status, 200);
    assert.deepEqual((await s.api('GET', `/api/tasks/${task.id}/notes`)).json, []);
  } finally { await s.close(); }
});
