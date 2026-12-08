// What a session's tools reach when the owner gives them less than everything: parts of the tools,
// some companies, the session's own computer. Without a limit they reach what they always did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RepoInfo } from '../src/shared/protocol/index.ts';
import { checkToolAccess, isFullAccess } from '../src/shared/protocol/index.ts';
import { sid } from './manager-helpers.ts';
import { device, session, start, worker } from './toolaccess-helpers.ts';

const S1 = sid(1);
const S2 = sid(2);
const S9 = sid(9);

const repo = (name: string): RepoInfo => ({ path: `/home/alex/projects/${name}`, name, remote: `https://example.com/acme/${name}.git`, branch: 'main', changed: 0 });

/** Two computers (workstation with S1 and S2, laptop with S9), two companies, a task in each. */
async function setup() {
  const s = await start();
  const w = worker(s.hub, 'dev-1', { answer: m => (m.type === 'repos' ? { repos: [repo('app')] } : m.type === 'folders' ? { folders: { path: '/home/alex/projects', folders: [] } } : undefined) });
  w.hello(device(), [session(), session({ id: S2, providerSessionId: 'p-2' })]);
  const other = worker(s.hub, 'dev-2', { answer: m => (m.type === 'repos' ? { repos: [repo('site')] } : undefined) });
  other.hello(device({ id: 'dev-2', name: 'laptop' }), [session({ id: S9, deviceId: 'dev-2', providerSessionId: 'p-9' })]);
  const acme = (await s.send('POST', '/api/companies', 'master', { name: 'Acme Co' })).json;
  const globex = (await s.send('POST', '/api/companies', 'master', { name: 'Example Corp' })).json;
  const acmeTask = (await s.send('POST', '/api/tasks', 'master', { companyId: acme.id, title: 'Acme work' })).json;
  const globexTask = (await s.send('POST', '/api/tasks', 'master', { companyId: globex.id, title: 'Other work' })).json;
  /** Gives S1 the tools with this access and returns its token. */
  const tools = async (access?: unknown) => {
    const res = await s.give(S1, access);
    assert.equal(res.status, 200, res.text);
    return s.as(w.tokens()![S1]!);
  };
  return { s, w, other, acme, globex, acmeTask, globexTask, tools };
}

test('access is checked as given: known parts with what they bring, companies that exist', () => {
  assert.deepEqual(checkToolAccess({ areas: ['tasks:write'] }), { areas: ['tasks:read', 'tasks:write'] });
  assert.deepEqual(checkToolAccess({ areas: ['sessions:control', 'sessions:control'], ownComputer: true }), { areas: ['sessions:read', 'sessions:control'], ownComputer: true });
  for (const bad of [null, [], { areas: [] }, { areas: ['everything'] }, { areas: ['tasks:read'], companies: [] }, { areas: ['tasks:read'], companies: ['../x'] }, { areas: ['tasks:read'], ownComputer: 'yes' }]) {
    assert.throws(() => checkToolAccess(bad), JSON.stringify(bad));
  }
  assert.equal(isFullAccess(undefined), true);
  assert.equal(isFullAccess({ areas: ['sessions:read', 'sessions:control', 'tasks:read', 'tasks:write', 'skills:write'] }), true);
  assert.equal(isFullAccess({ areas: ['sessions:read', 'sessions:control', 'tasks:read', 'tasks:write', 'skills:write'], ownComputer: true }), false);
});

