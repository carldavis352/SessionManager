// Remote access's OAuth server: registration, the consent page, codes with PKCE, refresh tokens
// that rotate (and one used twice takes the connection back), and revocation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DASHBOARD_TOKEN } from './manager-server-helpers.ts';
import { CALLBACK, OWNER_PASSWORD, PUBLIC, call, pkce, startRemoteManager } from './remote-helpers.ts';

const approve = (scopes: string[] = ['sessions:read']): [string, string][] => [['decision', 'approve'], ['password', OWNER_PASSWORD], ...scopes.map(s => ['scope', s] as [string, string])];
const codeOf = (location: unknown) => new URL(String(location)).searchParams.get('code')!;

test('registration: only to allowed redirect hosts, secrets only for confidential apps, and it can be turned off', async () => {
  const m = await startRemoteManager();
  try {
    const ok = await m.register();
    assert.equal(ok.status, 201);
    assert.equal(typeof ok.json.client_id, 'string');
    assert.equal(ok.json.client_secret, undefined);
    assert.deepEqual(ok.json.redirect_uris, [CALLBACK]);
    const confidential = await m.register({ token_endpoint_auth_method: 'client_secret_post' });
    assert.equal(typeof confidential.json.client_secret, 'string');
    // Never kept as it is.
    assert.ok(!JSON.stringify(m.remote.store.clients()).includes(confidential.json.client_secret));
    for (const redirect_uris of [['https://evil.example.net/cb'], ['http://claude.ai/cb'], ['https://claude.ai/cb#x'], ['https://user:pw@claude.ai/cb'], [], 'https://claude.ai/cb']) {
      const res = await m.register({ redirect_uris });
      assert.equal(res.status, 400, JSON.stringify(redirect_uris));
      assert.equal(res.json.error, 'invalid_redirect_uri');
    }
    assert.equal((await m.register({ grant_types: ['client_credentials'] })).json.error, 'invalid_client_metadata');
    assert.equal((await m.register({ token_endpoint_auth_method: 'private_key_jwt' })).json.error, 'invalid_client_metadata');
    // The name is shown as data: no markup survives.
    const named = await m.register({ client_name: '<script>x</script>Claude\u0007' });
    assert.equal(named.json.client_name, 'scriptx/scriptClaude');
  } finally { await m.close(); }
  const closed = await startRemoteManager({ registration: false });
  try {
    const res = await closed.register();
    assert.equal(res.status, 403);
    const meta = await call(closed.port, 'GET', '/.well-known/oauth-authorization-server');
    assert.equal(meta.json.registration_endpoint, undefined);
    // The owner can still add an app under Access.
    const added = await closed.owner('POST', '/api/remote/clients', { name: 'ChatGPT', redirectUri: 'https://chatgpt.com/connector_platform_oauth_redirect' });
    assert.equal(added.status, 201);
    assert.equal(added.json.client.registeredBy, 'owner');
  } finally { await closed.close(); }
});

