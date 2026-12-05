// The manager over real HTTP and sockets: sign-in, CSRF, JSON-only bodies and their limits, the
// web app's files, the worker and page sockets, and binary output frames.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { decodeFrame } from '../src/shared/protocol/frames.ts';
import { device, session, sid, until } from './manager-helpers.ts';
import { DASHBOARD_TOKEN, signIn, socketPage, socketWorker, startServer } from './manager-server-helpers.ts';

test('the API needs a sign-in; the page shows the sign-in form until there is one', async () => {
  const s = await startServer();
  try {
    assert.equal((await s.api('GET', '/api/state', undefined, false)).status, 401);
    assert.equal((await s.api('GET', '/api/state', undefined, 'wrong-token')).status, 401);
    const state = await s.api('GET', '/api/state');
    assert.equal(state.status, 200);
    assert.deepEqual(state.json.sessions, []);
    const page = await fetch(`${s.base}/sessions/abc`);
    assert.match(await page.text(), /<form method="post" action="\/login"/);
    assert.match(page.headers.get('content-security-policy')!, /default-src 'self'.*frame-ancestors 'none'/);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
  } finally { await s.close(); }
});

test('signing in gives this browser a sign-in of its own, in a strict cookie, that can be taken back', async () => {
  const s = await startServer();
  try {
    const res = await fetch(`${s.base}/login`, {
      method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: s.base },
      body: new URLSearchParams({ password: DASHBOARD_TOKEN, next: '/sessions/x' }),
    });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/sessions/x');
    const set = res.headers.get('set-cookie')!;
    assert.match(set, /^sm=[\w.-]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=31536000$/);
    const cookie = set.split(';')[0]!;
    const page = await fetch(`${s.base}/`, { headers: { cookie } });
    assert.equal(await page.text(), '<!doctype html><title>app</title>');
    const access = await s.api('GET', '/api/access', undefined, false, { cookie });
    assert.equal(access.json.tokens.length, 1);
    assert.equal(access.json.current, access.json.tokens[0].id);
    // From another site: refused.
    const foreign = await fetch(`${s.base}/login`, {
      method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://elsewhere.example' },
      body: new URLSearchParams({ password: DASHBOARD_TOKEN }),
    });
    assert.equal(foreign.status, 403);
    assert.equal((await s.api('DELETE', `/api/access/tokens/${access.json.current}`, undefined, false, { cookie, origin: s.base })).status, 200);
    assert.equal((await s.api('GET', '/api/state', undefined, false, { cookie })).status, 401);
  } finally { await s.close(); }
});

test('changes need JSON, from this site when signed in by cookie, and within the size limit', async () => {
  const s = await startServer();
  try {
    const cookie = await signIn(s.base);
    const form = await fetch(`${s.base}/api/companies`, { method: 'POST', headers: { cookie, origin: s.base, 'content-type': 'text/plain' }, body: '{"name":"Acme Co"}' });
    assert.equal(form.status, 415);
    assert.equal((await s.api('POST', '/api/companies', { name: 'Acme Co' }, false, { cookie, origin: 'https://elsewhere.example' })).status, 403);
    assert.equal((await s.api('POST', '/api/companies', { name: 'Acme Co' }, false, { cookie })).status, 403, 'a cookie with no Origin is not trusted');
    assert.equal((await s.api('POST', '/api/companies', { name: 'Acme Co' }, false, { cookie, origin: s.base })).status, 201);
    assert.equal((await s.api('POST', '/api/companies', { name: 'x'.repeat(2 * 1024 * 1024) })).status, 413);
    const proto = await fetch(`${s.base}/api/companies`, { method: 'POST', headers: { authorization: `Bearer ${DASHBOARD_TOKEN}`, 'content-type': 'application/json' }, body: '{"__proto__":{"x":1},"name":"Beta Ltd"}' });
    assert.equal(proto.status, 400);
    assert.equal((await s.api('POST', '/api/ask', { question: 'why?' })).status, 503);
    assert.equal((await s.api('GET', '/api/nowhere')).status, 404);
    assert.equal((await s.api('PUT', '/api/state', {})).status, 405);
  } finally { await s.close(); }
});

