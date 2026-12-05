// Sessions with their documents folder, pictures and files, model choices and session tools.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CliInfo, SessionInfo, WorkerMessage } from '../src/shared/protocol/index.ts';
import { docsNote } from '../src/worker/files/docs.ts';
import { SessionManager } from '../src/worker/sessions/manager.ts';
import type { SessionManagerOptions } from '../src/worker/sessions/manager.ts';
import { SessionToolsFiles } from '../src/worker/sessiontools.ts';
import { CODEX_EDITS, CODEX_NO_UPDATE, fakeSpawner, grokEdits, until } from './helpers.ts';

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest of a picture')]);

function setup(clis: (base: string) => CliInfo[], extra: Partial<SessionManagerOptions> = {}, docs = false) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'sm-session-files-')));
  const project = join(base, 'projects', 'app');
  mkdirSync(project, { recursive: true });
  mkdirSync(join(base, 'home'), { recursive: true });
  const fake = fakeSpawner();
  const emitted: WorkerMessage[] = [];
  let stored: SessionInfo[] = [];
  const manager = new SessionManager({
    deviceId: 'dev-1', roots: [join(base, 'projects')], home: join(base, 'home'), spawn: fake.spawn, emit: m => { emitted.push(m); },
    clis: clis(base), store: { load: async () => stored, save: s => { stored = s; } },
    readyQuietMs: 10, readyMaxMs: 50, outputFlushMs: 5, transcriptFindMs: 20, transcriptPollMs: 20,
    ...(docs ? { docsRoot: join(base, 'docs') } : {}), ...extra,
  });
  const cleanup = () => { manager.shutdown(); rmSync(base, { recursive: true, force: true }); };
  return { base, project, manager, ptys: fake.ptys, emitted, stored: () => stored, cleanup };
}

test('each AI session gets a documents folder and is told of it, and what it writes there is listed with it', { timeout: 15_000 }, async () => {
  const f = setup(base => [
    { provider: 'claude', path: join(base, 'claude') }, { provider: 'grok', path: join(base, 'grok') },
    { provider: 'codex', path: join(base, 'codex.cmd') }, { provider: 'tmux', path: '/usr/bin/tmux' },
  ], { docsPollMs: 20 }, true);
  const docsRoot = join(f.base, 'docs');
  try {
    // Claude takes standing instructions: told on every start, and given the folder as its own.
    const claude = await f.manager.start({ provider: 'claude', cwd: f.project, prompt: 'Write the plan', startedBy: 't' });
    const folder = join(docsRoot, claude.id);
    assert.ok(existsSync(folder));
    assert.deepEqual(f.ptys[0]!.args.slice(0, 4), ['--append-system-prompt', docsNote(folder), '--add-dir', folder]);
    assert.equal(f.ptys[0]!.args.at(-1), 'Write the plan');
    assert.equal(f.ptys[0]!.env.SM_DOCS, folder);
    assert.equal(claude.dirs, undefined);
    writeFileSync(join(folder, 'plan.md'), '# The plan');
    await until(() => f.emitted.some(m => m.type === 'session' && m.session.id === claude.id && m.session.docs?.[0]?.path === 'plan.md'));
    assert.equal((await f.manager.readDoc(claude.id, 'plan.md')).text, '# The plan');

    // Grok takes none: it is told after its first prompt (its title is the prompt's).
    const grok = await f.manager.start({ provider: 'grok', cwd: f.project, prompt: 'Notes please', startedBy: 't' });
    assert.equal(f.ptys[1]!.args.at(-1), `Notes please\n\n${docsNote(join(docsRoot, grok.id))}`);
    assert.equal(grok.title, 'Notes please');
    // Through a shim the prompt is typed, the note with it.
    const codex = await f.manager.start({ provider: 'codex', cwd: f.project, prompt: 'A report', startedBy: 't' });
    assert.ok(f.ptys[2]!.args.join(' ').includes(`"${join(docsRoot, codex.id)}"`), 'through cmd.exe, each argument quoted');
    await until(() => f.ptys[2]!.written.some(w => w.includes(`A report\n\n${docsNote(join(docsRoot, codex.id))}`)));
    // A terminal has none.
    const terminal = await f.manager.start({ provider: 'tmux', cwd: '', startedBy: 't' });
    assert.equal(existsSync(join(docsRoot, terminal.id)), false);
    assert.equal(f.ptys[3]!.env.SM_DOCS, undefined);
    await assert.rejects(f.manager.readDoc(terminal.id, 'x.md'), /has no documents/);

    // Resumed: the folder and the instructions again.
    f.manager.stop(claude.id);
    await f.manager.resume(claude.id);
    assert.deepEqual(f.ptys[4]!.args.slice(0, 4), ['--append-system-prompt', docsNote(folder), '--add-dir', folder]);
    // Removed with the session.
    f.manager.stop(claude.id);
    await f.manager.forget(claude.id);
    assert.equal(existsSync(folder), false);
  } finally { f.cleanup(); }
});