test('the consent page shows the app, where it goes back to and what it asks; it needs the owner', async () => {
  const m = await startRemoteManager();
  try {
    const client = (await m.register({ client_name: 'Claude' })).json;
    const { challenge } = pkce();
    const { page, request } = await m.ask(client.client_id, challenge, { scope: 'sessions:read sessions:control' });
    assert.equal(page.status, 200);
    assert.match(page.text, /Claude<\/span> asks/);
    assert.match(page.text, /<span class="host">claude\.ai<\/span>/);
    assert.match(page.text, /value="sessions:read" checked/);
    assert.match(page.text, /value="sessions:control" checked/);
    assert.doesNotMatch(page.text, /tasks:write/);
    assert.match(String(page.headers['content-security-policy']), /form-action 'self' https:\/\/claude\.ai/);
    assert.match(String(page.headers['content-security-policy']), /frame-ancestors 'none'/);
    // Without the owner's password: no code.
    const wrong = await m.decide(request!, [['decision', 'approve'], ['password', 'not-it'], ['scope', 'sessions:read']]);
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers.location, undefined);
    // From another page: refused.
    const forged = await m.decide(request!, approve(), { origin: 'https://evil.example.net' });
    assert.equal(forged.status, 403);
    // The dashboard token works too, as on the sign-in page; unticked scopes are not given.
    const ok = await m.decide(request!, [['decision', 'approve'], ['password', DASHBOARD_TOKEN], ['scope', 'sessions:read'], ['scope', 'tasks:write']]);
    assert.equal(ok.status, 303);
    const back = new URL(String(ok.headers.location));
    assert.equal(back.origin + back.pathname, CALLBACK);
    assert.equal(back.searchParams.get('state'), 'state-1');
    assert.equal(back.searchParams.get('iss'), PUBLIC);
    // Answered once only.
    assert.equal((await m.decide(request!, approve())).status, 400);
    // A browser signed in to the dashboard needs no password.
    const second = await m.ask(client.client_id, challenge);
    const cookieGrant = m.hub.tokens.issue('browser', 'Chrome on Windows').token;
    const signedIn = await call(m.port, 'GET', `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256' })}`, { headers: { cookie: `__Host-sm=${cookieGrant}` } });
    assert.match(signedIn.text, /You are signed in/);
    const viaCookie = await m.decide(second.request!, [['decision', 'approve'], ['scope', 'sessions:read']], { cookie: `__Host-sm=${cookieGrant}` });
    assert.equal(viaCookie.status, 303);
    // Denied: the app is told so.
    const third = await m.ask(client.client_id, challenge);
    const denied = await m.decide(third.request!, [['decision', 'deny']]);
    assert.equal(new URL(String(denied.headers.location)).searchParams.get('error'), 'access_denied');
    // Every decision is in the log.
    const outcomes = m.remote.store.calls().filter(c => c.call === 'consent').map(c => c.outcome);
    assert.deepEqual(outcomes.sort(), ['approved: sessions:read', 'approved: sessions:read', 'denied', 'refused: wrong password']);
  } finally { await m.close(); }
});

test('wrong requests: an unknown app or redirect is shown, never redirected; the rest go back with an error', async () => {
  const m = await startRemoteManager();
  try {
    const client = (await m.register()).json;
    const { challenge } = pkce();
    const unknown = await m.ask('no-such-client', challenge);
    assert.equal(unknown.page.status, 400);
    assert.equal(unknown.page.headers.location, undefined);
    const elsewhere = await m.ask(client.client_id, challenge, { redirect_uri: 'https://claude.ai/other' });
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
    const client = (await m.register()).json;
    const codeFor = async (challenge: string) => {
      const { request } = await m.ask(client.client_id, challenge);
      return codeOf((await m.decide(request!, approve())).headers.location);
    };
    const exchange = (code: string, verifier: string, extra: Record<string, string> = {}) =>
      m.token({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: CALLBACK, ...extra });

    const a = pkce();
    const codeA = await codeFor(a.challenge);
    assert.equal((await exchange(codeA, pkce().verifier)).json.error, 'invalid_grant', 'another verifier');
    assert.equal((await exchange(codeA, a.verifier, { redirect_uri: 'https://claude.ai/other' })).json.error, 'invalid_grant', 'another redirect');
    assert.equal((await exchange(codeA, a.verifier, { client_id: (await m.register()).json.client_id })).json.error, 'invalid_grant', 'another client');
    const good = await exchange(codeA, a.verifier);
    assert.equal(good.status, 200);
    assert.equal(good.headers['cache-control'], 'no-store');
    assert.equal(good.json.token_type, 'Bearer');
    assert.ok(good.json.expires_in <= 3600);
    assert.equal((await m.rpc(good.json.access_token, 'ping')).status, 200);
    // Used again: refused, and the connection made with it is taken back.
    assert.equal((await exchange(codeA, a.verifier)).json.error, 'invalid_grant');
    assert.equal((await m.rpc(good.json.access_token, 'ping')).status, 401);
    assert.equal(m.remote.store.grants().length, 0);

    const b = pkce();
    const codeB = await codeFor(b.challenge);
    now += 61_000;
    assert.equal((await exchange(codeB, b.verifier)).json.error, 'invalid_grant', 'expired');
    assert.equal((await m.token({ grant_type: 'password', client_id: client.client_id })).json.error, 'unsupported_grant_type');
    assert.equal((await m.token({ grant_type: 'authorization_code', client_id: 'nobody' })).status, 401);
  } finally { await m.close(); }
});

