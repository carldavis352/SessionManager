// The remote access listener: only /mcp, the .well-known documents, /oauth/* and the consent page;
// never the dashboard, its API or its sockets. Only the public address's host, TLS or a proxy on
// this machine (never plain http to the network), rate limits, small bodies, strict headers, and
// only the CORS an MCP client needs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { RemoteAccess } from '../src/manager/remote/index.ts';
import { startRemote } from '../src/manager/remote/start.ts';
import { remoteSettings } from '../src/shared/remoteconfig.ts';
import { DASHBOARD_TOKEN, WORKER_TOKEN } from './manager-server-helpers.ts';
import { makeHub } from './manager-helpers.ts';
import { PUBLIC, call, noRestrict, startRemoteManager } from './remote-helpers.ts';

test('it serves the metadata documents, and never the dashboard, its API or its sockets', async () => {
  const m = await startRemoteManager();
  try {
    const prm = await call(m.port, 'GET', '/.well-known/oauth-protected-resource/mcp');
    assert.equal(prm.status, 200);
    assert.deepEqual(prm.json.authorization_servers, [PUBLIC]);
    assert.equal(prm.json.resource, `${PUBLIC}/mcp`);
    assert.deepEqual((await call(m.port, 'GET', '/.well-known/oauth-protected-resource')).json, prm.json);
    const as = await call(m.port, 'GET', '/.well-known/oauth-authorization-server');
    assert.equal(as.json.issuer, PUBLIC);
    assert.deepEqual(as.json.code_challenge_methods_supported, ['S256']);
    assert.equal(as.json.token_endpoint, `${PUBLIC}/oauth/token`);
    assert.equal(as.json.revocation_endpoint, `${PUBLIC}/oauth/revoke`);
    assert.equal(as.headers['access-control-allow-origin'], undefined, 'no CORS header without an Origin');
    assert.equal((await call(m.port, 'GET', '/oauth/consent.css')).status, 200);

    // Whatever token comes with it: nothing of the dashboard is here.
    for (const path of ['/', '/api/state', '/api/access', '/api/remote', '/login', '/sessions', '/index.html', '/style.css', '/ui', '/worker', '/mcp/../api/state', '/.well-known/openid-configuration']) {
      for (const headers of [{}, { authorization: `Bearer ${DASHBOARD_TOKEN}` }] as Record<string, string>[]) {
        const res = await call(m.port, 'GET', path, { headers });
        assert.equal(res.status, 404, `${path} ${JSON.stringify(headers)}`);
      }
    }
    assert.equal((await call(m.port, 'POST', '/login', { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `password=${DASHBOARD_TOKEN}` })).status, 404);
    for (const [path, token] of [['/worker', WORKER_TOKEN], ['/ui', DASHBOARD_TOKEN]] as const) {
      const ws = new WebSocket(`ws://127.0.0.1:${m.port}${path}`, { headers: { host: 'session.example.com', authorization: `Bearer ${token}` } });
      const outcome = await new Promise<string>(resolve => {
        ws.once('open', () => resolve('open'));
        ws.once('error', () => resolve('refused'));
        ws.once('unexpected-response', () => resolve('refused'));
      });
      assert.equal(outcome, 'refused', path);
      ws.terminate();
    }
  } finally { await m.close(); }
});

test('only the public address\'s host is answered', async () => {
  const m = await startRemoteManager();
  try {
    const path = '/.well-known/oauth-authorization-server';
    assert.equal((await call(m.port, 'GET', path, { host: 'session.example.com:443' })).status, 200);
    for (const host of ['127.0.0.1', `127.0.0.1:${m.port}`, 'localhost', 'evil.example.net', 'session.example.com.evil.example.net', 'session.example.com:8443', '']) {
      assert.equal((await call(m.port, 'GET', path, { host })).status, 421, host);
    }
    // X-Forwarded-Host is not believed unless the proxy is trusted.
    assert.equal((await call(m.port, 'GET', path, { host: 'evil.example.net', headers: { 'x-forwarded-host': 'session.example.com' } })).status, 421);
  } finally { await m.close(); }
  const proxied = await startRemoteManager({ trustProxy: true });
  try {
    const path = '/.well-known/oauth-authorization-server';
    assert.equal((await call(proxied.port, 'GET', path, { host: '127.0.0.1', headers: { 'x-forwarded-host': 'session.example.com', 'x-forwarded-proto': 'https' } })).status, 200);
    // A proxy that says the request came over plain http: refused.
    assert.equal((await call(proxied.port, 'GET', path, { headers: { 'x-forwarded-proto': 'http' } })).status, 403);
  } finally { await proxied.close(); }
});

