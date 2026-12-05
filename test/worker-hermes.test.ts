// The worker's side of Hermes: which conversation a session it started is on, and following it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionInfo, WorkerMessage } from '../src/shared/protocol/index.ts';
import { hermesDb, hermesHome } from '../src/shared/transcripts/index.ts';
import { findHermesSession, noteFileOf } from '../src/worker/cli/hermes.ts';
import { SessionManager } from '../src/worker/sessions/manager.ts';
import { fakeSpawner, until } from './helpers.ts';

/** A home folder with Hermes's database in it, shaped like the real one where this app reads it. */
function home() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-hermes-w-')));
  const dir = join(base, 'home');
  const notes = join(hermesHome(dir), 'terminal-sessions');
  mkdirSync(notes, { recursive: true });
  const db = new DatabaseSync(hermesDb(dir));
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, parent_session_id TEXT, started_at REAL, ended_at REAL, end_reason TEXT, cwd TEXT);
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, timestamp REAL,
      active INTEGER DEFAULT 1, display_kind TEXT, _compressed_summary INTEGER DEFAULT 0);
  `);
  const session = (id: string, at: number, extra: { source?: string; cwd?: string } = {}) =>
    db.prepare('INSERT INTO sessions (id, source, parent_session_id, started_at, end_reason, cwd) VALUES (?, ?, NULL, ?, NULL, ?)')
      .run(id, extra.source ?? 'cli', at / 1000, extra.cwd ?? null);
  const say = (sessionId: string, role: string, content: string) =>
    db.prepare('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)').run(sessionId, role, content, 1_791_000_000);
  const crumb = (name: string, sessionId: string, cwd: string, at: number) =>
    writeFileSync(join(notes, name), JSON.stringify({ session_id: sessionId, cwd, ts: at / 1000 }));
  return { base, dir, notes, session, say, crumb, cleanup: () => { db.close(); rmSync(base, { recursive: true, force: true }); } };
}

test('a Hermes session learns its conversation from the note Hermes keeps for its terminal', async () => {
  const h = home();
  try {
    const since = Date.now();
    const terminalOf = async (pid: number) => (pid === 4242 ? '/dev/pts/5' : undefined);
    const find = (extra: object = {}) => findHermesSession({ home: h.dir, cwd: '/work/app', since, claimedIds: new Set(), terminalOf, ...extra });
    assert.equal(await noteFileOf(h.dir, 4242, terminalOf), join(h.notes, 'tty-dev-pts-5'));
    // Nothing yet: Hermes writes the note once it has a conversation.
    assert.equal(await find({ pid: 4242 }), undefined);
    // A note left by an earlier program on the same terminal is not this session's.
    h.crumb('tty-dev-pts-5', '20261001_100000_000000', '/work/app', since - 60_000);
    assert.equal(await find({ pid: 4242 }), undefined);
    h.crumb('tty-dev-pts-5', '20261010_120000_abc123', '/somewhere/else', since + 800);
    assert.deepEqual(await find({ pid: 4242 }), { sessionId: '20261010_120000_abc123', crumb: join(h.notes, 'tty-dev-pts-5') });
    assert.equal(await find({ pid: 4242, claimedIds: new Set(['20261010_120000_abc123']) }), undefined);

    // Where the terminal of a process cannot be read: the note written since then for the same folder.
    assert.equal(await find(), undefined, 'the only fresh note is for another folder');
    h.crumb('tmux_pane-7', '20261010_120005_def456', '/work/app', since + 1500);
    h.crumb('tty-dev-pts-9', '20261010_120009_fff999', '/work/app', since + 4000);
    assert.equal((await find())?.sessionId, '20261010_120005_def456', 'the first one written after the launch');
    assert.equal((await find({ claimedIds: new Set(['20261010_120005_def456']) }))?.sessionId, '20261010_120009_fff999');
  } finally { h.cleanup(); }
});

test('where the terminal has no note, the ID is read off the banner Hermes opens with', async () => {
  const h = home();
  try {
    const banner = (id: string) => `\x1b[2J\x1b[1;36m│\x1b[0m  C:\\work\\app\r\n\x1b[36m│\x1b[0m  Session: \x1b[1m${id}\x1b[0m\r\n`;
    const since = Date.now();
    const find = (extra: object = {}) => findHermesSession({ home: h.dir, cwd: 'C:\\work\\app', since, claimedIds: new Set(), platform: 'win32', ...extra });
    // Another Hermes started at the same moment is in the database too; the banner is this session's own.
    h.session('20261010_175828_aaaaaa', since + 100);
    h.session('20261010_175829_e17220', since + 300);
    assert.deepEqual(await find({ output: banner('20261010_175829_e17220') }), { sessionId: '20261010_175829_e17220', crumb: undefined });
    assert.equal((await find({ output: banner('20261010_175829_e17220'), claimedIds: new Set(['20261010_175829_e17220']) }))?.sessionId, '20261010_175828_aaaaaa');
    assert.equal((await find({ output: 'no banner yet' }))?.sessionId, '20261010_175828_aaaaaa', 'only then by time');

    // On Linux its own terminal's note comes first, then the banner; other terminals' notes are never taken.
    const terminalOf = async () => '/dev/pts/5';
    h.crumb('tty-dev-pts-8', 'someone-elses', 'C:\\work\\app', since + 200);
    const linux = (extra: object = {}) => findHermesSession({ home: h.dir, cwd: 'C:\\work\\app', since, claimedIds: new Set(), platform: 'linux', pid: 7, terminalOf, ...extra });
    assert.equal(await linux(), undefined);
    assert.equal((await linux({ output: banner('20261010_175829_e17220') }))?.sessionId, '20261010_175829_e17220');
    h.crumb('tty-dev-pts-5', 'its-own-note', '/anywhere', since + 400);
    assert.equal((await linux({ output: banner('20261010_175829_e17220') }))?.sessionId, 'its-own-note');
  } finally { h.cleanup(); }
});

test('without any such notes, the first command-line conversation since the launch is taken', async () => {
  const h = home();
  try {
    const since = Date.now();
    const find = async (claimed: string[] = [], platform = 'linux') =>
      (await findHermesSession({ home: h.dir, cwd: '/work/app', since, claimedIds: new Set(claimed), platform }))?.sessionId;
    h.session('before', since - 60_000);
    h.session('cron-run', since + 500, { source: 'cron' });
    assert.equal(await find(), undefined);
    h.session('elsewhere', since + 700, { cwd: '/work/other' });
    h.session('mine', since + 900);
    h.session('later', since + 5_000, { cwd: '/work/app' });
    assert.equal(await find(), 'mine', 'not the one that says it is in another folder');
    assert.equal(await find(['mine']), 'later');
    // Where terminals have names, a note for some other terminal means Hermes does write them: wait for this one's.
    h.crumb('tty-dev-pts-2', 'someone-elses', '/work/other', since + 100);
    assert.equal(await find(), undefined);
    assert.equal(await find([], 'win32'), 'mine');
    assert.equal(await findHermesSession({ home: join(h.base, 'nobody'), cwd: '/work/app', since, claimedIds: new Set() }), undefined);
  } finally { h.cleanup(); }
});

test('the app starts Hermes, follows its conversation and resumes it by the ID Hermes gave it', async () => {
  const h = home();
  const root = join(h.base, 'projects');
  const project = join(root, 'app');
  mkdirSync(project, { recursive: true });
  const { spawn, ptys } = fakeSpawner();
  const sent: WorkerMessage[] = [];
  let stored: SessionInfo[] = [];
  const manager = new SessionManager({
    deviceId: 'dev-1', roots: [root], home: h.dir,
    clis: [{ provider: 'hermes', path: join(h.base, 'bin', 'hermes') }],
    // No process with this number exists anywhere, so its terminal cannot be looked up: the note is found by folder.
    spawn: (file, args, options) => Object.assign(spawn(file, args, options), { pid: 4_000_000_000 }),
    store: { load: async () => stored, save: s => { stored = s; } },
    emit: m => sent.push(m),
    transcriptPollMs: 20, transcriptFindMs: 20, transcriptFindMaxMs: 40, outputFlushMs: 5, readyQuietMs: 30, readyMaxMs: 500,
  });
  try {
    const s = await manager.start({ provider: 'hermes', cwd: project, prompt: '-v is the flag to explain. What does it do?', startedBy: 'dashboard' });
    assert.deepEqual(ptys[0]!.args, ['chat', '--query=-v is the flag to explain. What does it do?']);
    assert.equal(ptys[0]!.cwd, project);
    assert.equal(s.providerSessionId, undefined, 'Hermes names the conversation itself');

    h.session('20261010_120000_abc123', Date.now());
    h.crumb('tty-dev-pts-3', '20261010_120000_abc123', project, Date.now());
    h.say('20261010_120000_abc123', 'user', '-v is the flag to explain. What does it do?');
    h.say('20261010_120000_abc123', 'assistant', 'It prints more detail.');
    await until(() => sent.some(m => m.type === 'messages' && m.messages.some(x => x.text === 'It prints more detail.')));
    const now = manager.list()[0]!;
    assert.equal(now.providerSessionId, '20261010_120000_abc123');
    assert.equal(now.transcriptPath, hermesDb(h.dir));

    h.say('20261010_120000_abc123', 'user', 'And -q?');
    await until(() => sent.some(m => m.type === 'messages' && !m.replace && m.messages.some(x => x.text === 'And -q?')));

    manager.stop(s.id);
    await manager.resume(s.id);
    assert.deepEqual(ptys[1]!.args, ['chat', '--resume', '20261010_120000_abc123', '--no-restore-cwd']);
    // A second Hermes session in the same folder does not take the first one's conversation.
    const second = await manager.start({ provider: 'hermes', cwd: project, startedBy: 'dashboard' });
    assert.deepEqual(ptys[2]!.args, ['chat']);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(manager.list().find(x => x.id === second.id)!.providerSessionId, undefined);
  } finally {
    manager.shutdown();
    h.cleanup();
  }
});
