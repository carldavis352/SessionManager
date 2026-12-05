// Sessions started outside the app are found, read-only, without blocking the worker.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionInfo, WorkerMessage } from '../src/shared/protocol/index.ts';
import { ExternalSessions } from '../src/worker/discovery/index.ts';
import type { ProcessDetails, ProcessProbe } from '../src/worker/processes.ts';
import { until } from './helpers.ts';

const claudeId = '11111111-1111-4111-8111-111111111111';
const grokId = '22222222-2222-4222-8222-222222222222';
const codexId = '33333333-3333-4333-8333-333333333333';
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

interface Setup {
  scope?: 'approved' | 'all';
  managed?: SessionInfo[];
  keepEndedMs?: number;
  keepEndedBackgroundMs?: number;
  activityMs?: number;
}

function setup(options: Setup = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-discovery-')));
  const home = join(base, 'home');
  const root = join(base, 'projects');
  const project = join(root, 'example-project');
  mkdirSync(join(home, '.claude', 'sessions'), { recursive: true });
  mkdirSync(join(home, '.grok'), { recursive: true });
  mkdirSync(project, { recursive: true });
  const names = new Map<number, string>();
  const details = new Map<number, ProcessDetails>();
  const detailCalls: number[][] = [];
  /** CLAUDE_CONFIG_DIR per process, for runs given their own config folder. */
  const configDirs = new Map<number, string>();
  const probe: ProcessProbe = {
    names: async () => new Map(names),
    details: async pids => { detailCalls.push(pids); return new Map(pids.map(p => [p, details.get(p) ?? null])); },
    env: async (pid, name) => (name === 'CLAUDE_CONFIG_DIR' ? configDirs.get(pid) : undefined),
    startTime: async pid => details.get(pid)?.started,
  };
  const sent: WorkerMessage[] = [];
  const dataDir = join(home, '.session-manager');
  const found = new ExternalSessions({
    deviceId: 'dev-1', home, roots: [root], scope: options.scope ?? 'approved', probe,
    managed: () => options.managed ?? [], emit: m => sent.push(m), keepEndedMs: options.keepEndedMs,
    keepEndedBackgroundMs: options.keepEndedBackgroundMs, ownDataDir: dataDir, activityMs: options.activityMs,
  });
  const claudeRegistry = (pid: number, over: Record<string, unknown> = {}) =>
    writeFileSync(join(home, '.claude', 'sessions', `${pid}.json`), JSON.stringify({
      pid, sessionId: claudeId, cwd: project, startedAt: Date.parse('2026-10-04T10:00:00Z'), kind: 'interactive',
      entrypoint: 'cli', name: 'app-7f', status: 'busy', ...over,
    }));
  const claudeTranscript = (id = claudeId) => {
    const dir = join(home, '.claude', 'projects', 'C--projects-example-project');
    mkdirSync(dir, { recursive: true });
    return join(dir, `${id}.jsonl`);
  };
  const line = (role: string, text: string, uuid: string) =>
    JSON.stringify({ type: role, uuid, message: { role, content: [{ type: 'text', text }] }, timestamp: '2026-10-04T10:00:01Z' }) + '\n';
  return {
    base, home, root, project, names, details, detailCalls, configDirs, dataDir, sent, found, claudeRegistry, claudeTranscript, line,
    cleanup: () => { found.stop(); rmSync(base, { recursive: true, force: true }); },
  };
}

test('a Claude session from its own registry is found exactly, with its busy/idle state', async () => {
  const f = setup();
  try {
    f.claudeRegistry(500);
    f.names.set(500, 'claude.exe');
    const transcript = f.claudeTranscript();
    writeFileSync(transcript, f.line('user', 'Can you add a login page?', 'u1') + f.line('assistant', 'Done.', 'a1'));
    await f.found.scan();
    const [s] = f.found.list();
    assert.equal(s!.id, `ext-claude-${claudeId}`);
    assert.deepEqual(s!.external, { match: 'exact', busy: true, source: 'cli' });
    assert.equal(s!.status, 'running');
    assert.equal(s!.pid, 500);
    assert.equal(s!.cwd, f.project);
    assert.equal(s!.title, 'Add a login page', 'the first prompt beats the generated name');
    assert.equal(s!.transcriptPath, transcript);
    const history = f.sent.find(m => m.type === 'messages') as any;
    assert.deepEqual(history.messages.map((m: any) => m.text), ['Can you add a login page?', 'Done.']);
    assert.equal(history.replace, true);
    assert.equal(typeof history.upTo, 'number');
    assert.deepEqual(f.sent.map(m => m.type), ['session', 'messages'],
      'the session is announced before its conversation, or the manager would drop the messages');

    // The CLI goes idle and the conversation continues.
    f.sent.length = 0;
    f.claudeRegistry(500, { status: 'idle' });
    appendFileSync(transcript, f.line('user', 'Now add tests', 'u2'));
    await f.found.scan();
    await f.found.poll();
    assert.equal(f.found.list()[0]!.external!.busy, false);
    assert.deepEqual(f.sent.filter(m => m.type === 'messages').flatMap(m => (m as any).messages.map((x: any) => x.text)), ['Now add tests']);
    assert.ok(f.found.list()[0]!.lastActivityAt);
  } finally { f.cleanup(); }
});

