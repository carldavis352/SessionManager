// What the `session-manager` command works with: the environment, the home folder, where to write
// what it says, and how it calls the manager and other programs. Tests give their own (a temporary
// home folder, a fake manager); nothing here touches the real settings of the computer it runs on
// unless the command is run for real.
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { hostname as osHostname, homedir, userInfo } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { childEnv, findExecutable, resolveLaunch } from '../shared/executables.ts';
import { restrictToUser } from '../worker/sessiontools.ts';

export interface CliContext {
  env: Record<string, string | undefined>;
  home: string;
  platform: NodeJS.Platform;
  cwd: string;
  /** This computer's name, for naming tokens and clients ("Claude Desktop on laptop"). */
  hostname: string;
  out(line: string): void;
  fetch: typeof fetch;
  /** Everything on stdin, for --token-stdin. */
  readStdin(): Promise<string>;
  /** Finds a program by name on PATH (and the usual install folders). */
  which(name: string): Promise<string | undefined>;
  /** Runs a program with these arguments, its input and output the user's (it may ask questions); `env` is added to its environment. */
  run(file: string, args: string[], env?: Record<string, string>): Promise<number>;
  /** Makes a folder this account's only (Windows: its ACL, as for the worker's token files; elsewhere its mode already does). */
  restrict(folder: string): Promise<void>;
  /** Node, by its full path (Claude Desktop does not search PATH), and the session tools' script. */
  node: string;
  tools: string;
  /** Asks a question at the terminal; undefined when no one is there to answer (not a terminal). */
  ask(question: string): Promise<string | undefined>;
  /** Runs a program and collects what it prints (status checks), never asking anything. */
  capture(file: string, args: string[]): Promise<{ code: number; output: string }>;
  /** Where this copy of Session Manager is (the folder with package.json). */
  appDir: string;
  /** This account: its name, and on POSIX its user id (0: root). */
  user: string;
  uid?: number;
  /** Another account's home folder (Linux: from /etc/passwd), for a service that runs as that account. */
  homeOf(user: string): Promise<string | undefined>;
}

export const TOOLS_SCRIPT = fileURLToPath(new URL('../mcp/main.ts', import.meta.url));
export const APP_DIR = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]+$/, '');
export const OVERSEER_TEMPLATES = fileURLToPath(new URL('../../deploy/overseer/', import.meta.url));

async function readStdin(): Promise<string> {
  const parts: Buffer[] = [];
  for await (const chunk of process.stdin) parts.push(chunk as Buffer);
  return Buffer.concat(parts).toString('utf8');
}

async function run(file: string, args: string[], env: Record<string, string> = {}): Promise<number> {
  const launch = await resolveLaunch(file);
  // A .cmd that is not an npm shim runs through cmd.exe, which re-reads its arguments: refused.
  if (launch.viaCmd) throw new Error(`${file} is a batch file that cannot be started safely; run the command shown above yourself.`);
  return new Promise((resolve, reject) => {
    const child = spawn(launch.command, [...launch.args, ...args], { stdio: 'inherit', env: { ...childEnv(), ...env }, windowsHide: true });
    child.once('error', reject);
    child.once('exit', code => resolve(code ?? 1));
  });
}

async function ask(question: string): Promise<string | undefined> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return undefined;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

async function capture(file: string, args: string[]): Promise<{ code: number; output: string }> {
  const launch = await resolveLaunch(file);
  if (launch.viaCmd) return { code: 1, output: `${file} is a batch file that cannot be started safely` };
  return new Promise(resolve => {
    const child = spawn(launch.command, [...launch.args, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: childEnv(), windowsHide: true });
    let output = '';
    const take = (d: Buffer) => { if (output.length < 64 * 1024) output += String(d); };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const timer = setTimeout(() => child.kill(), 20_000);
    child.once('error', e => { clearTimeout(timer); resolve({ code: 127, output: e.message }); });
    child.once('close', code => { clearTimeout(timer); resolve({ code: code ?? 1, output }); });
  });
}

/** A home folder from /etc/passwd. */
async function homeOf(user: string): Promise<string | undefined> {
  const passwd = await readFile('/etc/passwd', 'utf8').catch(() => '');
  return passwd.split('\n').map(l => l.split(':')).find(f => f[0] === user)?.[5] || undefined;
}

export function defaultContext(): CliContext {
  return {
    env: process.env,
    home: homedir(),
    platform: process.platform,
    cwd: process.cwd(),
    hostname: osHostname().split('.')[0]!.toLowerCase(),
    out: line => process.stdout.write(`${line}\n`),
    fetch,
    readStdin,
    which: name => findExecutable(name),
    run,
    restrict: folder => (process.platform === 'win32' ? restrictToUser(folder) : Promise.resolve()),
    node: process.execPath,
    tools: TOOLS_SCRIPT,
    ask,
    capture,
    appDir: APP_DIR,
    user: userInfo().username,
    ...(typeof process.getuid === 'function' ? { uid: process.getuid() } : {}),
    homeOf,
  };
}