test('the page gives access with the tools, changes it in place, and shows it; everything is kept as no limit', async () => {
  const { s, w, acme } = await setup();
  try {
    assert.equal((await s.give(S1, { areas: ['nope'] })).status, 400);
    assert.equal((await s.give(S1, { areas: ['tasks:read'], companies: ['no-such-company'] })).status, 404);
    assert.deepEqual(w.tokens(), {}, 'nothing given for a refused access');

    const given = await s.give(S1, { areas: ['tasks:write'], companies: [acme.id] });
    assert.equal(given.status, 200, given.text);
    assert.equal(given.json.tools, true);
    assert.deepEqual(given.json.toolAccess, { areas: ['tasks:read', 'tasks:write'], companies: [acme.id] });
    const token = w.tokens()![S1]!;
    assert.deepEqual(s.hub.state().sessions.find(x => x.id === S1)!.toolAccess, given.json.toolAccess);
    const listed = (await s.send('GET', '/api/access', 'master')).json.tokens.find((t: { kind: string }) => t.kind === 'session');
    assert.deepEqual(listed.access, given.json.toolAccess);
    assert.deepEqual((await s.send('GET', '/api/me', s.as(token))).json, { kind: 'session', name: 'Claude on workstation', sessionId: S1, access: given.json.toolAccess });

    // Changed in place: the same token, reaching what it reaches now from its next call.
    const changed = await s.give(S1, { areas: ['sessions:read'] });
    assert.deepEqual(changed.json.toolAccess, { areas: ['sessions:read'] });
    assert.equal(w.tokens()![S1], token);
    assert.equal((await s.send('POST', '/api/tasks', s.as(token), { companyId: acme.id, title: 'Now refused' })).status, 403);
    // Everything, as the page sends it: no limit, as before.
    const all = await s.give(S1, { areas: ['sessions:read', 'sessions:control', 'tasks:read', 'tasks:write', 'skills:write'] });
    assert.equal(all.json.toolAccess, undefined);
    assert.equal((await s.send('GET', '/api/access', 'master')).json.tokens.find((t: { kind: string }) => t.kind === 'session').access, undefined);
    assert.deepEqual((await s.send('GET', '/api/me', s.as(token))).json, { kind: 'session', name: 'Claude on workstation', sessionId: S1 });
    assert.equal((await s.send('POST', '/api/tasks', s.as(token), { companyId: acme.id, title: 'Allowed again' })).status, 201);
  } finally { await s.close(); }
});

test('GET /api/me says who each token is', async () => {
  const { s, tools } = await setup();
  try {
    assert.deepEqual((await s.send('GET', '/api/me', 'master')).json, { kind: 'master' });
    assert.equal((await s.send('GET', '/api/me', 'page')).json.kind, 'browser');
    const app = (await s.send('POST', '/api/access/tokens', 'master', { name: 'Helper app' })).json.token;
    assert.deepEqual((await s.send('GET', '/api/me', s.as(app))).json, { kind: 'ai', name: 'Helper app' });
    // Given everything: no access said.
    assert.deepEqual((await s.send('GET', '/api/me', await tools())).json, { kind: 'session', name: 'Claude on workstation', sessionId: S1 });
  } finally { await s.close(); }
});

test('without a limit the tools reach what they always did', async () => {
  const { s, acme, globexTask, tools } = await setup();
  try {
    const t = await tools();
    const state = (await s.send('GET', '/api/state', t)).json;
    assert.deepEqual(state.sessions.map((x: { id: string }) => x.id).sort(), [S1, S2, S9].sort());
    assert.equal(state.devices.length, 2);
    assert.equal((await s.send('GET', '/api/work', t)).json.tasks.length, 2);
    assert.equal((await s.send('POST', '/api/sessions/' + S9 + '/stop', t, {})).status, 200);
    assert.equal((await s.send('PATCH', `/api/tasks/${globexTask.id}`, t, { status: 'doing' })).status, 200);
    assert.equal((await s.send('POST', '/api/companies', t, { name: 'New Co' })).status, 201);
    assert.equal((await s.send('POST', '/api/projects', t, { companyId: acme.id, name: 'Site' })).status, 201);
    // Routes the tools never call stay open to it as before (scope 'any').
    assert.equal((await s.send('GET', `/api/sessions/${S9}/agents`, t)).status !== 403, true);
  } finally { await s.close(); }
});

