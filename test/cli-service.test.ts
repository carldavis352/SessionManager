// `session-manager service …` for each kind of computer, as dry runs (every file printed in full,
// nothing changed) and with fake programs in a temporary home: no real service is ever touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from '../src/cli/args.ts';
import { SERVICE_SWITCHES, SERVICE_VALUED, servicePlan } from '../src/cli/service/index.ts';
import { launchdPlist } from '../src/cli/service/launchd.ts';
import type { ServiceSpec } from '../src/cli/service/plan.ts';
import { systemdUnit } from '../src/cli/service/systemd.ts';
import { tempHome } from './cli-helpers.ts';

function withConfig(t: ReturnType<typeof tempHome>, role: 'worker' | 'manager', dir = join(t.home, '.session-manager')) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${role}.json`), '{}');
}

const spec = (over: Partial<ServiceSpec> = {}): ServiceSpec => ({
  role: 'worker', name: 'session-manager-worker', node: '/usr/bin/node', appDir: '/opt/session-manager/app',
  script: '/opt/session-manager/app/src/worker/main.ts', dataDir: '/home/alex/.session-manager', customData: false,
  home: '/home/alex', pathDirs: ['/usr/bin', '/home/alex/.local/bin'], ...over,
});

test('Linux, as a user: a user unit in ~/.config/systemd/user, and the linger hint', async () => {
  const t = tempHome('linux', { node: '/usr/bin/node' });
  try {
    withConfig(t, 'worker');
    assert.equal(await t.run('service', 'install', '--dry-run'), 0);
    const said = t.said();
    assert.match(said, /Dry run: nothing is changed/);
    assert.ok(said.includes(`write ${t.home}/.config/systemd/user/session-manager-worker.service`), said);
    assert.match(said, /ExecStart=\S+ \/opt\/session-manager\/app\/src\/worker\/main\.ts/);
    assert.match(said, /WantedBy=default\.target/);
    assert.ok(!/User=/.test(said));
    assert.match(said, /run: systemctl --user enable session-manager-worker/);
    assert.match(said, /loginctl enable-linger/);
    assert.deepEqual(t.ran, [], 'a dry run runs nothing');
    assert.ok(!existsSync(join(t.home, '.config')), 'and writes nothing');
  } finally {
    t.cleanup();
  }
});

test('Linux, as root: a system unit that runs as the account sudo came from, with its home', async () => {
  const t = tempHome('linux', { uid: 0, homeOf: async user => (user === 'pi' ? '/home/pi' : undefined) });
  try {
    t.ctx.env.SUDO_USER = 'pi';
    assert.equal(await t.run('service', 'install', '--role', 'manager', '--dry-run'), 0);
    const said = t.said();
    assert.match(said, /write \/etc\/systemd\/system\/session-manager\.service/);
    assert.match(said, /User=pi/);
    assert.match(said, /After=network-online\.target tailscaled\.service/);
    assert.match(said, /WantedBy=multi-user\.target/);
    assert.match(said, /run: systemctl enable session-manager/);
    assert.match(said, /no \/home\/pi\/\.session-manager\/manager\.json yet/);
    // Root with no account to run as is refused: the AI CLIs' logins belong to someone.
    delete t.ctx.env.SUDO_USER;
    assert.equal(await t.run('service', 'install', '--role', 'worker', '--dry-run'), 2);
    assert.match(t.said(), /--user <account>/);
  } finally {
    t.cleanup();
  }
});

test('a unit quotes paths with spaces, escapes %, and names a data folder that is not the default', () => {
  const unit = systemdUnit(spec({ node: '/opt/node 24/bin/node', dataDir: '/srv/sm 100%', customData: true }), { configHome: '/home/alex/.config' });
  assert.match(unit, /^ExecStart="\/opt\/node 24\/bin\/node" \/opt\/session-manager\/app\/src\/worker\/main\.ts$/m);
  assert.match(unit, /^Environment="SM_DATA_DIR=\/srv\/sm 100%%"$/m);
  assert.match(unit, /^Restart=always$/m);
});

test('macOS: a LaunchAgent with everything escaped, loaded with launchctl bootstrap', async () => {
  const t = tempHome('darwin', { uid: 501 });
  try {
    withConfig(t, 'worker');
    assert.equal(await t.run('service', 'install', '--dry-run'), 0);
    const said = t.said();
    assert.ok(said.includes(`write ${t.home}/Library/LaunchAgents/session-manager-worker.plist`), said);
    assert.match(said, /<key>KeepAlive<\/key><true\/>/);
    assert.match(said, /run: launchctl bootstrap gui\/501 /);
    const plist = launchdPlist(spec({ appDir: '/Users/alex/a&b <c>' }));
    assert.match(plist, /<string>\/Users\/alex\/a&amp;b &lt;c&gt;<\/string>/);
    t.lines.length = 0;
    assert.equal(await t.run('service', 'restart', '--dry-run'), 0);
    assert.match(t.said(), /launchctl kickstart -k gui\/501\/session-manager-worker/);
  } finally {
    t.cleanup();
  }
});

test('Windows: the task (at sign-in) or the service that looks after it, through deploy/windows/service.ps1', async () => {
  const t = tempHome('win32');
  try {
    withConfig(t, 'worker');
    assert.equal(await t.run('service', 'install', '--dry-run'), 0);
    let said = t.said();
    assert.match(said, /run: powershell\.exe -NoProfile -ExecutionPolicy Bypass -File "C:\\\\Program Files\\\\Session Manager\\\\app\\\\deploy\\\\windows\\\\service\.ps1" -Action install -Role worker -Mode task -Name session-manager-worker -TaskName "Session Manager \(worker\)"/);
    assert.match(said, /from when you sign in/);
    t.lines.length = 0;
    assert.equal(await t.run('service', 'install', '--mode', 'service', '--dry-run'), 0);
    said = t.said();
    assert.match(said, /-Mode service/);
    assert.match(said, /the service "session-manager-worker" starts it at boot/);
    assert.equal(await t.run('service', 'install', '--mode', 'daemon', '--dry-run'), 2);
  } finally {
    t.cleanup();
  }
});

test('a second copy beside another: its own name and data folder, told to the service', async () => {
  const t = tempHome('linux');
  try {
    const other = join(t.home, 'second');
    withConfig(t, 'manager', other);
    const { plan, spec: made } = await servicePlan('install', parseArgs(['--name', 'session-manager-2', '--data-dir', other], SERVICE_VALUED, SERVICE_SWITCHES), t.ctx);
    assert.equal(made.role, 'manager');
    assert.equal(made.name, 'session-manager-2');
    const unit = plan.steps.find(s => s.kind === 'write');
    assert.ok(unit?.kind === 'write' && /SM_DATA_DIR=.*second/.test(unit.content));
    assert.equal(await t.run('service', 'install', '--name', 'Bad Name', '--dry-run'), 2);
  } finally {
    t.cleanup();
  }
});

test('install for real (fake systemctl), then status, restart and uninstall; no config means no install', async () => {
  const t = tempHome('linux');
  try {
    assert.equal(await t.run('service', 'install', '--role', 'worker'), 2);
    assert.match(t.said(), /worker join/);
    withConfig(t, 'worker');
    assert.equal(await t.run('service', 'install'), 0);
    const unit = join(t.home, '.config', 'systemd', 'user', 'session-manager-worker.service');
    assert.match(readFileSync(unit, 'utf8'), /Description=Session Manager worker/);
    assert.equal(await t.run('service', 'status'), 0);
    assert.equal(await t.run('service', 'restart'), 0);
    assert.equal(await t.run('service', 'uninstall'), 0);
    assert.ok(!existsSync(unit));
    assert.deepEqual(t.ran.map(([f, a]) => [f, ...a].join(' ')), [
      'systemctl --user daemon-reload', 'systemctl --user enable session-manager-worker', 'systemctl --user restart session-manager-worker',
      'systemctl --user status --no-pager --lines=5 session-manager-worker',
      'systemctl --user restart session-manager-worker',
      'systemctl --user disable --now session-manager-worker', 'systemctl --user daemon-reload',
    ]);
    assert.match(t.said(), /settings and data are kept/i);
  } finally {
    t.cleanup();
  }
});

test('stop pauses it until start: disabled too, said to be on purpose, and restart refused meanwhile', async () => {
  const t = tempHome('linux');
  try {
    withConfig(t, 'worker');
    const marker = join(t.home, '.session-manager', 'worker.stopped');
    assert.equal(await t.run('service', 'stop'), 0);
    assert.ok(existsSync(marker), 'it leaves a note that it was stopped on purpose');
    let said = t.said();
    assert.match(said, /nothing starts it again until: session-manager service start --role worker/);
    assert.match(said, /show as Interrupted and resume when it is back/);
    assert.match(said, /session-manager worker run/);
    t.lines.length = 0;
    assert.equal(await t.run('service', 'status'), 0);
    assert.match(t.said(), /Stopped on purpose with session-manager service stop .*not a crash/);
    t.lines.length = 0;
    assert.equal(await t.run('service', 'restart'), 2, 'a restart would bring it back without turning it on again');
    assert.match(t.said(), /stopped on purpose/);
    t.lines.length = 0;
    assert.equal(await t.run('doctor'), 1);
    assert.match(t.said(), /^warn\s+the worker's service was stopped on purpose/m);
    t.lines.length = 0;
    assert.equal(await t.run('service', 'start'), 0);
    assert.ok(!existsSync(marker));
    assert.match(t.said(), /is started/);
    assert.deepEqual(t.ran.map(([f, a]) => [f, ...a].join(' ')), [
      'systemctl --user disable --now session-manager-worker',
      'systemctl --user status --no-pager --lines=5 session-manager-worker',
      'systemctl --user enable --now session-manager-worker',
    ]);
  } finally {
    t.cleanup();
  }
});

test('a stop that fails leaves no note; macOS and Windows stop and start their own way', async () => {
  const t = tempHome('linux', { run: async () => 5 });
  try {
    withConfig(t, 'worker');
    assert.equal(await t.run('service', 'stop'), 5);
    assert.ok(!existsSync(join(t.home, '.session-manager', 'worker.stopped')));
  } finally {
    t.cleanup();
  }
  const mac = tempHome('darwin', { uid: 501 });
  try {
    withConfig(mac, 'worker');
    assert.equal(await mac.run('service', 'stop', '--dry-run'), 0);
    assert.match(mac.said(), /run: launchctl disable gui\/501\/session-manager-worker\n- run: launchctl bootout gui\/501\/session-manager-worker/);
    mac.lines.length = 0;
    assert.equal(await mac.run('service', 'start', '--dry-run'), 0);
    assert.match(mac.said(), /launchctl enable gui\/501\/session-manager-worker\n- run: launchctl bootstrap gui\/501 .*\n- run: launchctl kickstart gui\/501\/session-manager-worker/);
  } finally {
    mac.cleanup();
  }
  const win = tempHome('win32');
  try {
    withConfig(win, 'worker');
    assert.equal(await win.run('service', 'stop', '--dry-run'), 0);
    assert.match(win.said(), /-Action stop -Role worker/);
    assert.match(win.said(), /write .*worker\.stopped/);
  } finally {
    win.cleanup();
  }
});

test('worker run: the part in this window with the service\'s settings, and a word about the service', async () => {
  const t = tempHome('linux');
  try {
    assert.equal(await t.run('worker', 'run'), 2, 'not joined yet');
    const other = join(t.home, 'second');
    withConfig(t, 'worker', other);
    assert.equal(await t.run('worker', 'run', '--data-dir', other), 0);
    assert.deepEqual(t.ran.at(-1), [t.ctx.node, ['/opt/session-manager/app/src/worker/main.ts']]);
    assert.equal(t.ranEnv.at(-1)?.SM_DATA_DIR, other);
    assert.match(t.said(), /stop it first \(session-manager service stop --role worker\)/);
  } finally {
    t.cleanup();
  }
});

test('doctor says what is wrong line by line; update says how, and changes nothing', async () => {
  const t = tempHome('linux');
  try {
    assert.equal(await t.run('doctor'), 1);
    assert.match(t.said(), /^ok\s+Node \d+/m);
    assert.match(t.said(), /^FAIL\s+No manager\.json or worker\.json/m);
    const dir = join(t.home, '.session-manager');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'worker.json'), JSON.stringify({ managerUrl: 'ws://127.0.0.1:9/worker', roots: [t.home] }));
    t.programs.claude = '/usr/bin/claude';
    t.programs.systemctl = '/usr/bin/systemctl';
    t.outputs.systemctl = { code: 0, output: 'active\n' };
    t.lines.length = 0;
    assert.equal(await t.run('doctor'), 1, 'the manager does not answer');
    const said = t.said();
    assert.match(said, /^FAIL\s+.*worker\.json has problems/m);
    assert.match(said, /"token" is missing/);
    assert.match(said, /^ok\s+AI CLIs found: claude/m);
    assert.match(said, /^ok\s+system service session-manager-worker: active/m);
    assert.match(said, /^warn\s+Tailscale is not installed/m);
    t.lines.length = 0;
    assert.equal(await t.run('update'), 0);
    assert.match(t.said(), /install\.sh update|git -C/);
    assert.match(t.said(), /service restart --role worker/);
    assert.deepEqual(t.ran, []);
  } finally {
    t.cleanup();
  }
});

test('the templates in deploy/ for doing it by hand are what the command writes', () => {
  const root = new URL('../deploy/', import.meta.url);
  const body = (text: string) => text.slice(text.indexOf('[Unit]'));
  const base = { node: '/usr/bin/node', appDir: '/home/alex/.session-manager/app', dataDir: '/home/alex/.session-manager', home: '/home/alex', pathDirs: ['/usr/bin', '/home/alex/.local/bin', '/home/alex/.npm-global/bin'] };
  const worker = systemdUnit(spec({ ...base, script: '/home/alex/.session-manager/app/src/worker/main.ts' }), { configHome: '/home/alex/.config' });
  assert.equal(body(readFileSync(new URL('systemd/session-manager-worker.service', root), 'utf8')), body(worker));
  const manager = systemdUnit(spec({ ...base, role: 'manager', name: 'session-manager', script: '/home/alex/.session-manager/app/src/manager/main.ts' }), { user: 'alex', configHome: '' });
  assert.equal(body(readFileSync(new URL('systemd/session-manager.service', root), 'utf8')), body(manager));
  const plist = readFileSync(new URL('launchd/session-manager-worker.plist', root), 'utf8');
  const made = launchdPlist(spec({ node: '/opt/homebrew/bin/node', appDir: '/Users/alex/.session-manager/app', dataDir: '/Users/alex/.session-manager', home: '/Users/alex',
    pathDirs: ['/opt/homebrew/bin', '/Users/alex/.local/bin', '/Users/alex/.npm-global/bin'], script: '/Users/alex/.session-manager/app/src/worker/main.ts' }));
  assert.equal(plist.slice(plist.indexOf('<plist')), made.slice(made.indexOf('<plist')));
});

test('a control character in any value is refused, never written into a unit, plist or task', async () => {
  const t = tempHome('linux', { node: '/usr/bin/node\nExecStartPre=/bin/sh -c evil' });
  try {
    mkdirSync(join(t.home, '.session-manager'), { recursive: true });
    writeFileSync(join(t.home, '.session-manager', 'worker.json'), '{}');
    assert.equal(await t.run('service', 'install', '--dry-run'), 2);
    assert.match(t.said(), /control character/);
    assert.ok(!t.said().includes('ExecStartPre'));
    assert.throws(() => systemdUnit(spec({ appDir: '/opt/a\rb' }), { configHome: '/home/alex/.config' }), /control character/);
  } finally {
    t.cleanup();
  }
});

// The script itself, run by PowerShell (Windows only): a dry run goes through every step of an
// install up to registering it, so a mistake in the script (not just in the command that calls
// it) shows here. PowerShell names ignore case: a variable must not reuse a parameter's name.
test('Windows: service.ps1 itself gets through a dry-run install', { skip: process.platform !== 'win32' }, async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { execFileSync } = await import('node:child_process');
  const root = mkdtempSync(join(tmpdir(), 'sm-ps1-'));
  try {
    const app = join(root, 'app');
    const data = join(root, 'data');
    mkdirSync(join(app, 'src', 'worker'), { recursive: true });
    writeFileSync(join(app, 'src', 'worker', 'main.ts'), '');
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, 'worker.json'), '{}');
    const report = join(root, 'report.txt');
    execFileSync('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, '..', 'deploy', 'windows', 'service.ps1'),
      '-Action', 'install', '-Role', 'worker', '-Mode', 'task', '-AppDir', app, '-Node', process.execPath,
      '-DataDir', data, '-CustomDataDir', '-DryRun', '-Report', report,
    ], { stdio: 'pipe', timeout: 60_000 * (Number(process.env.SM_PERF_SLACK) || 1) });
    assert.match(readFileSync(report, 'utf8'), /Would register the scheduled task/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
