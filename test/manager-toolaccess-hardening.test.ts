// A session's tools given less than everything never reach further through another session (the
// overseer, or one whose tools reach more), a move, a role half given or a session of a company
// they were not given; what they are refused is written down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { within } from '../src/manager/http/toolaccess.ts';
import { HubError } from '../src/manager/hub/index.ts';
import { Store } from '../src/manager/store/index.ts';
import { makeHub, sid } from './manager-helpers.ts';
import { device, session, start, worker } from './toolaccess-helpers.ts';

const S1 = sid(1);
const S2 = sid(2);
const S3 = sid(3);
const OVERSEER = '/home/alex/projects/overseer';

async function setup() {
  const s = await start();
  const w = worker(s.hub, 'dev-1', { answer: m => (m.type === 'repos' ? { repos: [] } : undefined) });
  w.hello(device(), [session(), session({ id: S2, providerSessionId: 'p-2' }), session({ id: S3, providerSessionId: 'p-3', cwd: OVERSEER })]);
  s.hub.useOverseer({ deviceId: 'dev-1', folder: OVERSEER });
  const acme = (await s.send('POST', '/api/companies', 'master', { name: 'Acme Co' })).json;
  const globex = (await s.send('POST', '/api/companies', 'master', { name: 'Example Corp' })).json;
  const acmeTask = (await s.send('POST', '/api/tasks', 'master', { companyId: acme.id, title: 'Acme work' })).json;
  const globexTask = (await s.send('POST', '/api/tasks', 'master', { companyId: globex.id, title: 'Other work' })).json;
  const tools = async (id: string, access?: unknown) => {
    const res = await s.give(id, access);
    assert.equal(res.status, 200, res.text);
    return s.as(w.tokens()![id]!);
  };
  return { s, w, acme, globex, acmeTask, globexTask, tools };
}

test('access within another: parts, companies and computer all inside it', () => {
  const lead = { areas: ['sessions:read', 'sessions:control', 'tasks:read', 'tasks:write'] as const };
  assert.equal(within({ areas: ['tasks:read'] }, { areas: [...lead.areas] }), true);
  assert.equal(within(undefined, { areas: [...lead.areas] }), false, 'everything is not within less');
  assert.equal(within({ areas: ['tasks:read'] }, { areas: ['tasks:read'], companies: ['a'] }), false, 'every company is not within some');
  assert.equal(within({ areas: ['tasks:read'], companies: ['a'] }, { areas: ['tasks:read'], companies: ['a', 'b'] }), true);
  assert.equal(within({ areas: ['tasks:read'], companies: ['a', 'c'] }, { areas: ['tasks:read'], companies: ['a', 'b'] }), false);
  assert.equal(within({ areas: ['tasks:read'] }, { areas: ['tasks:read'], ownComputer: true }), false);
  assert.equal(within({ areas: ['tasks:read'], ownComputer: true }, { areas: ['tasks:read'], ownComputer: true }), true);
});

test('limited tools cannot drive the overseer or a session whose tools reach further, nor start one in the overseer\'s folder', async () => {
  const { s, w, acmeTask, tools } = await setup();
  try {
    const wide = await tools(S2, { areas: ['sessions:read', 'sessions:control', 'tasks:read', 'tasks:write', 'skills:write'], ownComputer: true });
    assert.ok(wide);
    const t = await tools(S1, { areas: ['sessions:control', 'tasks:write'] });
    s.hub.ctx.store.work.linkSession(acmeTask.id, S2);
    s.hub.ctx.store.work.linkSession(acmeTask.id, S3);
    for (const target of [S2, S3]) {
      for (const [path, body] of [['prompt', { text: 'Do more' }], ['skills', { add: [] }], ['restart', {}], ['resume', {}], ['move', { deviceId: 'dev-1' }]] as const) {
        const res = await s.send('POST', `/api/sessions/${target}/${path}`, t, body);
        assert.equal(res.status, 403, `${path} ${target}`);
        assert.match(res.json.error, /can do more than/);
      }
      assert.equal((await s.send('POST', `/api/tasks/${acmeTask.id}/continue`, t, { sessionId: target, prompt: 'more' })).status, 403);
    }
    assert.equal(w.of('prompt').length, 0);
    // Stopping it gives nothing away.
    assert.equal((await s.send('POST', `/api/sessions/${S2}/stop`, t, {})).status, 200);
    // Narrower tools, or none: it may.
    await tools(S2, { areas: ['tasks:read'] });
    assert.equal((await s.send('POST', `/api/sessions/${S2}/prompt`, t, { text: 'Do more' })).status, 200);
    // Not a new session in the overseer's folder, as itself or moved there.
    const there = await s.send('POST', '/api/sessions', t, { deviceId: 'dev-1', provider: 'claude', cwd: OVERSEER });
    assert.equal(there.status, 403);
    assert.match(there.json.error, /overseer/);
    assert.equal((await s.send('POST', `/api/sessions/${S2}/move`, t, { deviceId: 'dev-1', cwd: OVERSEER, note: 'Go on' })).status, 403);
    assert.equal(w.of('start').length, 0);
    // The owner still can.
    assert.equal((await s.send('POST', '/api/sessions', 'master', { deviceId: 'dev-1', provider: 'claude', cwd: OVERSEER })).status, 201);
  } finally { await s.close(); }
});

