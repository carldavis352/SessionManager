// Claude Code's Remote Control: a Claude session started (and resumed) with --remote-control under
// the owner's name for it, by each device's default or as its starter asks, and the address Claude
// says it can be followed at.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CliInfo, DeviceInfo, SessionInfo, WorkerMessage } from '../src/shared/protocol/index.ts';
import { isRemoteName, isWorkerMessage } from '../src/shared/protocol/index.ts';
import { remoteNamed } from '../src/manager/hub/remote.ts';
import { claude } from '../src/worker/cli/claude.ts';
import { codex } from '../src/worker/cli/codex.ts';
import { restartArgs, startArgs } from '../src/worker/sessions/launch.ts';
import { SessionManager } from '../src/worker/sessions/manager.ts';
import { RemoteUrlWatch, remoteArgs, remoteControlOf } from '../src/worker/sessions/remote.ts';
import { fakeSpawner, until } from './helpers.ts';
import { device as base, makeHub, session, sid, worker } from './manager-helpers.ts';
import { socketWorker, startServer } from './manager-server-helpers.ts';

const ID = '0a1b2c3d-1111-4222-8333-444455556666';
const CLAUDE = { provider: 'claude', path: 'claude' } as CliInfo;
const URL_SAID = 'https://claude.ai/code/session_01AbCdEfGh23456789';

test('a name for Remote Control is never an option and holds no control characters', () => {
  for (const ok of ['fix login bug', 'Acme Co: release 2.1', 'a', 'x'.repeat(100), 'naïve café']) assert.ok(isRemoteName(ok), ok);
  for (const bad of ['', '-x', '--settings=evil', ' padded', 'two\nlines', 'tab\there', 'bell\u0007', 'x'.repeat(101), 'sep\u2028arated', 7, undefined]) {
    assert.ok(!isRemoteName(bad), String(bad));
  }
  // The manager makes one of the owner's names, or none.
  assert.deepEqual(remoteNamed('  fix   login\tbug '), { name: 'fix login bug' });
  assert.deepEqual(remoteNamed('--force-everything'), { name: 'force-everything' });
  assert.deepEqual(remoteNamed('---'), {});
  assert.deepEqual(remoteNamed(undefined), {});
  assert.equal(remoteNamed('y'.repeat(300)).name!.length, 100);
});

test('the worker gives Claude --remote-control first, with the name only where it is safe', () => {
  assert.deepEqual(remoteArgs(claude, CLAUDE, undefined), []);
  assert.deepEqual(remoteArgs(claude, CLAUDE, { name: 'fix login bug' }), ['--remote-control', 'fix login bug']);
  assert.deepEqual(remoteArgs(claude, CLAUDE, {}), ['--remote-control']);
  // A name that is not one (sent by something other than this manager) is left out.
  assert.deepEqual(remoteArgs(claude, CLAUDE, { name: '-p' }), ['--remote-control']);
  assert.deepEqual(remoteControlOf({ name: '--model=x' }), {});
  // Through a shim that ends up in cmd.exe, nothing the owner typed goes on its command line.
  assert.deepEqual(remoteArgs(claude, { provider: 'claude', path: 'C:/npm/claude.cmd' } as CliInfo, { name: 'a & b' }), ['--remote-control']);
  // Other CLIs have none.
  assert.throws(() => remoteArgs(codex, { provider: 'codex', path: 'codex' } as CliInfo, {}), /no Remote Control/);
});

