// Requests that start processes or read much run a few of a kind at a time; a burst past a bounded
// line is refused, and keystrokes are never held.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkerMessage } from '../src/shared/protocol/index.ts';
import { createHandler } from '../src/worker/handlers.ts';
import { Limiter } from '../src/worker/limits.ts';
import { until } from './helpers.ts';

test('a few of a kind run at once, more wait their turn, and past the line they are refused', async () => {
  const limiter = new Limiter({ fork: 2 }, { maxWaiting: 3 });
  let running = 0;
  let most = 0;
  const releases: (() => void)[] = [];
  const work = () => new Promise<string>(resolve => {
    running++;
    most = Math.max(most, running);
    releases.push(() => { running--; resolve('done'); });
  });
  const runs = Array.from({ length: 6 }, () => limiter.run('fork', work).catch((e: Error) => e.message));
  await until(() => running === 2);
  assert.equal(running, 2);
  assert.match(await runs[5]!, /busy/, 'the sixth is past two running and three waiting');
  // Each release lets the next one in line start; wait for it to, then let it go.
  for (let i = 0; i < 5; i++) {
    await until(() => releases.length > 0);
    releases.shift()!();
  }
  assert.deepEqual(await Promise.all(runs.slice(0, 5)), ['done', 'done', 'done', 'done', 'done']);
  assert.equal(most, 2);
  // A kind with no limit is never held.
  assert.equal(await limiter.run('input', () => 'now'), 'now');
});

test('the handler limits heavy requests such as Check now, and answers each', async () => {
  const sent: WorkerMessage[] = [];
  let checks = 0;
  let release: () => void = () => {};
  const handle = createHandler({
    home: '/home/alex', roots: [], uploadFolder: '/home/alex/Downloads', sessionTools: false, sessions: {} as any, tools: {} as any,
    clis: () => [], send: m => sent.push(m), log: () => {}, limiter: new Limiter({ checkClis: 1 }, { maxWaiting: 1 }),
    checkNow: () => { checks++; return new Promise<void>(resolve => { release = resolve; }); },
  });
  for (const requestId of ['r1', 'r2', 'r3']) handle({ type: 'checkClis', requestId });
  await until(() => checks === 1 && sent.some(m => m.type === 'reply' && m.requestId === 'r3'));
  assert.equal(checks, 1);
  assert.match((sent.find(m => m.type === 'reply' && m.requestId === 'r3') as any).error, /busy/);
  release();
  await until(() => checks === 2);
  release();
  await until(() => sent.filter(m => m.type === 'reply' && (m as any).ok).length === 2);
  assert.deepEqual(sent.filter(m => m.type === 'reply' && (m as any).ok).map(m => (m as any).requestId), ['r1', 'r2']);
});

test('a request that takes too long is answered with an error and gives its turn to the next', async () => {
  const limiter = new Limiter({ chat: 1 }, { timeoutMs: 40 });
  const stuck = limiter.run('chat', () => new Promise<string>(() => {}));
  const next = limiter.run('chat', () => 'read');
  await assert.rejects(stuck, /longer than/);
  assert.equal(await next, 'read');
  // A kind with a longer limit of its own keeps it.
  const slow = new Limiter({ fork: 1 }, { timeoutMs: 10, timeouts: { fork: 200 } });
  assert.equal(await slow.run('fork', () => new Promise<string>(resolve => setTimeout(() => resolve('forked'), 50))), 'forked');
});
