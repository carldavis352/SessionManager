// Upgrading an existing Windows install: Setup finds what is set up already (and how each part
// starts) before the old copy is taken out, skips the pages and their checks, and starts the part
// again the same way; the steps window then asks nothing. The .iss is checked as text (compiling it
// needs Inno Setup); the PowerShell runs for real (Windows only), against a stand-in for the
// session-manager command that only notes how it was called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, REPO), 'utf8');
const slack = Number(process.env.SM_PERF_SLACK) || 1;

test('Setup keeps what is set up: pages skipped for a part that has its settings, its start mode read from what is installed', () => {
  const iss = read('installer/session-manager.iss');
  // Not the start mode Setup chose last time: it may have been changed since.
  assert.match(iss, /^UsePreviousTasks=no\r?$/m);
  // Found in InitializeWizard, before PrepareToInstall takes the old copy out of Task Scheduler.
  const init = /procedure InitializeWizard;[\s\S]*?\nend;/.exec(iss)![0];
  assert.match(init, /WorkerJoined := FileExists\(DataDir \+ '\\worker\.json'\)/);
  assert.match(init, /ManagerSetUp := FileExists\(DataDir \+ '\\manager\.json'\)/);
  assert.match(init, /WorkerWas := StartedAs\('worker'\)/);
  assert.match(iss, /RegKeyExists\(HKLM, 'SYSTEM\\CurrentControlSet\\Services\\' \+ Service\)/);
  // A skipped page's check is never run, so a silent upgrade needs no address.
  assert.match(iss, /\(PageID = WorkerPage\.ID\) and \(not WizardIsComponentSelected\('worker'\) or WorkerJoined\)/);
  assert.match(iss, /\(PageID = ManagerPage\.ID\) and \(not WizardIsComponentSelected\('manager'\) or ManagerSetUp\)/);
  // The command line's tasks win over the mode found.
  assert.match(iss, /'\/TASKS='/);
  assert.match(iss, /'\/MERGETASKS='/);
  // Unattended first installs, and message boxes /SUPPRESSMSGBOXES can answer.
  for (const p of ['URL|', 'ROOTS|', 'PORT|7400']) assert.ok(iss.includes(`{param:${p}}`), p);
  assert.ok(!/\bMsgBox\('(Give|A folder|The port)/.test(iss), 'page checks use SuppressibleMsgBox');
  // An upgrade passes neither address nor port; a silent Setup waits for no key.
  assert.match(iss, /if WorkerJoined then exit;/);
  assert.match(iss, /if Upgrade then Result := Result \+ ' -Upgrade'/);
  assert.match(iss, /if WizardSilent then Result := Result \+ ' -NoWait'/);
});

test('Windows: boot mode that Windows will not run is taken out again, not left installed and stopped', { skip: process.platform !== 'win32' }, () => {
  const script = read('deploy/windows/service.ps1');
  const fn = /function Wait-Started[\s\S]*?\n\}\r?\n/.exec(script)![0];
  // Its function run on its own, with what Windows would answer stood in for.
  const cases = [
    { name: 'running', part: true, result: 0 },
    { name: 'never ran', part: false, result: 0x41303 },
    { name: 'logon refused', part: false, result: 0x80070569 },
    { name: 'ran and exited', part: false, result: 1 },
  ];
  const ps = cases.map(c => `
    function Get-Part { ${c.part ? "'node'" : ''} }
    function Get-ScheduledTaskInfo { param($TaskName, $ErrorAction) [pscustomobject]@{ LastTaskResult = [uint32]${c.result} } }
    "${c.name}=$(Wait-Started 1)"`).join('\n');
  const run = spawnSync('powershell.exe', ['-NoProfile', '-Command', `function Start-Sleep { param($Seconds) }\n$TaskName = 'x'\n${fn}\n${ps}`],
    { encoding: 'utf8', timeout: 60_000 * slack });
  assert.equal(run.status, 0, run.stderr);
  const said = Object.fromEntries(run.stdout.trim().split(/\r?\n/).map(l => l.split('=')));
  assert.deepEqual(said, { 'running': '', 'never ran': '0x41303', 'logon refused': '0x80070569', 'ran and exited': '' });
  assert.match(script, /\$refused = Wait-Started 45\r?\n\s+if \(\$refused\) \{\r?\n[^\n]*\r?\n\s+Remove-Part\r?\n\s+throw/);
});

/** The steps script in a folder of its own, with this Node and a session-manager command that notes its calls. */
function fakeInstall() {
  const root = mkdtempSync(join(tmpdir(), 'sm-steps-'));
  mkdirSync(join(root, 'node'));
  const node = join(root, 'node', 'node.exe');
  try { linkSync(process.execPath, node); } catch { copyFileSync(process.execPath, node); }
  mkdirSync(join(root, 'app', 'src', 'cli'), { recursive: true });
  writeFileSync(join(root, 'app', 'src', 'cli', 'main.ts'), `
    import { appendFileSync } from 'node:fs';
    const args = process.argv.slice(2);
    appendFileSync(process.env.SM_TEST_CALLS, JSON.stringify(args) + '\\n');
    const mode = args[args.indexOf('--mode') + 1];
    process.exit(args[0] === 'service' && mode === 'service' && process.env.SM_TEST_BOOT_FAILS ? 1 : 0);
  `.replace(/^ {4}/gm, ''));
  copyFileSync(new URL('installer/setup-steps.ps1', REPO), join(root, 'setup-steps.ps1'));
  const data = join(root, 'data');
  mkdirSync(data);
  const calls = join(root, 'calls.txt');
  const steps = (args: string[], env: Record<string, string> = {}) => {
    const run = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'setup-steps.ps1'), ...args], {
      encoding: 'utf8', timeout: 60_000 * slack, input: '',
      env: { ...process.env, SM_DATA_DIR: data, SM_TEST_CALLS: calls, ...env },
    });
    const said = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map(l => JSON.parse(l) as string[]) : [];
    rmSync(calls, { force: true });
    return { status: run.status, out: run.stdout, calls: said };
  };
  // Windows can hold the folder a moment after PowerShell and node exit (a virus scan of node.exe, say).
  const cleanup = () => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  return { root, data, steps, cleanup };
}