test('security headers and CORS: what an MCP client needs, nothing more', async () => {
  const m = await startRemoteManager();
  try {
    const res = await call(m.port, 'GET', '/.well-known/oauth-protected-resource', { headers: { origin: 'https://anywhere.example.org' } });
    assert.equal(res.headers['access-control-allow-origin'], '*');
    assert.match(String(res.headers['strict-transport-security']), /max-age=/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['x-frame-options'], 'DENY');
    assert.equal(res.headers['cache-control'], 'no-store');
    // /mcp from an app's own origin: allowed, never with credentials.
    const pre = await call(m.port, 'OPTIONS', '/mcp', { headers: { origin: 'https://claude.ai', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, content-type, mcp-protocol-version' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers['access-control-allow-origin'], 'https://claude.ai');
    assert.match(String(pre.headers['access-control-allow-headers']), /mcp-protocol-version/);
    assert.equal(pre.headers['access-control-allow-credentials'], undefined);
    // From any other site (DNS rebinding, a page in the owner's browser): refused.
    assert.equal((await call(m.port, 'OPTIONS', '/mcp', { headers: { origin: 'https://evil.example.net' } })).status, 403);
    const { tokens } = await m.connect(['sessions:read']);
    assert.equal((await m.rpc(tokens.access_token, 'ping', undefined, { origin: 'https://evil.example.net' })).status, 403);
    assert.equal((await m.rpc(tokens.access_token, 'ping', undefined, { origin: 'https://claude.ai' })).status, 200);
    assert.equal((await call(m.port, 'POST', '/oauth/token', { headers: { origin: 'https://evil.example.net', 'content-type': 'application/x-www-form-urlencoded' }, body: '' })).status, 403);
  } finally { await m.close(); }
});

test('rate limits per address and per connection; bodies are small', async () => {
  const m = await startRemoteManager({ rateLimit: { perMinute: 1000, perClientPerMinute: 5 } });
  try {
    const { tokens } = await m.connect(['sessions:read']);
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await m.rpc(tokens.access_token, 'ping')).status);
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429]);
    const limited = await m.rpc(tokens.access_token, 'ping');
    assert.ok(Number(limited.headers['retry-after']) >= 1);
    // Another connection has its own count.
    const other = await m.connect(['sessions:read']);
    assert.equal((await m.rpc(other.tokens.access_token, 'ping')).status, 200);
    const big = await call(m.port, 'POST', '/mcp', {
      headers: { authorization: `Bearer ${other.tokens.access_token}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(1_100_000) } }),
    });
    assert.equal(big.status, 413);
    await m.allow();
    assert.equal((await m.register({ client_name: 'x'.repeat(20_000) })).status, 413);
  } finally { await m.close(); }
  const tight = await startRemoteManager({ rateLimit: { perMinute: 3, perClientPerMinute: 60 } });
  try {
    const path = '/.well-known/oauth-authorization-server';
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await call(tight.port, 'GET', path)).status);
    assert.deepEqual(statuses, [200, 200, 200, 429]);
  } finally { await tight.close(); }
});

test('it never starts plain http on the network, nor without a public https address or readable certificates', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-remote-start-')));
  const hub = makeHub();
  try {
    const attempt = (over: Record<string, unknown>) => {
      const config = { ...remoteSettings({ enabled: true, host: '127.0.0.1', publicUrl: PUBLIC, tls: 'proxy', ...over }), port: 0 };
      return startRemote(new RemoteAccess(hub, config), config, { dataDir: dir, log: () => {}, restrict: noRestrict });
    };
    await assert.rejects(attempt({ host: '0.0.0.0' }), /on this machine only/);
    await assert.rejects(attempt({ host: '100.64.0.10' }), /on this machine only/);
    await assert.rejects(attempt({ tls: undefined }), /"remote.tls" is missing/);
    await assert.rejects(attempt({ publicUrl: 'http://session.example.com' }), /must start with https/);
    await assert.rejects(attempt({ publicUrl: undefined }), /publicUrl" is missing/);
    await assert.rejects(attempt({ publicUrl: 'https://session.example.com/sm' }), /no path/);
    await assert.rejects(attempt({ host: '0.0.0.0', tls: { cert: join(dir, 'missing.pem'), key: join(dir, 'missing.key') } }), /cannot read its certificate files/);
    await assert.rejects(attempt({ tls: { cert: 'cert.pem', key: 'key.pem' } }), /full path/);
  } finally {
    hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('with certificate files it serves https itself (when openssl is here to make one)', async t => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-remote-tls-')));
  const cert = join(dir, 'cert.pem');
  const key = join(dir, 'key.pem');
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
    '-subj', '/CN=session.example.com', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  if (made.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    return t.skip('openssl is not available');
  }
  const hub = makeHub();
  // trustProxy is for 'proxy' mode only: with its own TLS, X-Forwarded-Host is never believed.
  const config = { ...remoteSettings({ enabled: true, host: '127.0.0.1', publicUrl: PUBLIC, tls: { cert, key }, trustProxy: true }), port: 0 };
  const listener = await startRemote(new RemoteAccess(hub, config), config, { dataDir: dir, log: () => {}, restrict: noRestrict });
  try {
    const status = (headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: listener.port, path: '/.well-known/oauth-authorization-server', servername: 'session.example.com',
        headers, rejectUnauthorized: false }, res => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on('error', reject);
      req.end();
    });
    assert.equal(await status({ host: 'session.example.com' }), 200);
    assert.equal(await status({ host: 'evil.example.net', 'x-forwarded-host': 'session.example.com' }), 421);
  } finally {
    await listener.close();
    hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
