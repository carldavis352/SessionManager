// Builds the Windows installer (installer/session-manager.iss) on Windows:
//   1. the pinned Node.js (installer/node.json) is downloaded, or taken from the cache, and its
//      SHA-256 checked: a file that does not match is deleted and the build stops;
//   2. the app is staged: src, deploy, docs, the example configs, the built dashboard (web/dist,
//      which `npm run build:web` makes first) and the production packages (npm ci --omit=dev, which
//      brings node-pty's win32-x64 prebuilds), with a `session-manager.cmd` beside them;
//   3. the .iss is checked against the stage, and compiled with ISCC when it is installed.
//
//   node scripts/build-installer.ts              stage, check, and compile if ISCC is found
//   node scripts/build-installer.ts --no-compile stage and check only
//
// Everything goes to installer/output (gitignored). Tests give their own downloader and npm, so
// nothing here reaches the network or a real install while testing.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Tools {
  download(url: string, dest: string): Promise<void>;
  unzip(zip: string, dest: string): Promise<void>;
  npm(args: string[], cwd: string): Promise<void>;
  /** ISCC.exe, when Inno Setup is installed. */
  iscc(): Promise<string | undefined>;
  run(file: string, args: string[]): Promise<number>;
  log(line: string): void;
}

export interface NodePin {
  version: string;
  url: string;
  sha256: string;
}

const exists = (path: string) => stat(path).then(() => true, () => false);

/** installer/node.json, checked: a version, an https address on nodejs.org for it, and a SHA-256. */
export function readPin(text: string): NodePin {
  const pin = JSON.parse(text) as Partial<NodePin>;
  if (typeof pin.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(pin.version) || Number(pin.version.split('.')[0]) < 24) throw new Error('installer/node.json: "version" must be a Node.js 24 or later version, like 26.15.0');
  if (pin.url !== `https://nodejs.org/dist/v${pin.version}/node-v${pin.version}-win-x64.zip`) throw new Error('installer/node.json: "url" must be the nodejs.org win-x64 zip of that version');
  if (typeof pin.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(pin.sha256)) throw new Error('installer/node.json: "sha256" must be 64 hex digits');
  return pin as NodePin;
}

/** package.json's version for Windows' file details: four numbers (a development build is 0.0.0.0). */
export function versionInfo(version: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return m ? `${m[1]}.${m[2]}.${m[3]}.0` : '0.0.0.0';
}

const sha256 = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex');

/** The Node.js zip, from the cache when it is there and matches, else downloaded and checked. */
export async function fetchNode(pin: NodePin, cacheDir: string, tools: Tools): Promise<string> {
  await mkdir(cacheDir, { recursive: true });
  const zip = join(cacheDir, `node-v${pin.version}-win-x64.zip`);
  if (await exists(zip) && await sha256(zip) === pin.sha256) {
    tools.log(`Node.js ${pin.version}: from the cache`);
    return zip;
  }
  tools.log(`Node.js ${pin.version}: downloading ${pin.url}`);
  await rm(zip, { force: true });
  await tools.download(pin.url, zip);
  const got = await sha256(zip);
  if (got !== pin.sha256) {
    await rm(zip, { force: true });
    throw new Error(`The Node.js download does not match installer/node.json (SHA-256 ${got}, expected ${pin.sha256}): not used.`);
  }
  return zip;
}

/** What goes into the app folder from the repository (deploy/local and user configs never do). */
const APP_PARTS = ['src', 'deploy', 'docs', 'config', 'package.json', 'package-lock.json', 'LICENSE', 'README.md'];

function keep(root: string): (source: string) => boolean {
  return source => {
    const path = relative(root, source).replace(/\\/g, '/');
    if (path === 'deploy/local' || path.startsWith('deploy/local/')) return false;
    if (path.startsWith('config/') && !path.endsWith('.example.json')) return false;
    return !/(^|\/)(\.DS_Store|Thumbs\.db)$/.test(path);
  };
}

/** The version: SM_VERSION (a release tag, v1.2.3 or 1.2.3) when given, else package.json's. */
export function versionOf(pkgVersion: string, given = process.env.SM_VERSION): string {
  const version = given?.trim().replace(/^v/, '') || pkgVersion;
  if (!/^\d+\.\d+\.\d+[\w.+-]{0,40}$/.test(version)) throw new Error(`"${version.slice(0, 40)}" is not a version like 1.2.3`);
  return version;
}