test('a move takes its tasks along: only tasks it may change', async () => {
  const { s, globexTask, acmeTask, tools } = await setup();
  try {
    s.hub.ctx.store.work.linkSession(globexTask.id, S2);
    const limited = await tools(S1, { areas: ['sessions:control', 'tasks:write'], companies: [s.hub.ctx.store.work.task(acmeTask.id)!.companyId] });
    s.hub.ctx.store.work.linkSession(acmeTask.id, S2);
    assert.equal((await s.send('POST', `/api/sessions/${S2}/move`, limited, { deviceId: 'dev-1', note: 'Go on' })).status, 403);
    const runs = await tools(S1, { areas: ['sessions:control'] });
    const res = await s.send('POST', `/api/sessions/${S2}/move`, runs, { deviceId: 'dev-1', note: 'Go on' });
    assert.equal(res.status, 403);
    assert.match(res.json.error, /Change tasks/);
    // On no task, it moves.
    s.hub.ctx.store.work.unlinkSession(globexTask.id, S2);
    s.hub.ctx.store.work.unlinkSession(acmeTask.id, S2);
    assert.equal((await s.send('POST', `/api/sessions/${S2}/move`, runs, { deviceId: 'dev-1', note: 'Go on' })).status, 201);
  } finally { await s.close(); }
});

test('given again without access said, a session keeps what its tools reach; null or everything widens it', async () => {
  const { s, w, tools } = await setup();
  try {
    assert.equal((await s.send('PUT', `/api/sessions/${S2}/tools`, 'page', { on: true })).json.toolAccess, undefined, 'a first give without access: everything');
    await tools(S1, { areas: ['tasks:read'] });
    const kept = await s.send('PUT', `/api/sessions/${S1}/tools`, 'page', { on: true });
    assert.deepEqual(kept.json.toolAccess, { areas: ['tasks:read'] });
    const widened = await s.send('PUT', `/api/sessions/${S1}/tools`, 'page', { on: true, access: null });
    assert.equal(widened.json.toolAccess, undefined);
    assert.ok(w.tokens()![S1]);
  } finally { await s.close(); }
});

