// The session tools in a session, the manager's side: none has them unless the owner gives them to
// it on its page. Then it has a token of its own, which the manager sends its worker. Taking them
// back (on its page, under Access, or by removing the session) stops that token at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DeviceInfo, ManagerMessage, SessionInfo } from '../src/shared/protocol/index.ts';
import type { Hub } from '../src/manager/hub/index.ts';
import { Store } from '../src/manager/store/index.ts';
import { device as baseDevice, makeHub, session as baseSession, sid, worker as fakeWorker } from './manager-helpers.ts';
import { DASHBOARD_TOKEN, signIn, startServer } from './manager-server-helpers.ts';

const device = (over: Partial<DeviceInfo> = {}): DeviceInfo => baseDevice({
  clis: [{ provider: 'claude', path: '/usr/bin/claude' }, { provider: 'grok', path: '/usr/bin/grok' }, { provider: 'tmux', path: '/usr/bin/tmux' }],
  sessionTools: true, ...over,
});
const S1 = sid(1);
const S5 = sid(5);
const S9 = sid(9);
const session = (over: Partial<SessionInfo> = {}) => baseSession({ createdAt: '2026-12-04T10:00:00Z', ...over });

/** A fake worker that starts sessions with new ids; `tokens()` is what it was last told. */
function worker(hub: Hub, deviceId = 'dev-1') {
  let next = 100;
  const w = fakeWorker(hub, (m: ManagerMessage) => m.type === 'start'
    ? session({ id: sid(next++), deviceId, startedBy: m.startedBy, cwd: m.cwd, providerSessionId: undefined }) : undefined);
  return { ...w, tokens: () => w.of('sessionTools').map(m => m.tokens).at(-1) };
}

async function start() {
  const s = await startServer({ restartPauseMs: 0 });
  const cookie = await signIn(s.base);
  const page = { cookie, origin: s.base };
  const as = (token: string) => ({ token });
  const send = (method: string, path: string, who: { token: string } | 'page' | 'master', body?: unknown, headers: Record<string, string> = {}) =>
    who === 'page' ? s.api(method, path, body, false, { ...page, ...headers })
      : s.api(method, path, body, who === 'master' ? DASHBOARD_TOKEN : who.token, headers);
  const give = (id: string, on: unknown = true, restart = false) => send('PUT', `/api/sessions/${id}/tools`, 'page', { on, restart });
  const sessionTokens = async () => (await send('GET', '/api/access', 'master')).json.tokens.filter((t: { kind: string }) => t.kind === 'session');
  return { ...s, page, as, send, give, sessionTokens };
}

test('no session has the session tools until the owner gives them to it, on its page', async () => {
  const s = await start();
  try {
    const w = worker(s.hub);
    w.hello(device(), [session(), session({ id: S5, providerSessionId: 'p-5' })]);
    assert.deepEqual(w.tokens(), {}, 'told: none');
    assert.ok(s.hub.state().sessions.every(x => !x.tools));
    assert.deepEqual(await s.sessionTokens(), []);

    // Not by the dashboard token (the overseer's tools have it) or an AI app's token.
    assert.equal((await s.send('PUT', `/api/sessions/${S1}/tools`, 'master', { on: true })).status, 403);
    const app = (await s.send('POST', '/api/access/tokens', 'master', { name: 'Claude Desktop' })).json.token;
    assert.equal((await s.send('PUT', `/api/sessions/${S1}/tools`, s.as(app), { on: true })).status, 403);

    // From the page: that session only.
    const given = await s.give(S1);
    assert.equal(given.status, 200, given.text);
    const token = w.tokens()![S1]!;
    assert.deepEqual(Object.keys(w.tokens()!), [S1]);
    assert.deepEqual(s.hub.state().sessions.filter(x => x.tools).map(x => x.id), [S1]);
    assert.deepEqual((await s.sessionTokens()).map((t: any) => [t.name, t.sessionId, t.deviceId]), [['Claude on workstation', S1, 'dev-1']]);
    // A session's token cannot give them to another either.
    assert.equal((await s.send('PUT', `/api/sessions/${S5}/tools`, s.as(token), { on: true })).status, 403);
    // Giving them again keeps the same token.
    await s.give(S1);
    assert.equal(w.tokens()![S1], token);

    // It works as far as the tools go, and not for the password or the tokens.
    assert.equal((await s.send('GET', '/api/state', s.as(token))).status, 200);
    assert.equal((await s.send('GET', '/api/access', s.as(token))).status, 403);
    assert.equal((await s.send('POST', '/api/access/tokens', s.as(token), { name: 'More' })).status, 403);

    // The worker restarts: the same token again, before the session cut off there is started again.
    s.hub.workerClosed(w.link);
    const back = worker(s.hub);
    back.hello(device(), [session({ status: 'interrupted' })]);
    assert.deepEqual(back.tokens(), { [S1]: token });
    const types = back.received.map(m => m.type);
    assert.ok(types.indexOf('resume') > types.indexOf('sessionTools'), `token first: ${types.join(', ')}`);
  } finally { await s.close(); }
});

