// Load: a worker in another process floods 12 sessions with terminal output while a page types
// into one of them. Each keystroke's echo must come back quickly (it goes to the worker ahead of
// everything else, and its echo reaches only the page showing that session), and the manager's
// event loop must stay responsive. This is the terminal freeze the rewrite set out to remove.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { decodeFrame } from '../src/shared/protocol/frames.ts';
import { until, wait } from './manager-helpers.ts';
import { WORKER_TOKEN, signIn, socketPage, startServer } from './manager-server-helpers.ts';

const SESSIONS = 12;
const BYTES_PER_BATCH = 3_000; // per session every 16 ms: about 2.2 MB/s in all
const KEYSTROKES = 150;
const KEY_EVERY_MS = 20;

const percentile = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]!;

test('keystrokes echo within 50 ms (p99) and the event loop stays under 50 ms (p99) while 12 sessions flood output', { timeout: 60_000 }, async () => {
  const s = await startServer({ askEveryMs: 250, checkEveryMs: 5_000 });
  const script = fileURLToPath(new URL('./fixtures/flood-worker.ts', import.meta.url));
  const child = spawn(process.execPath, [script, String(s.port), WORKER_TOKEN, String(SESSIONS), String(BYTES_PER_BATCH)], { stdio: 'ignore' });
  try {
    await until(() => s.hub.state().sessions.length === SESSIONS, 10_000);
    const target = s.hub.state().sessions[0]!.id;
    const cookie = await signIn(s.base);
    const page = await socketPage(s.port, { cookie, origin: s.base });
    page.send({ type: 'subscribe', sessionId: target });
    await wait(500); // the flood is under way

    const sentAt = new Map<string, number>();
    const latencies: number[] = [];
    let seen = '';
    page.ws.on('message', (raw, binary) => {
      if (!binary) return;
      const frame = decodeFrame(raw as Buffer);
      if (frame?.sessionId !== target || !frame.data.includes('echo:')) return;
      seen += frame.data;
      for (const [key, at] of sentAt) {
        if (!seen.includes(`echo:${key}`)) continue;
        latencies.push(performance.now() - at);
        sentAt.delete(key);
      }
      if (seen.length > 4096) seen = seen.slice(-512);
    });

    const loop = monitorEventLoopDelay({ resolution: 5 });
    loop.enable();
    for (let i = 0; i < KEYSTROKES; i++) {
      const key = `k${i};`;
      sentAt.set(key, performance.now());
      page.send({ type: 'input', sessionId: target, data: key });
      await wait(KEY_EVERY_MS);
    }
    await until(() => sentAt.size === 0, 5_000).catch(() => {});
    loop.disable();

    const p99 = percentile(latencies, 0.99);
    const p50 = percentile(latencies, 0.5);
    const loopP99 = loop.percentile(99) / 1e6;
    const received = s.hub.ctx.terminals.get(target)!.head.output;
    console.log(`load: ${latencies.length}/${KEYSTROKES} echoes, p50 ${p50.toFixed(1)} ms, p99 ${p99.toFixed(1)} ms; event loop p99 ${loopP99.toFixed(1)} ms, max ${(loop.max / 1e6).toFixed(1)} ms; ${(received / 1e6).toFixed(1)} MB of output in the watched session`);
    assert.equal(latencies.length, KEYSTROKES, 'every keystroke echoed');
    assert.ok(p99 < 50, `keystroke echo p99 ${p99.toFixed(1)} ms`);
    assert.ok(loopP99 < 50, `event loop delay p99 ${loopP99.toFixed(1)} ms`);
    page.close();
  } finally {
    child.kill();
    await s.close();
  }
});
