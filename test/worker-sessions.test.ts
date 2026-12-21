// Sessions the worker starts: folders, arguments, prompts, output, exits, transcripts and resume.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionInfo, WorkerMessage } from '../src/shared/protocol/index.ts';
import { SessionManager } from '../src/worker/sessions/manager.ts';
import type { SessionManagerOptions } from '../src/worker/sessions/manager.ts';
import { CODEX_EDITS, CODEX_NO_UPDATE, SLACK, fakeSpawner, grokEdits, until, wait } from './helpers.ts';

export function setup(saved: SessionInfo[] = [], extra: Partial<SessionManagerOptions> = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-sessions-')));
  const home = join(base, 'home');
  const root = join(base, 'projects');
  const project = join(root, 'app');
  mkdirSync(project, { recursive: true });
  mkdirSync(join(base, 'outside'), { recursive: true });
  const { spawn, ptys } = fakeSpawner();
  const sent: WorkerMessage[] = [];
  let stored = saved;
  const manager = new SessionManager({
    deviceId: 'dev-1',
    roots: [root],
    clis: [
      { provider: 'claude', path: join(base, 'bin', 'claude.exe') },
      { provider: 'codex', path: join(base, 'bin', 'codex.exe') },
    ],
    home,
    spawn,
    store: { load: async () => stored, save: s => { stored = s; } },
    emit: m => sent.push(m),
    transcriptPollMs: 20,
    transcriptFindMs: 20,
    transcriptFindMaxMs: 40,
    outputFlushMs: 5,
    readyQuietMs: 30,
    readyMaxMs: 500,
    ...extra,
  });
  const cleanup = () => {
    manager.shutdown();
    rmSync(base, { recursive: true, force: true });
  };
  return { base, home, root, project, manager, ptys, sent, stored: () => stored, cleanup };
}

test('start only runs inside approved folders and uses an ID we choose for Claude', async () => {
  const f = setup();
  try {
    await assert.rejects(f.manager.start({ provider: 'claude', cwd: join(f.base, 'outside'), startedBy: 't' }), /approved area/);
    await assert.rejects(f.manager.start({ provider: 'claude', cwd: join(f.root, '..', 'outside'), startedBy: 't' }), /approved area/);
    await assert.rejects(f.manager.start({ provider: 'grok', cwd: f.project, startedBy: 't' }), /not installed/);
    const s = await f.manager.start({ provider: 'claude', cwd: f.project, prompt: 'Fix the login bug. Then test.', startedBy: 't' });
    assert.equal(s.status, 'running');
    assert.equal(s.title, 'Fix the login bug');
    assert.deepEqual(f.ptys[0]!.args, ['--session-id', s.providerSessionId, 'Fix the login bug. Then test.']);
    assert.equal(f.ptys[0]!.cwd, f.project);
    assert.equal(f.stored()[0]!.id, s.id);
  } finally { f.cleanup(); }
});

test('a folder inside .git is never a session folder', async () => {
  const f = setup();
  try {
    mkdirSync(join(f.project, '.git', 'hooks'), { recursive: true });
    await assert.rejects(f.manager.start({ provider: 'claude', cwd: join(f.project, '.git', 'hooks'), startedBy: 't' }), /\.git/);
    assert.equal(f.ptys.length, 0);
  } finally { f.cleanup(); }
});

test('a CLI installed after the worker started can be used without a restart', async () => {
  const f = setup();
  try {
    await assert.rejects(f.manager.start({ provider: 'grok', cwd: f.project, startedBy: 't' }), /not installed/);
    f.manager.updateClis([{ provider: 'grok', path: join(f.base, 'bin', 'grok.exe') }]);
    const s = await f.manager.start({ provider: 'grok', cwd: f.project, startedBy: 't' });
    assert.deepEqual(f.ptys[0]!.args, [...grokEdits(f.project), '--session-id', s.providerSessionId]);
  } finally { f.cleanup(); }
});

