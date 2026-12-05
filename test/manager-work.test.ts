// The owner's work: companies with their projects, and tasks that move through to do, in progress,
// in review and done (and into the archive), noted with the sessions started for them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DashboardMessage, ManagerMessage, SessionInfo } from '../src/shared/protocol/index.ts';
import type { Hub } from '../src/manager/hub/index.ts';
import { Store } from '../src/manager/store/index.ts';
import { browser, device, makeHub, sid, until, worker } from './manager-helpers.ts';
import { startServer } from './manager-server-helpers.ts';

const API = '/home/alex/projects/api';

/** A worker that starts whatever it is asked to, and stops what it is told to. */
function withWorker(hub: Hub) {
  let started = 0;
  const w = worker(hub, (m: ManagerMessage) => m.type === 'start'
    ? { id: sid(100 + ++started), deviceId: 'dev-1', provider: m.provider, cwd: m.cwd, status: 'running', createdAt: new Date().toISOString(), startedBy: m.startedBy } as SessionInfo
    : m.type === 'stop' ? { ...hub.ctx.sessions.get(m.sessionId)!, status: 'stopped' } : undefined);
  w.hello(device({ clis: [{ provider: 'claude', path: '/usr/bin/claude' }, { provider: 'tmux', path: '/usr/bin/tmux' }] }), []);
  return w;
}

test('the owner sets up as many companies as they like, each with its projects', () => {
  const hub = makeHub();
  const t = hub.tasks;
  const acme = t.addCompany({ name: '  Acme Co ' });
  const beta = t.addCompany({ name: 'Beta Ltd' });
  assert.deepEqual(t.work().companies.map(c => c.name), ['Acme Co', 'Beta Ltd']);
  assert.throws(() => t.addCompany({ name: 'acme co' }), /already a company called acme co/);
  assert.throws(() => t.addCompany({ name: '   ' }), /name is required/);
  assert.throws(() => t.addCompany({ name: 'x'.repeat(81) }), /too long/);
  assert.throws(() => t.addCompany({ name: 'Other' }), /choose another name/);
  assert.throws(() => t.addCompany({ name: 5 }), /must be text/);
  assert.throws(() => t.addCompany('Acme'), /must be a JSON object/);

  assert.equal(t.updateCompany(beta.id, { name: 'Beta sound' }).name, 'Beta sound');
  assert.equal(t.updateCompany(beta.id, { name: 'beta SOUND' }).name, 'beta SOUND', 'only its own spelling changed');
  assert.throws(() => t.updateCompany(beta.id, { name: 'Acme Co' }), /already a company/);
  assert.throws(() => t.updateCompany('nope', { name: 'x' }), /Unknown company/);

  const suite = t.addProject({ companyId: acme.id, name: 'example-project', description: 'The web app and its API.' });
  t.addProject({ companyId: acme.id, name: 'Sensors' });
  // The same name is fine in another company, not twice in one.
  const other = t.addProject({ companyId: beta.id, name: 'example-project' });
  assert.throws(() => t.addProject({ companyId: acme.id, name: 'Example-Project' }), /already has a project called Example-Project/);
  assert.throws(() => t.addProject({ companyId: 'nope', name: 'x' }), /Unknown company/);
  assert.throws(() => t.addProject({ companyId: acme.id }), /name is required/);
  assert.deepEqual(t.work().projects.map(p => [p.name, p.companyId, p.description]), [
    ['example-project', acme.id, 'The web app and its API.'], ['example-project', beta.id, ''], ['Sensors', acme.id, ''],
  ]);
  assert.equal(t.updateProject(suite.id, { description: 'New words' }).name, 'example-project');
  assert.equal(t.updateProject(suite.id, { name: 'Suite' }).description, 'New words');
  // Moving a project to a company that already has one of that name is refused.
  assert.throws(() => t.updateProject(other.id, { companyId: acme.id, name: 'Sensors' }), /already has a project/);
  assert.equal(t.updateProject(other.id, { companyId: acme.id }).companyId, acme.id);
  hub.close();
});

