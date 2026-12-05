// The worker's identity and sessions survive a restart; writes are debounced and asynchronous.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionInfo } from '../src/shared/protocol/index.ts';
import { until } from './helpers.ts';
import { ReportedTranscripts } from '../src/worker/reported.ts';
import { MAX_KEPT_REPORTED, WorkerStateFile } from '../src/worker/state.ts';

const session: SessionInfo = {
  id: 's-1', deviceId: 'dev', provider: 'claude', cwd: '/home/alex/projects/example-project', status: 'running',
  createdAt: '2026-12-04T09:00:00Z', startedBy: 'dashboard',
};

test('a new state file gets a device ID that stays', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sm-state-'));
  try {
    const path = join(dir, 'data', 'worker-state.json');
    const first = await WorkerStateFile.open(path);
    const again = await WorkerStateFile.open(path);
    assert.ok(first.deviceId);
    assert.equal(again.deviceId, first.deviceId);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('saves are debounced into one write, and flush writes at once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sm-state-'));
  try {
    const path = join(dir, 'worker-state.json');
    const state = await WorkerStateFile.open(path, 60_000); // never fires: only flush writes, however slow the machine
    state.save([session]);
    state.save([{ ...session, title: 'Fix the login bug' }]);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).sessions, [], 'not written yet');
    await state.flush();
    const written = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(written.sessions[0].title, 'Fix the login bug');
    assert.equal((await state.load())[0]!.title, 'Fix the login bug');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('sessions that do not read as sessions are left out', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sm-state-'));
  try {
    const path = join(dir, 'worker-state.json');
    await writeFile(path, JSON.stringify({ deviceId: 'device-1234', sessions: [session, { id: 5 }, { ...session, provider: 'bash' }] }));
    const state = await WorkerStateFile.open(path);
    assert.equal(state.deviceId, 'device-1234');
    assert.deepEqual((await state.load()).map(s => s.id), ['s-1']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the conversations reported are kept across a restart, bounded, and saved with the next write', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sm-state-'));
  try {
    const path = join(dir, 'worker-state.json');
    const state = await WorkerStateFile.open(path, 20);
    const a = join(dir, 'a.jsonl');
    const b = join(dir, 'b.jsonl');
    const emptySize = (await stat(path)).size;
    const reported = new ReportedTranscripts(undefined, state.loadReported(), paths => state.saveReported(paths));
    reported.note({ type: 'session', session: { ...session, transcriptPath: a } });
    reported.note({ type: 'hello', device: {} as any, sessions: [{ ...session, transcriptPath: b }] });
    // Wait for the write by its size, not by reading the file: on Windows a file that is open cannot be
    // replaced, so a reader polling it could make the (atomic, rename-based) write fail.
    await until(async () => (await stat(path).catch(() => ({ size: emptySize }))).size > emptySize); // debounced 20 ms; a busy machine may take longer
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).reported, [a, b], 'written without a session change');

    // After a restart: still known, so a forgotten session's whole chat can be read.
    const again = await WorkerStateFile.open(path);
    const after = new ReportedTranscripts(undefined, again.loadReported());
    assert.ok(after.has(a) && after.has(b));
    assert.equal(after.has(join(dir, 'other.jsonl')), false);

    // Only the newest are kept, and odd entries are left out.
    const many = Array.from({ length: MAX_KEPT_REPORTED + 5 }, (_, i) => join(dir, `${i}.jsonl`));
    await writeFile(path, JSON.stringify({ deviceId: 'device-1234', sessions: [], reported: [...many, 5, '', 'a\u0000b'] }));
    const kept = (await WorkerStateFile.open(path)).loadReported();
    assert.equal(kept.length, MAX_KEPT_REPORTED);
    assert.equal(kept.at(-1), many.at(-1));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