test('only an AI session the app runs, whose CLI and computer can take them, can be given them', async () => {
  const s = await start();
  try {
    const w = worker(s.hub);
    w.hello(device(), [
      session(),
      session({ id: sid(2), provider: 'tmux', providerSessionId: 'work', cwd: '' }),
      session({ id: sid(3), provider: 'grok', providerSessionId: 'g' }),
      session({ id: sid(4), providerSessionId: 'f', external: { match: 'exact' } }),
    ]);
    assert.match((await s.give(sid(2))).json.error, /terminal/);
    assert.match((await s.give(sid(3))).json.error, /only Claude and Codex/);
    assert.match((await s.give(sid(4))).json.error, /started outside the app/);
    assert.equal((await s.give(S1, 'yes')).status, 400);
    assert.equal((await s.give(sid(99))).status, 404);
    // A computer whose app cannot (older, or switched off in its worker.json).
    const old = worker(s.hub, 'dev-2');
    old.hello(device({ id: 'dev-2', name: 'pi-kitchen', sessionTools: undefined }), [session({ id: S9, deviceId: 'dev-2' })]);
    assert.match((await s.give(S9)).json.error, /needs an update, or has them switched off/);
    assert.equal(old.tokens(), undefined, 'an older worker is told nothing');
    assert.deepEqual(w.tokens(), {});
    // The overseer has them from its folder already.
    s.hub.useOverseer({ deviceId: 'dev-1', folder: '/home/alex/projects/app' });
    assert.match((await s.give(S1)).json.error, /overseer has the session tools already/);
  } finally { await s.close(); }
});

test('given with a restart, a running session is started again to take them', async () => {
  const s = await start();
  try {
    const w = worker(s.hub);
    w.hello(device(), [session()]);
    assert.equal((await s.give(S1, true, true)).status, 200);
    const types = w.received.map(m => m.type);
    const told = types.lastIndexOf('sessionTools');
    assert.ok(told < types.indexOf('stop') && types.indexOf('stop') < types.indexOf('resume'), types.join(', '));
  } finally { await s.close(); }
});

test('what a session does through its tools is its own: named after it, linked to it, and its tasks report to it', async () => {
  const s = await start();
  try {
    const w = worker(s.hub);
    w.hello(device(), [session()]);
    const other = worker(s.hub, 'dev-2');
    other.hello(device({ id: 'dev-2', name: 'laptop' }), [session({ id: S9, deviceId: 'dev-2' })]);
    await s.give(S1);
    // What the request says it is does not count: the token says which session.
    const tools = s.as(w.tokens()![S1]!);
    const says = { 'x-sm-session': S9, 'x-sm-client': 'Claude overseer' };

    const company = (await s.send('POST', '/api/companies', 'master', { name: 'Acme Co' })).json;
    const task = await s.send('POST', '/api/tasks', tools, { companyId: company.id, title: 'Try the tools' }, says);
    assert.equal(task.status, 201, task.text);
    assert.equal(task.json.createdBy, 'Claude on workstation');

    const started = await s.send('POST', '/api/sessions', tools, { deviceId: 'dev-1', provider: 'claude', cwd: '/home/alex/projects/app', prompt: 'Do it', taskId: task.json.id }, says);
    assert.equal(started.status, 201, started.text);
    assert.equal(started.json.startedBy, 'Claude on workstation');
    assert.equal(s.hub.state().origins?.[started.json.id]?.from, S1);
    const work = (await s.send('GET', '/api/work', 'master')).json;
    assert.equal(work.tasks.find((t: any) => t.id === task.json.id).overseer, S1, 'it runs the task, so it hears how it goes');
    // The session it started does not get the tools with it.
    assert.ok(!s.hub.state().sessions.find(x => x.id === started.json.id)?.tools);
    assert.deepEqual(Object.keys(w.tokens()!), [S1]);
    // An AI app's token may say which session it speaks for, and is recorded under its own name.
    const app = (await s.send('POST', '/api/access/tokens', 'master', { name: 'Helper app' })).json.token;
    const byApp = await s.send('POST', '/api/tasks', s.as(app), { companyId: company.id, title: 'From the app' }, says);
    assert.equal(byApp.json.createdBy, 'Helper app');
  } finally { await s.close(); }
});

