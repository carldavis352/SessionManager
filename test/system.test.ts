// Config files, atomic writes, restart requests, finding programs, Tailscale and model names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ConfigError, dataDir, expandHome, initManagerConfig, loadManagerConfig, loadWorkerConfig, readConfigFile } from '../src/shared/config.ts';
import { childEnv, findExecutable } from '../src/shared/executables.ts';
import { onRestartRequest, readJson, writeJsonAtomic } from '../src/shared/files.ts';
import { modelText } from '../src/shared/modeltext.ts';
import { findTailnetIp, parseTailscaleStatus } from '../src/shared/tailscale.ts';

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
    await writeFile(path, JSON.stringify({ managerUrl: 'ws://manager.example.ts.net:7400/worker', token: 't', roots: ['~/work', '/srv/repos'], discover: 'all', terminals: true }));
    const config = await loadWorkerConfig(path, {});
    assert.deepEqual(config.roots, [join(homedir(), 'work'), '/srv/repos']);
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

test('manager.json needs strong, different tokens; init makes them', async () => {
  await withDir(async dir => {
    const path = join(dir, 'manager.json');
    await assert.rejects(loadManagerConfig(path, { SM_DATA_DIR: dir }), /"workerToken" must be at least 24 characters[\s\S]*session-manager init/);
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
      await sleep(80);
      assert.equal(restarts, 0);
      await assert.rejects(stat(request));
      await writeFile(request, 'now');
      await sleep(150);
      assert.equal(restarts, 1);
      await assert.rejects(stat(request));
      // A request for the other part is not ours to act on.
      await writeFile(join(dir, 'manager.restart'), 'now');
      await sleep(80);
      assert.equal(restarts, 1);
    } finally {
      stop();
    }
  });
});

test('programs are found in absolute folders only, real executables first on Windows', async () => {
  await withDir(async dir => {
    await mkdir(join(dir, 'bin'));
    await writeFile(join(dir, 'bin', 'claude.cmd'), '');
    await writeFile(join(dir, 'bin', 'claude.exe'), '');
    await writeFile(join(dir, 'bin', 'codex'), '');
    assert.equal(await findExecutable('claude', [join(dir, 'bin')], 'win32'), join(dir, 'bin', 'claude.exe'));
    assert.equal(await findExecutable('codex', ['', 'relative/bin', join(dir, 'bin')], 'linux'), join(dir, 'bin', 'codex'));
    assert.equal(await findExecutable('grok', [join(dir, 'bin')], 'linux'), undefined);
    await assert.rejects(findExecutable('../evil', [dir], 'linux'), /Not a program name/);
  });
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
