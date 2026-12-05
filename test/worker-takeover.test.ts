// Taking over a session started outside the app, the worker's side: the found session is handed
// over (closed in its own window only when asked), and a reused PID is never ended.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkerMessage } from '../src/shared/protocol/index.ts';
import { providers } from '../src/worker/cli/index.ts';
import { ExternalSessions } from '../src/worker/discovery/index.ts';
import type { ProcessProbe } from '../src/worker/processes.ts';

const claudeId = '11111111-1111-4111-8111-111111111111';
const CODEX_NO_UPDATE = ['-c', 'check_for_update_on_startup=false'];

function setup(registryAt = Date.parse('2026-12-04T09:00:01.500Z')) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-takeover-')));
  const home = join(base, 'home');
  const root = join(base, 'projects');
  const project = join(root, 'example-project');
  mkdirSync(join(home, '.claude', 'sessions'), { recursive: true });
  mkdirSync(join(home, '.claude', 'projects', 'p'), { recursive: true });
  mkdirSync(project, { recursive: true });
  const transcript = join(home, '.claude', 'projects', 'p', `${claudeId}.jsonl`);
  writeFileSync(transcript, JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'Add a login page' }, timestamp: '2026-10-04T10:00:01Z' }) + '\n');
  writeFileSync(join(home, '.claude', 'sessions', '500.json'),
    JSON.stringify({ pid: 500, sessionId: claudeId, cwd: project, startedAt: registryAt, entrypoint: 'cli', status: 'idle' }));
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
  const found = new ExternalSessions({
    deviceId: 'dev-1', home, roots: [root], scope: 'approved', probe, managed: () => [], emit: m => sent.push(m),
    kill: pid => { killed.push(pid); names.delete(pid); },
  });
  return { base, project, names, starts, killed, sent, found, id: `ext-claude-${claudeId}`, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

test('resume arguments for each CLI, with and without a first prompt', () => {
  assert.deepEqual(providers.claude.resume('abc'), ['--resume', 'abc']);
  assert.deepEqual(providers.claude.resume('abc', 'keep going'), ['--resume', 'abc', 'keep going']);
  assert.deepEqual(providers.codex.resume('abc', 'keep going'), ['resume', ...CODEX_NO_UPDATE, 'abc', 'keep going']);
  assert.deepEqual(providers.grok.resume('abc'), ['--resume', 'abc']);
});

test('a session still open in its own window is only taken over when that is asked for', async () => {
  const f = setup();
  try {
    await f.found.scan();
    await assert.rejects(f.found.release(f.id, false), /still open in its own window/);
    assert.deepEqual(f.killed, [], 'nothing is closed without the explicit go-ahead');
    assert.ok(f.found.has(f.id));

    const released = await f.found.release(f.id, true);
    assert.deepEqual(f.killed, [500]);
    assert.equal(released.providerSessionId, claudeId);
    assert.equal(released.cwd, f.project);
    assert.equal(f.found.has(f.id), false);
    assert.deepEqual(f.sent.at(-1), { type: 'gone', sessionId: f.id });
  } finally { f.cleanup(); }
});

test('an ended session is handed over without closing anything; a reused PID is never ended', async () => {
  const f = setup();
  try {
    await f.found.scan();
    f.names.delete(500); // the owner closed it
    await f.found.scan();
    assert.equal(f.found.get(f.id)!.status, 'exited');
    await f.found.release(f.id, false);
    assert.deepEqual(f.killed, []);
  } finally { f.cleanup(); }

  const g = setup();
  try {
    await g.found.scan();
    g.names.set(500, 'browser.exe'); // the PID now belongs to something else
    await g.found.release(g.id, true);
    assert.deepEqual(g.killed, [], 'only a process that is still that CLI is ever ended');
  } finally { g.cleanup(); }

  // The PID now belongs to another run of the same CLI, started later: nothing is ended.
  const h = setup();
  try {
    await h.found.scan();
    h.starts.set(500, '2026-12-04T11:30:00.000Z');
    await assert.rejects(h.found.release(h.id, true), /could not be confirmed/);
    assert.deepEqual(h.killed, []);
    assert.ok(h.found.has(h.id), 'still listed, untouched');
  } finally { h.cleanup(); }

  // Claude's registry names a process started at another time than the one with that PID now:
  // the registry file outlived its process, and the PID went to another run.
  const k = setup(Date.parse('2026-12-04T08:00:00.000Z'));
  try {
    await k.found.scan();
    await assert.rejects(k.found.release(k.id, true), /could not be confirmed/);
    assert.deepEqual(k.killed, []);
  } finally { k.cleanup(); }
});

test('an unknown session cannot be handed over', async () => {
  const f = setup();
  try {
    await assert.rejects(f.found.release('ext-claude-nope', true), /Unknown session/);
  } finally { f.cleanup(); }
});