test('tasks belong to a company and may be in a project; they move through to do, in progress, in review and done', () => {
  const hub = makeHub();
  const t = hub.tasks;
  const acme = t.addCompany({ name: 'Acme Co' });
  const beta = t.addCompany({ name: 'Beta Ltd' });
  const suite = t.addProject({ companyId: acme.id, name: 'example-project' });
  const sound = t.addProject({ companyId: beta.id, name: 'Sound desk' });

  const first = t.addTask({ projectId: suite.id, title: ' Role names in the API ', description: 'Issue 393.' }, 'dashboard');
  assert.deepEqual([first.id, first.companyId, first.projectId, first.title, first.status, first.createdBy], [1, acme.id, suite.id, 'Role names in the API', 'todo', 'dashboard']);
  const loose = t.addTask({ companyId: acme.id, title: 'Renew the certificate', status: 'doing' }, 'Claude overseer');
  assert.deepEqual([loose.id, loose.projectId, loose.status, loose.createdBy], [2, undefined, 'doing', 'Claude overseer']);
  assert.throws(() => t.addTask({ title: 'Nowhere' }, 't'), /Unknown company/);
  assert.throws(() => t.addTask({ companyId: acme.id }, 't'), /title is required/);
  assert.throws(() => t.addTask({ companyId: acme.id, title: 'x', status: 'later' }, 't'), /Status is one of todo, doing, review, done/);

  assert.equal(t.updateTask(1, { status: 'review' }, 't').status, 'review');
  assert.throws(() => t.updateTask(1, { status: 'finished' }, 't'), /Status is one of/);
  assert.throws(() => t.updateTask(99, { status: 'done' }, 't'), /Unknown task/);
  assert.throws(() => t.updateTask('1; DROP TABLE tasks', { status: 'done' }, 't'), /Unknown task/);
  // Notes are added to, never replaced, and say who wrote them.
  t.updateTask(1, { note: 'The API side is done.' }, 'Claude overseer');
  const noted = t.updateTask(1, { note: 'Reviewed.', status: 'done' }, 'dashboard');
  assert.deepEqual(noted.notes.map(n => [n.by, n.text]), [['Claude overseer', 'The API side is done.'], ['dashboard', 'Reviewed.']]);
  assert.equal(noted.status, 'done');

  // Out of its project, into one of another company (the company follows), and to another company outright.
  assert.equal(t.updateTask(1, { projectId: null }, 't').projectId, undefined);
  const moved = t.updateTask(1, { projectId: sound.id }, 't');
  assert.deepEqual([moved.companyId, moved.projectId], [beta.id, sound.id]);
  const away = t.updateTask(1, { companyId: acme.id }, 't');
  assert.deepEqual([away.companyId, away.projectId], [acme.id, undefined]);

  // A deleted project leaves its tasks with the company; a deleted company takes its tasks along.
  t.updateTask(2, { projectId: suite.id }, 't');
  t.deleteProject(suite.id);
  assert.deepEqual(t.work().tasks.map(x => [x.id, x.companyId, x.projectId]), [[1, acme.id, undefined], [2, acme.id, undefined]]);
  const third = t.addTask({ projectId: sound.id, title: 'Map the mixer scenes' }, 't');
  t.deleteCompany(acme.id);
  assert.deepEqual(t.work().tasks.map(x => x.id), [third.id]);
  // A number is not handed out twice.
  t.deleteTask(third.id);
  assert.equal(t.addTask({ companyId: beta.id, title: 'Next' }, 't').id, 4);
  hub.close();
});