test('prompts wait for the CLI to settle, then type and press Enter', async () => {
  const f = setup([], { readyQuietMs: 300, readyMaxMs: 2_000 }); // quiet for far longer than a busy machine pauses
  try {
    const s = await f.manager.start({ provider: 'claude', cwd: f.project, startedBy: 't' });
    const pty = f.ptys[0]!;
    pty.output('loading...');
    const sending = f.manager.prompt(s.id, 'line one\nline two');
    // A few turns of the event loop, not a timed wait: how long they take cannot let the quiet period pass.
    for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(pty.written, [], 'nothing typed while output is still arriving');
    await sending;
    assert.deepEqual(pty.written, ['\x1b[200~line one\nline two\x1b[201~', '\r']);
    // One line is typed as it is: it holds no control characters, and a slash command still runs.
    await f.manager.prompt(s.id, 'single');
    assert.deepEqual(pty.written.slice(2), ['single', '\r']);
    await f.manager.prompt(s.id, '1');
    assert.deepEqual(pty.written.slice(4), ['1', '\r']);
    await assert.rejects(f.manager.prompt(s.id, '   '), /empty/);
  } finally { f.cleanup(); }
});

test('the Enter after a typed prompt waits until the CLI has shown it and been quiet a moment', async () => {
  // Long against how late a busy machine runs a timer: the checks that Enter has not been pressed yet
  // are made well before it can be.
  const f = setup([], { readyQuietMs: 500, readyMaxMs: 750, typedMsPerChar: 20, enterAgainMs: 0 });
  try {
    const s = await f.manager.start({ provider: 'claude', cwd: f.project, startedBy: 't' });
    const pty = f.ptys[0]!;
    await wait(800);
    const sending = f.manager.prompt(s.id, 'a long prompt');
    await until(() => pty.written.length === 1);
    await wait(125);
    pty.output('a long prompt');
    await wait(125);
    assert.deepEqual(pty.written, ['a long prompt'], 'not while it is still showing it');
    await sending;
    assert.deepEqual(pty.written, ['a long prompt', '\r']);
    // A longer one is given time for its length (60 characters, 20 ms each), shown or not.
    const longer = 'x'.repeat(60);
    const again = f.manager.prompt(s.id, longer);
    await until(() => pty.written.length === 3);
    await wait(50);
    pty.output(longer);
    await wait(800);
    assert.deepEqual(pty.written.slice(2), [longer]);
    await again;
    assert.deepEqual(pty.written.slice(2), [longer, '\r']);
  } finally { f.cleanup(); }
});