test('Codex that quits over its extra folders is started again without them, once', async () => {
  const f = setup(base => [{ provider: 'codex', path: join(base, 'codex') }], { readyMaxMs: 200 });
  const other = join(f.base, 'projects', 'api');
  mkdirSync(other);
  const home = join(f.base, 'home');
  // An account whose own settings keep it read-only (so the app gives it no sandbox of its own).
  mkdirSync(join(home, '.codex'));
  writeFileSync(join(home, '.codex', 'config.toml'), 'sandbox_mode = "read-only"\napproval_policy = "on-request"\n');
  const refused = (dirs: string) => `Error adding directories: Ignoring --add-dir (${dirs}) because the effective permissions do not allow additional writable roots.\r\n`;
  const said = (id: string) => f.emitted.flatMap(m => (m.type === 'output' && m.sessionId === id ? [m.data] : [])).join('');
  try {
    const s = await f.manager.start({ provider: 'codex', cwd: f.project, dirs: [other], prompt: 'Review the branch', startedBy: 't' });
    const docs = join(f.base, 'docs', s.id);
    assert.deepEqual(f.ptys[0]!.args, [...CODEX_NO_UPDATE, '--add-dir', other, 'Review the branch']);
    f.ptys[0]!.output(refused(other));
    f.ptys[0]!.exit(1);
    await until(() => f.ptys.length === 2);
    assert.deepEqual(f.ptys[1]!.args, [...CODEX_NO_UPDATE, 'Review the branch']);
    assert.equal(f.ptys[1]!.cwd, f.project);
    assert.equal(f.manager.list().find(x => x.id === s.id)!.status, 'running');
    await until(() => /Started again without them/.test(said(s.id)));
    assert.match(said(s.id), /additional writable roots[\s\S]*Started again without them/);
    assert.ok(!existsSync(docs), 'no documents root here');
    // Quitting again is the end of it.
    f.ptys[1]!.output(refused(other));
    f.ptys[1]!.exit(1);
    assert.equal(f.ptys.length, 2);
    assert.equal(f.manager.list().find(x => x.id === s.id)!.status, 'exited');
    // Quitting for anything else is not started again either.
    const t = await f.manager.start({ provider: 'codex', cwd: f.project, prompt: 'Go', startedBy: 't' });
    f.ptys[2]!.output('Error: something else\r\n');
    f.ptys[2]!.exit(1);
    assert.equal(f.ptys.length, 3);
    assert.equal(f.manager.list().find(x => x.id === t.id)!.status, 'exited');
  } finally { f.cleanup(); }
});

test('a CLI that asks whether to trust its folder gets its typed first prompt only once that is answered', async () => {
  const f = setup(base => [{ provider: 'codex', path: join(base, 'codex.cmd') }], { readyQuietMs: 30, readyMaxMs: 200 });
  try {
    const t = await f.manager.start({ provider: 'codex', cwd: f.project, prompt: 'Look', startedBy: 't' });
    const pty = f.ptys[0]!;
    pty.output('Trust this folder? Codex can read, edit, and run files here.\r\n\r\n\x1b[1m›\x1b[0m 1. Trust and continue\r\n  2. Back\r\n');
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.deepEqual(pty.written, []);
    // A prompt is refused while it asks; keys typed at the terminal go as they are.
    await assert.rejects(f.manager.prompt(t.id, 'Something else'), /waits for a key/);
    f.manager.input(t.id, '2\r');
    assert.deepEqual(pty.written, ['2\r']);
    pty.output('\x1b[2J\x1b[H› Ask Codex to do anything\r\n  ? for shortcuts\r\n');
    await until(() => pty.written.some(w => w.includes('Look')));
    assert.deepEqual(pty.written[1], '\x1b[200~Look\x1b[201~');
  } finally { f.cleanup(); }
});