test('each part reaches its own routes; anything the tools do not call is refused', async () => {
  const { s, acme, acmeTask, tools } = await setup();
  try {
    // Tasks only.
    const t = await tools({ areas: ['tasks:read', 'tasks:write'] });
    const state = (await s.send('GET', '/api/state', t)).json;
    assert.deepEqual(state.sessions.map((x: { id: string }) => x.id), [S1], 'only itself, so tools can name it');
    assert.deepEqual(state.devices, []);
    assert.deepEqual(state.tailnet, []);
    assert.equal(state.groups, undefined);
    const refused = await s.send('GET', '/api/repos', t);
    assert.equal(refused.status, 403);
    assert.match(refused.json.error, /See sessions/);
    assert.equal((await s.send('GET', `/api/devices/dev-1/folders`, t)).status, 403);
    assert.equal((await s.send('GET', `/api/sessions/${S2}/messages`, t)).status, 403);
    assert.equal((await s.send('GET', `/api/sessions/${S1}/messages`, t)).status, 200, 'it may always read itself');
    assert.equal((await s.send('POST', `/api/sessions/${S2}/prompt`, t, { text: 'hi' })).status, 403);
    assert.equal((await s.send('POST', '/api/sessions', t, { deviceId: 'dev-1', provider: 'claude', cwd: '/home/alex/projects/app' })).status, 403);
    assert.equal((await s.send('POST', '/api/skills', t, { name: 'Mine', body: '# x\nDo it.' })).status, 403);
    assert.equal((await s.send('GET', '/api/skills', t)).status, 200);
    assert.equal((await s.send('POST', '/api/tasks', t, { companyId: acme.id, title: 'More' })).status, 201);
    assert.equal((await s.send('POST', `/api/tasks/${acmeTask.id}/notes`, t, { text: 'Progress' })).status, 201);
    // Continuing a task needs Run sessions too.
    assert.equal((await s.send('POST', `/api/tasks/${acmeTask.id}/continue`, t, { sessionId: S2, prompt: 'more' })).status, 403);
    // Not a tool's route: refused though its scope is 'any'.
    const other = await s.send('PATCH', `/api/sessions/${S2}`, t, { pinned: true });
    assert.equal(other.status, 403);
    assert.match(other.json.error, /do not reach that/);
    assert.equal((await s.send('GET', '/api/task-instructions', t)).status, 403);

    // Look only: reads, no writes.
    const look = await tools({ areas: ['sessions:read', 'tasks:read'] });
    assert.equal((await s.send('GET', '/api/state', look)).json.sessions.length, 3);
    assert.equal((await s.send('GET', '/api/work', look)).json.tasks.length, 3);
    assert.equal((await s.send('GET', `/api/sessions/${S9}/screen`, look)).status, 200);
    assert.equal((await s.send('POST', `/api/sessions/${S9}/stop`, look, {})).status, 403);
    assert.equal((await s.send('POST', '/api/tasks', look, { companyId: acme.id, title: 'No' })).status, 403);

    // Sessions only: no tasks in the work it reads, skills kept.
    const runs = await tools({ areas: ['sessions:control'] });
    const work = (await s.send('GET', '/api/work', runs)).json;
    assert.deepEqual([work.companies, work.projects, work.tasks], [[], [], []]);
    assert.ok(Array.isArray(work.skills));
    assert.equal((await s.send('POST', `/api/sessions/${S9}/stop`, runs, {})).status, 200);
    // Starting for a task changes the task: Change tasks too.
    assert.equal((await s.send('POST', '/api/sessions', runs, { deviceId: 'dev-1', provider: 'claude', cwd: '/home/alex/projects/app', taskId: acmeTask.id })).status, 403);

    // Write skills.
    const skills = await tools({ areas: ['skills:write'] });
    assert.equal((await s.send('POST', '/api/skills', skills, { name: 'Mine', body: '# x\nDo it.' })).status, 201);
  } finally { await s.close(); }
});