test('a confidential app must authenticate at the token endpoint', async () => {
  const m = await startRemoteManager();
  try {
    const client = (await m.register({ token_endpoint_auth_method: 'client_secret_basic' })).json;
    const p = pkce();
    const { request } = await m.ask(client.client_id, p.challenge);
    const code = codeOf((await m.decide(request!, approve())).headers.location);
    const fields = { grant_type: 'authorization_code', code, code_verifier: p.verifier, redirect_uri: CALLBACK };
    const basic = (secret: string) => ({ authorization: `Basic ${Buffer.from(`${client.client_id}:${secret}`).toString('base64')}` });
    const refused = await m.token(fields, basic('wrong'));
    assert.equal(refused.status, 401);
    assert.match(String(refused.headers['www-authenticate']), /^Basic/);
    assert.equal((await m.token({ ...fields, client_id: client.client_id })).status, 401);
    assert.equal((await m.token(fields, basic(client.client_secret))).status, 200);
  } finally { await m.close(); }
});

test('refresh tokens rotate; one used twice takes the connection back', async () => {
  const m = await startRemoteManager();
  try {
    const { client, tokens } = await m.connect(['sessions:read', 'sessions:control']);
    const refresh = (token: string, extra: Record<string, string> = {}) => m.token({ grant_type: 'refresh_token', refresh_token: token, client_id: client.client_id, ...extra });
    const first = await refresh(tokens.refresh_token);
    assert.equal(first.status, 200);
    assert.notEqual(first.json.refresh_token, tokens.refresh_token);
    assert.equal(first.json.scope, 'sessions:read sessions:control');
    // Narrower is fine; wider than the owner gave is not.
    const narrow = await refresh(first.json.refresh_token, { scope: 'sessions:read' });
    assert.equal(narrow.json.scope, 'sessions:read');
    assert.equal((await refresh(narrow.json.refresh_token, { scope: 'tasks:write' })).json.error, 'invalid_scope');
    // Only hashes are kept.
    const kept = JSON.stringify(m.hub.ctx.store.db.all('SELECT * FROM remote_refresh'));
    assert.ok(!kept.includes(narrow.json.refresh_token) && !kept.includes(tokens.refresh_token));
    // The first one again: someone copied it. The whole connection goes, newest tokens too.
    assert.equal((await refresh(tokens.refresh_token)).json.error, 'invalid_grant');
    assert.equal((await m.rpc(first.json.access_token, 'ping')).status, 401);
    assert.equal(m.remote.store.grants().length, 0);
    const calls = m.remote.store.calls();
    assert.ok(calls.some(c => /invalid_grant/.test(c.call)));
  } finally { await m.close(); }
});

test('revocation takes back the connection a token belongs to', async () => {
  const m = await startRemoteManager();
  try {
    const revoke = (token: string, clientId: string) => call(m.port, 'POST', '/oauth/revoke', {
      headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token, client_id: clientId }).toString(),
    });
    const one = await m.connect();
    // Another app cannot revoke it; an unknown token is no error.
    const other = (await m.register()).json;
    assert.equal((await revoke(one.tokens.refresh_token, other.client_id)).status, 200);
    assert.equal((await m.rpc(one.tokens.access_token, 'ping')).status, 200);
    assert.equal((await revoke('nothing-like-a-token', one.client.client_id)).status, 200);
    assert.equal((await revoke(one.tokens.refresh_token, one.client.client_id)).status, 200);
    assert.equal((await m.rpc(one.tokens.access_token, 'ping')).status, 401);
    // By its access token.
    const two = await m.connect();
    assert.equal((await revoke(two.tokens.access_token, two.client.client_id)).status, 200);
    assert.equal((await m.token({ grant_type: 'refresh_token', refresh_token: two.tokens.refresh_token, client_id: two.client.client_id })).json.error, 'invalid_grant');
  } finally { await m.close(); }
});