test('a worker takes pictures and files for its AI sessions only, in its uploads folder or one chosen', async () => {
  const clis = (base: string): CliInfo[] => [{ provider: 'claude', path: join(base, 'claude') }, { provider: 'tmux', path: '/usr/bin/tmux' }];
  const f = setup(clis);
  const inbox = join(f.base, 'inbox');
  const g = setup(clis, { uploadFolder: inbox });
  try {
    const ai = await g.manager.start({ provider: 'claude', cwd: g.project, startedBy: 't' });
    const path = await g.manager.addUpload(ai.id, 'shot.png', png.toString('base64'));
    assert.equal(dirname(path), inbox);
    assert.deepEqual(readFileSync(path), png);
    const notes = await g.manager.addUpload(ai.id, 'notes.md', Buffer.from('# Notes').toString('base64'), 'file');
    assert.equal(readFileSync(notes, 'utf8'), '# Notes');
    const chosen = join(g.base, 'chosen', 'deeper');
    assert.equal(dirname(await g.manager.addUpload(ai.id, 'shot.png', png.toString('base64'), 'picture', chosen)), chosen);
    const terminal = await g.manager.start({ provider: 'tmux', cwd: '', startedBy: 't' });
    await assert.rejects(g.manager.addUpload(terminal.id, 'shot.png', png.toString('base64')), /Pictures can only be given to an AI session/);
    await assert.rejects(g.manager.addUpload(terminal.id, 'notes.md', 'AAAA', 'file'), /Files can only be given to an AI session/);
    await assert.rejects(g.manager.addUpload('nope', 'shot.png', png.toString('base64')), /Unknown session/);
    await assert.rejects(g.manager.addUpload(ai.id, 'not.png', Buffer.from('plain text').toString('base64')), /Only PNG/);
    // Without one set, the home's Downloads.
    const other = await f.manager.start({ provider: 'claude', cwd: f.project, startedBy: 't' });
    assert.equal(dirname(await f.manager.addUpload(other.id, 'shot.png', png.toString('base64'))), join(f.base, 'home', 'Downloads'));
  } finally { f.cleanup(); g.cleanup(); }
});

test('a worker starts a session with its model and effort, keeps them, and resumes with them', async () => {
  const f = setup(base => [{ provider: 'codex', path: join(base, 'codex.exe') }, { provider: 'grok', path: join(base, 'grok.exe') }, { provider: 'tmux', path: '/usr/bin/tmux' }]);
  try {
    const s = await f.manager.start({ provider: 'codex', cwd: f.project, prompt: 'go', model: 'gpt-6-luna', effort: 'high', startedBy: 't' });
    assert.deepEqual([s.model, s.effort], ['gpt-6-luna', 'high']);
    assert.deepEqual(f.ptys[0]!.args, [...CODEX_EDITS, ...CODEX_NO_UPDATE, '-m', 'gpt-6-luna', '-c', 'model_reasoning_effort=high', 'go']);
    assert.equal(f.stored()[0]!.model, 'gpt-6-luna');
    f.manager.stop(s.id);
    await f.manager.resume(s.id);
    // It had written no conversation yet, so it starts afresh: with them still.
    assert.deepEqual(f.ptys[1]!.args, [...CODEX_EDITS, ...CODEX_NO_UPDATE, '-m', 'gpt-6-luna', '-c', 'model_reasoning_effort=high']);
    // Only words a CLI can be given as they are; and a terminal has neither.
    await assert.rejects(f.manager.start({ provider: 'codex', cwd: f.project, model: 'gpt "x" & calc', startedBy: 't' }), /not a model name/);
    await assert.rejects(f.manager.start({ provider: 'codex', cwd: f.project, model: '--config=x', startedBy: 't' }), /not a model name/);
    await assert.rejects(f.manager.start({ provider: 'codex', cwd: f.project, effort: 'High!', startedBy: 't' }), /not an effort level/);
    await assert.rejects(f.manager.start({ provider: 'tmux', cwd: '', model: 'gpt-6-luna', startedBy: 't' }), /terminal has no model/);
    // Empty is the CLI's own.
    const plain = await f.manager.start({ provider: 'codex', cwd: f.project, model: '', effort: '', startedBy: 't' });
    assert.equal(plain.model, undefined);
    assert.equal(f.ptys.at(-1)!.env.GROK_CONFIG, undefined);
    // Grok gets them in its environment, when started and when resumed.
    const grok = await f.manager.start({ provider: 'grok', cwd: f.project, model: 'grok-4.6', effort: 'low', startedBy: 't' });
    assert.deepEqual(f.ptys.at(-1)!.args, [...grokEdits(f.project), '--session-id', grok.providerSessionId]);
    assert.deepEqual(JSON.parse(f.ptys.at(-1)!.env.GROK_CONFIG!).models, { default: 'grok-4.6', default_reasoning_effort: 'low' });
    f.manager.stop(grok.id);
    await f.manager.resume(grok.id);
    assert.deepEqual(JSON.parse(f.ptys.at(-1)!.env.GROK_CONFIG!).models, { default: 'grok-4.6', default_reasoning_effort: 'low' });
  } finally { f.cleanup(); }
});