test('a session started for a task is noted on it, and the task is then in progress', async () => {
  const hub = makeHub();
  const w = withWorker(hub);
  const t = hub.tasks;
  const start = (taskIds: number[], provider: 'claude' | 'tmux' = 'claude', prompt?: string) =>
    hub.sessions.start('dev-1', { provider, cwd: provider === 'tmux' ? '' : API, ...(prompt ? { prompt } : {}), startedBy: '' }, { taskIds });
  const acme = t.addCompany({ name: 'Acme Co' });
  const task = t.addTask({ companyId: acme.id, title: 'Role names in the API' }, 'dashboard');

  await assert.rejects(start([99]), /Unknown task/);
  await assert.rejects(start([task.id], 'tmux'), /not a terminal/);
  assert.equal(w.of('start').length, 0, 'nothing was started for a task that cannot have it');

  const session = await start([task.id], 'claude', 'Do it');
  assert.deepEqual(t.work().tasks.map(x => [x.status, x.sessionIds]), [['doing', [session.id]]]);
  // A second session on a task already under way leaves its status alone.
  t.updateTask(task.id, { status: 'review' }, 't');
  const second = await start([task.id]);
  assert.deepEqual(t.work().tasks.map(x => [x.status, x.sessionIds]), [['review', [session.id, second.id]]]);

  // A project that is run: one session for several tasks. Those still to do are then in progress, the others stay.
  const suite = t.addProject({ companyId: acme.id, name: 'example-project' });
  const [a, b, c] = ['Login page', 'Roles table', 'Audit log'].map(title => t.addTask({ projectId: suite.id, title }, 't'));
  t.updateTask(c!.id, { status: 'done' }, 't');
  const before = w.of('start').length;
  await assert.rejects(start([a!.id, 99]), /Unknown task/);
  await assert.rejects(start(Array.from({ length: 51 }, (_, i) => i + 1)), /50 tasks at most/);
  assert.equal(w.of('start').length, before, 'nothing was started when one of the tasks does not exist');
  assert.equal(t.work().tasks.find(x => x.id === a!.id)!.status, 'todo');
  const whole = await start([a!.id, b!.id, c!.id, a!.id]);
  assert.deepEqual(t.work().tasks.filter(x => x.projectId === suite.id).map(x => [x.title, x.status, x.sessionIds]),
    [['Login page', 'doing', [whole.id]], ['Roles table', 'doing', [whole.id]], ['Audit log', 'done', [whole.id]]]);
  for (const x of [a, b, c]) t.deleteTask(x!.id);

  // Sessions can be named on a task afterwards too, and taken off it.
  const other = t.addTask({ companyId: acme.id, title: 'Another' }, 't');
  t.updateTask(other.id, { linkSession: session.id }, 't');
  assert.throws(() => t.updateTask(other.id, { linkSession: 'nope' }, 't'), /Unknown session/);
  assert.deepEqual(t.updateTask(task.id, { unlinkSession: second.id }, 't').sessionIds, [session.id]);

  // A session that is removed is no longer named anywhere.
  await hub.sessions.stop(session.id);
  await hub.sessions.forget(session.id);
  assert.deepEqual(t.work().tasks.map(x => x.sessionIds), [[], []]);
  hub.close();
});

