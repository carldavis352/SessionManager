// The Windows installer's staging, with a fake downloader and npm in a temporary copy of the
// repository: the pinned Node.js is checked by its SHA-256, only what belongs in the app is staged,
// and the .iss is checked against the stage. No network, and nothing is compiled or run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { Tools } from '../scripts/build-installer.ts';
import { build, checkIss, readPin, versionInfo, versionOf } from '../scripts/build-installer.ts';

const REPO = new URL('../', import.meta.url);
const ZIP = Buffer.from('a stand-in for the Node.js zip');
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function fakeRepo(zipHash = hash(ZIP)) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-installer-')));
  const write = (path: string, text: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write('package.json', JSON.stringify({ name: 'session-manager', version: '1.2.3', scripts: { prepare: 'git config core.hooksPath .githooks', test: 'node --test' } }));
  write('package-lock.json', '{}');
  write('LICENSE', 'MIT');
  write('README.md', '# Session Manager');
  write('src/cli/main.ts', '');
  write('deploy/windows/service.ps1', '');
  write('deploy/local/notes.txt', 'private');
  write('config/worker.example.json', '{}');
  write('config/worker.json', '{"token":"not for the installer"}');
  write('web/dist/index.html', '<!doctype html>');
  write('web/dist/monaco/editor.js', '');
  cpSync(new URL('installer/session-manager.iss', REPO), join(root, 'installer', 'session-manager.iss'));
  cpSync(new URL('installer/setup-steps.ps1', REPO), join(root, 'installer', 'setup-steps.ps1'));
  write('installer/node.json', JSON.stringify({ version: '26.15.0', url: 'https://nodejs.org/dist/v26.15.0/node-v26.15.0-win-x64.zip', sha256: zipHash }));
  return root;
}

function fakeTools(over: Partial<Tools> = {}) {
  const downloads: string[] = [];
  const npm: { args: string[]; cwd: string }[] = [];
  const lines: string[] = [];
  const tools: Tools = {
    download: async (url, dest) => { downloads.push(url); writeFileSync(dest, ZIP); },
    unzip: async (_zip, dest) => {
      mkdirSync(join(dest, 'node-v26.15.0-win-x64'), { recursive: true });
      writeFileSync(join(dest, 'node-v26.15.0-win-x64', 'node.exe'), '');
      writeFileSync(join(dest, 'node-v26.15.0-win-x64', 'LICENSE'), 'Node.js license');
    },
    npm: async (args, cwd) => {
      npm.push({ args, cwd });
      mkdirSync(join(cwd, 'node_modules', 'node-pty', 'prebuilds', 'win32-x64'), { recursive: true });
      writeFileSync(join(cwd, 'node_modules', 'node-pty', 'prebuilds', 'win32-x64', 'conpty.node'), '');
    },
    iscc: async () => undefined,
    run: async () => 0,
    log: line => lines.push(line),
    ...over,
  };
  return { tools, downloads, npm, lines };
}

test('the pin is a Node.js 24-or-later zip on nodejs.org with a SHA-256; the real one is', () => {
  const real = readPin(readFileSync(new URL('installer/node.json', REPO), 'utf8'));
  assert.ok(Number(real.version.split('.')[0]) >= 24);
  assert.throws(() => readPin(JSON.stringify({ version: '22.1.0', url: '', sha256: '' })), /Node\.js 24 or later/);
  assert.throws(() => readPin(JSON.stringify({ ...real, url: 'https://example.com/node.zip' })), /nodejs\.org/);
  assert.throws(() => readPin(JSON.stringify({ ...real, sha256: 'abc' })), /64 hex/);
  assert.deepEqual([versionOf('0.0.0-development', ''), versionOf('0.0.0-development', 'v1.4.0'), versionOf('1.0.0', '2.0.0-beta.1')], ['0.0.0-development', '1.4.0', '2.0.0-beta.1']);
  assert.throws(() => versionOf('1.0.0', 'refs/heads/master'), /not a version/);
  assert.deepEqual([versionInfo('1.2.3'), versionInfo('0.0.0-development'), versionInfo('nope')], ['1.2.3.0', '0.0.0.0', '0.0.0.0']);
});