test('a session runs without the worker\'s settings and secrets, with only its own SM_ variables', async () => {
  const f = setup(base => [{ provider: 'claude', path: join(base, 'claude') }]);
  const before = { token: process.env.SM_TOKEN, url: process.env.SM_MANAGER_URL };
  process.env.SM_TOKEN = 'worker-secret-token';
  process.env.SM_MANAGER_URL = 'ws://manager.example.ts.net:7410/worker';
  try {
    const s = await f.manager.start({ provider: 'claude', cwd: f.project, startedBy: 't' });
    const env = f.ptys[0]!.env;
    assert.equal(env.SM_TOKEN, undefined);
    assert.equal(env.SM_MANAGER_URL, undefined);
    assert.equal(env.SM_SESSION_ID, s.id);
    assert.ok(!Object.values(env).includes('worker-secret-token'));
    assert.deepEqual(Object.keys(env).filter(k => k.startsWith('SM_')).sort(), ['SM_SESSION_ID']);
  } finally {
    if (before.token === undefined) delete process.env.SM_TOKEN; else process.env.SM_TOKEN = before.token;
    if (before.url === undefined) delete process.env.SM_MANAGER_URL; else process.env.SM_MANAGER_URL = before.url;
    f.cleanup();
  }
});

test('the worker gives a session the tools only once the manager has sent its token, on every start and resume', async () => {
  const f = setup(() => [{ provider: 'claude', path: '/usr/bin/claude' }, { provider: 'tmux', path: '/usr/bin/tmux' }]);
  const data = join(f.base, 'data');
  const files = new SessionToolsFiles(data, 'ws://manager.example.ts.net:7410/worker', '/opt/sm/src/mcp/main.ts', { platform: 'linux' });
  const tools = setup(() => [{ provider: 'claude', path: '/usr/bin/claude' }, { provider: 'tmux', path: '/usr/bin/tmux' }], { sessionTools: id => files.current(id) });
  try {
    const given = await tools.manager.start({ provider: 'claude', cwd: tools.project, startedBy: 't' });
    assert.ok(!tools.ptys[0]!.args.includes('--mcp-config'), 'none given: no tools');
    tools.manager.stop(given.id);
    const other = await tools.manager.start({ provider: 'claude', cwd: tools.project, startedBy: 't' });
    tools.manager.stop(other.id);

    await files.set({ [given.id]: 'aaa.bbb.ccc', [other.id]: 'not a token' }, id => tools.manager.has(id));
    const folder = join(data, 'session-tools', given.id);
    const config = join(folder, 'claude.json');
    assert.equal(readFileSync(join(folder, 'token'), 'utf8'), 'aaa.bbb.ccc');
    await tools.manager.resume(given.id);
    assert.deepEqual(tools.ptys[2]!.args.slice(0, 4), ['--mcp-config', config, '--allowedTools', 'mcp__sessions']);
    assert.equal(tools.ptys[2]!.env.SM_SESSION_ID, given.id);
    await tools.manager.resume(other.id);
    assert.ok(!tools.ptys[3]!.args.includes('--mcp-config'), 'only the session given them');
    // A terminal is not an AI session.
    await tools.manager.start({ provider: 'tmux', cwd: '', startedBy: 't' });
    assert.ok(!tools.ptys[4]!.args.includes('--mcp-config'));
    // Taken back: its next start has none.
    await files.set({});
    tools.manager.stop(given.id);
    await tools.manager.resume(given.id);
    assert.ok(!tools.ptys[5]!.args.includes('--mcp-config'));
  } finally { tools.cleanup(); f.cleanup(); }
});