test('the web app\'s files go compressed with an ETag; hashed ones are kept for a year', async () => {
  const s = await startServer();
  try {
    const auth = { authorization: `Bearer ${DASHBOARD_TOKEN}` };
    assert.equal((await fetch(`${s.base}/assets/app-3f9a1c2b.js`)).status, 404, 'the app itself only for a signed-in browser');
    const res = await fetch(`${s.base}/assets/app-3f9a1c2b.js`, { headers: { 'accept-encoding': 'gzip', ...auth } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    const etag = res.headers.get('etag')!;
    assert.ok(etag);
    assert.match(await res.text(), /console\.log/);
    const again = await fetch(`${s.base}/assets/app-3f9a1c2b.js`, { headers: { 'if-none-match': etag, ...auth } });
    assert.equal(again.status, 304);
    const raw = await new Promise<{ encoding?: string; body: Buffer }>((resolve, reject) => {
      import('node:http').then(http => http.get(`${s.base}/style.css`, { headers: { 'accept-encoding': 'gzip' } }, r => {
        const chunks: Buffer[] = [];
        r.on('data', c => chunks.push(c));
        r.on('end', () => resolve({ encoding: r.headers['content-encoding'], body: Buffer.concat(chunks) }));
      }).on('error', reject));
    });
    assert.equal(raw.encoding, 'gzip');
    assert.match(gunzipSync(raw.body).toString(), /color: black/);
    assert.equal((await fetch(`${s.base}/assets/%2e%2e/%2e%2e/package.json`, { headers: auth })).status, 404);
    assert.equal((await fetch(`${s.base}/.hidden`, { headers: auth })).status, 404);
  } finally { await s.close(); }
});

test('workers need the worker token; pages need a sign-in from this site', async () => {
  const s = await startServer();
  try {
    const { default: WebSocket } = await import('ws');
    const refused = (url: string, headers: Record<string, string>) => new Promise<number>(resolve => {
      const ws = new WebSocket(url, { headers });
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('open', () => { ws.close(); resolve(101); });
      ws.on('error', () => {});
    });
    assert.equal(await refused(`ws://127.0.0.1:${s.port}/worker`, { authorization: `Bearer ${DASHBOARD_TOKEN}` }), 401);
    assert.equal(await refused(`ws://127.0.0.1:${s.port}/ui`, {}), 401);
    const cookie = await signIn(s.base);
    assert.equal(await refused(`ws://127.0.0.1:${s.port}/ui`, { cookie, origin: 'https://elsewhere.example' }), 403);
    const w = await socketWorker(s.port, device(), [session()]);
    await until(() => s.hub.state().devices[0]?.connected === true);
    w.close();
  } finally { await s.close(); }
});

test('a page gets its session\'s output as binary frames, and its keys reach the worker', async () => {
  const s = await startServer();
  try {
    const w = await socketWorker(s.port, device(), [session()]);
    await until(() => s.hub.state().sessions.length === 1);
    const cookie = await signIn(s.base);
    const page = await socketPage(s.port, { cookie, origin: s.base });
    page.send({ type: 'subscribe', sessionId: sid(1) });
    await until(() => w.received.some(m => m.type === 'redraw'));
    w.send({ type: 'output', sessionId: sid(1), data: 'hello \x1b[1mworld\x1b[0m', end: 20 });
    await until(() => page.frames.length > 0);
    assert.deepEqual(decodeFrame(page.frames[0]!), { kind: 'output', sessionId: sid(1), data: 'hello \x1b[1mworld\x1b[0m' });
    page.send({ type: 'input', sessionId: sid(1), data: 'y' });
    await until(() => w.received.some(m => m.type === 'input'));
    assert.deepEqual(w.received.find(m => m.type === 'input'), { type: 'input', sessionId: sid(1), data: 'y' });
    // A page's messages are checked: one too large or malformed is dropped.
    page.send({ type: 'resize', sessionId: sid(1), cols: 1e9, rows: 10 });
    page.send({ type: 'input', sessionId: sid(1), data: 'z' });
    await until(() => w.received.filter(m => m.type === 'input').length === 2);
    assert.equal(w.received.filter(m => m.type === 'resize').length, 0);
    page.close();
    w.close();
  } finally { await s.close(); }
});