test('limited to some companies: only their companies, projects and tasks, read or written', async () => {
  const { s, acme, globex, acmeTask, globexTask, tools } = await setup();
  try {
    const t = await tools({ areas: ['tasks:write', 'sessions:control'], companies: [acme.id] });
    const work = (await s.send('GET', '/api/work', t)).json;
    assert.deepEqual(work.companies.map((c: { name: string }) => c.name), ['Acme Co']);
    assert.deepEqual(work.tasks.map((x: { id: number }) => x.id), [acmeTask.id]);

    assert.equal((await s.send('POST', '/api/tasks', t, { companyId: acme.id, title: 'Fine' })).status, 201);
    assert.equal((await s.send('POST', '/api/tasks', t, { companyId: globex.id, title: 'No' })).status, 403);
    assert.equal((await s.send('PATCH', `/api/tasks/${globexTask.id}`, t, { status: 'doing' })).status, 403);
    assert.equal((await s.send('PATCH', `/api/tasks/${acmeTask.id}`, t, { companyId: globex.id })).status, 403, 'nor moved out to another');
    assert.equal((await s.send('PATCH', `/api/tasks/${acmeTask.id}`, t, { status: 'doing' })).status, 200);
    assert.equal((await s.send('POST', `/api/tasks/${globexTask.id}/notes`, t, { text: 'x' })).status, 403);
    assert.equal((await s.send('POST', `/api/tasks/${globexTask.id}/continue`, t, { sessionId: S2, prompt: 'x' })).status, 403);
    const company = await s.send('POST', '/api/companies', t, { name: 'Another Co' });
    assert.equal(company.status, 403);
    assert.match(company.json.error, /only some companies/);
    assert.equal((await s.send('POST', '/api/projects', t, { companyId: globex.id, name: 'No' })).status, 403);
    const project = await s.send('POST', '/api/projects', t, { companyId: acme.id, name: 'Site' });
    assert.equal(project.status, 201);
    assert.equal((await s.send('POST', `/api/companies/${globex.id}/repos`, t, { add: [] })).status, 403);
    assert.equal((await s.send('POST', `/api/companies/${acme.id}/repos`, t, { add: [] })).status, 200);
    assert.equal((await s.send('POST', '/api/sessions', t, { deviceId: 'dev-1', provider: 'claude', cwd: '/home/alex/projects/app', taskId: globexTask.id })).status, 403);
    assert.equal((await s.send('POST', '/api/sessions', t, { deviceId: 'dev-1', provider: 'claude', cwd: '/home/alex/projects/app', taskId: acmeTask.id })).status, 201);
  } finally { await s.close(); }
});

test('limited to its own computer: sessions, folders and repositories there only', async () => {
  const { s, acme, tools } = await setup();
  try {
    const board = (await s.send('GET', '/api/repos', 'master')).json;
    const key = board.companies.flatMap((c: any) => c.repos).find((r: any) => r.name === 'app').key;
    assert.equal((await s.send('POST', `/api/companies/${acme.id}/repos`, 'master', { add: [key] })).status, 200);

    const t = await tools({ areas: ['sessions:control', 'tasks:read'], ownComputer: true });
    const state = (await s.send('GET', '/api/state', t)).json;
    assert.deepEqual(state.sessions.map((x: { id: string }) => x.id).sort(), [S1, S2].sort());
    assert.deepEqual(state.devices.map((d: { id: string }) => d.id), ['dev-1']);
    const repos = (await s.send('GET', '/api/repos', t)).json;
    assert.deepEqual(repos.companies.flatMap((c: any) => c.repos.flatMap((r: any) => r.copies.map((x: any) => x.deviceId))), ['dev-1']);
    assert.deepEqual(repos.companies.filter((c: any) => c.repos.length).map((c: any) => c.name), ['Acme Co']);
    assert.deepEqual(repos.devices.map((d: any) => d.deviceId), ['dev-1']);
    assert.equal((await s.send('GET', '/api/devices/dev-2/folders', t)).status, 403);
    assert.notEqual((await s.send('GET', '/api/devices/dev-1/folders', t)).status, 403, 'asked of its device');
    assert.equal((await s.send('GET', `/api/sessions/${S9}/messages`, t)).status, 403);
    assert.equal((await s.send('GET', `/api/sessions/${S2}/messages`, t)).status, 200);
    const there = await s.send('POST', `/api/sessions/${S9}/stop`, t, {});
    assert.equal(there.status, 403);
    assert.match(there.json.error, /own computer \(workstation\)/);
    assert.equal((await s.send('POST', `/api/sessions/${S2}/stop`, t, {})).status, 200);
    assert.equal((await s.send('POST', '/api/sessions', t, { deviceId: 'dev-2', provider: 'claude', cwd: '/home/alex/projects/app' })).status, 403);
    assert.equal((await s.send('POST', '/api/sessions', t, { deviceId: 'dev-1', provider: 'claude', cwd: '/home/alex/projects/app' })).status, 201);
    assert.equal((await s.send('POST', `/api/sessions/${S2}/move`, t, { deviceId: 'dev-2' })).status, 403);

    // Without tasks:read, repositories are not shown by company.
    const bare = await tools({ areas: ['sessions:read'], ownComputer: true });
    assert.deepEqual((await s.send('GET', '/api/repos', bare)).json.companies.map((c: any) => [c.id, c.name]), [[undefined, 'Other']]);
  } finally { await s.close(); }
});