test('activity is told in a small message at most every activityMs, not as the whole session', async () => {
  // The clock is the test's own, so how long each poll takes on a busy machine cannot change what it asserts.
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-04T10:00:00Z') });
  const f = setup({ activityMs: 60 });
  try {
    f.claudeRegistry(500);
    f.names.set(500, 'claude.exe');
    const transcript = f.claudeTranscript();
    writeFileSync(transcript, f.line('user', 'Write the release notes', 'u1'));
    await f.found.scan();
    f.sent.length = 0;
    for (let i = 0; i < 5; i++) {
      appendFileSync(transcript, f.line('assistant', `Step ${i}`, `a${i}`));
      await f.found.poll();
    }
    assert.equal(f.sent.filter(m => m.type === 'session').length, 0, 'activity alone never sends the whole session');
    assert.ok(f.sent.filter(m => m.type === 'activity').length <= 1);
    mock.timers.tick(80);
    appendFileSync(transcript, f.line('assistant', 'Done', 'a9'));
    await f.found.poll();
    const activity = f.sent.filter(m => m.type === 'activity') as any[];
    assert.ok(activity.length >= 1 && activity.length <= 2);
    assert.equal(activity.at(-1).sessionId, `ext-claude-${claudeId}`);
    assert.equal(activity.at(-1).busy, true);
    assert.ok(Date.parse(activity.at(-1).at) > 0);
  } finally { mock.timers.reset(); f.cleanup(); }
});

test('after a reconnect only the messages the manager lacks are sent', async () => {
  const f = setup();
  try {
    f.claudeRegistry(500);
    f.names.set(500, 'claude.exe');
    const transcript = f.claudeTranscript();
    writeFileSync(transcript, f.line('user', 'First', 'u1') + f.line('assistant', 'One', 'a1'));
    await f.found.scan();
    const id = `ext-claude-${claudeId}`;
    const had = f.found.heads()[id]!;
    assert.deepEqual(had, { messages: (f.sent.find(m => m.type === 'messages') as any).upTo, output: 0 });
    appendFileSync(transcript, f.line('user', 'Second', 'u2'));
    await f.found.poll();
    f.sent.length = 0;
    f.found.resend(id, had.messages);
    assert.deepEqual(f.sent.map(m => [(m as any).replace, (m as any).messages.map((x: any) => x.text)]), [[undefined, ['Second']]]);
    f.sent.length = 0;
    f.found.resend(id, f.found.heads()[id]!.messages);
    assert.deepEqual(f.sent, [], 'nothing when the manager has everything');
    f.found.resend(id);
    assert.equal((f.sent[0] as any).replace, true, 'a manager that has nothing gets it all');
  } finally { f.cleanup(); }
});

test('stale registry files, quick one-off calls, our own calls, odd records and reused PIDs are not sessions', async () => {
  const f = setup();
  try {
    f.claudeRegistry(500);                                  // process is gone
    f.claudeRegistry(501, { sessionId: 'a'.repeat(8) });    // PID now belongs to something else
    f.names.set(501, 'browser.exe');
    // The manager's own headless call, run from the app's data folder.
    f.claudeRegistry(502, { sessionId: 'b'.repeat(8), entrypoint: 'sdk-cli', cwd: f.dataDir });
    f.names.set(502, 'claude.exe');
    // A script's one-off headless call that only just started.
    f.claudeRegistry(504, { sessionId: 'c'.repeat(8), entrypoint: 'sdk-cli', startedAt: Date.now() });
    f.names.set(504, 'claude.exe');
    // A conversation ID that could lead out of its folder.
    f.claudeRegistry(505, { sessionId: '../../escape' });
    f.names.set(505, 'claude.exe');
    writeFileSync(join(f.home, '.claude', 'sessions', '503.json'), '{ not json');
    await f.found.scan();
    assert.deepEqual(f.found.list(), []);
  } finally { f.cleanup(); }
});