export async function stage(root: string, out: string, tools: Tools): Promise<{ dir: string; version: string }> {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { version: string; scripts?: Record<string, string> };
  const version = versionOf(pkg.version);
  const pin = readPin(await readFile(join(root, 'installer', 'node.json'), 'utf8'));
  if (!(await exists(join(root, 'web', 'dist', 'index.html')))) throw new Error('The dashboard is not built: run npm run build:web first.');

  const dir = join(out, 'stage');
  await rm(dir, { recursive: true, force: true });
  await mkdir(join(dir, 'app', 'web'), { recursive: true });

  // Node.js: the zip holds one folder (node-v…-win-x64); its contents become stage/node.
  const zip = await fetchNode(pin, join(out, 'cache'), tools);
  const unzipped = join(out, 'unzipped');
  await rm(unzipped, { recursive: true, force: true });
  await tools.unzip(zip, unzipped);
  const inner = (await readdir(unzipped)).find(name => name.startsWith(`node-v${pin.version}`));
  if (!inner || !(await exists(join(unzipped, inner, 'node.exe')))) throw new Error('The Node.js zip does not hold node.exe where expected.');
  await cp(join(unzipped, inner), join(dir, 'node'), { recursive: true });
  await rm(unzipped, { recursive: true, force: true });

  // The app.
  for (const part of APP_PARTS) {
    if (await exists(join(root, part))) await cp(join(root, part), join(dir, 'app', part), { recursive: true, filter: keep(root) });
  }
  await cp(join(root, 'web', 'dist'), join(dir, 'app', 'web', 'dist'), { recursive: true });
  // Installing in the stage must not run the repository's own setup (git hooks).
  const staged = { ...pkg, version, scripts: Object.fromEntries(Object.entries(pkg.scripts ?? {}).filter(([name]) => name !== 'prepare')) };
  await writeFile(join(dir, 'app', 'package.json'), `${JSON.stringify(staged, null, 2)}\n`);
  tools.log('Installing the production packages');
  await tools.npm(['ci', '--omit=dev', '--no-audit', '--no-fund'], join(dir, 'app'));
  const pty = join(dir, 'app', 'node_modules', 'node-pty', 'prebuilds', 'win32-x64');
  if (!(await exists(join(pty, 'conpty.node'))) && !(await exists(join(pty, 'pty.node')))) {
    throw new Error('node-pty has no win32-x64 prebuild in the stage: build the installer on 64-bit Windows.');
  }

  await writeFile(join(dir, 'session-manager.cmd'), '@echo off\r\n"%~dp0node\\node.exe" "%~dp0app\\src\\cli\\main.ts" %*\r\n');
  await cp(join(root, 'installer', 'setup-steps.ps1'), join(dir, 'setup-steps.ps1'));
  return { dir, version };
}

/** What is wrong with the .iss for this stage: its sections, and every file it takes from the stage. */
export async function checkIss(iss: string, stageDir: string): Promise<string[]> {
  const problems: string[] = [];
  for (const section of ['[Setup]', '[Components]', '[Files]', '[Run]', '[UninstallRun]', '[Code]']) {
    if (!iss.includes(`\n${section}`)) problems.push(`no ${section} section`);
  }
  for (const m of iss.matchAll(/\{#StageDir\}\\([^"\r\n]+?)(?:\\\*)?"/g)) {
    if (!(await exists(join(stageDir, ...m[1]!.split('\\'))))) problems.push(`it takes ${m[1]} from the stage, which has no such file`);
  }
  const license = /^LicenseFile=\{#StageDir\}\\(.+)$/m.exec(iss)?.[1];
  if (!license || !(await exists(join(stageDir, ...license.trim().split('\\'))))) problems.push('its LicenseFile is not in the stage');
  if (!/^AppVersion=\{#AppVersion\}$/m.test(iss)) problems.push('AppVersion does not come from package.json');
  return problems;
}

export async function build(root: string, tools: Tools, compile = true): Promise<{ stage: string; installer?: string }> {
  const out = join(root, 'installer', 'output');
  const { dir, version } = await stage(root, out, tools);
  const issPath = join(root, 'installer', 'session-manager.iss');
  const problems = await checkIss(await readFile(issPath, 'utf8'), dir);
  if (problems.length) throw new Error(`installer/session-manager.iss: ${problems.join('; ')}`);
  tools.log(`Staged ${version} in ${dir}; the .iss checks out against it.`);
  const iscc = compile ? await tools.iscc() : undefined;
  if (!iscc) {
    tools.log(compile ? 'Inno Setup (ISCC.exe) is not installed: the installer was not compiled.' : 'Not compiled (--no-compile).');
    return { stage: dir };
  }
  const code = await tools.run(iscc, [`/DAppVersion=${version}`, `/DVersionInfo=${versionInfo(version)}`, `/DStageDir=${dir}`, `/DOutputDir=${out}`, issPath]);
  if (code !== 0) throw new Error(`ISCC failed (exit code ${code})`);
  const installer = join(out, `session-manager-setup-${version}.exe`);
  tools.log(`Built ${installer}`);
  return { stage: dir, installer };
}

// ---- Real tools ----------------------------------------------------------------------------------

function runProgram(file: string, args: string[], cwd?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', code => resolve(code ?? 1));
  });
}

/** npm's own script, run with this Node (no shell, no .cmd). */
function npmCli(): string {
  return process.env.npm_execpath?.endsWith('.js') ? process.env.npm_execpath : join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
}

export const realTools: Tools = {
  async download(url, dest) {
    const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
    if (!res.ok) throw new Error(`Downloading ${url} failed: ${res.status}`);
    await writeFile(dest, new Uint8Array(await res.arrayBuffer()));
  },
  async unzip(zip, dest) {
    await mkdir(dest, { recursive: true });
    // Windows' own tar reads zip files (by its full path: another tar on PATH may not); elsewhere unzip does.
    const windowsTar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    const code = process.platform === 'win32' ? await runProgram(windowsTar, ['-xf', zip, '-C', dest]) : await runProgram('unzip', ['-q', zip, '-d', dest]);
    if (code !== 0) throw new Error(`Unpacking ${zip} failed`);
  },
  async npm(args, cwd) {
    const code = await runProgram(process.execPath, [npmCli(), ...args], cwd);
    if (code !== 0) throw new Error(`npm ${args.join(' ')} failed`);
  },
  async iscc() {
    const candidates = [
      process.env.ISCC,
      process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Inno Setup 6', 'ISCC.exe'),
      process.env.ProgramFiles && join(process.env.ProgramFiles, 'Inno Setup 6', 'ISCC.exe'),
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs', 'Inno Setup 6', 'ISCC.exe'),
    ];
    for (const path of candidates) if (path && await exists(path)) return path;
    return undefined;
  },
  run: (file, args) => runProgram(file, args),
  log: line => console.log(line),
};

if (import.meta.main) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  try {
    await build(root, realTools, !process.argv.includes('--no-compile'));
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
