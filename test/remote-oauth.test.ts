// Remote access's OAuth server: registration (exact callbacks only, only while the owner allows a
// connection), codes with PKCE, refresh tokens that rotate (one used twice takes the connection
// back; a refused request does not spend one), and revocation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CALLBACK, call, pkce, startRemoteManager } from './remote-helpers.ts';

test('registration: only while a connection is allowed, only to exact allowed callbacks', async () => {
  const m = await startRemoteManager();
  try {
    // No approval window open: no app may register.
    const closed = await m.register();
    assert.equal(closed.status, 403);
    assert.equal(closed.json.error, 'access_denied');
    assert.equal((await m.allow()).status, 201);
    const ok = await m.register();
    assert.equal(ok.status, 201);
    assert.equal(ok.json.client_secret, undefined);
    assert.deepEqual(ok.json.redirect_uris, [CALLBACK]);
    const confidential = await m.register({ token_endpoint_auth_method: 'client_secret_post' });
    assert.equal(typeof confidential.json.client_secret, 'string');
    assert.ok(!JSON.stringify(m.remote.store.clients()).includes(confidential.json.client_secret), 'kept only as a hash');
    for (const uri of [
      'https://claude.ai/api/mcp/auth_callback/x', 'https://claude.ai:8443/api/mcp/auth_callback', 'https://claude.ai:443/api/mcp/auth_callback',
      'https://claude.ai/api/mcp/auth_callback?x=1', 'https://claude.ai/api/mcp/auth_callback#x', 'https://claude.ai\\api/mcp/auth_callback',
      'https://claude.ai/api/mcp/x/../auth_callback', 'https://claude.ai/api/mcp/%2e%2e/mcp/auth_callback', 'http://claude.ai/api/mcp/auth_callback',
      'https://user@claude.ai/api/mcp/auth_callback', 'https://CLAUDE.ai/api/mcp/auth_callback',
    ]) {
      assert.equal(m.remote.oauth!.callbackAllowed(uri), false, uri);
      // The owner may add an app with a callback of its own, but never one written oddly.
      if (!uri.endsWith('/x')) assert.equal((await m.owner('POST', '/api/remote/clients', { name: 'Odd', redirectUri: uri })).status, 400, uri);
    }
    assert.equal((await m.register({ grant_types: ['client_credentials'] })).json.error, 'invalid_client_metadata');
    // An app not known by default: the owner gives its exact callback for one window.
    const other = 'https://agent.example.org/oauth/callback';
    assert.equal((await m.register({ redirect_uris: [other] })).json.error, 'invalid_redirect_uri');
    assert.equal((await m.allow({ app: 'Example agent', redirectUri: `${other}?x=1` })).status, 400);
    assert.equal((await m.allow({ app: 'Example agent', redirectUri: other })).status, 201);
    assert.equal((await m.register({ redirect_uris: [other] })).status, 201);
    // Only the owner signed in on the page opens a window: not the dashboard token an overseer holds.
    assert.equal((await m.owner('POST', '/api/remote/window', {}, 'token')).status, 403);
  } finally { await m.close(); }
  const off = await startRemoteManager({ registration: false });
  try {
    await off.allow();
    assert.equal((await off.register()).status, 403);
    assert.equal((await call(off.port, 'GET', '/.well-known/oauth-authorization-server')).json.registration_endpoint, undefined);
    const added = await off.owner('POST', '/api/remote/clients', { name: 'ChatGPT', redirectUri: 'https://chatgpt.com/connector_platform_oauth_redirect' });
    assert.equal(added.status, 201);
    assert.equal(added.json.client.registeredBy, 'owner');
  } finally { await off.close(); }
});

test('registrations are capped per address in a window', async () => {
  const m = await startRemoteManager();
  try {
    await m.allow();
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await m.register()).status);
    assert.deepEqual(statuses, [201, 201, 201, 201, 201, 403]);
  } finally { await m.close(); }
});

test('wrong requests: an unknown app or callback is shown, never redirected; the rest go back with an error', async () => {
  const m = await startRemoteManager();
  try {
    await m.allow();
    const client = (await m.register()).json;
    const { challenge } = pkce();
    const unknown = await m.ask('no-such-client', challenge);
    assert.equal(unknown.page.status, 400);
    assert.equal(unknown.page.headers.location, undefined);
    const elsewhere = await m.ask(client.client_id, challenge, { redirect_uri: 'https://claude.com/api/mcp/auth_callback' });
    assert.equal(elsewhere.page.status, 400);
    assert.equal(elsewhere.page.headers.location, undefined);
    const errorOf = async (params: Record<string, string>) => new URL(String((await m.ask(client.client_id, challenge, params)).page.headers.location)).searchParams.get('error');
    assert.equal(await errorOf({ code_challenge_method: 'plain' }), 'invalid_request');
    assert.equal(await errorOf({ code_challenge: '' }), 'invalid_request');
    assert.equal(await errorOf({ response_type: 'token' }), 'unsupported_response_type');
    assert.equal(await errorOf({ resource: 'https://elsewhere.example.com/mcp' }), 'invalid_target');
  } finally { await m.close(); }
});

