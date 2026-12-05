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
import { signIn, socketPage, startServer } from './manager-server-helpers.ts';

const SESSIONS = 12;
const BYTES_PER_BATCH = 3_000; // per session every 16 ms: about 2.2 MB/s in all
const KEYSTROKES = 60;
const WINDOWS = 5;
const KEY_EVERY_MS = 20;
/** The target is 50 ms; SM_PERF_SLACK (for a slow or shared machine) scales it, never switches it off. */
const SLACK = Math.max(1, Number(process.env.SM_PERF_SLACK) || 1);
const LIMIT_MS = 50 * SLACK;

const percentile = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]!;

test('keystrokes echo within 50 ms (p99) and the event loop stays under 50 ms (p99) while 12 sessions flood output', { timeout: 90_000 }, async () => {
  const s = await startServer({ askEveryMs: 250, checkEveryMs: 5_000 });
  const script = fileURLToPath(new URL('./fixtures/flood-worker.ts', import.meta.url));
  // An enrolled computer, with its own token.
  const token = s.hub.ctx.deviceTokens.issue('dev-load');
  const child = spawn(process.execPath, [script, String(s.port), token, String(SESSIONS), String(BYTES_PER_BATCH)], { stdio: 'ignore' });
  try {
    await until(() => s.hub.state().sessions.length === SESSIONS, 10_000);
    const target = s.hub.state().sessions[0]!.id;
    const cookie = await signIn(s.base);
    const page = await socketPage(s.port, { cookie, origin: s.base });
    page.send({ type: 'subscribe', sessionId: target });
    await wait(500); // the flood is under way

    const sentAt = new Map<string, number>();
    let latencies: number[] = [];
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

    // Several windows, judged by the middle one: a noisy machine (or CI runner) can stall any one
    // process for a moment, which says nothing about the manager.
    const windows: { echoes: number; p50: number; p99: number; loopP99: number; loopMax: number }[] = [];
    for (let w = 0; w < WINDOWS; w++) {
      latencies = [];
      const loop = monitorEventLoopDelay({ resolution: 5 });
      loop.enable();
      for (let i = 0; i < KEYSTROKES; i++) {
        const key = `w${w}k${i};`;
        sentAt.set(key, performance.now());
        page.send({ type: 'input', sessionId: target, data: key });
        await wait(KEY_EVERY_MS);
      }
      await until(() => sentAt.size === 0, 5_000).catch(() => {});
      loop.disable();
      windows.push({ echoes: latencies.length, p50: percentile(latencies, 0.5), p99: percentile(latencies, 0.99), loopP99: loop.percentile(99) / 1e6, loopMax: loop.max / 1e6 });
      sentAt.clear();
    }
    const received = s.hub.ctx.terminals.get(target)!.head.output;
    for (const [i, w] of windows.entries()) {
      console.log(`load window ${i + 1}: ${w.echoes}/${KEYSTROKES} echoes, p50 ${w.p50.toFixed(1)} ms, p99 ${w.p99.toFixed(1)} ms; event loop p99 ${w.loopP99.toFixed(1)} ms, max ${w.loopMax.toFixed(1)} ms`);
    }
    console.log(`load: ${(received / 1e6).toFixed(1)} MB of output in the watched session; limit ${LIMIT_MS.toFixed(0)} ms`);
    const middle = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
    assert.ok(windows.every(w => w.echoes === KEYSTROKES), 'every keystroke echoed');
    const echoP99 = middle(windows.map(w => w.p99));
    const loopP99 = middle(windows.map(w => w.loopP99));
    assert.ok(echoP99 < LIMIT_MS, `keystroke echo p99 ${echoP99.toFixed(1)} ms (middle window)`);
    assert.ok(loopP99 < LIMIT_MS, `event loop delay p99 ${loopP99.toFixed(1)} ms (middle window)`);
    page.close();
  } finally {
    child.kill();
    await s.close();
  }
});
