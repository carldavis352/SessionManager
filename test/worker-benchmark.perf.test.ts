// A terminal flooding output must not hold up keystrokes, nor the event loop every session shares.
// A fake terminal writes 8 KB chunks as fast as the loop lets it while a keystroke is typed every
// 5 ms; every message to the manager is serialised as the socket would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { SessionManager } from '../src/worker/sessions/manager.ts';
import type { PtyProcess, SpawnPty } from '../src/worker/sessions/pty.ts';
import { SLACK } from './helpers.ts';

const FLOOD_MS = 1_500;
const KEY_EVERY_MS = 5;
/** The target is 50 ms; SM_PERF_SLACK (for a slow or shared machine) scales it, never switches it off. */
const LIMIT_MS = 50 * SLACK;

class FloodPty implements PtyProcess {
  pid = 4242;
  /** When each keystroke arrived (performance.now()). */
  arrived: number[] = [];
  private listeners: ((data: string) => void)[] = [];
  write(): void { this.arrived.push(performance.now()); }
  resize(): void {}
  kill(): void {}
  onData(listener: (data: string) => void): void { this.listeners.push(listener); }
  onExit(): void {}
  output(data: string): void { for (const l of this.listeners) l(data); }
}

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
};

test('keystrokes go straight through while a terminal floods output', { timeout: 20_000 * SLACK }, async t => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-bench-')));
  const project = join(base, 'projects', 'example-project');
  mkdirSync(project, { recursive: true });
  const pty = new FloodPty();
  const spawn: SpawnPty = () => pty;
  let bytesSent = 0;
  const manager = new SessionManager({
    deviceId: 'dev-1', roots: [join(base, 'projects')], home: join(base, 'home'), spawn,
    clis: [{ provider: 'claude', path: join(base, 'claude') }],
    store: { load: async () => [], save: () => {} },
    // As the socket would: every message serialised.
    emit: m => { bytesSent += JSON.stringify(m).length; },
    transcriptFindMs: 60_000,
  });
  const delay = monitorEventLoopDelay({ resolution: 10 });
  try {
    const s = await manager.start({ provider: 'claude', cwd: project, startedBy: 't' });
    // Colours, cursor moves and text, as a busy CLI writes them.
    const chunk = '\x1b[32mok\x1b[0m line of build output with some text in it\r\n'.repeat(160).slice(0, 8 * 1024);
    const start = performance.now();
    let flooding = true;
    let chunks = 0;
    const flood = () => {
      if (!flooding) return;
      pty.output(chunk);
      chunks++;
      setImmediate(flood);
    };
    delay.enable();
    setImmediate(flood);
    const due: number[] = [];
    await new Promise<void>(resolve => {
      // Each keystroke is due KEY_EVERY_MS after the one before it was typed: how late it reaches
      // the terminal is how long the loop kept it waiting.
      let last = start;
      const timer = setInterval(() => {
        due.push(last + KEY_EVERY_MS);
        manager.input(s.id, 'k');
        last = performance.now();
        if (performance.now() - start >= FLOOD_MS) {
          clearInterval(timer);
          flooding = false;
          resolve();
        }
      }, KEY_EVERY_MS);
    });
    delay.disable();
    const latencies = pty.arrived.map((at, i) => Math.max(0, at - due[i]!));
    const keyP99 = percentile(latencies, 99);
    const loopP99 = delay.percentile(99) / 1e6;
    const mb = (chunks * chunk.length) / 1024 / 1024;
    const summary = `${pty.arrived.length} keystrokes, keystroke p50 ${percentile(latencies, 50).toFixed(1)} ms, p99 ${keyP99.toFixed(1)} ms; ` +
      `event-loop delay p99 ${loopP99.toFixed(1)} ms, max ${(delay.max / 1e6).toFixed(1)} ms; ` +
      `${mb.toFixed(0)} MB of output in ${FLOOD_MS} ms, ${(bytesSent / 1024 / 1024).toFixed(0)} MB sent`;
    t.diagnostic(summary);
    console.log(`benchmark: ${summary}`);
    assert.equal(pty.arrived.length, due.length, 'every keystroke reached the terminal');
    assert.ok(pty.arrived.length > FLOOD_MS / KEY_EVERY_MS / 4, 'keystrokes kept coming during the flood');
    assert.ok(keyP99 < LIMIT_MS, `keystroke p99 ${keyP99.toFixed(1)} ms`);
    assert.ok(loopP99 < LIMIT_MS, `event-loop delay p99 ${loopP99.toFixed(1)} ms`);
  } finally {
    manager.shutdown();
    rmSync(base, { recursive: true, force: true });
  }
});
