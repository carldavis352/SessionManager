// The session tools in a session: none has them unless the owner gives them to it. The manager sends
// the worker a token for each such session; the worker keeps it in that session's own folder,
// readable by this account only, and gives Claude or Codex the tools for the one run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { providers } from '../src/worker/cli/index.ts';
import type { SessionTools } from '../src/worker/cli/types.ts';
import { SessionToolsFiles, managerHttpUrl } from '../src/worker/sessiontools.ts';
import type { WorkerMessage } from '../src/shared/protocol/index.ts';
import { createHandler } from '../src/worker/handlers.ts';
import type { SessionManager } from '../src/worker/sessions/manager.ts';
import { until } from './helpers.ts';

const tools: SessionTools = {
  command: '/usr/bin/node',
  args: ['/opt/session-manager/src/mcp/main.ts'],
  env: { SM_URL: 'http://127.0.0.1:7400', SM_TOKEN_FILE: '/home/alex/.session-manager/session-tools/s-1/token' },
  claudeConfig: '/home/alex/.session-manager/session-tools/s-1/claude.json',
};

test('Claude and Codex are given the session tools for the one run, to use without asking', () => {
  assert.deepEqual(providers.claude.withTools!(['--session-id', 'c-1', 'Hello'], tools, 's-1'),
    ['--mcp-config', tools.claudeConfig, '--allowedTools', 'mcp__sessions', '--session-id', 'c-1', 'Hello']);
  const codex = providers.codex.withTools!(['-c', 'check_for_update_on_startup=false', 'Hello'], tools, 's-1');
  assert.deepEqual(codex.slice(0, 10), [
    '-c', "mcp_servers.sessions.command='/usr/bin/node'",
    '-c', "mcp_servers.sessions.args=['/opt/session-manager/src/mcp/main.ts']",
    '-c', "mcp_servers.sessions.env={SM_URL='http://127.0.0.1:7400',SM_TOKEN_FILE='/home/alex/.session-manager/session-tools/s-1/token',SM_SESSION_ID='s-1'}",
    '-c', 'mcp_servers.sessions.enabled=true',
    '-c', "mcp_servers.sessions.default_tools_approval_mode='approve'",
  ]);
  assert.deepEqual(codex.slice(10), ['-c', 'check_for_update_on_startup=false', 'Hello']);
  // No double quotes, which a Windows shim's cmd.exe would read; a path with a quote is a basic string.
  assert.ok(codex.every(arg => !arg.includes('"')));
  assert.ok(providers.codex.withTools!([], { ...tools, args: ["C:/Users/o'neil/main.ts"] }, 's-1').includes('mcp_servers.sessions.args=["C:/Users/o\'neil/main.ts"]'));
  assert.deepEqual(providers.codex.withTools!(['resume', 'x-1'], tools, 's-1').slice(0, 2), ['resume', '-c']);
  for (const name of ['grok', 'hermes', 'agy', 'tmux', 'powershell'] as const) assert.equal(providers[name].withTools, undefined, name);
});