test('taking them back, on its page or under Access, or removing the session, stops its token at once', async () => {
  const s = await start();
  try {
    const w = worker(s.hub);
    w.hello(device(), [session(), session({ id: S5, providerSessionId: 'p-5', status: 'stopped' })]);
    await s.give(S1);
    const first = w.tokens()![S1]!;
    assert.equal((await s.give(S1, false)).status, 200);
    assert.deepEqual(w.tokens(), {});
    assert.equal((await s.send('GET', '/api/state', s.as(first))).status, 401);
    assert.ok(!s.hub.state().sessions.find(x => x.id === S1)?.tools);

    // Given again: a new token, not the old one.
    await s.give(S1);
    const second = w.tokens()![S1]!;
    assert.notEqual(second, first);
    const id = (await s.sessionTokens())[0].id;
    assert.equal((await s.send('DELETE', `/api/access/tokens/${id}`, 'page')).status, 200);
    assert.deepEqual(w.tokens(), {});
    assert.equal((await s.send('GET', '/api/state', s.as(second))).status, 401);
    assert.equal((await s.send('DELETE', `/api/access/tokens/${id}`, 'page')).status, 404);

    // Removed: its token goes with it.
    await s.give(S5);
    const third = w.tokens()![S5]!;
    assert.equal((await s.send('DELETE', `/api/sessions/${S5}`, 'master')).status, 200);
    assert.equal((await s.send('GET', '/api/state', s.as(third))).status, 401);
    assert.deepEqual(await s.sessionTokens(), []);
  } finally { await s.close(); }
});

test('given, the tools outlast a restart of the manager, and the worker is told the same token', async () => {
  const store = new Store(':memory:');
  const hub = makeHub({}, store);
  const w = worker(hub);
  w.hello(device(), [session()]);
  await hub.tools.set(S1, true, false);
  const token = w.tokens()![S1]!;
  hub.close();
  const again = makeHub({}, store);
  const back = worker(again);
  back.hello(device(), [session()]);
  assert.equal(back.tokens()![S1], token);
  assert.equal((again.tokens.verify(token) as { sessionId?: string } | undefined)?.sessionId, S1);
  assert.deepEqual(again.tokens.list().filter(t => t.kind === 'session').map(t => t.sessionId), [S1]);
  assert.equal(again.state().sessions[0]!.tools, true);
  // Taken back by its listing's id: gone for the worker and for every check.
  assert.equal(again.tools.takeBack(again.tokens.ofSession(S1)!.id), true);
  assert.deepEqual(back.tokens(), {});
  assert.equal(again.tokens.verify(token), undefined);
  assert.equal(again.tools.takeBack('no-such-token'), false);
  again.close();
});

test('a session\'s token cannot stop or resume the owner\'s terminals; an AI session is fine', async () => {
  const s = await start();
  try {
    const w = worker(s.hub);
    w.hello(device(), [session(), session({ id: sid(2), provider: 'tmux', providerSessionId: 'work', cwd: '' })]);
    await s.give(S1);
    const tools = s.as(w.tokens()![S1]!);
    for (const path of [`/api/sessions/${sid(2)}/stop`, `/api/sessions/${sid(2)}/resume`, `/api/sessions/${sid(2)}/restart`]) {
      const res = await s.send('POST', path, tools, {});
      assert.equal(res.status, 403, path);
      assert.match(res.json.error, /for the owner/);
    }
    assert.equal(w.of('stop').length, 0);
    assert.equal((await s.send('GET', `/api/sessions/${S1}/screen`, tools)).status, 200);
  } finally { await s.close(); }
});
