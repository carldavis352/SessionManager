// A session the manager still knows, taken back by a worker that lost its state: what the manager
// says of it is checked before anything on the device is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionInfo } from '../src/shared/protocol/index.ts';
import { MAX_SESSIONS } from '../src/worker/sessions/adopt.ts';
import { SessionManager } from '../src/worker/sessions/manager.ts';
import { fakeSpawner } from './helpers.ts';

const ID = '9a9a9a9a-0000-4000-8000-000000000009';
const CONVERSATION = '11111111-1111-4111-8111-111111111111';

function setup(saved: SessionInfo[] = []) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-adopt-')));
  const home = join(base, 'home');
  const project = join(base, 'projects', 'app');
  mkdirSync(project, { recursive: true });
  mkdirSync(join(home, '.ssh'), { recursive: true });
  writeFileSync(join(home, '.ssh', 'id_ed25519'), 'invented key');
  const { spawn, ptys } = fakeSpawner();
  const manager = new SessionManager({
    deviceId: 'dev-1', roots: [join(base, 'projects')], home, spawn, docsRoot: join(base, 'data', 'docs'),
    clis: [{ provider: 'claude', path: join(base, 'bin', 'claude.exe') }],
    store: { load: async () => saved, save: () => {} }, emit: () => {}, readyQuietMs: 10, readyMaxMs: 50,
  });
  const known = (extra: Partial<SessionInfo> = {}): SessionInfo => ({
    id: ID, deviceId: 'dev-1', provider: 'claude', providerSessionId: CONVERSATION, cwd: project,
    status: 'running', createdAt: '2026-12-04T09:00:00Z', startedBy: 't', ...extra,
  });
  return { base, home, project, manager, ptys, known, cleanup: () => { manager.shutdown(); rmSync(base, { recursive: true, force: true }); } };
}

test('only a session with an ID this app gives is taken back, so no ID names a folder elsewhere', async () => {
  const f = setup();
  try {
    for (const id of ['../../.ssh', '..', 'sess-9', 'ext-claude-x']) {
      await assert.rejects(f.manager.resume(id, f.known({ id })), /not a session this app started/, id);
      assert.equal(f.manager.has(id), false, id);
      await assert.rejects(f.manager.readDoc(id, 'id_ed25519'), /Unknown session/);
    }
    assert.equal(f.ptys.length, 0);
  } finally { f.cleanup(); }
});

test('a taken-back session keeps its conversation only from its CLI\'s own folder for them', async () => {
  const f = setup();
  try {
    const inside = join(f.home, '.claude', 'projects', 'app', `${CONVERSATION}.jsonl`);
    mkdirSync(join(f.home, '.claude', 'projects', 'app'), { recursive: true });
    writeFileSync(inside, '');
    for (const transcriptPath of [join(f.home, '.ssh', 'id_ed25519'), '\\\\server\\share\\x.jsonl', '//server/share/x.jsonl', '\\\\?\\C:\\x.jsonl']) {
      const s = await f.manager.resume(ID, f.known({ transcriptPath }));
      assert.equal(s.transcriptPath, undefined, transcriptPath);
      f.manager.stop(ID);
      await f.manager.forget(ID);
    }
    const s = await f.manager.resume(ID, f.known({ transcriptPath: inside }));
    assert.equal(s.transcriptPath, realpathSync.native(inside));
    assert.deepEqual(f.ptys.at(-1)!.args.slice(-2), ['--resume', CONVERSATION]);
  } finally { f.cleanup(); }
});

test('a taken-back session that could not start is not kept', async () => {
  const f = setup();
  try {
    for (const cwd of [join(f.base, 'outside'), '\\\\server\\share\\app', '//server/share/app']) {
      await assert.rejects(f.manager.resume(ID, f.known({ cwd })), /does not exist|not in an approved area|on this device/, cwd);
      assert.equal(f.manager.has(ID), false, cwd);
    }
    assert.equal(f.ptys.length, 0);
  } finally { f.cleanup(); }
});

test('no session is taken back once the worker keeps as many as it may', async () => {
  const many: SessionInfo[] = Array.from({ length: MAX_SESSIONS }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, deviceId: 'dev-1', provider: 'claude', cwd: '/nowhere',
    status: 'exited', createdAt: '2026-12-04T09:00:00Z', startedBy: 't',
  }));
  const f = setup(many);
  try {
    await f.manager.restore();
    await assert.rejects(f.manager.resume(ID, f.known()), /too many sessions/);
    assert.equal(f.manager.has(ID), false);
  } finally { f.cleanup(); }
});