test('a background run with its own config folder is found, watch-only', async () => {
  const f = setup({ keepEndedBackgroundMs: 40 });
  try {
    // Another program gives each of its runs a private Claude config folder outside the home folder.
    const configDir = join(f.base, 'tmp', 'agent-runner-run1', 'provider');
    mkdirSync(join(configDir, 'sessions'), { recursive: true });
    mkdirSync(join(configDir, 'projects', '-projects-example-project'), { recursive: true });
    writeFileSync(join(configDir, 'sessions', '900.json'), JSON.stringify({
      pid: 900, sessionId: claudeId, cwd: f.project, startedAt: Date.now() - 5 * 60_000, kind: 'interactive', entrypoint: 'sdk-ts', status: 'busy',
    }));
    writeFileSync(join(configDir, 'projects', '-projects-example-project', `${claudeId}.jsonl`), f.line('user', 'Triage the open issues and fix the flaky test', 'u1'));
    f.names.set(900, 'claude');
    await f.found.scan();
    assert.deepEqual(f.found.list(), [], 'without knowing its config folder there is nothing to find');

    // The config folder of a process is asked once; a new process of the same PID would be a new entry.
    f.names.delete(900);
    await f.found.scan();
    f.configDirs.set(900, configDir);
    f.names.set(900, 'claude');
    await f.found.scan();
    const [s] = f.found.list();
    assert.deepEqual(s!.external, { match: 'exact', busy: true, source: 'sdk-ts', background: true });
    assert.equal(s!.title, 'Triage the open issues and fix the flaky test');
    assert.equal((f.sent.find(m => m.type === 'messages') as any).messages.length, 1, 'its conversation is read from its own folder');
    await assert.rejects(f.found.release(s!.id, true), /background run another program started/);

    // When the run finishes it drops off quickly instead of lingering for hours.
    f.names.delete(900);
    await f.found.scan();
    assert.equal(f.found.list()[0]!.status, 'exited');
    await wait(60);
    await f.found.scan();
    assert.deepEqual(f.found.list(), []);
  } finally { f.cleanup(); }
});

test('sessions the worker started itself are not reported again as found', async () => {
  const managed: SessionInfo = {
    id: 'm1', deviceId: 'dev-1', provider: 'claude', providerSessionId: claudeId, cwd: '/x', status: 'running',
    pid: 500, createdAt: '2026-10-04T10:00:00Z', startedBy: 'dashboard',
  };
  const f = setup({ managed: [managed] });
  try {
    f.claudeRegistry(500);
    f.names.set(500, 'claude.exe');
    await f.found.scan();
    assert.deepEqual(f.found.list(), []);
  } finally { f.cleanup(); }
});

test('only sessions inside approved folders are read, unless set to all', async () => {
  const outside = (scope: 'approved' | 'all') => {
    const f = setup({ scope });
    f.claudeRegistry(500, { cwd: join(f.base, 'private-notes') });
    f.names.set(500, 'claude.exe');
    return f;
  };
  const approved = outside('approved');
  const all = outside('all');
  try {
    await approved.found.scan();
    assert.deepEqual(approved.found.list(), []);
    assert.deepEqual(approved.sent, [], 'nothing about it leaves the device');
    await all.found.scan();
    assert.equal(all.found.list().length, 1);
  } finally { approved.cleanup(); all.cleanup(); }
});

test('an ended session stays readable for a while, then is dropped', async () => {
  const f = setup({ keepEndedMs: 40 });
  try {
    f.claudeRegistry(500);
    f.names.set(500, 'claude.exe');
    await f.found.scan();
    f.names.delete(500);
    await f.found.scan();
    const ended = f.found.list()[0]!;
    assert.equal(ended.status, 'exited');
    assert.equal(ended.pid, undefined);
    assert.equal(ended.external!.busy, undefined);
    assert.ok(f.found.has(ended.id));
    await wait(60);
    await f.found.scan();
    assert.deepEqual(f.found.list(), []);
    assert.deepEqual(f.sent.at(-1), { type: 'gone', sessionId: ended.id });
  } finally { f.cleanup(); }
});

test('Grok sessions come from its registry', async () => {
  const f = setup();
  try {
    writeFileSync(join(f.home, '.grok', 'active_sessions.json'), JSON.stringify([
      { session_id: grokId, pid: 600, cwd: f.project, opened_at: '2026-10-04T09:00:00Z' },
      { session_id: 'old', pid: 601, cwd: f.project, opened_at: '2026-09-09T09:00:00Z' }, // long gone
    ]));
    f.names.set(600, 'grok.exe');
    const dir = join(f.home, '.grok', 'sessions', encodeURIComponent(f.project), grokId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'chat_history.jsonl'), JSON.stringify({ type: 'user', content: 'Review this module', timestamp: '2026-10-04T09:00:05Z' }) + '\n');
    await f.found.scan();
    const [s] = f.found.list();
    assert.equal(f.found.list().length, 1);
    assert.equal(s!.id, `ext-grok-${grokId}`);
    assert.equal(s!.external!.match, 'exact');
    assert.equal(s!.title, 'Review this module');
    assert.equal(s!.createdAt, '2026-10-04T09:00:00.000Z');
  } finally { f.cleanup(); }
});

