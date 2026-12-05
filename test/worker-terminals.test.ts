// Terminals the worker opens: tmux sessions (by name, kept alive by tmux) and PowerShell on Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkerMessage } from '../src/shared/protocol/index.ts';
import { SessionManager } from '../src/worker/sessions/manager.ts';
import { fakeSpawner, until } from './helpers.ts';

function setup(terminals: boolean) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'sm-terminals-')));
  const home = join(base, 'home');
  const root = join(base, 'projects');
  mkdirSync(home, { recursive: true });
  mkdirSync(root, { recursive: true });
  const { spawn, ptys } = fakeSpawner();
  const sent: WorkerMessage[] = [];
  const manager = new SessionManager({
    deviceId: 'dev-1', roots: [root], home, spawn,
    clis: [{ provider: 'claude', path: join(base, 'bin', 'claude') }, ...(terminals ? [{ provider: 'tmux' as const, path: '/usr/bin/tmux' }] : [])],
    store: { load: async () => [], save: () => {} },
    emit: m => sent.push(m),
    transcriptPollMs: 20, outputFlushMs: 5, readyQuietMs: 30, readyMaxMs: 500,
  });
  return { base, home, manager, ptys, sent, cleanup: () => { manager.shutdown(); rmSync(base, { recursive: true, force: true }); } };
}

test('a terminal opens a tmux session in the home folder, new or existing, and types a first command', async () => {
  const f = setup(true);
  try {
    const fresh = await f.manager.start({ provider: 'tmux', cwd: '', startedBy: 'dashboard' });
    assert.match(fresh.providerSessionId!, /^sm-[0-9a-f]{8}$/);
    assert.equal(fresh.title, `Terminal: ${fresh.providerSessionId}`);
    assert.deepEqual([f.ptys[0]!.file, f.ptys[0]!.args, f.ptys[0]!.cwd], ['/usr/bin/tmux', ['new-session', '-A', '-s', fresh.providerSessionId], f.home]);

    // -A attaches to the one that is there, so the same call opens an existing session by name.
    const existing = await f.manager.start({ provider: 'tmux', cwd: '', resume: 'RocketSim', prompt: 'git status', startedBy: 'dashboard' });
    assert.deepEqual(f.ptys[1]!.args, ['new-session', '-A', '-s', 'RocketSim']);
    assert.equal(existing.title, 'Terminal: RocketSim');
    f.ptys[1]!.output('$ ');
    await until(() => f.ptys[1]!.written.includes('\r'));
    assert.deepEqual(f.ptys[1]!.written, ['git status', '\r']);

    await assert.rejects(f.manager.start({ provider: 'tmux', cwd: '', resume: 'RocketSim', startedBy: 'dashboard' }), /already open in the app/);
    await assert.rejects(f.manager.start({ provider: 'tmux', cwd: '', resume: 'bad name; rm -rf', startedBy: 'dashboard' }), /may only use letters/);
    assert.equal(f.ptys.length, 2);
  } finally { f.cleanup(); }
});

test('terminals are refused on a device that has not switched them on', async () => {
  const f = setup(false);
  try {
    await assert.rejects(f.manager.start({ provider: 'tmux', cwd: '', startedBy: 'dashboard' }), /not switched on for this device/);
    await assert.rejects(f.manager.start({ provider: 'powershell', cwd: '', startedBy: 'dashboard' }), /not switched on for this device/);
    assert.equal(f.ptys.length, 0);
  } finally { f.cleanup(); }
});

test('closing a terminal in the app leaves tmux running; resuming attaches to it again by name', async () => {
  const f = setup(true);
  try {
    const s = await f.manager.start({ provider: 'tmux', cwd: '', resume: 'work', startedBy: 'dashboard' });
    assert.equal(f.manager.stop(s.id).status, 'stopped');
    assert.equal(f.ptys[0]!.killed, true, 'only the attached client is ended');
    const again = await f.manager.resume(s.id);
    assert.deepEqual([again.status, again.providerSessionId], ['running', 'work']);
    assert.deepEqual(f.ptys[1]!.args, ['new-session', '-A', '-s', 'work']);
  } finally { f.cleanup(); }
});

test('on Windows the terminal is a PowerShell: nothing to attach to, and a resumed one is a fresh one', async () => {
  const f = setup(false);
  try {
    f.manager.updateClis([{ provider: 'powershell', path: 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe' }]);
    const s = await f.manager.start({ provider: 'powershell', cwd: '', resume: 'ignored', prompt: 'Get-Date\nhostname', startedBy: 'dashboard' });
    assert.deepEqual([f.ptys[0]!.args, f.ptys[0]!.cwd, s.title, s.providerSessionId], [['-NoLogo'], f.home, 'Terminal: PowerShell', undefined]);
    f.ptys[0]!.output('PS C:\\Users\\alex> ');
    await until(() => f.ptys[0]!.written.length === 2);
    // Each line is entered as typed: Windows PowerShell has no bracketed paste.
    assert.deepEqual(f.ptys[0]!.written, ['Get-Date\rhostname', '\r']);
    f.manager.stop(s.id);
    assert.equal((await f.manager.resume(s.id)).status, 'running');
    assert.deepEqual(f.ptys[1]!.args, ['-NoLogo']);
  } finally { f.cleanup(); }
});
