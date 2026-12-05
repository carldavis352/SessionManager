// The worker's identity and sessions survive a restart; writes are debounced and asynchronous.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionInfo } from '../src/shared/protocol/index.ts';
import { WorkerStateFile } from '../src/worker/state.ts';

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
    const state = await WorkerStateFile.open(path, 50);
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
