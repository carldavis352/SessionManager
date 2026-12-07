// A reverse proxy on another computer (manager.json "trustedProxies"): its X-Forwarded-Proto, -Host
// and -For are believed only when the owner lists it; a proxy on this machine is believed as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { sameOrigin, secure, requestedHost } from '../src/manager/auth/grant.ts';
import { clientAddress, forwardedHostAllowed, fromProxy, Hosts, trustProxies } from '../src/manager/auth/hosts.ts';
import { createManagerServer } from '../src/manager/server.ts';
import { ConfigError, loadManagerConfig } from '../src/shared/config.ts';
import { inList, proxyList, proxyRange } from '../src/shared/proxies.ts';
import { makeHub } from './manager-helpers.ts';
import { DASHBOARD_TOKEN, WORKER_TOKEN } from './manager-server-helpers.ts';

const req = (peer: string, headers: Record<string, string> = {}) =>
  ({ socket: { remoteAddress: peer }, headers }) as unknown as IncomingMessage;

const viaProxy = { host: 'manager.example.com', origin: 'https://manager.example.com', 'x-forwarded-proto': 'https' };

test('addresses and ranges: IPv4, IPv6 and IPv4 written as IPv6; too wide, loopback and the rest refused', () => {
  for (const ok of ['192.168.1.5', '10.0.10.0/24', 'fd00::/16', '2001:db8::1', '100.64.0.0/10', '10.0.0.0/8', '::ffff:10.0.0.0/104']) assert.ok(proxyRange(ok), ok);
  for (const bad of [
    '', 'proxy.example.com', '10.0.10.0/33', '0.0.0.0/0', '::/0', '10.0.0.0/', '10.0.0.1/24/1', ' 10.0.0.1 x',
    // Wide enough to believe much of the internet, or every IPv4 address through IPv6.
    '0.0.0.0/1', '128.0.0.0/1', '10.0.0.0/7', '::/1', '::/80', '::/96', 'fd00::/8',
    // Loopback (believed already, X-Forwarded-For only with trustProxy), unspecified, a zone.
    '127.0.0.1', '127.0.0.0/8', '::1', '::ffff:127.0.0.1', '0.0.0.0', '::', 'fe80::1%eth0',
  ]) {
    assert.equal(proxyRange(bad), undefined, bad);
  }
  assert.ok(inList(proxyList(['::ffff:10.0.0.0/104']), '10.0.0.5'));
  assert.ok(!inList(proxyList(['::ffff:10.0.0.0/104']), '8.8.8.8'));
  const list = proxyList(['10.0.10.0/24', '192.168.1.5', 'fd00::/16']);
  assert.ok(inList(list, '10.0.10.200'));
  assert.ok(inList(list, '::ffff:10.0.10.7'), 'IPv4 on an IPv6 socket');
  assert.ok(inList(list, '192.168.1.5'));
  assert.ok(!inList(list, '192.168.1.6'));
  assert.ok(inList(list, 'fd00::42'));
  assert.ok(!inList(list, '10.0.11.1'));
  assert.ok(!inList(list, 'not an address'));
});