test('a role is never half given: checked first, and put back when giving it fails', async () => {
  const { s, w, tools } = await setup();
  try {
    const skill = (await s.send('POST', '/api/skills', 'master', { name: 'Reviewing', body: 'Read every change twice.' })).json;
    const role = (await s.send('POST', '/api/roles', 'page', { name: 'Lead', instructions: 'Plan the work.', skills: [skill.id], tools: { areas: ['tasks:read'] } })).json;
    const other = (await s.send('POST', '/api/roles', 'page', { name: 'Reviewer', instructions: 'Review.' })).json;
    // A CLI that cannot take the tools: nothing is said or noted.
    w.hello(device(), [session(), session({ id: S2, providerSessionId: 'p-2', provider: 'grok' })]);
    assert.equal((await s.send('PUT', `/api/sessions/${S2}/role`, 'page', { roleId: role.id })).status, 409);
    assert.equal(w.of('prompt').length, 0);
    assert.equal(s.hub.state().sessions.find(x => x.id === S2)!.role, undefined);

    // Failing after its tools changed: tools, access and role as they were.
    await tools(S1, { areas: ['sessions:read'] });
    await s.send('PUT', `/api/sessions/${S1}/role`, 'page', { roleId: other.id });
    const token = w.tokens()![S1];
    s.hub.skills.give = async () => { throw new HubError('The device did not take it', 502); };
    assert.equal((await s.send('PUT', `/api/sessions/${S1}/role`, 'page', { roleId: role.id })).status, 502);
    const view = s.hub.state().sessions.find(x => x.id === S1)!;
    assert.deepEqual(view.toolAccess, { areas: ['sessions:read'] });
    assert.equal(view.role, other.id);
    assert.equal(w.tokens()![S1], token);
    // One without tools before: none after.
    await s.send('PUT', `/api/sessions/${S1}/tools`, 'page', { on: false });
    assert.equal((await s.send('PUT', `/api/sessions/${S1}/role`, 'page', { roleId: role.id })).status, 502);
    assert.equal(s.hub.state().sessions.find(x => x.id === S1)!.tools, undefined);
    assert.equal(s.hub.tokens.ofSession(S1), undefined);
  } finally { await s.close(); }
});

test('limited to some companies: a session working only for others is not seen or read; one on no task is', async () => {
  const { s, acme, globexTask, acmeTask, tools } = await setup();
  try {
    s.hub.ctx.store.work.linkSession(globexTask.id, S2);
    s.hub.ctx.store.work.linkSession(globexTask.id, S1);
    const t = await tools(S1, { areas: ['sessions:read', 'tasks:read'], companies: [acme.id] });
    const seen = (await s.send('GET', '/api/state', t)).json.sessions.map((x: { id: string }) => x.id).sort();
    assert.deepEqual(seen, [S1, S3].sort(), 'itself always; the one on no task');
    for (const part of ['messages', 'chat', 'summary', 'screen']) assert.equal((await s.send('GET', `/api/sessions/${S2}/${part}`, t)).status, 403, part);
    assert.equal((await s.send('GET', `/api/sessions/${S3}/screen`, t)).status, 200);
    // On a task of its company too: seen.
    s.hub.ctx.store.work.linkSession(acmeTask.id, S2);
    assert.equal((await s.send('GET', `/api/sessions/${S2}/screen`, t)).status, 200);
  } finally { await s.close(); }
});

test('what limited tools are refused is written down, at most twenty a minute for each', async () => {
  const { s, tools } = await setup();
  try {
    const t = await tools(S1, { areas: ['tasks:read'] });
    for (let i = 0; i < 25; i++) assert.equal((await s.send('GET', '/api/repos', t)).status, 403);
    const refused = s.hub.ctx.store.audit.list(100).filter(a => a.method === 'GET refused');
    assert.equal(refused.length, 20);
    assert.deepEqual([refused[0]!.actor, refused[0]!.path], ['Claude on workstation', '/api/repos']);
  } finally { await s.close(); }
});

test('limited tools cannot make every device list its repositories again', async () => {
  const { s, w, tools } = await setup();
  try {
    const t = await tools(S1, { areas: ['sessions:read'] });
    assert.equal((await s.send('GET', '/api/repos?fresh=1', t)).status, 200);
    assert.notEqual(w.of('repos').at(-1)!.fresh, true);
    await s.send('GET', '/api/repos?fresh=1', 'master');
    assert.equal(w.of('repos').at(-1)!.fresh, true);
  } finally { await s.close(); }
});

test('at start the manager takes back session tokens whose session is gone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-tokens-'));
  try {
    const store = new Store(join(dir, 'manager.db'));
    const hub = makeHub({}, store);
    hub.tokens.forSession(S1, 'dev-1', 'Claude on workstation');
    const app = hub.tokens.issue('ai', 'Helper app');
    hub.close();
    const again = makeHub({}, store);
    assert.equal(again.tokens.ofSession(S1), undefined);
    assert.ok(again.tokens.get(app.info.id), 'other tokens stay');
    again.close();
    store.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
