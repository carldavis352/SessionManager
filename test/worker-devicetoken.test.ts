// The worker's own device token: kept privately, used for every connect, and dropped when the
// manager no longer knows it, so the worker connects with the shared token and waits to be approved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { ManagerConnection } from '../src/worker/connection.ts';
import { DeviceToken } from '../src/worker/devicetoken.ts';
import { until } from './helpers.ts';

const SHARED = ['shared', 'enrollment', 'for', 'tests'].join('-');
const OWN = ['smd', 'own', 'device', 'value'].join('_');

test('a device token is kept for this account only, read back, and cleared', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-devtoken-')));
  try {
    const t = new DeviceToken(dir);
    assert.equal(await t.load(), undefined);
    await t.save(OWN, 'linux');
    assert.equal(t.current, OWN);
    assert.equal(readFileSync(join(dir, 'device', 'token'), 'utf8').trim(), OWN);
    if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'device', 'token')).mode & 0o777, 0o600);
    assert.equal(await new DeviceToken(dir).load(), OWN);
    await t.clear();
    assert.equal(t.current, undefined);
    assert.equal(await new DeviceToken(dir).load(), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a device token the manager refuses is dropped, and the shared token is used at once', async () => {
  const seen: string[] = [];
  const wss = new WebSocketServer({
    host: '127.0.0.1', port: 0,
    verifyClient: (info, done) => {
      const token = String(info.req.headers.authorization).replace('Bearer ', '');
      seen.push(token);
      done(token === SHARED, 401);
    },
  });
  await new Promise<void>(resolve => wss.once('listening', () => resolve()));
  let own: string | undefined = OWN;
  const c = new ManagerConnection({
    url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/worker`,
    token: () => own ?? SHARED,
    onRejected: () => (own ? (own = undefined, true) : false),
    hello: async () => ({ type: 'hello', device: { id: 'dev-1', name: 'workstation', hostname: 'workstation', platform: 'linux', arch: 'x64', clis: [], roots: [] }, sessions: [] }),
    onMessage: () => {}, log: () => {}, minBackoffMs: 20, rejectedBackoffMs: 60_000,
  });
  try {
    c.start();
    await until(() => c.connected, 3_000);
    assert.deepEqual(seen, [OWN, SHARED]);
  } finally {
    c.stop();
    await new Promise<void>(resolve => wss.close(() => resolve()));
  }
});
