// Roles: the owner's standing instructions for how a session works, with the skills and the session
// tools that work needs, given to a session as it starts or later on its page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/manager/store/migrations.ts';
import { Store } from '../src/manager/store/index.ts';
import { OWNER } from '../src/manager/hub/index.ts';
import { sid, until } from './manager-helpers.ts';
import { device, session, start, worker } from './toolaccess-helpers.ts';

const S1 = sid(1);
const LEAD = 'Plan the work, split it into tasks, and review what comes back.';

async function setup() {
  const s = await start();
  const w = worker(s.hub);
  w.hello(device(), [session(), session({ id: sid(2), provider: 'tmux', providerSessionId: 'work', cwd: '' })]);
  const acme = (await s.send('POST', '/api/companies', 'master', { name: 'Acme Co' })).json;
  const skill = (await s.send('POST', '/api/skills', 'master', { name: 'Reviewing', body: 'Read every change twice.' })).json;
  const role = (body: Record<string, unknown>) => s.send('POST', '/api/roles', 'page', { name: 'Project lead', instructions: LEAD, ...body });
  return { s, w, acme, skill, role };
}

test('roles are the owner\'s: made, listed, changed and deleted, each checked', async () => {
  const { s, acme, skill, role } = await setup();
  try {
    const made = await role({ description: 'Runs a project', skills: [skill.id], tools: { areas: ['tasks:write'], companies: [acme.id] } });
    assert.equal(made.status, 201, made.text);
    assert.deepEqual(made.json.tools, { areas: ['tasks:read', 'tasks:write'], companies: [acme.id] });
    assert.deepEqual(made.json.skills, [skill.id]);
    assert.equal((await role({ name: 'project LEAD' })).status, 409, 'names are unique, whatever the case');
    assert.equal((await role({ name: 'Other', skills: ['no-such-skill'] })).status, 404);
    assert.equal((await role({ name: 'Other', tools: { areas: ['everything'] } })).status, 400);
    assert.equal((await role({ name: 'Other', tools: { areas: ['tasks:read'], companies: ['no-such'] } })).status, 404);
    assert.equal((await role({ name: '' })).status, 400);
    assert.equal((await role({ name: 'x'.repeat(61) })).status, 400);
    assert.equal((await role({ name: 'Long', instructions: 'x'.repeat(33 * 1024) })).status, 400);

    // Every part everywhere is kept as such; null gives no tools.
    const writer = await role({ name: 'Docs writer', tools: { areas: ['sessions:read', 'sessions:control', 'tasks:read', 'tasks:write', 'skills:write'] } });
    assert.equal(writer.json.tools.areas.length, 5);
    const none = await s.send('PATCH', `/api/roles/${writer.json.id}`, 'page', { tools: null, description: 'Writes the docs' });
    assert.equal(none.status, 200, none.text);
    assert.equal(none.json.tools, undefined);
    assert.equal(none.json.name, 'Docs writer');
    assert.equal(none.json.instructions, LEAD);
    assert.deepEqual((await s.send('GET', '/api/roles', 'page')).json.map((r: { name: string }) => r.name), ['Docs writer', 'Project lead']);

    // Not an AI app's or a session's.
    const app = (await s.send('POST', '/api/access/tokens', 'master', { name: 'Helper app' })).json.token;
    for (const [method, path] of [['GET', '/api/roles'], ['POST', '/api/roles'], ['PATCH', `/api/roles/${writer.json.id}`], ['DELETE', `/api/roles/${writer.json.id}`]]) {
      assert.equal((await s.send(method!, path!, s.as(app), method === 'GET' || method === 'DELETE' ? undefined : { name: 'Mine' })).status, 403, `${method} ${path}`);
    }
    // The dashboard token reads them, but a role can give the tools: written only from the page.
    assert.equal((await s.send('GET', '/api/roles', 'master')).status, 200);
    assert.equal((await s.send('POST', '/api/roles', 'master', { name: 'By token' })).status, 403);
    assert.equal((await s.send('PATCH', `/api/roles/${writer.json.id}`, 'master', { name: 'By token' })).status, 403);
    assert.equal((await s.send('DELETE', `/api/roles/${writer.json.id}`, 'master')).status, 403);
    assert.equal((await s.send('DELETE', `/api/roles/${writer.json.id}`, 'page')).status, 200);
    assert.equal((await s.send('DELETE', `/api/roles/${writer.json.id}`, 'page')).status, 404);

    // Drafting instructions with AI: the owner's, and only where the manager has an AI.
    assert.equal((await s.send('POST', '/api/roles/draft', s.as(app), { name: 'Lead' })).status, 403);
    assert.equal((await s.send('POST', '/api/roles/draft', 'page', {})).status, 400);
    assert.equal((await s.send('POST', '/api/roles/draft', 'page', { name: 'Lead', description: 'Runs a project' })).status, 503);
  } finally { await s.close(); }
});

