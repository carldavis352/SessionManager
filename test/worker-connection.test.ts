// The worker's link to the manager: hello first, every message checked before use, no compression,
// and a rejected token retried slowly and logged once. A local WebSocket server stands in for the
// manager (loopback only, a free port).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import type { ManagerMessage, WorkerMessage } from '../src/shared/protocol/index.ts';
import { ManagerConnection, createTailnetLookup } from '../src/worker/connection.ts';

const hello: WorkerMessage = {
  type: 'hello',
  device: { id: 'dev-1', name: 'workstation', hostname: 'workstation', platform: 'linux', arch: 'x64', clis: [], roots: ['/home/alex/projects'] },
  sessions: [],
  heads: {},
};

async function server(verify?: (token: string | undefined) => boolean) {
  const wss = new WebSocketServer({
    host: '127.0.0.1', port: 0,
    verifyClient: (info, done) => done(verify ? verify(info.req.headers.authorization) : true, 401),
  });
  await new Promise<void>(resolve => wss.once('listening', () => resolve()));
  const url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/worker`;
  return { wss, url, close: () => new Promise<void>(resolve => { for (const c of wss.clients) c.terminate(); wss.close(() => resolve()); }) };
}

const until = async (check: () => boolean, ms = 3_000) => {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('Timed out');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

test('hello goes first with the token; checked messages are handed on, refused ones answered', async () => {
  const s = await server(token => token === 'Bearer worker-token-for-tests');
  const got: ManagerMessage[] = [];
  const logs: string[] = [];
  let peer: WebSocket | undefined;
  const fromWorker: any[] = [];
  let extensions: string | undefined = 'unset';
  s.wss.on('connection', (ws, req) => {
    peer = ws;
    extensions = req.headers['sec-websocket-extensions'];
    ws.on('message', raw => fromWorker.push(JSON.parse(String(raw))));
  });
  const c = new ManagerConnection({ url: s.url, token: 'worker-token-for-tests', hello: async () => hello, onMessage: m => got.push(m), log: l => logs.push(l) });
  try {
    c.start();
    await until(() => fromWorker.length > 0);
    assert.equal(fromWorker[0].type, 'hello');
    assert.equal(extensions, undefined, 'no permessage-deflate offered');
    assert.ok(c.connected);
    peer!.send(JSON.stringify({ type: 'resize', sessionId: 's1', cols: 100, rows: 30 }));
    peer!.send(JSON.stringify({ type: 'resize', sessionId: 's1', cols: 100_000, rows: 30 }));
    peer!.send(JSON.stringify({ type: 'stop', requestId: 'r9', sessionId: '' }));
    peer!.send('not json');
    await until(() => fromWorker.some(m => m.type === 'reply'));
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(got, [{ type: 'resize', sessionId: 's1', cols: 100, rows: 30 }]);
    const reply = fromWorker.find(m => m.type === 'reply');
    assert.equal(reply.requestId, 'r9');
    assert.equal(reply.ok, false);
    assert.match(reply.error, /sessionId/);
    assert.ok(logs.some(l => /Refused a message/.test(l)));
    assert.ok(!logs.some(l => l.includes('100000')), 'the frame itself is never logged');
    assert.ok(c.send({ type: 'gone', sessionId: 's1' }));
    await until(() => fromWorker.some(m => m.type === 'gone'));
  } finally {
    c.stop();
    await s.close();
  }
});

test('a rejected token is retried slowly and logged once', async () => {
  const s = await server(() => false);
  const logs: string[] = [];
  const c = new ManagerConnection({
    url: s.url, token: 'wrong', hello: async () => hello, onMessage: () => {}, log: l => logs.push(l), rejectedBackoffMs: 30, minBackoffMs: 10,
  });
  try {
    c.start();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(c.connected, false);
    assert.equal(logs.filter(l => /rejected the worker token/.test(l)).length, 1);
  } finally {
    c.stop();
    await s.close();
  }
});

test('a manager that is not up yet is reached once it is, with backoff', async () => {
  const s = await server();
  const url = s.url;
  await s.close();
  const logs: string[] = [];
  const c = new ManagerConnection({ url, token: 't', hello: async () => hello, onMessage: () => {}, log: l => logs.push(l), minBackoffMs: 20, maxBackoffMs: 40 });
  try {
    c.start();
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(logs.filter(l => /Cannot reach/.test(l)).length, 1, 'the same problem is logged once');
    const port = Number(new URL(url).port);
    const wss = new WebSocketServer({ host: '127.0.0.1', port });
    try {
      await until(() => c.connected);
    } finally {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>(resolve => wss.close(() => resolve()));
    }
  } finally {
    c.stop();
  }
});

test('a name DNS does not know yet is looked up in Tailscale', async () => {
  const lookup = createTailnetLookup({
    dns: ((_host: string, _options: unknown, cb: (err: Error | null) => void) => cb(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }))) as any,
    status: async () => ({ devices: [{ name: 'manager', dnsName: 'manager.example.ts.net', ip: '100.64.0.10', os: 'linux', online: true }] }),
  });
  const address = await new Promise((resolve, reject) => lookup('manager.example.ts.net', {}, (err, addr) => (err ? reject(err) : resolve(addr))));
  assert.equal(address, '100.64.0.10');
  await assert.rejects(new Promise((resolve, reject) => lookup('elsewhere.example.ts.net', {}, (err, addr) => (err ? reject(err) : resolve(addr)))));
});

test('pongs sent unasked do not keep a link alive that never answers our pings', async () => {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, autoPong: false });
  await new Promise<void>(resolve => wss.once('listening', () => resolve()));
  const url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/worker`;
  let connections = 0;
  const timers: ReturnType<typeof setInterval>[] = [];
  wss.on('connection', ws => {
    connections++;
    // Never answers a ping, but keeps sending pongs of its own.
    timers.push(setInterval(() => ws.pong(Buffer.from('unasked')), 10));
  });
  const logs: string[] = [];
  const c = new ManagerConnection({ url, token: 't', hello: async () => hello, onMessage: () => {}, log: l => logs.push(l), heartbeatMs: 50, minBackoffMs: 10 });
  try {
    c.start();
    await until(() => connections >= 2, 3_000);
    assert.ok(logs.some(l => /Disconnected/.test(l)), 'the silent link was dropped and dialled again');
  } finally {
    c.stop();
    for (const t of timers) clearInterval(t);
    await new Promise<void>(resolve => { for (const ws of wss.clients) ws.terminate(); wss.close(() => resolve()); });
  }
});

test('a manager that answers our pings keeps the link', async () => {
  const s = await server();
  let connections = 0;
  s.wss.on('connection', () => { connections++; });
  const c = new ManagerConnection({ url: s.url, token: 't', hello: async () => hello, onMessage: () => {}, log: () => {}, heartbeatMs: 30 });
  try {
    c.start();
    await until(() => c.connected);
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal(connections, 1);
    assert.ok(c.connected);
  } finally {
    c.stop();
    await s.close();
  }
});
