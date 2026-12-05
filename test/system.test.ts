// Config files, atomic writes, restart requests, finding programs, Tailscale and model names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ConfigError, dataDir, expandHome, initManagerConfig, loadManagerConfig, loadWorkerConfig, readConfigFile } from '../src/shared/config.ts';
import { childEnv, extraDirs, findExecutable, isFullPath, parseCmdShim, resolveLaunch } from '../src/shared/executables.ts';
import { ensurePrivateDir, onRestartRequest, readJson, writeJsonAtomic } from '../src/shared/files.ts';
import { modelText } from '../src/shared/modeltext.ts';
import { findTailnetIp, parseTailscaleStatus } from '../src/shared/tailscale.ts';
import { until } from './helpers.ts';

async function withDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'sm-system-')));
  try { await body(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

test('the data folder is SM_DATA_DIR, else ~/.session-manager; ~ means the home folder', () => {
  assert.equal(dataDir({ SM_DATA_DIR: '/srv/sm-dev' }), '/srv/sm-dev');
  assert.equal(dataDir({}), join(homedir(), '.session-manager'));
  assert.equal(expandHome('~/work', '/home/alex'), join('/home/alex', 'work'));
  assert.equal(expandHome('~', '/home/alex'), '/home/alex');
  assert.equal(expandHome('/srv/~x', '/home/alex'), '/srv/~x');
});

test('worker.json is read, overridden by SM_* variables, and every problem is named at once', async () => {
  await withDir(async dir => {
    const path = join(dir, 'worker.json');
    await writeFile(path, JSON.stringify({ managerUrl: 'ws://manager.example.ts.net:7400/worker', token: 't', roots: ['~/work', join(dir, 'repos')], discover: 'all', terminals: true }));
    const config = await loadWorkerConfig(path, {});
    assert.deepEqual(config.roots, [join(homedir(), 'work'), join(dir, 'repos')]);
    assert.equal(config.discover, 'all');
    assert.equal(config.terminals, true);
    assert.equal(config.sessionTools, true);
    const fromEnv = await loadWorkerConfig(path, { SM_TOKEN: 'other', SM_TERMINALS: '0', SM_SESSION_TOOLS: 'false' });
    assert.deepEqual([fromEnv.token, fromEnv.terminals, fromEnv.sessionTools], ['other', false, false]);

    await writeFile(path, JSON.stringify({ managerUrl: 'http://x', roots: 'not a list', discover: 'some', terminals: 'yes' }));
    const error = await loadWorkerConfig(path, {}).then(() => undefined, (e: Error) => e);
    assert.ok(error instanceof ConfigError);
    for (const part of [/managerUrl" must start with ws/, /"token" is missing/, /"roots" must be a list/, /"discover" must be one of approved, all, off/, /"terminals" must be true or false/]) {
      assert.match(error.message, part);
    }
    assert.match(error.message, new RegExp(path.replace(/[\\.]/g, '\\$&')));
  });
});

test('a config file that is not JSON says so; a missing one counts as empty', async () => {
  await withDir(async dir => {
    const path = join(dir, 'manager.json');
    assert.deepEqual(await readConfigFile(path), {});
    await writeFile(path, '{ "port": 7410, }');
    await assert.rejects(readConfigFile(path), /manager.json is not valid JSON/);
    await writeFile(path, '[1]');
    await assert.rejects(readConfigFile(path), /must hold a JSON object/);
    await writeFile(path, '﻿{"port": 7410}');
    assert.deepEqual(await readConfigFile(path), { port: 7410 }, 'a byte-order mark (Windows editors) is fine');
  });
});

test('a config file that is not JSON is reported by place, never with any of its text', async () => {
  await withDir(async dir => {
    const path = join(dir, 'manager.json');
    const secret = ['invented', 'token', 'value', '7f3a'].join('-');
    for (const text of [`{\n  "workerToken": ${secret}\n}`, `{\n  "workerToken": "${secret}",\n}`]) {
      await writeFile(path, text);
      const error = await readConfigFile(path).then(() => undefined, (e: Error) => e);
      assert.ok(error instanceof ConfigError);
      assert.ok(!error.message.includes('invented') && !error.message.includes('workerToken'), error.message);
    }
    assert.match((await readConfigFile(path).catch((e: Error) => e) as Error).message, /not valid JSON \(line 3, column 1\)/);
    // A byte-order mark does not shift the place.
    await writeFile(path, '﻿{\n  "port": 7410,\n}');
    assert.match((await readConfigFile(path).catch((e: Error) => e) as Error).message, /not valid JSON \(line 3, column 1\)/);
  });
});

test('roots and the upload folder must be full paths', async () => {
  await withDir(async dir => {
    const path = join(dir, 'worker.json');
    const base = { managerUrl: 'ws://manager.example.ts.net:7400/worker', token: 't' };
    await writeFile(path, JSON.stringify({ ...base, roots: ['.', 'projects', join(dir, 'ok')], uploadFolder: 'uploads' }));
    const error = await loadWorkerConfig(path, {}).then(() => undefined, (e: Error) => e);
    assert.match(error!.message, /"roots" must be full paths .* not "\.", "projects"/);
    assert.match(error!.message, /"uploadFolder" must be a full path/);
    await assert.rejects(loadWorkerConfig(path, { SM_ROOTS: '.' }), /"roots" must be full paths/);
    if (process.platform === 'win32') {
      await writeFile(path, JSON.stringify({ ...base, roots: ['\\work'] }));
      await assert.rejects(loadWorkerConfig(path, {}), /"roots" must be full paths/, 'a folder on whatever drive is current is not full');
    }
    await writeFile(path, JSON.stringify({ ...base, roots: ['~/work'], uploadFolder: '~/Downloads' }));
    assert.equal((await loadWorkerConfig(path, {})).uploadFolder, join(homedir(), 'Downloads'));
  });
});

test('the folders made for a data file are this account\'s only', { skip: process.platform === 'win32' ? 'no POSIX modes on Windows' : false }, async () => {
  await withDir(async dir => {
    await writeJsonAtomic(join(dir, 'data', 'state.json'), { a: 1 });
    assert.equal((await stat(join(dir, 'data'))).mode & 0o777, 0o700);
    // An existing data folder that others can read is tightened, as init does it.
    const existing = join(dir, 'existing');
    await mkdir(existing, { mode: 0o755 });
    await chmod(existing, 0o755);
    await initManagerConfig(join(existing, 'manager.json'), { SM_DATA_DIR: existing });
    assert.equal((await stat(existing)).mode & 0o777, 0o700);
    await chmod(existing, 0o750);
    await ensurePrivateDir(existing);
    assert.equal((await stat(existing)).mode & 0o777, 0o700);
  });
});

test('manager.json needs strong, different tokens; init makes them', async () => {
  await withDir(async dir => {
    const path = join(dir, 'manager.json');
    await assert.rejects(loadManagerConfig(path, { SM_DATA_DIR: dir }), /"workerToken" must be at least 24 characters[\s\S]*session-manager manager init/);
    const made = await initManagerConfig(path, { SM_DATA_DIR: dir });
    assert.ok(made.workerToken.length >= 24 && made.workerToken !== made.dashboardToken);
    const loaded = await loadManagerConfig(path, { SM_DATA_DIR: dir, SM_PORT: '7410' });
    assert.deepEqual([loaded.port, loaded.host, loaded.dbPath], [7410, '127.0.0.1', join(dir, 'manager.db')]);
    await assert.rejects(loadManagerConfig(path, { SM_PORT: '99999' }), /"?SM_PORT"? must be a whole number from 1 to 65535/);
    const same = 'x'.repeat(30);
    await writeFile(path, JSON.stringify({ workerToken: same, dashboardToken: same, overseer: { deviceId: 'd' } }));
    await assert.rejects(loadManagerConfig(path, {}), /must differ[\s\S]*"overseer" must have/);
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600, 'readable by its owner only');
  });
});

test('atomic JSON writes leave no temporary files and replace the old contents whole', async () => {
  await withDir(async dir => {
    const path = join(dir, 'nested', 'state.json');
    await writeJsonAtomic(path, { a: 1 });
    await Promise.all(Array.from({ length: 10 }, (_, i) => writeJsonAtomic(path, { a: i, pad: 'x'.repeat(10_000) })));
    const value = await readJson(path) as { a: number };
    assert.ok(value.a >= 0 && value.a < 10);
    assert.deepEqual(await readdir(join(dir, 'nested')), ['state.json']);
    assert.equal(await readJson(join(dir, 'missing.json')), undefined);
    await writeFile(join(dir, 'bad.json'), '{');
    assert.equal(await readJson(join(dir, 'bad.json')), undefined);
  });
});

test('a restart request file restarts the part once and is consumed', async () => {
  await withDir(async dir => {
    const request = join(dir, 'worker.restart');
    // Left over from before this start: already satisfied, so it must not restart again.
    await writeFile(request, 'old');
    let restarts = 0;
    const stop = onRestartRequest(dir, 'worker', () => { restarts++; }, 20);
    try {
      await until(async () => !(await stat(request).then(() => true, () => false))); // the old request is cleared away
      assert.equal(restarts, 0);
      await writeFile(request, 'now');
      await until(async () => restarts === 1 && !(await stat(request).then(() => true, () => false)));
      assert.equal(restarts, 1);
      // A request for the other part is not ours to act on.
      await writeFile(join(dir, 'manager.restart'), 'now');
      await sleep(80);
      assert.equal(restarts, 1);
    } finally {
      stop();
    }
  });
});

test('programs are found in full-path folders only, in PATH order, real executables first within a folder on Windows', async () => {
  const platform = process.platform === 'win32' ? 'win32' : 'linux';
  await withDir(async dir => {
    await mkdir(join(dir, 'bin'));
    await mkdir(join(dir, 'first'));
    await writeFile(join(dir, 'bin', 'claude.cmd'), '');
    await writeFile(join(dir, 'bin', 'claude.exe'), '');
    await writeFile(join(dir, 'bin', 'codex'), '');
    await writeFile(join(dir, 'first', 'claude.cmd'), '');
    if (platform === 'win32') {
      assert.equal(await findExecutable('claude', [join(dir, 'bin')], 'win32'), join(dir, 'bin', 'claude.exe'));
      assert.equal(await findExecutable('claude', [join(dir, 'first'), join(dir, 'bin')], 'win32'), join(dir, 'first', 'claude.cmd'), 'the folder first on PATH wins');
      assert.equal(await findExecutable('claude', [join(dir, 'bin').slice(2), join(dir, 'first')], 'win32'), join(dir, 'first', 'claude.cmd'), 'no drive: skipped');
    } else {
      assert.equal(await findExecutable('codex', ['', 'relative/bin', join(dir, 'bin')], 'linux'), join(dir, 'bin', 'codex'));
      assert.equal(await findExecutable('codex', [join(dir, 'bin')], 'win32'), undefined, 'not a full path on Windows');
    }
    assert.equal(await findExecutable('grok', [join(dir, 'bin')], platform), undefined);
    await assert.rejects(findExecutable('../evil', [dir], 'linux'), /Not a program name/);
    await assert.rejects(findExecutable('-x', [dir], 'linux'), /Not a program name/);
  });
  // Full paths, as each platform has them.
  for (const [dir, win, posix] of [['C:\\tools', true, false], ['\\\\server\\share\\bin', true, false], ['\\tools', false, false], ['C:tools', false, false], ['/usr/bin', false, true], ['bin', false, false]] as const) {
    assert.equal(isFullPath(dir, 'win32'), win, dir);
    assert.equal(isFullPath(dir, 'linux'), posix, dir);
  }
  // POSIX folders are searched only off Windows.
  assert.ok(!extraDirs({}, 'win32').some(d => d.startsWith('/usr')));
  assert.ok(extraDirs({}, 'linux').includes('/usr/bin'));
  const env = childEnv({ PATH: '/usr/bin', SM_WORKER_TOKEN: 'secret', sm_token: 'secret', CLAUDECODE: '1', CLAUDE_CODE_SSE_PORT: '1', CLAUDE_CONFIG_DIR: '/x' });
  assert.deepEqual(env, { PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/x' });
});

test('tailscale status parsing', () => {
  const s = parseTailscaleStatus({
    Self: { HostName: 'workstation', DNSName: 'workstation.example.ts.net.', TailscaleIPs: ['100.64.0.10', 'fd7a::1'], OS: 'windows', UserID: 1 },
    Peer: { k: { HostName: 'pi-kitchen', TailscaleIPs: ['100.64.0.11'], OS: 'linux', Online: false, LastSeen: '2026-09-28T10:00:00Z', UserID: 1 } },
    User: { 1: { LoginName: 'alex@example.com' } },
  });
  assert.equal(s.self!.ip, '100.64.0.10');
  assert.equal(s.self!.dnsName, 'workstation.example.ts.net');
  assert.deepEqual(s.devices.map(d => [d.name, d.online]), [['pi-kitchen', false], ['workstation', true]]);
  assert.equal(s.devices[0]!.owner, 'alex@example.com');
  assert.equal(findTailnetIp(s, 'WORKSTATION.example.ts.net.'), '100.64.0.10');
  assert.equal(findTailnetIp(s, 'pi-kitchen'), '100.64.0.11');
  assert.equal(findTailnetIp(s, 'laptop'), undefined);
  assert.deepEqual(parseTailscaleStatus(null), { self: undefined, devices: [] });
});

test('a session shows the model and effort it runs with, and never "default"', () => {
  const cli = { defaultModel: 'opus', defaultEffort: 'high' };
  assert.equal(modelText({ effort: 'xhigh', ran: { model: 'claude-opus-5-5', effort: 'medium' } }, cli), 'claude-opus-5-5, medium effort');
  assert.equal(modelText({ model: 'sonnet', effort: 'xhigh' }, cli), 'sonnet, extra high effort');
  assert.equal(modelText({}, cli), 'opus, high effort');
  assert.equal(modelText({ effort: 'xhigh' }, {}), 'extra high effort');
  assert.equal(modelText({}, undefined), '');
});

test('the config examples are valid for the loaders', async () => {
  const worker = JSON.parse(await readFile(new URL('../config/worker.example.json', import.meta.url), 'utf8'));
  assert.ok(typeof worker.managerUrl === 'string' && Array.isArray(worker.roots));
});

// As npm's cmd-shim writes them, for a JavaScript CLI and for one that is a program of its own.
const scriptShim = [
  '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
  'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\example-cli\\cli.js" %*', '',
].join('\r\n');
const exeShim = ['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0',
  '"%dp0%\\node_modules\\example-cli\\bin\\example.exe"   %*', ''].join('\r\n');

test('an npm .cmd shim is started as what it runs, never through cmd.exe', async () => {
  const dir = 'C:\\Users\\alex\\AppData\\Roaming\\npm';
  assert.deepEqual(parseCmdShim(scriptShim, dir, 'C:\\node\\node.exe'),
    { command: 'C:\\node\\node.exe', args: ['C:\\Users\\alex\\AppData\\Roaming\\npm\\node_modules\\example-cli\\cli.js'] });
  assert.deepEqual(parseCmdShim(exeShim, dir, 'node'), { command: 'C:\\Users\\alex\\AppData\\Roaming\\npm\\node_modules\\example-cli\\bin\\example.exe', args: [] });
  // Not a shim it understands, or one reaching outside its folder: not resolved.
  assert.equal(parseCmdShim('@echo off\r\ncmd /c %1', dir, 'node'), undefined);
  assert.equal(parseCmdShim('"%dp0%\\..\\..\\evil.exe" %*', dir, 'node'), undefined);
  assert.equal(parseCmdShim('"%dp0%\\%OTHER%\\x.exe" %*', dir, 'node'), undefined);

  if (process.platform !== 'win32') return;
  await withDir(async base => {
    await mkdir(join(base, 'node_modules', 'example-cli', 'bin'), { recursive: true });
    await writeFile(join(base, 'node_modules', 'example-cli', 'cli.js'), '');
    await writeFile(join(base, 'example.cmd'), scriptShim);
    await writeFile(join(base, 'odd.cmd'), '@echo off\r\nrem something else\r\n');
    assert.deepEqual(await resolveLaunch(join(base, 'example.cmd')), { command: process.execPath, args: [join(base, 'node_modules', 'example-cli', 'cli.js')] });
    assert.deepEqual(await resolveLaunch(join(base, 'odd.cmd')), { command: join(base, 'odd.cmd'), args: [], viaCmd: true });
    assert.deepEqual(await resolveLaunch(join(base, 'real.exe')), { command: join(base, 'real.exe'), args: [] });
  });
});
