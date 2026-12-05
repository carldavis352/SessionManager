// Taking over a found session: reopened in a terminal the worker owns, and never found twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionInfo, WorkerMessage } from '../src/shared/protocol/index.ts';
import { ExternalSessions } from '../src/worker/discovery/index.ts';
import type { ProcessProbe } from '../src/worker/processes.ts';
import { SessionManager } from '../src/worker/sessions/manager.ts';
import { fakeSpawner } from './helpers.ts';

const claudeId = '11111111-1111-4111-8111-111111111111';

function setup() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-takeover-s-')));
  const home = join(base, 'home');
  const root = join(base, 'projects');
  const project = join(root, 'example-project');
  mkdirSync(join(home, '.claude', 'sessions'), { recursive: true });
  mkdirSync(join(home, '.claude', 'projects', 'p'), { recursive: true });
  mkdirSync(project, { recursive: true });
  writeFileSync(join(home, '.claude', 'projects', 'p', `${claudeId}.jsonl`),
    JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'Add a login page' }, timestamp: '2026-10-04T10:00:01Z' }) + '\n');
  writeFileSync(join(home, '.claude', 'sessions', '500.json'),
    JSON.stringify({ pid: 500, sessionId: claudeId, cwd: project, startedAt: Date.parse('2026-12-04T09:00:01.500Z'), entrypoint: 'cli', status: 'idle' }));
  const names = new Map<number, string>([[500, 'claude.exe']]);
  const killed: number[] = [];
  // When each process started: a PID reused by another process starts at another time.
  const starts = new Map<number, string>([[500, '2026-12-04T09:00:00.000Z']]);
  const probe: ProcessProbe = {
    names: async () => new Map(names),
    details: async pids => new Map(pids.map(p => [p, starts.has(p) ? { pid: p, name: names.get(p) ?? '', started: starts.get(p), ancestors: [] } : null])),
    env: async () => undefined,
    startTime: async pid => (names.has(pid) ? starts.get(pid) : undefined),
  };
  const sent: WorkerMessage[] = [];
  const { spawn, ptys } = fakeSpawner();
  let stored: SessionInfo[] = [];
  const sessions = new SessionManager({
    deviceId: 'dev-1', roots: [root], clis: [{ provider: 'claude', path: join(base, 'claude.exe') }], home, spawn,
    store: { load: async () => stored, save: s => { stored = s; } }, emit: m => sent.push(m), transcriptPollMs: 20, transcriptFindMs: 20,
  });
  const found = new ExternalSessions({
    deviceId: 'dev-1', home, roots: [root], scope: 'approved', probe, managed: () => sessions.list(), emit: m => sent.push(m),
    kill: pid => { killed.push(pid); names.delete(pid); },
  });
  return { base, project, names, killed, sent, sessions, found, ptys, id: `ext-claude-${claudeId}`,
    cleanup: () => { found.stop(); sessions.shutdown(); rmSync(base, { recursive: true, force: true }); } };
}

test('a taken-over session reopens in a terminal the app owns, and is not found a second time', async () => {
  const f = setup();
  try {
    await f.found.scan();
    const released = await f.found.release(f.id, true);
    assert.deepEqual(f.killed, [500]);
    const s = await f.sessions.start({ provider: 'claude', cwd: released.cwd, resume: released.providerSessionId, startedBy: 'dashboard' });
    assert.deepEqual(f.ptys[0]!.args, ['--resume', claudeId], 'the same conversation, in a terminal the app owns');
    assert.equal(s.external, undefined);
    assert.equal(s.providerSessionId, claudeId);
    await assert.rejects(f.sessions.start({ provider: 'claude', cwd: released.cwd, resume: claudeId, startedBy: 't' }), /already open in the app/);

    f.names.set(1000, 'claude.exe');
    writeFileSync(join(f.base, 'home', '.claude', 'sessions', '1000.json'),
      JSON.stringify({ pid: 1000, sessionId: claudeId, cwd: f.project, startedAt: Date.now(), entrypoint: 'cli', status: 'idle' }));
    await f.found.scan();
    assert.deepEqual(f.found.list(), []);
  } finally { f.cleanup(); }
});

test('take over is refused up front when it could not be reopened here', async () => {
  const f = setup();
  try {
    await assert.rejects(f.sessions.check({ provider: 'claude', cwd: join(f.base, 'elsewhere') }), /Folder does not exist|approved area/);
    await assert.rejects(f.sessions.check({ provider: 'grok', cwd: f.project }), /not installed/);
    await assert.rejects(f.sessions.check({ provider: 'claude', cwd: f.project, resume: '--dangerously-skip-permissions' }), /not a conversation/);
    await assert.rejects(f.sessions.check({ provider: 'claude', cwd: f.project, resume: '../../etc' }), /not a conversation/);
    assert.equal(await f.sessions.check({ provider: 'claude', cwd: f.project, resume: claudeId }), f.project);
  } finally { f.cleanup(); }
});