test('giving a role sends its instructions, gives its skills and its tools with its access; forgetting it keeps the tools', async () => {
  const { s, w, acme, skill, role } = await setup();
  try {
    const lead = (await role({ skills: [skill.id], tools: { areas: ['tasks:write'], companies: [acme.id] } })).json;
    // Only from the page, signed in: it gives tools.
    assert.equal((await s.send('PUT', `/api/sessions/${S1}/role`, 'master', { roleId: lead.id })).status, 403);
    assert.equal((await s.send('PUT', `/api/sessions/${sid(2)}/role`, 'page', { roleId: lead.id })).status, 409, 'not a terminal');
    assert.equal((await s.send('PUT', `/api/sessions/${S1}/role`, 'page', { roleId: 'no-such' })).status, 404);

    const given = await s.send('PUT', `/api/sessions/${S1}/role`, 'page', { roleId: lead.id });
    assert.equal(given.status, 200, given.text);
    assert.equal(given.json.role, lead.id);
    assert.equal(given.json.tools, true);
    assert.deepEqual(given.json.toolAccess, lead.tools);
    assert.deepEqual(given.json.skills, [skill.id]);
    const prompts = w.of('prompt').map(m => m.text);
    assert.equal(prompts[0], `Your role from now on: Project lead\n\n${LEAD}`);
    assert.match(prompts[1]!, /Reviewing/);
    const token = w.tokens()![S1]!;
    assert.deepEqual((await s.send('GET', '/api/me', s.as(token))).json.access, lead.tools);
    assert.equal(s.hub.state().sessions.find(x => x.id === S1)!.role, lead.id);

    // Forgotten: the role goes, the tools stay until taken back.
    const forgot = await s.send('PUT', `/api/sessions/${S1}/role`, 'page', { roleId: null });
    assert.equal(forgot.status, 200);
    assert.equal(forgot.json.role, undefined);
    assert.equal(forgot.json.tools, true);

    // A role without tools leaves the session's as they are.
    const reviewer = (await role({ name: 'Reviewer', instructions: 'Review only.' })).json;
    await s.send('PUT', `/api/sessions/${S1}/role`, 'page', { roleId: reviewer.id });
    assert.deepEqual(s.hub.state().sessions.find(x => x.id === S1)!.toolAccess, lead.tools);
    assert.equal(w.tokens()![S1], token);
    // Deleted: off the session too.
    await s.send('DELETE', `/api/roles/${reviewer.id}`, 'page');
    assert.equal(s.hub.state().sessions.find(x => x.id === S1)!.role, undefined);
  } finally { await s.close(); }
});

test('a role given with a restart starts the session again first, then tells it', async () => {
  const { s, w, role } = await setup();
  try {
    const lead = (await role({ tools: { areas: ['sessions:read'] } })).json;
    assert.equal((await s.send('PUT', `/api/sessions/${S1}/role`, 'page', { roleId: lead.id, restart: true })).status, 200);
    // Held until its screen is seen again (the periodic look sends it).
    await until(() => { s.hub.tick(); return w.of('prompt').length > 0; });
    const types = w.received.map(m => m.type);
    assert.ok(types.lastIndexOf('sessionTools') < types.indexOf('stop') && types.indexOf('stop') < types.indexOf('resume') && types.indexOf('resume') < types.indexOf('prompt'), types.join(', '));
  } finally { await s.close(); }
});

test('a session started in a role has its instructions first, its skills, and its tools from its first run', async () => {
  const { s, w, acme, skill, role } = await setup();
  try {
    const lead = (await role({ skills: [skill.id], tools: { areas: ['tasks:write'], companies: [acme.id] } })).json;
    const plain = (await role({ name: 'Reviewer', instructions: 'Review only.', skills: [skill.id] })).json;
    const body = (roleId: string) => ({ deviceId: 'dev-1', provider: 'claude', cwd: '/home/alex/projects/app', prompt: 'Start on the docs', roleId });

    // A role that gives tools only from the page; an AI app or session never passes a role.
    assert.equal((await s.send('POST', '/api/sessions', 'master', body(lead.id))).status, 403);
    const app = (await s.send('POST', '/api/access/tokens', 'master', { name: 'Helper app' })).json.token;
    assert.equal((await s.send('POST', '/api/sessions', s.as(app), body(plain.id))).status, 403);
    assert.equal(w.of('start').length, 0);

    const started = await s.send('POST', '/api/sessions', 'page', body(lead.id));
    assert.equal(started.status, 201, started.text);
    const id = started.json.id;
    const message = w.of('start')[0]!;
    assert.equal(message.id, id, 'the manager chose its id');
    assert.ok(message.tools, 'its token went with the start, before its CLI ran');
    assert.equal(w.tokens()![id], message.tools);
    assert.ok(message.prompt!.startsWith(`Your role from now on: Project lead\n\n${LEAD}`), message.prompt);
    assert.match(message.prompt!, /Reviewing[\s\S]*Start on the docs|Start on the docs[\s\S]*Reviewing/);
    const view = s.hub.state().sessions.find(x => x.id === id)!;
    assert.equal(view.role, lead.id);
    assert.deepEqual(view.skills, [skill.id]);
    assert.deepEqual(view.toolAccess, lead.tools);
    assert.deepEqual((await s.send('GET', '/api/me', s.as(message.tools!))).json.sessionId, id);

    // A role without tools: the owner's dashboard token may start one; no token goes with it.
    const second = await s.send('POST', '/api/sessions', 'master', body(plain.id));
    assert.equal(second.status, 201, second.text);
    assert.equal(w.of('start')[1]!.tools, undefined);
    assert.equal(s.hub.state().sessions.find(x => x.id === second.json.id)!.role, plain.id);
    // A CLI that cannot take the tools is refused before anything starts.
    assert.equal((await s.send('POST', '/api/sessions', 'page', { ...body(lead.id), provider: 'grok' })).status, 409);
    assert.equal(w.of('start').length, 2);
  } finally { await s.close(); }
});

