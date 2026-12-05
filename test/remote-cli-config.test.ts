// `session-manager remote …` and manager.json's "remote" block: off by default, checked when on,
// never plain http to the network, keys made at enable time (this account only), dry runs that
// write nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadManagerConfig } from '../src/shared/config.ts';
import { remoteSettings } from '../src/shared/remoteconfig.ts';
import { tempHome } from './cli-helpers.ts';
import { DASHBOARD_TOKEN, WORKER_TOKEN } from './manager-server-helpers.ts';

test('remote settings: off by default; problems keep it off and are said', () => {
  const off = remoteSettings(undefined);
  assert.equal(off.enabled, false);
  assert.equal(off.port, 7445);
  assert.equal(off.host, '0.0.0.0');
  assert.deepEqual(off.allowedRedirectUris, ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback', 'https://chatgpt.com/connector_platform_oauth_redirect']);
  assert.deepEqual(off.problems, []);
  // Incomplete but off: no problem.
  assert.deepEqual(remoteSettings({ publicUrl: 'https://session.example.com' }).problems, []);
  const ssl = process.platform === 'win32' ? 'C:/ssl/' : '/etc/ssl/';
  const on = remoteSettings({ enabled: true, publicUrl: 'https://Session.Example.com/', tls: { cert: `${ssl}session.pem`, key: `${ssl}session.key` } });
  assert.deepEqual(on.problems, []);
  assert.equal(on.publicUrl, 'https://session.example.com');
  const bad = remoteSettings({ enabled: 'yes', port: 70_000, publicUrl: 'http://session.example.com', tls: 'none', allowedRedirectUris: ['https://claude.ai:8443/cb'], rateLimit: { perMinute: 0 } });
  assert.equal(bad.enabled, false);
  assert.equal(bad.problems.length, 6, bad.problems.join('\n'));
  assert.match(remoteSettings({ enabled: true, publicUrl: 'https://session.example.com', tls: 'proxy' }).problems.join(), /on this machine only/);
  assert.deepEqual(remoteSettings({ enabled: true, publicUrl: 'https://session.example.com', tls: 'proxy', host: '127.0.0.1' }).problems, []);
});

test('remote enable writes manager.json and makes the keys; a dry run writes nothing', async () => {
  const t = tempHome();
  const dir = t.ctx.env.SM_DATA_DIR!;
  try {
    // No manager here yet.
    assert.equal(await t.run('remote', 'enable', '--public-url', 'https://session.example.com', '--proxy'), 2);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'manager.json');
    writeFileSync(file, JSON.stringify({ host: '127.0.0.1', port: 7410, workerToken: WORKER_TOKEN, dashboardToken: DASHBOARD_TOKEN }));
    const read = () => JSON.parse(readFileSync(file, 'utf8'));

    assert.equal(await t.run('remote', 'enable', '--public-url', 'https://session.example.com', '--proxy', '--dry-run'), 0);
    assert.match(t.said(), /Would update/);
    assert.equal(read().remote, undefined);
    assert.ok(!existsSync(join(dir, 'remote', 'keys.json')));

    // Refused: no TLS said, plain http to the network, a public address that is not https.
    assert.equal(await t.run('remote', 'enable', '--public-url', 'https://session.example.com'), 2);
    assert.equal(await t.run('remote', 'enable', '--public-url', 'https://session.example.com', '--proxy', '--host', '0.0.0.0'), 2);
    assert.equal(await t.run('remote', 'enable', '--public-url', 'http://session.example.com', '--proxy'), 2);
    assert.equal(await t.run('remote', 'enable', '--public-url', 'https://session.example.com', '--tls-cert', join(dir, 'none.pem'), '--tls-key', join(dir, 'none.key')), 2);
    assert.equal(read().remote, undefined);

    assert.equal(await t.run('remote', 'enable', '--public-url', 'https://session.example.com', '--proxy', '--port', '7446', '--redirect-uris', 'https://claude.ai/api/mcp/auth_callback,https://chatgpt.com/connector_platform_oauth_redirect', '--trust-proxy'), 0);
    const remote = read().remote;
    assert.deepEqual(remote, {
      enabled: true, publicUrl: 'https://session.example.com', tls: 'proxy', host: '127.0.0.1', port: 7446, trustProxy: true, allowedRedirectUris: ['https://claude.ai/api/mcp/auth_callback', 'https://chatgpt.com/connector_platform_oauth_redirect'],
    });
    assert.equal(read().dashboardToken, DASHBOARD_TOKEN, 'the rest of manager.json is kept');
    const keys = join(dir, 'remote', 'keys.json');
    assert.ok(existsSync(keys));
    if (process.platform !== 'win32') assert.equal(statSync(keys).mode & 0o777, 0o600);
    assert.match(t.said(), /EXPERIMENTAL/);
    // And the manager reads it as on, with no problems.
    const config = await loadManagerConfig(file, { SM_DATA_DIR: dir });
    assert.equal(config.remote?.enabled, true);
    assert.deepEqual(config.remote?.problems, []);

    // Own certificate files: listening on the network is fine then.
    const cert = join(dir, 'cert.pem');
    const key = join(dir, 'key.pem');
    writeFileSync(cert, 'certificate');
    writeFileSync(key, 'key');
    assert.equal(await t.run('remote', 'enable', '--tls-cert', cert, '--tls-key', key, '--host', '0.0.0.0'), 0);
    assert.deepEqual(read().remote.tls, { cert, key });

    const before = readFileSync(keys, 'utf8');
    assert.equal(await t.run('remote', 'rotate-keys', '--dry-run'), 0);
    assert.equal(readFileSync(keys, 'utf8'), before);
    assert.equal(await t.run('remote', 'rotate-keys'), 0);
    assert.equal(JSON.parse(readFileSync(keys, 'utf8')).keys.length, 2);

    t.lines.length = 0;
    assert.equal(await t.run('remote', 'status'), 0);
    assert.match(t.said(), /Remote access \(experimental\): on/);
    assert.match(t.said(), /https:\/\/session\.example\.com\/mcp/);
    assert.match(t.said(), /signing keys: 2/);
    assert.doesNotMatch(t.said(), new RegExp(DASHBOARD_TOKEN));

    assert.equal(await t.run('remote', 'disable', '--dry-run'), 0);
    assert.equal(read().remote.enabled, true);
    assert.equal(await t.run('remote', 'disable'), 0);
    assert.equal(read().remote.enabled, false);
    assert.equal(read().remote.publicUrl, 'https://session.example.com');
    assert.equal(await t.run('remote', 'nonsense'), 2);
  } finally { t.cleanup(); }
});