function setup(platform = 'linux') {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-tools-')));
  const data = join(base, 'data');
  const restricted: string[] = [];
  const files = new SessionToolsFiles(data, 'ws://manager.example.ts.net:7400/worker', '/opt/sm/src/mcp/main.ts', {
    platform, restrict: async folder => { restricted.push(folder); }, log: () => {},
  });
  return { base, data, files, restricted, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

test('only well-formed tokens for sessions here are kept, each in its own folder, and the rest removed', async () => {
  const f = setup();
  try {
    // Left from before: a token all sessions shared, and a session no longer given them.
    mkdirSync(join(f.data, 'session-tools', 'old-session'), { recursive: true });
    writeFileSync(join(f.data, 'session-tools', 'token'), 'old.shared.token');
    const known = new Set(['s-1', 's-2', 's-3']);
    await f.files.set({ 's-1': 'aaa.bbb.ccc', 'bad id!': 'x.y.z', 's-2': 'not a token', 's-9': 'ddd.eee.fff', '-s': 'ggg.hhh.iii', 's-3': 'jjj.kkk.lll' }, id => known.has(id));
    const folder = join(f.data, 'session-tools', 's-1');
    assert.equal(readFileSync(join(folder, 'token'), 'utf8'), 'aaa.bbb.ccc');
    assert.deepEqual(JSON.parse(readFileSync(join(folder, 'claude.json'), 'utf8')).mcpServers.sessions, {
      command: process.execPath, args: ['/opt/sm/src/mcp/main.ts'],
      env: { SM_URL: 'http://manager.example.ts.net:7400', SM_TOKEN_FILE: join(folder, 'token') },
    });
    assert.deepEqual(f.files.current('s-1'), {
      command: process.execPath, args: ['/opt/sm/src/mcp/main.ts'],
      env: { SM_URL: 'http://manager.example.ts.net:7400', SM_TOKEN_FILE: join(folder, 'token') }, claudeConfig: join(folder, 'claude.json'),
    });
    assert.ok(f.files.current('s-3'));
    for (const gone of ['s-2', 's-9', '-s', 'old-session', 'token']) {
      assert.ok(!existsSync(join(f.data, 'session-tools', gone)), `${gone} not kept`);
      assert.equal(f.files.current(gone), undefined);
    }
    if (process.platform !== 'win32') {
      assert.equal(statSync(folder).mode & 0o777, 0o700);
      assert.equal(statSync(join(folder, 'token')).mode & 0o777, 0o600);
      assert.equal(statSync(join(folder, 'claude.json')).mode & 0o777, 0o600);
    }
    assert.deepEqual(f.restricted, [], 'icacls only on Windows');

    // Taken back: its files go.
    await f.files.set({ 's-3': 'jjj.kkk.lll' });
    assert.ok(!existsSync(folder));
    assert.equal(f.files.current('s-1'), undefined);
    // Switched off in worker.json: none kept at all.
    await f.files.clear();
    assert.equal(f.files.current('s-3'), undefined);
    assert.ok(!existsSync(join(f.data, 'session-tools', 's-3')));
  } finally { f.cleanup(); }
});

test('on Windows each session\'s folder is made this account\'s only before its token goes in', async () => {
  const f = setup('win32');
  try {
    await f.files.set({ 's-1': 'aaa.bbb.ccc' });
    assert.deepEqual(f.restricted, [join(f.data, 'session-tools', 's-1')]);
    // A folder that could not be restricted gets no token.
    const failing = new SessionToolsFiles(join(f.base, 'other'), 'ws://manager.example.ts.net:7400/worker', '/opt/sm/src/mcp/main.ts', {
      platform: 'win32', restrict: async () => { throw new Error('icacls failed'); },
    });
    await assert.rejects(failing.set({ 's-1': 'aaa.bbb.ccc' }), /icacls failed/);
    assert.ok(!existsSync(join(f.base, 'other', 'session-tools', 's-1', 'token')));
  } finally { f.cleanup(); }
});

test('tokens sent one after another are kept in the order sent', async () => {
  const f = setup();
  try {
    const first = f.files.set({ 's-1': 'aaa.bbb.ccc' });
    const second = f.files.set({ 's-2': 'ddd.eee.fff' });
    const third = f.files.clear();
    await Promise.all([first, second, third]);
    assert.equal(f.files.current('s-1'), undefined);
    assert.equal(f.files.current('s-2'), undefined);
    await f.files.set({ 's-2': 'ddd.eee.fff' });
    assert.ok(!existsSync(join(f.data, 'session-tools', 's-1')));
    assert.equal(readFileSync(join(f.data, 'session-tools', 's-2', 'token'), 'utf8'), 'ddd.eee.fff');
  } finally { f.cleanup(); }
});

test('the manager\'s address for the tools comes from the one the worker connects to', () => {
  assert.equal(managerHttpUrl('ws://127.0.0.1:7400/worker'), 'http://127.0.0.1:7400');
  assert.equal(managerHttpUrl('wss://manager.example.ts.net:7443/worker'), 'https://manager.example.ts.net:7443');
});

test('icacls is given the account by its SID, from whoami, never from the environment', async () => {
  const { currentUserSid, parseWhoamiSid } = await import('../src/worker/sessiontools.ts');
  assert.equal(parseWhoamiSid('"office\\alex","S-1-5-21-1000-2000-3000-1001"\r\n'), 'S-1-5-21-1000-2000-3000-1001');
  for (const odd of ['', 'alex', '"office\\alex","S-1-5-21-x"', '"a","S-1-5-21-1 /grant Everyone:F"']) assert.equal(parseWhoamiSid(odd), undefined, odd);
  let asked = 0;
  const run = async () => { asked++; return '"office\\alex","S-1-5-21-1000-2000-3000-1001"'; };
  assert.equal(await currentUserSid(run), 'S-1-5-21-1000-2000-3000-1001');
  assert.equal(await currentUserSid(run), 'S-1-5-21-1000-2000-3000-1001');
  assert.equal(asked, 1, 'asked once and kept');
});

test('a session folder made again after it was removed is restricted again', async () => {
  const f = setup('win32');
  try {
    await f.files.set({ 's-1': 'aaa.bbb.ccc' });
    await f.files.set({});
    await f.files.set({ 's-1': 'aaa.bbb.ccc' });
    const folder = join(f.data, 'session-tools', 's-1');
    assert.deepEqual(f.restricted, [folder, folder]);
    // Removed by something else meanwhile: made again, restricted again.
    rmSync(folder, { recursive: true, force: true });
    await f.files.set({ 's-1': 'aaa.bbb.ccc' });
    assert.deepEqual(f.restricted, [folder, folder, folder]);
  } finally { f.cleanup(); }
});

test('a token that could not be written still takes back every token not sent again, and the others are kept', async () => {
  const f = setup();
  try {
    await f.files.set({ 's-1': 'aaa.bbb.ccc', 's-2': 'ddd.eee.fff' });
    // s-2's folder is in the way of its files: its write fails.
    rmSync(join(f.data, 'session-tools', 's-2'), { recursive: true, force: true });
    writeFileSync(join(f.data, 'session-tools', 's-2'), 'in the way');
    await assert.rejects(f.files.set({ 's-2': 'ggg.hhh.iii', 's-3': 'jjj.kkk.lll' }));
    assert.ok(!existsSync(join(f.data, 'session-tools', 's-1')), 'the token taken back is gone');
    assert.equal(f.files.current('s-1'), undefined);
    assert.equal(f.files.current('s-2'), undefined);
    // One that failed does not keep the ones after it from their tools.
    assert.ok(f.files.current('s-3'));
    assert.equal(readFileSync(join(f.data, 'session-tools', 's-3', 'token'), 'utf8'), 'jjj.kkk.lll');
  } finally { f.cleanup(); }
});

test('a session started with the tools (a role\'s) has its token before its CLI starts, and loses it if it cannot start', async () => {
  const f = setup();
  try {
    const id = '00000000-0000-4000-8000-000000000042';
    const sent: WorkerMessage[] = [];
    const seen: (SessionTools | undefined)[] = [];
    let fail = false;
    const known = new Set<string>();
    const sessions = {
      has: (s: string) => known.has(s),
      start: async (request: { provider: string }, given?: string) => {
        // The manager tells the worker its tokens again while this one starts (it does not know it yet): it is kept.
        handle({ type: 'sessionTools', tokens: {} });
        await f.files.add('00000000-0000-4000-8000-000000000099', 'ddd.eee.fff'); // after the set, in turn
        seen.push(f.files.current(given!));
        if (fail) throw new Error('claude is not installed on this device');
        known.add(given!);
        return { id: given!, deviceId: 'dev-1', provider: request.provider, cwd: '/home/alex/projects/app', status: 'running', createdAt: 'x', startedBy: 'dashboard' };
      },
    } as unknown as SessionManager;
    const handle = createHandler({
      home: f.base, roots: [f.base], uploadFolder: f.base, sessionTools: true, sessions, tools: f.files, clis: () => [],
      send: m => sent.push(m), checkNow: async () => {}, log: () => {},
    });
    const start = (requestId: string) => handle({ type: 'start', requestId, provider: 'claude', cwd: '/home/alex/projects/app', startedBy: 'dashboard', id, tools: 'aaa.bbb.ccc' });
    fail = true;
    start('r-1');
    await until(() => sent.length === 1);
    assert.ok(seen[0], 'its tools were there as it started');
    assert.equal(f.files.current(id), undefined, 'gone again: it did not start');
    fail = false;
    start('r-2');
    await until(() => sent.length === 2);
    assert.equal((sent[1] as { ok: boolean }).ok, true);
    assert.equal(readFileSync(join(f.data, 'session-tools', id, 'token'), 'utf8'), 'aaa.bbb.ccc');
  } finally { f.cleanup(); }
});

test('removing one session\'s tools deletes its folder, kept here or not', async () => {
  const f = setup();
  try {
    const folder = join(f.data, 'session-tools', 's-7');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'token'), 'aaa.bbb.ccc');
    await f.files.remove('s-7');
    assert.ok(!existsSync(folder));
    await f.files.add('s-8', 'ddd.eee.fff');
    await f.files.remove('s-8');
    assert.equal(f.files.current('s-8'), undefined);
    assert.ok(!existsSync(join(f.data, 'session-tools', 's-8')));
  } finally { f.cleanup(); }
});
