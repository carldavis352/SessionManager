// Approving a remote connection happens in the dashboard only: the internet-facing page takes no
// password, token or sign-in and shows a matching code; requests exist only while the owner allows
// a connection, run out, are capped per app and per address, and a few unanswered or denied ones
// close the window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DASHBOARD_TOKEN } from './manager-server-helpers.ts';
import { CALLBACK, OWNER_PASSWORD, PUBLIC, call, pkce, startRemoteManager } from './remote-helpers.ts';

test('the app\'s page asks for nothing and waits; the owner approves in the dashboard with the matching code', async () => {
  const m = await startRemoteManager();
  try {
    await m.allow({ app: 'Claude' });
    const client = (await m.register({ client_name: 'Claude' })).json;
    const p = pkce();
    const asked = await m.ask(client.client_id, p.challenge, { scope: 'sessions:read sessions:control' });
    assert.equal(asked.page.status, 303);
    assert.match(asked.wait!, /^\/oauth\/wait\?request=/);
    const page = asked.waiting!;
    assert.equal(page.status, 200);
    assert.match(page.text, /Waiting for approval in your dashboard/);
    assert.match(asked.code!, /^[A-Z0-9]{6}$/);
    assert.doesNotMatch(page.text, /<form|<input|password/i, 'no form, no password field');
    assert.match(String(page.headers['content-security-policy']), /form-action 'none'/);
    assert.equal(page.headers.refresh, '3');
    // Nothing posted to it approves anything, whatever it carries.
    for (const headers of [{}, { cookie: m.cookie }, { authorization: `Bearer ${DASHBOARD_TOKEN}` }] as Record<string, string>[]) {
      const res = await call(m.port, 'POST', '/oauth/authorize', {
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: PUBLIC, ...headers },
        body: new URLSearchParams({ decision: 'approve', password: OWNER_PASSWORD }).toString(),
      });
      assert.equal(res.status, 405);
    }
    // The dashboard shows the request in full.
    const view = (await m.owner('GET', '/api/remote')).json;
    assert.equal(view.window.app, 'Claude');
    const [request] = view.requests;
    assert.equal(request.code, asked.code);
    assert.equal(request.clientName, 'Claude');
    assert.equal(request.redirectUri, CALLBACK);
    assert.equal(request.address, '127.0.0.1');
    assert.deepEqual(request.offered, ['sessions:read', 'sessions:control']);
    // Only the owner signed in on the page approves: not the dashboard token, not an AI app's token.
    const { token } = m.hub.tokens.issue('ai', 'Helper app');
    for (const bearer of [DASHBOARD_TOKEN, token]) {
      const res = await fetch(`http://127.0.0.1:${m.mainPort}/api/remote/requests/${request.id}/approve`, {
        method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify({ scopes: ['sessions:read'] }),
      });
      assert.equal(res.status, 403);
    }
    // Still waiting.
    assert.equal((await m.poll(asked.wait!)).status, 200);
    assert.equal((await m.approve(asked.code!, ['sessions:read'])).status, 200);
    const back = await m.poll(asked.wait!);
    assert.equal(back.status, 303);
    const location = new URL(String(back.headers.location));
    assert.equal(location.origin + location.pathname, CALLBACK);
    assert.equal(location.searchParams.get('state'), 'state-1');
    assert.equal(location.searchParams.get('iss'), PUBLIC);
    const tokens = await m.token({ grant_type: 'authorization_code', code: location.searchParams.get('code')!, code_verifier: p.verifier, client_id: client.client_id, redirect_uri: CALLBACK });
    assert.equal(tokens.json.scope, 'sessions:read', 'only what the owner ticked');
    // Delivered once; the approval closed the window.
    assert.equal((await m.poll(asked.wait!)).status, 400);
    const after = (await m.owner('GET', '/api/remote')).json;
    assert.equal(after.window, undefined);
    assert.ok(after.calls.some((c: { call: string; outcome: string }) => c.call === 'consent' && c.outcome === 'approved: sessions:read'));
    // With the window closed, no app may ask.
    const late = await m.ask(client.client_id, p.challenge);
    assert.equal(late.page.status, 403);
    assert.match(late.page.text, /No connection is being allowed now/);
  } finally { await m.close(); }
});

test('denied: the app is told so; a few denied or unanswered requests close the window', async () => {
  let now = Date.now();
  const m = await startRemoteManager({}, {}, () => now);
  try {
    await m.allow();
    const client = (await m.register()).json;
    const { challenge } = pkce();
    const one = await m.ask(client.client_id, challenge);
    assert.equal((await m.deny(one.code!)).status, 200);
    assert.equal(new URL(String((await m.poll(one.wait!)).headers.location)).searchParams.get('error'), 'access_denied');
    // Unanswered for ten minutes: it runs out (and counts against the window).
    const two = await m.ask(client.client_id, challenge);
    now += 10 * 60_000 + 1;
    assert.equal((await m.poll(two.wait!)).status, 400);
    assert.equal(m.remote.approvals.window(), undefined, 'the window ran out too');
    await m.allow();
    for (let i = 0; i < 3; i++) await m.deny((await m.ask(client.client_id, challenge)).code!);
    assert.equal(m.remote.approvals.window(), undefined, 'three denials close it');
    assert.equal((await m.register()).status, 403);
  } finally { await m.close(); }
});

test('requests are capped per app and per address: the oldest goes first', async () => {
  const m = await startRemoteManager();
  try {
    await m.allow();
    const client = (await m.register()).json;
    const { challenge } = pkce();
    const asked = [];
    for (let i = 0; i < 4; i++) asked.push(await m.ask(client.client_id, challenge));
    const view = (await m.owner('GET', '/api/remote')).json;
    assert.deepEqual(view.requests.map((r: { code: string }) => r.code), asked.slice(1).map(a => a.code));
    assert.equal((await m.poll(asked[0]!.wait!)).status, 400, 'the oldest was dropped');
    // Another app from the same address: still at most three waiting from it.
    const other = (await m.register()).json;
    await m.ask(other.client_id, challenge);
    assert.equal((await m.owner('GET', '/api/remote')).json.requests.length, 3);
  } finally { await m.close(); }
});