test('staging: Node.js checked and unpacked, the app without private files, production packages, and a .iss that matches', async () => {
  const root = fakeRepo();
  try {
    const t = fakeTools();
    const result = await build(root, t.tools);
    const stage = result.stage;
    assert.equal(result.installer, undefined, 'no ISCC: checked, not compiled');
    assert.ok(t.lines.some(l => /not compiled/.test(l)));
    assert.ok(existsSync(join(stage, 'node', 'node.exe')));
    assert.ok(existsSync(join(stage, 'node', 'LICENSE')));
    assert.ok(existsSync(join(stage, 'app', 'src', 'cli', 'main.ts')));
    assert.ok(existsSync(join(stage, 'app', 'web', 'dist', 'monaco', 'editor.js')), 'the whole built dashboard');
    assert.ok(existsSync(join(stage, 'app', 'config', 'worker.example.json')));
    assert.ok(!existsSync(join(stage, 'app', 'config', 'worker.json')), 'never a real config');
    assert.ok(!existsSync(join(stage, 'app', 'deploy', 'local')), 'never deploy/local');
    assert.deepEqual(t.npm, [{ args: ['ci', '--omit=dev', '--no-audit', '--no-fund'], cwd: join(stage, 'app') }]);
    assert.equal(JSON.parse(readFileSync(join(stage, 'app', 'package.json'), 'utf8')).scripts.prepare, undefined, 'no git hooks set up from the stage');
    assert.match(readFileSync(join(stage, 'session-manager.cmd'), 'utf8'), /"%~dp0node\\node\.exe" "%~dp0app\\src\\cli\\main\.ts" %\*/);
    assert.ok(existsSync(join(stage, 'setup-steps.ps1')));

    // Built again: the zip comes from the cache; with ISCC it is compiled with the version.
    const ran: string[][] = [];
    const again = fakeTools({ iscc: async () => 'C:\\Inno\\ISCC.exe', run: async (file, args) => { ran.push([file, ...args]); return 0; } });
    const second = await build(root, again.tools);
    assert.deepEqual(again.downloads, []);
    assert.equal(ran[0]![0], 'C:\\Inno\\ISCC.exe');
    assert.ok(ran[0]!.includes('/DAppVersion=1.2.3') && ran[0]!.includes('/DVersionInfo=1.2.3.0'));
    assert.match(second.installer!, /session-manager-setup-1\.2\.3\.exe$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a download that does not match the pinned SHA-256 is deleted and stops the build', async () => {
  const root = fakeRepo('0'.repeat(64));
  try {
    const t = fakeTools();
    await assert.rejects(build(root, t.tools), /does not match installer\/node\.json/);
    assert.ok(!existsSync(join(root, 'installer', 'output', 'cache', 'node-v26.15.0-win-x64.zip')));
    assert.deepEqual(t.npm, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('no built dashboard, or a .iss that asks for what is not staged, stops the build', async () => {
  const root = fakeRepo();
  try {
    rmSync(join(root, 'web', 'dist'), { recursive: true });
    await assert.rejects(build(root, fakeTools().tools), /npm run build:web/);
    const problems = await checkIss('[Setup]\nAppVersion=1\n[Files]\nSource: "{#StageDir}\\missing\\*"; DestDir: "{app}"\n', root);
    assert.ok(problems.some(p => /no \[Run\] section/.test(p)));
    assert.ok(problems.some(p => /takes missing from the stage/.test(p)));
    assert.ok(problems.some(p => /AppVersion/.test(p)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('install.sh refuses a pairing code on its command line, before doing anything', { skip: process.platform === 'win32' && 'bash on Windows may be another one' }, () => {
  const run = spawnSync('bash', [fileURLToPath(new URL('deploy/install.sh', REPO)), 'worker', 'http://100.64.0.10:7400', 'ABCD-EFGH-JKMN-PQRS'], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /off the command line/);
});

test('the installer never logs or passes the code, and installs only into Program Files', () => {
  const iss = readFileSync(new URL('installer/session-manager.iss', REPO), 'utf8');
  assert.match(iss, /^DisableDirPage=yes\r?$/m);
  assert.match(iss, /^DefaultDirName=\{autopf\}\\Session Manager\r?$/m);
  assert.match(iss, /Name: "\{app\}"; Permissions: admins-full system-full users-readexec/);
  for (const line of iss.split('\n').filter(l => l.startsWith('Filename: "powershell.exe"'))) assert.match(line, /dontlogparameters/);
  assert.ok(!/-Code\b/.test(iss), 'no code parameter');
  const steps = readFileSync(new URL('installer/setup-steps.ps1', REPO), 'utf8');
  assert.ok(!/\$Code\b/.test(steps));
  const install = readFileSync(new URL('deploy/install.sh', REPO), 'utf8');
  assert.match(install, /npm ci --omit=dev --ignore-scripts/);
  assert.match(install, /SHA256SUMS/);
});