test('Enter is pressed once more if a typed prompt reached nothing, unless the screen asks for a key', async () => {
  const f = setup([], { readyQuietMs: 30, readyMaxMs: 100, typedMsPerChar: 0, enterAgainMs: 500 * SLACK });
  // The worker waits enterAgainMs for a sign the prompt went in; each check waits that and a half.
  const settle = 750 * SLACK;
  try {
    const s = await f.manager.start({ provider: 'claude', cwd: f.project, startedBy: 't' });
    const pty = f.ptys[0]!;
    await wait(100);
    // Nothing reached its conversation: once more, and only once.
    await f.manager.prompt(s.id, 'go');
    await until(() => pty.written.length === 3);
    await wait(settle); // and no third
    assert.deepEqual(pty.written, ['go', '\r', '\r']);
    // Its screen asks for a key after the prompt went in: an Enter would answer it.
    await f.manager.prompt(s.id, 'next');
    pty.output('Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n');
    await wait(settle);
    assert.deepEqual(pty.written.slice(3), ['next', '\r']);
    // While it asks, a prompt is refused rather than typed into the question.
    await assert.rejects(f.manager.prompt(s.id, 'more'), /waits for a key/);
    assert.equal(pty.written.length, 5);
    // It reached its conversation.
    pty.output('\x1b[2J\x1b[H> \r\n');
    await f.manager.prompt(s.id, 'third');
    const dir = join(f.home, '.claude', 'projects', 'p');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${s.providerSessionId}.jsonl`), JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'third' }, timestamp: new Date().toISOString() }) + '\n');
    await until(() => !!f.manager.list()[0]!.transcriptPath);
    await wait(settle);
    assert.deepEqual(pty.written.slice(5), ['third', '\r']);
  } finally { f.cleanup(); }
});

test('output streams to the manager with its position, and a redraw is a bounded snapshot', async () => {
  const f = setup();
  try {
    const s = await f.manager.start({ provider: 'claude', cwd: f.project, startedBy: 't' });
    f.ptys[0]!.output('hello ');
    f.ptys[0]!.output('world');
    await until(() => f.sent.some(m => m.type === 'output'));
    const outputs = f.sent.filter(m => m.type === 'output');
    assert.equal(outputs.map(m => m.data).join(''), 'hello world');
    assert.equal(outputs.at(-1)!.end, 11);
    f.sent.length = 0;
    f.manager.redraw(s.id);
    assert.deepEqual(f.sent, [{ type: 'snapshot', sessionId: s.id, data: 'hello world', end: 11 }]);
    assert.deepEqual(f.ptys[0]!.sizes, [], 'no resize to make the CLI repaint');
    assert.deepEqual(f.manager.heads()[s.id], { messages: 0, output: 11 });
  } finally { f.cleanup(); }
});

test('activity is a small message at most every so often, and a repaint after a resize is not activity', async () => {
  const f = setup([], { activityMs: 200 });
  try {
    const a = await f.manager.start({ provider: 'claude', cwd: f.project, startedBy: 't' });
    const b = await f.manager.start({ provider: 'claude', cwd: f.project, startedBy: 't' });
    f.sent.length = 0;
    for (let i = 0; i < 20; i++) f.ptys[0]!.output(`thinking ${i}...`);
    const activity = f.sent.filter(m => m.type === 'activity');
    assert.equal(activity.length, 1, 'once for a burst');
    assert.equal(activity[0]!.sessionId, a.id);
    assert.ok(!f.sent.some(m => m.type === 'session'), 'output alone never sends the whole session');
    f.manager.resize(b.id, 100, 30);
    f.manager.resize(b.id, 100, 30);
    assert.deepEqual(f.ptys[1]!.sizes, [[100, 30]], 'the same size twice is one resize');
    f.ptys[1]!.output('full screen repaint');
    assert.ok(!f.sent.some(m => m.type === 'activity' && m.sessionId === b.id));
    await wait(220);
    f.ptys[0]!.output('more');
    assert.equal(f.sent.filter(m => m.type === 'activity' && m.sessionId === a.id).length, 2);
  } finally { f.cleanup(); }
});

test('exit, stop, and restart-after-crash states', async () => {
  const f = setup();
  try {
    const a = await f.manager.start({ provider: 'claude', cwd: f.project, startedBy: 't' });
    const b = await f.manager.start({ provider: 'claude', cwd: f.project, startedBy: 't' });
    f.ptys[0]!.exit(0);
    f.manager.stop(b.id);
    const byId = Object.fromEntries(f.manager.list().map(s => [s.id, s]));
    assert.equal(byId[a.id]!.status, 'exited');
    assert.equal(byId[a.id]!.exitCode, 0);
    assert.equal(byId[b.id]!.status, 'stopped');
    assert.equal(f.ptys[1]!.killed, true);
    await f.manager.forget(a.id);
    await assert.rejects(f.manager.forget(a.id), /Unknown session/);
    assert.equal(f.stored().length, 1);

    // A new worker process loading a state file where a session was running.
    const g = setup([{ ...b, status: 'running', pid: 42 }]);
    try {
      await g.manager.restore();
      assert.equal(g.manager.list()[0]!.status, 'interrupted');
      assert.equal(g.manager.list()[0]!.pid, undefined);
    } finally { g.cleanup(); }
  } finally { f.cleanup(); }
});

test('Claude transcript is found by session ID and feeds the chat view, numbered', async () => {
  const f = setup();
  try {
    const s = await f.manager.start({ provider: 'claude', cwd: f.project, startedBy: 't' });
    const dir = join(f.home, '.claude', 'projects', 'p-app');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${s.providerSessionId}.jsonl`);
    const record = (role: string, text: string, uuid: string) =>
      JSON.stringify({ type: role, uuid, message: { role, content: [{ type: 'text', text }] }, timestamp: '2026-09-29T10:00:00Z' }) + '\n';
    writeFileSync(file, record('user', 'Can you add dark mode?', 'u1'));
    await until(() => f.manager.list()[0]!.transcriptPath === file);
    assert.equal(f.manager.list()[0]!.title, 'Add dark mode');
    const opened = f.sent.find(m => m.type === 'messages' && m.replace);
    assert.ok(opened && opened.type === 'messages' && opened.upTo === 2);
    appendFileSync(file, record('assistant', 'Done.', 'a1'));
    await until(() => f.sent.some(m => m.type === 'messages' && !m.replace));
    const live = f.sent.filter(m => m.type === 'messages' && !m.replace);
    assert.deepEqual(live.flatMap(m => (m.type === 'messages' ? m.messages.map(x => x.text) : [])), ['Done.']);
    const last = live.at(-1)!;
    assert.equal(last.type === 'messages' ? last.upTo : undefined, 3);
    assert.deepEqual(f.manager.heads()[s.id]!.messages, 3);

    // After a reconnect the manager asks only for what it lacks.
    f.sent.length = 0;
    f.manager.resend(s.id, 2);
    assert.deepEqual(f.sent.map(m => m.type === 'messages' && [m.messages.map(x => x.text), m.replace, m.upTo]), [[['Done.'], undefined, 3]]);
    f.sent.length = 0;
    f.manager.resend(s.id, 3);
    assert.equal(f.sent.length, 0, 'it has everything');
    f.manager.resend(s.id, 0, true);
    assert.deepEqual(f.sent.map(m => m.type === 'messages' ? [m.type, m.replace, m.messages.length] : [m.type]), [['messages', true, 2], ['snapshot']]);
  } finally { f.cleanup(); }
});