test('started and resumed with Remote Control: it comes before everything, so a bare one never takes a word as its name', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-remote-')));
  try {
    const c = { provider: claude, cli: CLAUDE, home: dir, roots: [dir] };
    const named = await startArgs({ provider: 'claude', cwd: dir, prompt: 'Go', startedBy: 't', remoteControl: { name: 'release notes' } }, dir, 'Go', ID, c);
    assert.deepEqual(named.args.slice(0, 3), ['--remote-control', 'release notes', '--session-id']);
    assert.deepEqual(named.remoteControl, { name: 'release notes' });
    const bare = await startArgs({ provider: 'claude', cwd: dir, prompt: 'Go', startedBy: 't', remoteControl: {} }, dir, 'Go', ID, c);
    assert.equal(bare.args[0], '--remote-control');
    assert.ok(bare.args[1]!.startsWith('--'), bare.args.join(' '));
    const without = await startArgs({ provider: 'claude', cwd: dir, prompt: 'Go', startedBy: 't' }, dir, 'Go', ID, c);
    assert.ok(!without.args.includes('--remote-control'));
    assert.equal(without.remoteControl, undefined);

    const info = { id: ID, provider: 'claude', cwd: dir, providerSessionId: ID, transcriptPath: join(dir, 't.jsonl'), remoteControl: { name: 'renamed' } } as unknown as SessionInfo;
    assert.deepEqual((await restartArgs(info, c)).slice(0, 3), ['--remote-control', 'renamed', '--resume']);
    delete info.remoteControl;
    assert.ok(!(await restartArgs(info, c)).includes('--remote-control'));
    // A terminal has none.
    await assert.rejects(startArgs({ provider: 'tmux', cwd: '', startedBy: 't', remoteControl: {} }, dir, undefined, ID, c), /no Remote Control/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the address it can be followed at is read from what Claude shows, even cut in two, once', () => {
  const watch = new RemoteUrlWatch();
  assert.equal(watch.feed('\x1b[2m/remote-control is active · Continue here, on your phone, or at \x1b]8;;https://claude.ai/co'), undefined);
  assert.equal(watch.feed(`de/session_01AbCdEfGh23456789?from=cli\x1b\\${URL_SAID}\x1b]8;;\x1b\\ `), URL_SAID);
  assert.equal(watch.feed(`again ${URL_SAID} `), undefined);
  // Only the first screens are looked at: an address the AI writes much later is not taken for it.
  const late = new RemoteUrlWatch();
  late.feed('x'.repeat(70_000));
  assert.equal(late.feed(`${URL_SAID} `), undefined);
  // Nothing else is taken for one.
  assert.equal(new RemoteUrlWatch().feed('https://claude.ai/code/elsewhere https://evil.example/code/session_01AbCdEfGh23456789 '), undefined);
});

test('what a worker says of a session\'s Remote Control is checked', () => {
  const said = (extra: object) => isWorkerMessage({ type: 'session', session: { ...session(), ...extra } });
  assert.ok(said({ remoteControl: { name: 'fix login bug' }, remoteUrl: URL_SAID }));
  assert.ok(!said({ remoteUrl: 'javascript:alert(1)' }));
  assert.ok(!said({ remoteUrl: 'https://evil.example/code/session_01AbCdEfGh23456789' }));
  assert.ok(!said({ remoteControl: { name: '-x' } }));
});

const ABLE = (over: Partial<DeviceInfo> = {}): DeviceInfo => base({ remoteControl: true, ...over });

function setup() {
  const hub = makeHub();
  let n = 0;
  const join = (info: DeviceInfo) => {
    const w = worker(hub, m => (m.type === 'start' ? session({
      id: sid(200 + ++n), deviceId: info.id, provider: m.provider, cwd: m.cwd, startedBy: m.startedBy, ...(m.remoteControl ? { remoteControl: m.remoteControl } : {}),
    }) : m.type === 'resume' ? { session: { ...(m.session as SessionInfo), status: 'running' } } : undefined));
    w.hello(info);
    return w;
  };
  return { hub, join };
}
const CWD = '/home/alex/projects/app';
const BY = { by: 't' };

test('a new Claude session starts with Remote Control by its device\'s default, or as its starter asks', async () => {
  const { hub, join } = setup();
  const w = join(ABLE());
  const start = (options: object = {}, provider: 'claude' | 'codex' = 'claude') =>
    hub.sessions.start('dev-1', { provider, cwd: CWD, startedBy: 't' }, options, BY);
  const last = () => w.of('start').at(-1)!.remoteControl;

  await start({ name: 'fix login bug' });
  assert.equal(last(), undefined, 'off until the owner turns it on');
  await start({ name: 'fix login bug', remoteControl: true });
  assert.deepEqual(last(), { name: 'fix login bug' });

  assert.equal(hub.ctx.remote.setDevice('dev-1', true), true);
  assert.equal(hub.state().devices.find(d => d.id === 'dev-1')?.remoteByDefault, true);
  await start();
  assert.deepEqual(last(), {}, 'no name: Claude names it');
  await start({ remoteControl: false });
  assert.equal(last(), undefined);
  // Other CLIs never get it by default; asked for, it is refused.
  await start({}, 'codex');
  assert.equal(last(), undefined);
  await assert.rejects(start({ remoteControl: true }, 'codex'), /Only Claude/);
  await assert.rejects(start({ remoteControl: 'yes' }), /true or false/);

  hub.ctx.remote.setDevice('dev-1', false);
  assert.equal(hub.state().devices.find(d => d.id === 'dev-1')?.remoteByDefault, undefined);
});

test('where the app or Claude is too old: asked for, it is refused; by default, the session starts without it', async () => {
  const { hub, join } = setup();
  const old = join(base({ id: 'old', name: 'laptop' }));
  const behind = join(ABLE({ id: 'behind', name: 'pi-kitchen', clis: [{ provider: 'claude', path: '/usr/bin/claude', health: { checkedAt: 'x', remoteControl: false } }] }));
  assert.throws(() => hub.ctx.remote.setDevice('old', true), /needs an update/);
  await assert.rejects(hub.sessions.start('old', { provider: 'claude', cwd: CWD, startedBy: 't' }, { remoteControl: true }, BY), /needs an update/);
  await assert.rejects(hub.sessions.start('behind', { provider: 'claude', cwd: CWD, startedBy: 't' }, { remoteControl: true }, BY), /too old/);
  hub.ctx.remote.setDevice('behind', true);
  await hub.sessions.start('behind', { provider: 'claude', cwd: CWD, startedBy: 't' }, {}, BY);
  assert.equal(behind.of('start').at(-1)!.remoteControl, undefined);
  assert.equal(old.of('start').length, 0);
});

test('a resume gives it again under its name now; on and off from its page', async () => {
  const { hub, join } = setup();
  const w = join(ABLE());
  const s = await hub.sessions.start('dev-1', { provider: 'claude', cwd: CWD, startedBy: 't' }, { name: 'first name', remoteControl: true }, BY);
  hub.sessions.nameSession(s.id, 'second name');
  hub.ctx.upsertSession({ ...hub.ctx.session(s.id), status: 'exited' });
  await hub.sessions.resume(s.id);
  assert.deepEqual(w.of('resume').at(-1)!.remoteControl, { name: 'second name' });
  // Turned off: told so, once; after that nothing is said.
  await hub.sessions.resume(s.id, undefined, false);
  assert.equal(w.of('resume').at(-1)!.remoteControl, null);
  hub.ctx.upsertSession({ ...hub.ctx.session(s.id), remoteControl: undefined });
  await hub.sessions.resume(s.id);
  assert.equal('remoteControl' in w.of('resume').at(-1)!, false);
  await hub.sessions.resume(s.id, undefined, true);
  assert.deepEqual(w.of('resume').at(-1)!.remoteControl, { name: 'second name' });
});

test("the session tools can start a session with Remote Control; only the owner sets each device's default", async () => {
  const s = await startServer();
  try {
    const w = await socketWorker(s.port, ABLE(), [], m => (m.type === 'start' ? {
      session: session({ id: sid(300), provider: 'claude', cwd: m.cwd as string, startedBy: m.startedBy as string, remoteControl: m.remoteControl as object }),
    } : undefined));
    const ai = s.hub.ctx.tokens.issue('ai', 'Claude Desktop on laptop').token;
    const res = await s.api('POST', '/api/sessions', { deviceId: 'dev-1', provider: 'claude', cwd: CWD, name: 'nightly checks', remoteControl: true }, ai);
    assert.equal(res.status, 201, res.text);
    assert.deepEqual(res.json.remoteControl, { name: 'nightly checks' });
    const started = w.received.find((m: any) => m.type === 'start') as any;
    assert.deepEqual(started.remoteControl, { name: 'nightly checks' });
    // Only the owner sets a device's default.
    assert.equal((await s.api('PUT', '/api/devices/dev-1/remote-control', { on: true }, ai)).status, 403);
    w.close();
  } finally {
    await s.close();
  }
});

test('the worker keeps Remote Control with the session, gives it on every resume, and says where to follow it', { timeout: 15_000 }, async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-remote-worker-')));
  const project = join(dir, 'projects', 'app');
  mkdirSync(project, { recursive: true });
  mkdirSync(join(dir, 'home'), { recursive: true });
  const fake = fakeSpawner();
  const emitted: WorkerMessage[] = [];
  let stored: SessionInfo[] = [];
  const manager = new SessionManager({
    deviceId: 'dev-1', roots: [join(dir, 'projects')], home: join(dir, 'home'), spawn: fake.spawn, emit: m => { emitted.push(m); },
    clis: [{ provider: 'claude', path: join(dir, 'claude') }], store: { load: async () => stored, save: s => { stored = s; } },
    readyQuietMs: 10, readyMaxMs: 50, outputFlushMs: 5, transcriptFindMs: 20, transcriptPollMs: 20,
  });
  try {
    const s = await manager.start({ provider: 'claude', cwd: project, startedBy: 't', remoteControl: { name: 'fix login bug' } });
    assert.deepEqual(s.remoteControl, { name: 'fix login bug' });
    assert.deepEqual(fake.ptys[0]!.args.slice(0, 2), ['--remote-control', 'fix login bug']);
    fake.ptys[0]!.output(`/remote-control is active · Continue here, on your phone, or at ${URL_SAID}\r\n`);
    await until(() => emitted.some(m => m.type === 'session' && m.session.remoteUrl === URL_SAID));
    // Kept for a restart of the worker (its own record), and given again on resume, under a new name.
    assert.deepEqual(stored.find(x => x.id === s.id)?.remoteControl, { name: 'fix login bug' });
    manager.stop(s.id);
    await until(async () => (await manager.resume(s.id, undefined, undefined, { name: 'login fixes' }).then(() => true, () => false)));
    assert.deepEqual(fake.ptys.at(-1)!.args.slice(0, 2), ['--remote-control', 'login fixes']);
    // A new run says its own address: the old one is not shown meanwhile.
    assert.equal(manager.list().find(x => x.id === s.id)?.remoteUrl, undefined);
    manager.stop(s.id);
    await until(async () => (await manager.resume(s.id, undefined, undefined, null).then(() => true, () => false)));
    assert.ok(!fake.ptys.at(-1)!.args.includes('--remote-control'));
    assert.equal(manager.list().find(x => x.id === s.id)?.remoteControl, undefined);
  } finally {
    manager.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('moved work keeps Remote Control where the new session can have it', async () => {
  const { hub, join } = setup();
  const here = join(ABLE());
  const there = join(ABLE({ id: 'dev-2', name: 'laptop' }));
  const old = join(base({ id: 'dev-3', name: 'pi-kitchen' }));
  const s = await hub.sessions.start('dev-1', { provider: 'claude', cwd: CWD, startedBy: 't', prompt: 'Go' }, { name: 'release', remoteControl: true }, BY);
  hub.workerMessage(here.link, { type: 'messages', sessionId: s.id, messages: [{ role: 'user', text: 'Go' }, { role: 'assistant', text: 'On it' }] });
  await hub.move.move(s.id, { deviceId: 'dev-2', stopOriginal: false }, BY);
  assert.deepEqual(there.of('start').at(-1)!.remoteControl, { name: 'release' });
  // Where it cannot: moved without it, rather than not at all.
  await hub.move.move(s.id, { deviceId: 'dev-3', stopOriginal: false }, BY);
  assert.equal(old.of('start').at(-1)!.remoteControl, undefined);
  // To Codex: none.
  await hub.move.move(s.id, { deviceId: 'dev-1', provider: 'codex', stopOriginal: false }, BY);
  assert.equal(here.of('start').at(-1)!.remoteControl, undefined);
});