test('codes: PKCE must match, the redirect must match, a code works once and not after a minute', async () => {
  let now = Date.now();
  const m = await startRemoteManager({}, {}, () => now);
  try {
    await m.allow();
    const client = (await m.register()).json;
    const other = (await m.register()).json;
    const exchange = (code: string, verifier: string, extra: Record<string, string> = {}) =>
      m.token({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: CALLBACK, ...extra });
    const a = pkce();
    const codeA = await m.approved(client.client_id, a.challenge);
    assert.equal((await exchange(codeA, pkce().verifier)).json.error, 'invalid_grant', 'another verifier');
    assert.equal((await exchange(codeA, a.verifier, { redirect_uri: 'https://claude.com/api/mcp/auth_callback' })).json.error, 'invalid_grant', 'another redirect');
    assert.equal((await exchange(codeA, a.verifier, { client_id: other.client_id })).json.error, 'invalid_grant', 'another client');
    const good = await exchange(codeA, a.verifier);
    assert.equal(good.status, 200);
    assert.equal(good.headers['cache-control'], 'no-store');
    assert.ok(good.json.expires_in <= 3600);
    assert.equal((await m.rpc(good.json.access_token, 'ping')).status, 200);
    // Used again: refused, and the connection made with it is taken back.
    assert.equal((await exchange(codeA, a.verifier)).json.error, 'invalid_grant');
    assert.equal((await m.rpc(good.json.access_token, 'ping')).status, 401);
    assert.equal(m.remote.store.grants().length, 0);

    const b = pkce();
    const codeB = await m.approved(client.client_id, b.challenge);
    now += 61_000;
    assert.equal((await exchange(codeB, b.verifier)).json.error, 'invalid_grant', 'expired');
    assert.equal((await m.token({ grant_type: 'password', client_id: client.client_id })).json.error, 'unsupported_grant_type');
    assert.equal((await m.token({ grant_type: 'authorization_code', client_id: 'nobody' })).status, 401);
  } finally { await m.close(); }
});

test('a confidential app must authenticate at the token endpoint', async () => {
  const m = await startRemoteManager();
  try {
    await m.allow();
    const client = (await m.register({ token_endpoint_auth_method: 'client_secret_basic' })).json;
    const p = pkce();
    const code = await m.approved(client.client_id, p.challenge);
    const fields = { grant_type: 'authorization_code', code, code_verifier: p.verifier, redirect_uri: CALLBACK };
    const basic = (secret: string) => ({ authorization: `Basic ${Buffer.from(`${client.client_id}:${secret}`).toString('base64')}` });
    const refused = await m.token(fields, basic('wrong'));
    assert.equal(refused.status, 401);
    assert.match(String(refused.headers['www-authenticate']), /^Basic/);
    assert.equal((await m.token({ ...fields, client_id: client.client_id })).status, 401);
    assert.equal((await m.token(fields, basic(client.client_secret))).status, 200);
  } finally { await m.close(); }
});

test('refresh tokens rotate; a refused refresh does not spend one; one used twice takes the connection back', async () => {
  const m = await startRemoteManager();
  try {
    const { client, tokens } = await m.connect(['sessions:read', 'sessions:control']);
    const refresh = (token: string, extra: Record<string, string> = {}) => m.token({ grant_type: 'refresh_token', refresh_token: token, client_id: client.client_id, ...extra });
    // Asking for more than the owner gave is refused, and the token is still good afterwards.
    assert.equal((await refresh(tokens.refresh_token, { scope: 'tasks:write' })).json.error, 'invalid_scope');
    assert.equal((await refresh(tokens.refresh_token, { scope: '' })).json.error, 'invalid_scope');
    const first = await refresh(tokens.refresh_token);
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.notEqual(first.json.refresh_token, tokens.refresh_token);
    assert.equal(first.json.scope, 'sessions:read sessions:control');
    const narrow = await refresh(first.json.refresh_token, { scope: 'sessions:read' });
    assert.equal(narrow.json.scope, 'sessions:read');
    const kept = JSON.stringify(m.hub.ctx.store.db.all('SELECT * FROM remote_refresh'));
    assert.ok(!kept.includes(narrow.json.refresh_token) && !kept.includes(tokens.refresh_token), 'only hashes are kept');
    // The first one again: someone copied it. The whole connection goes, newest tokens too.
    assert.equal((await refresh(tokens.refresh_token)).json.error, 'invalid_grant');
    assert.equal((await m.rpc(first.json.access_token, 'ping')).status, 401);
    assert.equal(m.remote.store.grants().length, 0);
  } finally { await m.close(); }
});

test('revocation takes back the connection a token belongs to', async () => {
  const m = await startRemoteManager();
  try {
    const revoke = (token: string, clientId: string) => call(m.port, 'POST', '/oauth/revoke', {
      headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token, client_id: clientId }).toString(),
    });
    const one = await m.connect();
    await m.allow();
    const other = (await m.register()).json;
    assert.equal((await revoke(one.tokens.refresh_token, other.client_id)).status, 200);
    assert.equal((await m.rpc(one.tokens.access_token, 'ping')).status, 200, 'another app cannot revoke it');
    assert.equal((await revoke('nothing-like-a-token', one.client.client_id)).status, 200);
    assert.equal((await revoke(one.tokens.refresh_token, one.client.client_id)).status, 200);
    assert.equal((await m.rpc(one.tokens.access_token, 'ping')).status, 401);
    const two = await m.connect();
    assert.equal((await revoke(two.tokens.access_token, two.client.client_id)).status, 200);
    assert.equal((await m.token({ grant_type: 'refresh_token', refresh_token: two.tokens.refresh_token, client_id: two.client.client_id })).json.error, 'invalid_grant');
  } finally { await m.close(); }
});