test('done tasks go in the archive, and come back out when they are worked on again', async () => {
  const hub = makeHub();
  const t = hub.tasks;
  const acme = t.addCompany({ name: 'Acme Co' });
  const [a, b, c] = ['Login page', 'Roles table', 'Audit log'].map(title => t.addTask({ companyId: acme.id, title }, 't'));
  assert.throws(() => t.updateTask(a!.id, { archived: true }, 't'), /Only a done task can be archived/);
  assert.throws(() => t.updateTask(a!.id, { archived: 'yes' }, 't'), /archived is true or false/);

  const finished = t.updateTask(a!.id, { status: 'done' }, 't').updatedAt;
  await new Promise(resolve => setTimeout(resolve, 5));
  const archived = t.updateTask(a!.id, { archived: true }, 't');
  assert.ok(archived.archivedAt);
  assert.equal(archived.updatedAt, finished, 'when it was finished is kept, for the order of the Done column');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(t.updateTask(a!.id, { archived: true, title: 'Login page (v2)' }, 't').archivedAt, archived.archivedAt, 'archived again keeps its time');
  // Done and archived in one go, and taken back out.
  assert.ok(t.updateTask(b!.id, { status: 'done', archived: true }, 't').archivedAt);
  assert.equal(t.updateTask(b!.id, { archived: false }, 't').archivedAt, undefined);

  // Several at once, but only done ones: nothing is archived when one is not done.
  assert.throws(() => t.archive([b!.id, c!.id]), /#3 is not done/);
  assert.equal(t.work().tasks.find(x => x.id === b!.id)!.archivedAt, undefined);
  assert.throws(() => t.archive([]), /taskIds lists the tasks/);
  assert.throws(() => t.archive('all'), /taskIds lists the tasks/);
  assert.throws(() => t.archive([99]), /Unknown task/);
  assert.deepEqual(t.archive([a!.id, b!.id, b!.id]), { archived: 1 }, 'the one already archived is left as it was');
  assert.equal(t.work().tasks.find(x => x.id === a!.id)!.archivedAt, archived.archivedAt);

  // Out of done, by the owner or by a report or more work moving it, is out of the archive too.
  assert.equal(t.updateTask(a!.id, { status: 'doing' }, 't').archivedAt, undefined);
  assert.equal(t.updateTask(a!.id, { status: 'done' }, 't').archivedAt, undefined, 'done again is not archived again');
  assert.throws(() => t.updateTask(b!.id, { status: 'review', archived: true }, 't'), /Only a done task/);
  assert.ok(t.work().tasks.find(x => x.id === b!.id)!.archivedAt, 'a refused change changes nothing');
  hub.close();
});

test('companies, projects, tasks and the archive outlast a restart of the manager', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-work-'));
  const path = join(dir, 'manager.db');
  try {
    const hub = makeHub({}, new Store(path));
    const acme = hub.tasks.addCompany({ name: 'Acme Co' });
    const project = hub.tasks.addProject({ companyId: acme.id, name: 'example-project' });
    const task = hub.tasks.addTask({ projectId: project.id, title: 'Old and done', status: 'done' }, 'dashboard');
    hub.tasks.archive([task.id]);
    const kept = hub.tasks.task(task.id);
    hub.close();
    hub.ctx.store.close();
    const store = new Store(path);
    const again = makeHub({}, store);
    assert.deepEqual(again.tasks.work().companies.map(c => c.name), ['Acme Co']);
    assert.deepEqual(again.tasks.work().projects.map(p => p.name), ['example-project']);
    assert.deepEqual(again.tasks.task(task.id), kept);
    again.close();
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dashboards get the companies, projects and tasks on connecting and whenever they change', async () => {
  const hub = makeHub();
  const page = browser();
  hub.addBrowser(page.link);
  assert.deepEqual(page.got.map(m => m.type), ['state', 'work']);
  const acme = hub.tasks.addCompany({ name: 'Acme Co' });
  hub.tasks.addTask({ companyId: acme.id, title: 'One' }, 't');
  await until(() => page.of('work').length === 2);
  const last = page.of('work').at(-1) as Extract<DashboardMessage, { type: 'work' }>;
  assert.deepEqual([last.work.companies.map(c => c.name), last.work.tasks.map(x => x.title)], [['Acme Co'], ['One']]);
  hub.close();
});

test('companies, projects and tasks over the API, with who did it recorded', async () => {
  const s = await startServer();
  withWorker(s.hub);
  const call = async (method: string, path: string, body?: unknown, client = 'Claude overseer') => {
    const res = await s.api(method, path, body, undefined, { 'x-sm-client': client });
    return [res.status, res.json] as [number, any];
  };
  try {
    assert.equal((await s.api('GET', '/api/work', undefined, false)).status, 401);
    assert.equal((await s.api('POST', '/api/tasks', {}, false)).status, 401);

    const [made, acme] = await call('POST', '/api/companies', { name: 'Acme Co' });
    assert.deepEqual([made, acme.name], [201, 'Acme Co']);
    assert.equal((await call('POST', '/api/companies', { name: 'acme co' }))[0], 409);
    assert.equal((await call('PATCH', `/api/companies/${acme.id}`, { name: 'Acme Co Automation' }))[1].name, 'Acme Co Automation');
    const [, suite] = await call('POST', '/api/projects', { companyId: acme.id, name: 'example-project' });
    assert.equal((await call('PATCH', `/api/projects/${suite.id}`, { description: 'Web app and API' }))[1].description, 'Web app and API');
    const [status, task] = await call('POST', '/api/tasks', { projectId: suite.id, title: 'Role names' });
    assert.deepEqual([status, task.id, task.createdBy, task.companyId], [201, 1, 'Claude overseer', acme.id]);
    assert.equal((await call('POST', '/api/tasks', { companyId: 'nope', title: 'x' }))[0], 404);
    const [, noted] = await call('PATCH', '/api/tasks/1', { status: 'review', note: 'Ready to look at.' });
    assert.deepEqual([noted.status, noted.notes[0].by, noted.notes[0].text], ['review', 'Claude overseer', 'Ready to look at.']);
    assert.equal((await call('PATCH', '/api/tasks/7', { status: 'done' }))[0], 404);

    // Starting a session for a task from the API.
    const [started, session] = await call('POST', '/api/sessions', { deviceId: 'dev-1', provider: 'claude', cwd: API, taskId: 1 }, 'dashboard');
    assert.equal(started, 201);
    const [, work] = await call('GET', '/api/work');
    assert.deepEqual([work.companies.length, work.projects.length, work.tasks[0].sessionIds], [1, 1, [session.id]]);
    assert.equal((await call('POST', '/api/sessions', { deviceId: 'dev-1', provider: 'claude', cwd: '/x', taskId: 5 }))[0], 404);
    // And for several at once, as when a project is run.
    const [, second] = await call('POST', '/api/tasks', { projectId: suite.id, title: 'Role editor' });
    assert.equal((await call('POST', '/api/sessions', { deviceId: 'dev-1', provider: 'claude', cwd: '/x', taskIds: 'all' }))[0], 400);
    assert.equal((await call('POST', '/api/sessions', { deviceId: 'dev-1', provider: 'claude', cwd: '/x', taskIds: [1, 5] }))[0], 404);
    const [, both] = await call('POST', '/api/sessions', { deviceId: 'dev-1', provider: 'claude', cwd: API, taskIds: [1, second.id] }, 'dashboard');
    assert.deepEqual((await call('GET', '/api/work'))[1].tasks.map((x: any) => [x.id, x.status, x.sessionIds]),
      [[1, 'review', [session.id, both.id]], [second.id, 'doing', [both.id]]]);
    // Done tasks go in the archive together; one comes back out by itself.
    assert.equal((await call('POST', '/api/tasks/archive', { taskIds: [1] }))[0], 400, 'it is in review, not done');
    await call('PATCH', '/api/tasks/1', { status: 'done' });
    assert.deepEqual(await call('POST', '/api/tasks/archive', { taskIds: [1] }, 'dashboard'), [200, { archived: 1 }]);
    assert.ok((await call('GET', '/api/work'))[1].tasks[0].archivedAt);
    assert.equal((await call('PATCH', '/api/tasks/1', { archived: false }, 'dashboard'))[1].archivedAt, undefined);
    // Deleting is the owner's alone: an AI app may not.
    const app = (await s.api('POST', '/api/access/tokens', { name: 'Helper app' })).json.token;
    assert.equal((await s.api('DELETE', `/api/tasks/${second.id}`, undefined, app)).status, 403);
    assert.equal((await call('DELETE', `/api/tasks/${second.id}`))[0], 200);

    assert.equal((await call('DELETE', '/api/tasks/1'))[0], 200);
    assert.equal((await call('DELETE', `/api/projects/${suite.id}`))[0], 200);
    assert.equal((await call('DELETE', `/api/companies/${acme.id}`))[0], 200);
    assert.deepEqual((await call('GET', '/api/work'))[1], { companies: [], projects: [], tasks: [], skills: [], overseerSkills: [] });
  } finally { await s.close(); }
});