test('Codex transcript is matched by folder and launch time, and never claimed twice', async () => {
  const f = setup();
  try {
    const s = await f.manager.start({ provider: 'codex', cwd: f.project, startedBy: 't' });
    assert.deepEqual(f.ptys[0]!.args, [...CODEX_EDITS, ...CODEX_NO_UPDATE]);
    const now = new Date();
    const day = join(f.home, '.codex', 'sessions', String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0'));
    mkdirSync(day, { recursive: true });
    const meta = (id: string, cwd: string, timestamp: string) => JSON.stringify({ type: 'session_meta', timestamp, payload: { id, cwd, timestamp } }) + '\n';
    const oldId = '00000000-0000-4000-8000-000000000001';
    const newId = '00000000-0000-4000-8000-000000000002';
    writeFileSync(join(day, `rollout-old-${oldId}.jsonl`), meta(oldId, f.project, '2020-01-01T00:00:00Z'));
    writeFileSync(join(day, `rollout-other-${newId}.jsonl`), meta(newId, join(f.root, 'elsewhere'), now.toISOString()));
    await wait(120);
    assert.equal(f.manager.list()[0]!.transcriptPath, undefined, 'old files and other folders are ignored');
    const mine = '00000000-0000-4000-8000-000000000003';
    const path = join(day, `rollout-mine-${mine}.jsonl`);
    writeFileSync(path, meta(mine, f.project, new Date().toISOString()));
    await until(() => f.manager.list()[0]!.transcriptPath === path);
    assert.equal(f.manager.list().find(x => x.id === s.id)!.providerSessionId, mine);
  } finally { f.cleanup(); }
});

test('resume continues the conversation when a transcript exists, otherwise starts fresh', async () => {
  const f = setup();
  try {
    const s = await f.manager.start({ provider: 'claude', cwd: f.project, startedBy: 't' });
    f.manager.stop(s.id);
    await f.manager.resume(s.id);
    assert.equal(f.ptys[1]!.args[0], '--session-id', 'nothing was ever written, so start fresh');
    const fresh = f.manager.list()[0]!.providerSessionId!;
    const dir = join(f.home, '.claude', 'projects', 'p');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${fresh}.jsonl`), '');
    await until(() => !!f.manager.list()[0]!.transcriptPath);
    f.manager.stop(s.id);
    await f.manager.resume(s.id);
    assert.deepEqual(f.ptys[2]!.args, ['--resume', fresh]);
    await assert.rejects(f.manager.resume(s.id), /already running/);
  } finally { f.cleanup(); }
});

test('two resumes at once start one terminal', async () => {
  const f = setup();
  try {
    const s = await f.manager.start({ provider: 'claude', cwd: f.project, startedBy: 't' });
    f.manager.stop(s.id);
    const results = await Promise.allSettled([f.manager.resume(s.id), f.manager.resume(s.id)]);
    assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(f.ptys.length, 2);
  } finally { f.cleanup(); }
});

test('a session can work in a project\'s other repositories too, given again when it is resumed', async () => {
  const f = setup();
  try {
    const api = join(f.root, 'api');
    const db = join(f.root, 'db');
    mkdirSync(api);
    mkdirSync(db);
    // Every folder has to be approved, as the one it starts in has to.
    await assert.rejects(f.manager.start({ provider: 'claude', cwd: f.project, dirs: [api, join(f.base, 'outside')], startedBy: 't' }), /approved area/);
    await assert.rejects(f.manager.start({ provider: 'claude', cwd: f.project, dirs: [join(f.root, 'missing')], startedBy: 't' }), /does not exist/);
    await assert.rejects(f.manager.start({ provider: 'claude', cwd: f.project, dirs: Array.from({ length: 21 }, () => api), startedBy: 't' }), /At most 20/);
    assert.equal(f.ptys.length, 0);

    // Claude: the list goes first, so the option after it ends it. The folder it starts in, and twice, count once.
    const s = await f.manager.start({ provider: 'claude', cwd: f.project, dirs: [api, f.project, db, api], prompt: 'Rename the field everywhere', startedBy: 't' });
    assert.deepEqual(s.dirs, [api, db]);
    assert.deepEqual(f.ptys[0]!.args, ['--add-dir', api, db, '--session-id', s.providerSessionId, 'Rename the field everywhere']);
    assert.deepEqual(f.stored()[0]!.dirs, [api, db]);
    // Codex: one --add-dir each.
    const c = await f.manager.start({ provider: 'codex', cwd: f.project, dirs: [db], prompt: 'Go', startedBy: 't' });
    assert.deepEqual([c.dirs, f.ptys[1]!.args], [[db], [...CODEX_EDITS, ...CODEX_NO_UPDATE, '--add-dir', db, 'Go']]);

    // Resumed, it has them again; one that has gone does not stop it.
    const dir = join(f.home, '.claude', 'projects', 'p');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${s.providerSessionId}.jsonl`), '');
    await until(() => !!f.manager.list().find(x => x.id === s.id)!.transcriptPath);
    f.manager.stop(s.id);
    rmSync(db, { recursive: true });
    await f.manager.resume(s.id);
    assert.deepEqual(f.ptys[2]!.args, ['--add-dir', api, '--resume', s.providerSessionId]);
  } finally { f.cleanup(); }
});

test('a worker that lost its state can adopt a session the manager still knows', async () => {
  const f = setup();
  try {
    const known: SessionInfo = {
      id: '9a9a9a9a-0000-4000-8000-000000000009', deviceId: 'dev-1', provider: 'claude', providerSessionId: '11111111-1111-4111-8111-111111111111',
      cwd: f.project, status: 'running', createdAt: new Date().toISOString(), startedBy: 't',
      transcriptPath: join(f.home, 'missing.jsonl'),
    };
    const s = await f.manager.resume(known.id, known);
    assert.equal(s.status, 'running');
    assert.equal(f.ptys[0]!.args[0], '--session-id', 'transcript is missing on this device, so it starts fresh');
    await assert.rejects(f.manager.resume('nope'), /Unknown session/);
  } finally { f.cleanup(); }
});