test('a Codex CLI is matched to the conversation in its folder; app back ends and helpers are ignored', async () => {
  const f = setup();
  try {
    const started = new Date(Date.now() - 60_000).toISOString();
    for (const pid of [700, 701, 702]) f.names.set(pid, 'codex.exe');
    f.details.set(700, { pid: 700, name: 'codex.exe', started, cwd: f.project, ancestors: ['pwsh.exe', 'WindowsTerminal.exe', 'explorer.exe'] });
    f.details.set(701, { pid: 701, name: 'codex.exe', started, cwd: f.project, ancestors: ['DesktopApp.exe', 'explorer.exe'] });
    f.details.set(702, { pid: 702, name: 'codex.exe', started, cwd: f.project, ancestors: ['codex.exe', 'pwsh.exe'] });
    const day = join(f.home, '.codex', 'sessions', '2026', '10', '04');
    mkdirSync(day, { recursive: true });
    const rollout = (id: string, cwd: string, at: string) => writeFileSync(join(day, `rollout-x-${id}.jsonl`),
      JSON.stringify({ type: 'session_meta', timestamp: at, payload: { id, cwd, timestamp: at } }) + '\n' +
      JSON.stringify({ type: 'response_item', timestamp: at, payload: { type: 'message', id: 'm1', role: 'user', content: [{ type: 'input_text', text: 'Fix the flaky test' }] } }) + '\n');
    rollout(codexId, f.project, new Date().toISOString());
    rollout('44444444-4444-4444-8444-444444444444', f.project, '2026-01-01T00:00:00Z');               // older than the process
    rollout('55555555-5555-4555-8555-555555555555', join(f.root, 'other'), new Date().toISOString()); // another folder

    await f.found.scan();
    const list = f.found.list();
    assert.equal(list.length, 1);
    assert.equal(list[0]!.pid, 700);
    assert.equal(list[0]!.providerSessionId, codexId);
    assert.equal(list[0]!.external!.match, 'likely');
    assert.equal(list[0]!.title, 'Fix the flaky test');

    await f.found.scan();
    assert.deepEqual(f.detailCalls, [[700, 701, 702]], 'the slower lookup runs once per new process, not every scan');
  } finally { f.cleanup(); }
});

test('a process the probe has not looked at yet is asked about again on the next scan', async () => {
  const f = setup();
  try {
    f.names.set(700, 'codex.exe');
    let ready = false;
    const probe = (f.found as any).options.probe as ProcessProbe;
    const real = probe.details;
    probe.details = async pids => (ready ? real(pids) : new Map());
    f.details.set(700, { pid: 700, name: 'codex.exe', started: new Date().toISOString(), cwd: f.project, ancestors: ['bash'] });
    await f.found.scan();
    assert.deepEqual(f.found.list(), []);
    ready = true;
    await f.found.scan();
    assert.equal(f.found.list().length, 1, 'not written off as "not a CLI" while the probe was pacing itself');
  } finally { f.cleanup(); }
});

test('a found session\'s whole conversation is read again for Copy chat, beyond what is kept of it', async () => {
  const f = setup();
  try {
    f.claudeRegistry(500);
    f.names.set(500, 'claude.exe');
    const transcript = f.claudeTranscript();
    writeFileSync(transcript, Array.from({ length: 300 }, (_, i) => f.line('user', `Prompt ${i + 1}`, `u${i}`) + f.line('assistant', `Reply ${i + 1}`, `a${i}`)).join(''));
    await f.found.scan();
    const id = `ext-claude-${claudeId}`;
    const chat = (await f.found.wholeChat(id))!;
    assert.equal(chat.length, 600);
    assert.deepEqual([chat[0]!.text, chat.at(-1)!.text], ['Prompt 1', 'Reply 300']);
    assert.equal(await f.found.wholeChat('ext-claude-nope'), undefined);
  } finally { f.cleanup(); }
});

test('start waits before its first scan and its timers do not keep the process alive', async () => {
  const f = setup();
  try {
    f.claudeRegistry(500);
    f.names.set(500, 'claude.exe');
    const found = new ExternalSessions({
      deviceId: 'dev-1', home: f.home, roots: [f.root], scope: 'approved', managed: () => [], emit: m => f.sent.push(m),
      probe: { names: async () => new Map(f.names), details: async () => new Map(), env: async () => undefined, startTime: async () => undefined },
      firstScanMs: 30, scanMs: 1_000, pollMs: 1_000,
    });
    found.start();
    assert.deepEqual(found.list(), [], 'nothing at once');
    await until(() => found.list().length === 1);
    found.stop();
  } finally { f.cleanup(); }
});