test('a proxy on another computer is believed only when listed', () => {
  try {
    // Not listed: as before, only this machine's proxy is believed.
    assert.equal(secure(req('192.168.1.5', viaProxy)), false);
    assert.equal(sameOrigin(req('192.168.1.5', viaProxy)), false, 'the "Not from this page" of the report');
    assert.equal(clientAddress(req('192.168.1.5', { 'x-forwarded-for': '198.51.100.7' })), '192.168.1.5');
    assert.equal(fromProxy(req('127.0.0.1')), true);

    trustProxies(['192.168.1.5', '10.0.10.0/24']);
    assert.equal(secure(req('192.168.1.5', viaProxy)), true);
    assert.equal(sameOrigin(req('192.168.1.5', viaProxy)), true);
    assert.equal(sameOrigin(req('::ffff:10.0.10.9', viaProxy)), true, 'a range, and IPv4 on an IPv6 socket');
    assert.equal(requestedHost(req('10.0.10.9', { host: '10.0.10.2:7400', 'x-forwarded-host': 'manager.example.com' })), 'manager.example.com');
    // Anyone else is not, whatever they say.
    assert.equal(secure(req('192.168.1.6', viaProxy)), false);
    assert.equal(sameOrigin(req('192.168.1.6', viaProxy)), false);
    assert.equal(requestedHost(req('192.168.1.6', { host: 'a.example', 'x-forwarded-host': 'manager.example.com' })), 'a.example');
    // A listed proxy saying plain http: the page is http, an https origin is another site.
    assert.equal(sameOrigin(req('192.168.1.5', { ...viaProxy, 'x-forwarded-proto': 'http' })), false);
    // A listed proxy that says nothing about the scheme is not taken for https (only this machine's may be).
    assert.equal(sameOrigin(req('192.168.1.5', { host: 'manager.example.com', origin: 'https://manager.example.com' })), false);
    assert.equal(sameOrigin(req('127.0.0.1', { host: 'manager.example.com', origin: 'https://manager.example.com' })), true);
  } finally {
    trustProxies(undefined);
  }
  assert.equal(secure(req('192.168.1.5', viaProxy)), false, 'emptied');
});

test('X-Forwarded-For: only with trustProxy, only real addresses, read past listed proxies; never for the remote listener', () => {
  const xff = (peer: string, value: string, trusted?: boolean, listedToo?: boolean) =>
    clientAddress(req(peer, { 'x-forwarded-for': value }), trusted, listedToo);
  try {
    trustProxies(['192.168.1.5', '10.0.10.0/24']);
    assert.equal(xff('192.168.1.5', '198.51.100.7', false), '192.168.1.5', 'listing a proxy does not by itself believe the client it names');
    assert.equal(xff('192.168.1.5', '198.51.100.7', true), '198.51.100.7');
    assert.equal(xff('192.168.1.5', '203.0.113.9, 198.51.100.7', true), '198.51.100.7', 'the one the proxy saw, not what the browser wrote');
    assert.equal(xff('192.168.1.5', '198.51.100.7, 10.0.10.3', true), '198.51.100.7', 'past another listed proxy');
    assert.equal(xff('192.168.1.5', 'not an address <b>', true), '192.168.1.5', 'junk is not a client');
    assert.equal(xff('192.168.1.5', '198.51.100.7, junk', true), '192.168.1.5');
    assert.equal(xff('192.168.1.6', '198.51.100.7', true), '192.168.1.6', 'an unlisted peer');
    assert.equal(xff('127.0.0.1', '198.51.100.7', false), '127.0.0.1', 'this machine\'s proxy, as before');
    assert.equal(xff('127.0.0.1', '198.51.100.7', true), '198.51.100.7');
    // The remote-access listener (its own trust rules) does not use the dashboard's list.
    assert.equal(xff('192.168.1.5', '198.51.100.7', true, false), '192.168.1.5');
    assert.equal(xff('192.168.1.5', '198.51.100.7', false, false), '192.168.1.5');
  } finally {
    trustProxies(undefined);
  }
});

test('a name a listed proxy forwards must be one the manager answers to; this machine\'s proxy is as before', () => {
  const hosts = new Hosts(['manager.example.com']);
  const asked = (peer: string, forwarded: string) => forwardedHostAllowed(req(peer, { host: '192.168.1.20:7400', 'x-forwarded-host': forwarded }), hosts);
  try {
    trustProxies(['192.168.1.5']);
    assert.equal(asked('192.168.1.5', 'manager.example.com'), true);
    assert.equal(asked('192.168.1.5', 'evil.example'), false);
    assert.equal(asked('192.168.1.6', 'evil.example'), true, 'unlisted: the header is not believed at all');
    assert.equal(asked('127.0.0.1', 'evil.example'), true, 'unchanged for a proxy on this machine');
  } finally {
    trustProxies(undefined);
  }
});

