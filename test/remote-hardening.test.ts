// Remote access under abuse (regressions from its security review): addresses behind the proxy are
// told apart, failures never touch the dashboard's sign-in, refusals are counted rather than logged,
// floods of apps, ids, addresses or slow bodies are bounded, log text is clean, and the signing
// keys' folder is restricted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { bodyTiming } from '../src/manager/remote/body.ts';
import { KeyRing, ensureKeys, keysPath, newKey } from '../src/manager/remote/keys.ts';
import { OAuth } from '../src/manager/remote/oauth.ts';
import { RateLimiter, addressKey } from '../src/manager/remote/ratelimit.ts';
import { RemoteStore } from '../src/manager/remote/store.ts';
import { signIn } from './manager-server-helpers.ts';
import { makeHub, wait } from './manager-helpers.ts';
import { CALLBACK, OWNER_PASSWORD, PUBLIC, call, startRemoteManager } from './remote-helpers.ts';

const META = '/.well-known/oauth-authorization-server';

test('behind the proxy each client\'s forwarded address has its own limit; remote failures never lock the dashboard\'s sign-in', async () => {
  const m = await startRemoteManager({ rateLimit: { perMinute: 3, perClientPerMinute: 60 } });
  try {
    const from = (address: string) => call(m.port, 'GET', META, { headers: { 'x-forwarded-for': address } });
    const a = [];
    for (let i = 0; i < 4; i++) a.push((await from('203.0.113.5')).status);
    assert.deepEqual(a, [200, 200, 200, 429]);
    assert.equal((await from('203.0.113.6')).status, 200, 'another client is not held back');
    // Whatever is sent to the remote side, the owner still signs in to the dashboard (from here, too).
    for (let i = 0; i < 25; i++) {
      await call(m.port, 'POST', '/oauth/authorize', { headers: { 'x-forwarded-for': `198.51.100.${i}`, 'content-type': 'application/x-www-form-urlencoded', origin: PUBLIC }, body: `password=wrong-${i}` });
      await call(m.port, 'POST', '/oauth/token', { headers: { 'x-forwarded-for': `198.51.100.${i}`, 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=password' });
    }
    await signIn(`http://127.0.0.1:${m.mainPort}`, OWNER_PASSWORD);
  } finally { await m.close(); }
});

test('refusals without valid credentials are counted per minute, not logged one by one', async () => {
  const m = await startRemoteManager();
  try {
    for (let i = 0; i < 5; i++) await m.rpc(`not-a-token-${i}`, 'ping');
    assert.equal(m.remote.store.calls().length, 0);
    const view = (await m.owner('GET', '/api/remote')).json;
    assert.deepEqual(view.refusals.map((r: { reason: string; count: number }) => [r.reason, r.count]), [['/mcp: invalid token', 5]]);
    // A call with valid credentials is still logged, each one.
    const { tokens } = await m.connect(['sessions:read']);
    await m.rpc(tokens.access_token, 'tools/list');
    assert.ok(m.remote.store.calls().some(c => c.call === 'tools/list'));
  } finally { await m.close(); }
});

test('log text has no control or format characters', async () => {
  const m = await startRemoteManager();
  try {
    const { tokens } = await m.connect(['sessions:read']);
    await m.rpc(tokens.access_token, 'tools/call', { name: 'list_sessions‮\u0007\nforged entry', arguments: {} }, { accept: 'application/json' });
    m.remote.note('who‏', 'call\u0000', '203.0.113.5\r\n', 'ok⁦');
    for (const c of m.remote.store.calls()) assert.doesNotMatch(`${c.who}${c.call}${c.address}${c.outcome}`, /\p{C}/u, JSON.stringify(c));
  } finally { await m.close(); }
});

test('a full list of apps makes room by forgetting the oldest one never connected', () => {
  const hub = makeHub();
  try {
    const store = new RemoteStore(hub.ctx.store.db);
    const oauth = new OAuth(store, new KeyRing([newKey()]), { issuer: PUBLIC, allowedRedirectUris: [CALLBACK], registration: true });
    const ids = [];
    for (let i = 0; i < 100; i++) ids.push(oauth.register({ client_name: `App ${i}`, redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' }, 'self').client.id);
    store.addGrant({ id: 'g-1', clientId: ids[0]!, scopes: ['sessions:read'], redirectUri: CALLBACK, createdAt: new Date().toISOString() });
    const newest = oauth.register({ client_name: 'Claude', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' }, 'self').client.id;
    assert.equal(store.clientCount(), 100);
    assert.ok(store.client(ids[0]!), 'an app with a connection stays');
    assert.equal(store.client(ids[1]!), undefined, 'the oldest never connected goes');
    assert.ok(store.client(newest));
  } finally { hub.close(); }
});

test('rate limit keys: IPv6 by /64, cut to a length, unknown client ids share one count, a flood evicts only the oldest', async () => {
  assert.equal(addressKey('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(addressKey('2001:db8:1:2::9'), '2001:db8:1:2::/64');
  assert.equal(addressKey('[2001:0db8:0001:0002::a]'), '2001:db8:1:2::/64');
  assert.equal(addressKey('::ffff:203.0.113.5'), '203.0.113.5');
  assert.equal(addressKey('203.0.113.5'), '203.0.113.5');
  let now = 0;
  const limiter = new RateLimiter(1, () => now);
  try {
    assert.ok(limiter.take(`${'x'.repeat(200)}a`).ok);
    assert.equal(limiter.take(`${'x'.repeat(200)}b`).ok, false, 'one key past its length');
    assert.ok(limiter.take('kept').ok);
    for (let i = 0; i < 20_000; i++) limiter.take(`flood-${i}`);
    assert.ok(limiter.size <= 20_000);
    // The oldest windows made room; a recent one keeps its count.
    assert.equal(limiter.take('flood-19999').ok, false, 'recent counts survive a flood');
    now += 60_000;
    limiter.sweep();
    assert.equal(limiter.size, 0);
  } finally { limiter.stop(); }

  const m = await startRemoteManager({ rateLimit: { perMinute: 1000, perClientPerMinute: 2 } });
  try {
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await m.token({ grant_type: 'refresh_token', refresh_token: 'x', client_id: `made-up-${i}-${'z'.repeat(500)}` })).status);
    }
    assert.deepEqual(statuses, [401, 401, 429]);
  } finally { await m.close(); }
});

test('slow bodies are cut off; requests at once from one address are capped; a client going away is not logged', async () => {
  const m = await startRemoteManager();
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  bodyTiming.deadlineMs = 1_500; // far longer than a busy machine takes to open sixteen sockets
  try {
    const slow = (address: string) => new Promise<number>(resolve => {
      const req = request({ host: '127.0.0.1', port: m.port, method: 'POST', path: '/oauth/token', headers: {
        host: 'session.example.com', 'x-forwarded-for': address, 'content-type': 'application/x-www-form-urlencoded', 'content-length': '100',
      } }, res => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on('error', () => resolve(0));
      req.write('grant_type=');
    });
    assert.equal(await slow('203.0.113.7'), 408);
    // Sixteen at once from one address are held; the seventeenth is refused at once.
    const held = Array.from({ length: 16 }, () => slow('203.0.113.8'));
    await wait(500);
    assert.equal(await slow('203.0.113.8'), 429);
    assert.equal(await slow('203.0.113.9'), 408, 'another address is not held back');
    assert.ok((await Promise.all(held)).every(s => s === 408));
    // Gone mid-body.
    const req = request({ host: '127.0.0.1', port: m.port, method: 'POST', path: '/oauth/token', headers: {
      host: 'session.example.com', 'content-type': 'application/x-www-form-urlencoded', 'content-length': '100',
    } });
    req.on('error', () => {});
    req.write('grant');
    await wait(50);
    req.destroy();
    await wait(400);
    assert.deepEqual(errors, []);
  } finally {
    bodyTiming.deadlineMs = 10_000;
    console.error = original;
    await m.close();
  }
});

test('the signing keys live in a folder of their own, restricted before they are written', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-keys-acl-')));
  try {
    const path = keysPath(dir);
    assert.equal(path, join(dir, 'remote', 'keys.json'));
    const restricted: string[] = [];
    const { existsSync } = await import('node:fs');
    await ensureKeys(path, { restrict: async folder => { restricted.push(folder); assert.ok(!existsSync(path), 'restricted before the keys go in'); } });
    assert.deepEqual(restricted, [dirname(path)]);
    assert.ok(existsSync(path));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
