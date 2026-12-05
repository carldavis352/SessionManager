// What the worker sends minds the socket's backlog: output is held and joined while it is backed up,
// and past a bounded tail it is dropped for a fresh snapshot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Outbox } from '../src/worker/outbox.ts';
import { until } from './helpers.ts';

function fakeSocket() {
  const sent: any[] = [];
  return { sent, bufferedAmount: 0, send(data: string) { sent.push(JSON.parse(data)); } };
}
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('output goes straight out while the socket keeps up', () => {
  const socket = fakeSocket();
  const box = new Outbox(socket, () => undefined);
  box.send({ type: 'output', sessionId: 's1', data: 'hello', end: 5 });
  box.send({ type: 'session', session: { id: 's1' } as any });
  assert.deepEqual(socket.sent.map(m => m.type), ['output', 'session']);
  assert.equal(socket.sent[0].end, 5);
  box.close();
});

test('output is held and joined while the socket is backed up, then sent once', async () => {
  const socket = fakeSocket();
  const box = new Outbox(socket, () => undefined, { highWater: 100, lowWater: 50, checkMs: 5 });
  socket.bufferedAmount = 500;
  box.send({ type: 'output', sessionId: 's1', data: 'a', end: 1 });
  box.send({ type: 'output', sessionId: 's1', data: 'b', end: 2 });
  box.send({ type: 'activity', sessionId: 's1', at: 'now' });
  assert.deepEqual(socket.sent.map(m => m.type), ['activity'], 'small messages are not held');
  assert.equal(box.holding, 1);
  await wait(20);
  assert.equal(socket.sent.length, 1, 'still backed up');
  socket.bufferedAmount = 0;
  await until(() => box.holding === 0);
  assert.deepEqual(socket.sent.at(-1), { type: 'output', sessionId: 's1', data: 'ab', end: 2 });
  assert.equal(box.holding, 0);
  box.close();
});

test('too much held output is dropped for a fresh snapshot', async () => {
  const socket = fakeSocket();
  let asked = 0;
  const box = new Outbox(socket, id => { asked++; return { data: `screen of ${id}`, end: 9_999 }; }, { highWater: 10, lowWater: 5, tailMax: 100, checkMs: 5 });
  socket.bufferedAmount = 50;
  for (let i = 0; i < 50; i++) box.send({ type: 'output', sessionId: 's1', data: 'x'.repeat(10), end: (i + 1) * 10 });
  socket.bufferedAmount = 0;
  await until(() => socket.sent.length > 0);
  assert.equal(asked, 1);
  assert.deepEqual(socket.sent, [{ type: 'snapshot', sessionId: 's1', data: 'screen of s1', end: 9_999 }]);
  box.close();
});

test('a snapshot replaces the output held before it', async () => {
  const socket = fakeSocket();
  const box = new Outbox(socket, () => undefined, { highWater: 10, lowWater: 5, checkMs: 5 });
  socket.bufferedAmount = 50;
  box.send({ type: 'output', sessionId: 's1', data: 'old', end: 3 });
  socket.bufferedAmount = 0;
  box.send({ type: 'snapshot', sessionId: 's1', data: 'fresh', end: 3 });
  await wait(20); // the held output is let go; nothing else may follow the snapshot
  assert.deepEqual(socket.sent, [{ type: 'snapshot', sessionId: 's1', data: 'fresh', end: 3 }]);
  box.close();
});

test('a large reply waits while the link is backed up, and what follows waits behind it in order', async () => {
  const socket = fakeSocket();
  const box = new Outbox(socket, () => undefined, { highWater: 100, lowWater: 50, checkMs: 5 });
  socket.bufferedAmount = 500;
  const big = 'x'.repeat(10_000);
  box.send({ type: 'reply', requestId: 'r1', ok: true, text: big });
  box.send({ type: 'activity', sessionId: 's1', at: 'now' });
  assert.equal(socket.sent.length, 0, 'nothing overtakes the waiting reply');
  assert.equal(box.waiting, 2);
  socket.bufferedAmount = 0;
  await until(() => socket.sent.length === 2);
  assert.deepEqual(socket.sent.map(m => m.type), ['reply', 'activity']);
  box.close();
});

test('a line that keeps growing gives the link up instead of holding without end', () => {
  const socket = fakeSocket();
  let gaveUp = 0;
  const box = new Outbox(socket, () => undefined, { highWater: 100, lineMax: 50_000 }, () => { gaveUp++; });
  socket.bufferedAmount = 500;
  for (let i = 0; i < 10; i++) box.send({ type: 'reply', requestId: `r${i}`, ok: true, text: 'x'.repeat(10_000) });
  assert.equal(gaveUp, 1);
  assert.equal(box.waiting, 0);
  box.close();
});