test('manager.json "trustedProxies" and SM_TRUSTED_PROXIES are checked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-proxies-'));
  const path = join(dir, 'manager.json');
  const base = { workerToken: WORKER_TOKEN, dashboardToken: DASHBOARD_TOKEN };
  try {
    writeFileSync(path, JSON.stringify(base));
    assert.equal((await loadManagerConfig(path, {})).trustedProxies, undefined, 'none by default');
    writeFileSync(path, JSON.stringify({ ...base, trustedProxies: ['10.0.10.0/24', '192.168.1.5'] }));
    assert.deepEqual((await loadManagerConfig(path, {})).trustedProxies, ['10.0.10.0/24', '192.168.1.5']);
    assert.deepEqual((await loadManagerConfig(path, { SM_TRUSTED_PROXIES: '192.168.1.5, fd00::/16' })).trustedProxies, ['192.168.1.5', 'fd00::/16']);
    writeFileSync(path, JSON.stringify({ ...base, trustedProxies: ['10.0.10.0/24', 'proxy.example.com', '0.0.0.0/0'] }));
    await assert.rejects(loadManagerConfig(path, {}), (e: Error) => e instanceof ConfigError && /proxy\.example\.com/.test(e.message) && /0\.0\.0\.0\/0/.test(e.message));
    writeFileSync(path, JSON.stringify({ ...base, trustedProxies: '10.0.10.0/24' }));
    await assert.rejects(loadManagerConfig(path, {}), /must be a list of addresses or ranges/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** This computer's own address on a network (not loopback), for a connection that does not come from loopback. */
const lanAddress = Object.values(networkInterfaces()).flat().find(a => a && a.family === 'IPv4' && !a.internal)?.address;

// The report's own steps over real sockets: the manager on a network address, a "proxy" on another
// address (this computer's own network address, so the connection is not loopback) that ends TLS and
// sends Host, Origin and X-Forwarded-Proto: https on to it.
test('signing in through a listed proxy on another address works; unlisted it is refused', { skip: !lanAddress && 'no network address here' }, async () => {
  const webDir = mkdtempSync(join(tmpdir(), 'sm-web-'));
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>app</title>');
  const hub = makeHub();
  const { server, close } = createManagerServer(hub, { workerToken: WORKER_TOKEN, dashboardToken: DASHBOARD_TOKEN, webDir, hosts: new Hosts(['manager.example.com']) });
  await new Promise<void>(resolve => server.listen(0, lanAddress, resolve));
  const port = (server.address() as AddressInfo).port;
  const send = (method: string, path: string, headers: Record<string, string>, body?: string) =>
    new Promise<{ status: number; headers: IncomingMessage['headers']; text: string }>((resolve, reject) => {
      const r = request({ host: lanAddress, port, method, path, headers: { ...viaProxy, ...headers } }, res => {
        let text = '';
        res.setEncoding('utf8').on('data', (c: string) => { text += c; }).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text }));
      });
      r.on('error', reject);
      r.end(body);
    });
  const signIn = () => send('POST', '/login', { 'content-type': 'application/x-www-form-urlencoded' }, new URLSearchParams({ password: DASHBOARD_TOKEN }).toString());
  try {
    const refused = await signIn();
    assert.equal(refused.status, 403);
    assert.match(refused.text, /Not from this page/);

    trustProxies([lanAddress!]);
    const signed = await signIn();
    assert.equal(signed.status, 303, signed.text);
    const cookie = String(signed.headers['set-cookie']);
    assert.match(cookie, /^__Host-sm=[\w.-]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+; Secure$/, 'the secure cookie: the browser is on https');
    const made = await send('POST', '/api/companies', { cookie: cookie.split(';')[0]!, 'content-type': 'application/json' }, JSON.stringify({ name: 'Acme Co' }));
    assert.equal(made.status, 201, made.text);
    // A name it does not answer to, forwarded by the listed proxy, is refused like a Host would be.
    const other = await send('POST', '/login', { host: `${lanAddress}:${port}`, 'x-forwarded-host': 'evil.example', origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' },
      new URLSearchParams({ password: DASHBOARD_TOKEN }).toString());
    assert.equal(other.status, 421, other.text);

    trustProxies(['203.0.113.0/24']);
    assert.equal((await signIn()).status, 403, 'a list without this proxy');
  } finally {
    trustProxies(undefined);
    await close();
    hub.close();
    rmSync(webDir, { recursive: true, force: true });
  }
});