test('Windows: the steps window on an upgrade only starts the part again, as it was; a silent one never waits', { skip: process.platform !== 'win32' }, () => {
  const t = fakeInstall();
  try {
    writeFileSync(join(t.data, 'worker.json'), '{}');
    writeFileSync(join(t.data, 'manager.json'), '{}');
    // No join, no "join again?", no init: only the service, in the mode Setup found.
    let r = t.steps(['-Role', 'worker', '-Mode', 'task', '-Upgrade', '-NoWait']);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.calls, [['service', 'install', '--role', 'worker', '--mode', 'task']]);
    assert.match(r.out, /keeps its settings/);
    r = t.steps(['-Role', 'manager', '-Mode', 'service', '-Upgrade', '-NoWait']);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.calls, [['service', 'install', '--role', 'manager', '--mode', 'service']]);
    // Joined already, but Setup did not see it (and it is silent): kept as it is, nothing asked.
    r = t.steps(['-Role', 'worker', '-Mode', 'task', '-NoWait']);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.calls, [['service', 'install', '--role', 'worker', '--mode', 'task']]);
    assert.match(r.out, /stays joined/);
  } finally {
    t.cleanup();
  }
});

test('Windows: when starting at boot does not work, the part starts at sign-in instead and says so', { skip: process.platform !== 'win32' }, () => {
  const t = fakeInstall();
  try {
    writeFileSync(join(t.data, 'worker.json'), '{}');
    const r = t.steps(['-Role', 'worker', '-Mode', 'service', '-Upgrade', '-NoWait'], { SM_TEST_BOOT_FAILS: '1' });
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.calls, [
      ['service', 'install', '--role', 'worker', '--mode', 'service'],
      ['service', 'install', '--role', 'worker', '--mode', 'task'],
    ]);
    assert.match(r.out, /starts when you sign in instead/);
  } finally {
    t.cleanup();
  }
});

test('Windows: a first install still joins (the code is asked for by the join itself), then starts the part', { skip: process.platform !== 'win32' }, () => {
  const t = fakeInstall();
  try {
    const r = t.steps(['-Role', 'worker', '-Mode', 'task', '-Url', 'https://manager.example.ts.net:7443', '-Roots', 'C:\\src', '-NoWait']);
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.calls, [
      ['worker', 'join', 'https://manager.example.ts.net:7443', '--no-service', '--roots', 'C:\\src'],
      ['service', 'install', '--role', 'worker', '--mode', 'task'],
    ]);
  } finally {
    t.cleanup();
  }
});
