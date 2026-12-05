// Access: the owner's password (and the dashboard token for when it is forgotten), each browser's
// own sign-in, AI apps' tokens that can be taken back, and a limit on wrong passwords.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Password } from '../src/manager/auth/password.ts';
import { browserName } from '../src/manager/auth/tokens.ts';
import { createManagerServer } from '../src/manager/server.ts';
import { Store } from '../src/manager/store/index.ts';
import { makeHub } from './manager-helpers.ts';
import { DASHBOARD_TOKEN, WORKER_TOKEN } from './manager-server-helpers.ts';

const chrome = 'Mozilla/5.0 (Linux; Android 16; SM-S947U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';

/** A real server over the given store (so one can be started again over the same database). */
async function start(store = new Store(':memory:')) {
  const hub = makeHub({}, store);
  const { server, close } = createManagerServer(hub, { workerToken: WORKER_TOKEN, dashboardToken: DASHBOARD_TOKEN });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const master = { authorization: `Bearer ${DASHBOARD_TOKEN}` };
  const send = (method: string, path: string, headers: Record<string, string>, body?: unknown) => fetch(base + path, {
    method, headers: { ...headers, ...(headers.cookie ? { origin: base } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const signIn = (password: string) => fetch(`${base}/login`, {
    method: 'POST', body: new URLSearchParams({ password }), redirect: 'manual', headers: { 'user-agent': chrome, origin: base },
  });
  return { hub, base, master, send, signIn, close: async () => { await close(); hub.close(); } };
}

const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0] ?? '';

test('a browser is named by what it is', () => {
  assert.equal(browserName(chrome), 'Chrome on Android');
  assert.equal(browserName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Safari/537.36 Edg/142.0'), 'Edge on Windows');
  assert.equal(browserName('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1'), 'Safari on iPhone');
  assert.equal(browserName(''), 'A browser');
});

test('the owner sets a password and signs in with it; the dashboard token still works', async () => {
  const s = await start();
  try {
    assert.match(await (await fetch(`${s.base}/`)).text(), /Dashboard token/, 'with no password yet, the form asks for the token');
    // Signing in with the token gives the browser a sign-in of its own, not the token.
    const first = await s.signIn(DASHBOARD_TOKEN);
    assert.equal(first.status, 303);
    const cookie = cookieOf(first);
    assert.doesNotMatch(cookie, new RegExp(DASHBOARD_TOKEN));
    assert.match(cookie, /^sm=[\w-]+\.[\w-]+\.[\w-]+$/, 'a JWT');
    assert.equal((await s.send('GET', '/api/state', { cookie })).status, 200);

    const tooShort = await s.send('PUT', '/api/access/password', { cookie }, { password: 'seven77' });
    assert.equal(tooShort.status, 400);
    assert.match((await tooShort.json()).error, /at least 8 characters/);
    assert.equal((await s.send('PUT', '/api/access/password', { cookie }, { password: 'banana split' })).status, 200);
    assert.match(await (await fetch(`${s.base}/`)).text(), /Password/);
    // Changing it again needs the one before (or the dashboard token).
    assert.equal((await s.send('PUT', '/api/access/password', { cookie }, { password: 'apple pie!' })).status, 403);
    assert.equal((await s.send('PUT', '/api/access/password', { cookie }, { current: 'wrong one', password: 'apple pie!' })).status, 403);
    assert.equal((await s.send('PUT', '/api/access/password', { cookie }, { current: 'banana split', password: 'apple pie!' })).status, 200);

    assert.equal((await s.signIn('banana split')).status, 401);
    const byPassword = await s.signIn('apple pie!');
    assert.equal(byPassword.status, 303);
    assert.equal((await s.send('GET', '/api/state', { cookie: cookieOf(byPassword) })).status, 200);
    assert.equal((await s.signIn(DASHBOARD_TOKEN)).status, 303, 'the dashboard token signs in when the password is forgotten');

    const list = await (await s.send('GET', '/api/access', { cookie: cookieOf(byPassword) })).json();
    assert.equal(list.password, true);
    assert.equal(list.passwordMin, 8);
    assert.deepEqual(list.tokens.map((t: any) => [t.kind, t.name]), Array(3).fill(['browser', 'Chrome on Android']));
    const current = list.tokens.find((t: any) => t.id === list.current);
    assert.ok(current?.expiresAt, 'a browser\'s sign-in runs out');

    // Signing out ends that sign-in only.
    const out = await fetch(`${s.base}/logout`, { method: 'POST', headers: { cookie: cookieOf(byPassword) }, redirect: 'manual' });
    assert.equal(out.status, 303);
    assert.match(out.headers.get('set-cookie')!, /^sm=; .*Max-Age=0/);
    assert.equal((await s.send('GET', '/api/state', { cookie: cookieOf(byPassword) })).status, 401);
    assert.equal((await s.send('GET', '/api/state', { cookie })).status, 200);
  } finally { await s.close(); }
});

test('wrong passwords are counted: after ten, only the dashboard token signs in for a while', async () => {
  const s = await start();
  try {
    await s.send('PUT', '/api/access/password', s.master, { password: 'banana split' });
    for (let i = 0; i < 10; i++) assert.equal((await s.signIn(`guess ${i}`)).status, 401);
    const blocked = await s.signIn('banana split');
    assert.equal(blocked.status, 429);
    assert.match(await blocked.text(), /Too many wrong tries/);
    assert.equal((await s.signIn(DASHBOARD_TOKEN)).status, 303);
    // Changing the password with a guess is held back too; with the dashboard token it is not.
    const guessed = await s.send('PUT', '/api/access/password', s.master, { current: 'guess', password: 'apple pie!' });
    assert.equal(guessed.status, 429);
    assert.equal((await s.send('PUT', '/api/access/password', s.master, { current: DASHBOARD_TOKEN, password: 'apple pie!' })).status, 200);
  } finally { await s.close(); }
});

test('ten wrong tries refuse that address for ten minutes; many from everywhere only slow every try down', async () => {
  const store = new Store(':memory:');
  let now = Date.parse('2026-12-04T10:00:00Z');
  const password = new Password(store.settings, () => now, 0);
  await password.set('banana split');
  for (let i = 0; i < 10; i++) assert.equal(await password.check('wrong', '100.64.0.10'), 'wrong');
  assert.equal(await password.check('banana split', '100.64.0.10'), 'too many');
  // Another address still may.
  assert.equal(await password.check('banana split', '100.64.0.11'), 'right');
  for (let a = 12; a < 16; a++) for (let i = 0; i < 10; i++) await password.check('wrong', `100.64.0.${a}`);
  // Fifty in all: the owner's right password still gets in, only more slowly.
  const started = Date.now();
  assert.equal(await password.check('banana split', '100.64.0.99'), 'right', 'never a lock-out for everyone');
  assert.ok(Date.now() - started >= 15, 'slowed down');
  now += 10 * 60_000 + 1;
  assert.equal(await password.check('banana split', '100.64.0.10'), 'right', 'after ten minutes it may try again');
  await assert.rejects(password.set('short'), /at least 8/);
  await assert.rejects(password.set(12345678), /at least 8/);
  await assert.rejects(password.set('x'.repeat(201)), /too long/);
  assert.equal(await password.check('', '100.64.0.10'), 'wrong');
});

test('an AI app\'s token is made in the dashboard, names who is asking, and can be taken back', async () => {
  const s = await start();
  try {
    assert.equal((await s.send('POST', '/api/access/tokens', s.master, { name: '' })).status, 400);
    assert.equal((await s.send('POST', '/api/access/tokens', s.master, { name: 'x'.repeat(41) })).status, 400);
    const made = await s.send('POST', '/api/access/tokens', s.master, { name: 'Claude Desktop on laptop' });
    assert.equal(made.status, 201);
    const { token, info } = await made.json();
    assert.equal(info.kind, 'ai');
    assert.equal(info.name, 'Claude Desktop on laptop');
    assert.equal(info.expiresAt, undefined, 'it lasts until taken back');
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    assert.deepEqual([payload.jti, payload.kind, payload.exp], [info.id, 'ai', undefined]);
    const ai = { authorization: `Bearer ${token}` };
    assert.equal((await s.send('GET', '/api/state', ai)).status, 200);

    // What it does is put down to it, whatever it calls itself.
    const company = await (await s.send('POST', '/api/companies', s.master, { name: 'Acme Co' })).json();
    const task = await (await s.send('POST', '/api/tasks', { ...ai, 'x-sm-client': 'Claude overseer' }, { companyId: company.id, title: 'Try it' })).json();
    assert.equal(task.createdBy, 'Claude Desktop on laptop');
    // The dashboard token is put down to what the client says it is.
    const byClient = await (await s.send('POST', '/api/tasks', { ...s.master, 'x-sm-client': 'Hermes' }, { companyId: company.id, title: 'And this' })).json();
    assert.equal(byClient.createdBy, 'Hermes');

    // It cannot see or change the password and tokens.
    assert.equal((await s.send('GET', '/api/access', ai)).status, 403);
    assert.equal((await s.send('POST', '/api/access/tokens', ai, { name: 'another' })).status, 403);

    // A token changed by a character, or signed with another manager's secret, is refused.
    const tampered = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA');
    assert.equal((await s.send('GET', '/api/state', { authorization: `Bearer ${tampered}` })).status, 401);
    const other = await start();
    try {
      assert.equal((await other.send('GET', '/api/state', ai)).status, 401);
    } finally { await other.close(); }

    assert.equal((await s.send('DELETE', `/api/access/tokens/${info.id}`, s.master)).status, 200);
    assert.equal((await s.send('GET', '/api/state', ai)).status, 401);
  } finally { await s.close(); }
});

test('tokens and the password outlast a restart of the manager', async () => {
  const store = new Store(':memory:');
  const s = await start(store);
  const { token } = await (await s.send('POST', '/api/access/tokens', s.master, { name: 'Codex on workstation' })).json();
  await s.send('PUT', '/api/access/password', s.master, { password: 'banana split' });
  await s.close();
  const again = await start(store);
  try {
    assert.equal((await again.send('GET', '/api/state', { authorization: `Bearer ${token}` })).status, 200);
    assert.equal((await again.signIn('banana split')).status, 303);
  } finally { await again.close(); }
});

test('the sign-in form has an address of its own, and a browser signed in already goes on from it', async () => {
  const s = await start();
  try {
    const form = await fetch(`${s.base}/login?next=${encodeURIComponent('/repos?device=laptop')}`);
    assert.equal(form.status, 200);
    assert.equal(form.headers.get('cache-control'), 'no-store');
    const html = await form.text();
    assert.match(html, /<form method="post" action="\/login"/);
    assert.match(html, /name="next" value="\/repos\?device=laptop"/, 'it returns to where the page was');
    // Somewhere outside the app is never where it returns to.
    assert.doesNotMatch(await (await fetch(`${s.base}/login?next=${encodeURIComponent('//evil.example/x')}`)).text(), /name="next"/);

    const cookie = cookieOf(await s.signIn(DASHBOARD_TOKEN));
    const again = await fetch(`${s.base}/login?next=%2Fcompanies`, { headers: { cookie }, redirect: 'manual' });
    assert.equal(again.status, 303);
    assert.equal(again.headers.get('location'), '/companies');
    // Signing out lands on it.
    const out = await fetch(`${s.base}/logout`, { method: 'POST', headers: { cookie, origin: s.base }, redirect: 'manual' });
    assert.equal(out.headers.get('location'), '/login');
  } finally { await s.close(); }
});