test('a worker too old to take the id: its session gets the tools from its next start, and no token is left over', async () => {
  const s = await start();
  try {
    const w = worker(s.hub, 'dev-1', { takesIds: false });
    w.hello(device(), [session()]);
    const lead = (await s.send('POST', '/api/roles', 'page', { name: 'Lead', instructions: LEAD, tools: { areas: ['sessions:read'] } })).json;
    const started = await s.send('POST', '/api/sessions', 'page', { deviceId: 'dev-1', provider: 'claude', cwd: '/home/alex/projects/app', roleId: lead.id });
    assert.equal(started.status, 201, started.text);
    assert.notEqual(started.json.id, w.of('start')[0]!.id);
    assert.deepEqual(Object.keys(w.tokens()!), [started.json.id]);
    assert.equal(s.hub.tokens.list().filter(t => t.kind === 'session').length, 1);
  } finally { await s.close(); }
});

test('deleting a skill or company a role uses never leaves it broken, nor reaching more', async () => {
  const { s, acme, skill, role } = await setup();
  try {
    const other = (await s.send('POST', '/api/companies', 'master', { name: 'Example Corp' })).json;
    const both = (await role({ name: 'Both', skills: [skill.id], tools: { areas: ['tasks:read'], companies: [acme.id, other.id] } })).json;
    const one = (await role({ name: 'One', tools: { areas: ['tasks:read'], companies: [acme.id] } })).json;
    assert.equal((await s.send('DELETE', `/api/skills/${skill.id}`, 'master')).status, 200);
    assert.equal((await s.send('DELETE', `/api/companies/${acme.id}`, 'master')).status, 200);
    const roles = (await s.send('GET', '/api/roles', 'master')).json as { id: string; skills: string[]; tools?: { companies?: string[] } }[];
    const after = (id: string) => roles.find(r => r.id === id)!;
    assert.deepEqual(after(both.id).skills, []);
    assert.deepEqual(after(both.id).tools!.companies, [other.id]);
    assert.equal(after(one.id).tools, undefined, 'no company left: no tools rather than every company');
  } finally { await s.close(); }
});

test('a session moved on keeps its role: its instructions lead the hand-over, and tools are not carried', async () => {
  const { s, w, role } = await setup();
  try {
    const lead = (await role({ tools: { areas: ['sessions:read'] } })).json;
    await s.send('PUT', `/api/sessions/${S1}/role`, 'page', { roleId: lead.id });
    const { session: moved } = await s.hub.move.move(S1, { deviceId: 'dev-1', note: 'Carry on with the plan.' }, OWNER);
    const start = w.of('start').at(-1)!;
    assert.ok(start.prompt!.startsWith('Your role from now on: Project lead'), start.prompt);
    assert.equal(start.tools, undefined);
    const view = s.hub.state().sessions.find(x => x.id === moved.id)!;
    assert.equal(view.role, lead.id);
    assert.equal(view.tools, undefined);
  } finally { await s.close(); }
});

test('migration 4 adds access and roles to a database that has tokens already, which keep reaching everything', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-migrate-'));
  const path = join(dir, 'manager.db');
  try {
    const old = new DatabaseSync(path);
    for (const sql of MIGRATIONS.slice(0, 3)) old.exec(sql);
    old.exec('PRAGMA user_version = 3');
    old.prepare('INSERT INTO access_tokens (id, kind, name, created_at, session_id, device_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run('t-1', 'session', 'Claude on workstation', '2026-12-01T10:00:00Z', S1, 'dev-1');
    old.close();

    const store = new Store(path);
    assert.equal(store.db.number('PRAGMA user_version'), MIGRATIONS.length);
    const [token] = store.tokens.list();
    assert.equal(token!.access, undefined, 'NULL: everything, as before');
    store.tokens.setAccess('t-1', { areas: ['tasks:read'] });
    assert.deepEqual(store.tokens.list()[0]!.access, { areas: ['tasks:read'] });
    store.roles.save({ id: 'r-1', name: 'Lead', description: '', instructions: LEAD, skills: [], createdAt: 'x', updatedAt: 'x' });
    store.roles.setSessionRole(S1, 'r-1');
    assert.equal(store.roles.sessionRoles().get(S1), 'r-1');
    store.sessions.deleteSession(S1);
    assert.equal(store.roles.sessionRoles().size, 0, 'a removed session\'s role goes with it');
    store.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
