// What the `session-manager` command works with: the environment, the home folder, where to write
// what it says, and how it calls the manager and other programs. Tests give their own (a temporary
// home folder, a fake manager); nothing here touches the real settings of the computer it runs on
// unless the command is run for real.
import { spawn } from 'node:child_process';
import { hostname as osHostname, homedir } from 'node:os';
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
  /** Runs a program with these arguments, its input and output the user's (it may ask questions). */
  run(file: string, args: string[]): Promise<number>;
  /** Makes a folder this account's only (Windows: its ACL, as for the worker's token files; elsewhere its mode already does). */
  restrict(folder: string): Promise<void>;
  /** Node, by its full path (Claude Desktop does not search PATH), and the session tools' script. */
  node: string;
  tools: string;
}

export const TOOLS_SCRIPT = fileURLToPath(new URL('../mcp/main.ts', import.meta.url));
export const OVERSEER_TEMPLATES = fileURLToPath(new URL('../../deploy/overseer/', import.meta.url));

async function readStdin(): Promise<string> {
  const parts: Buffer[] = [];
  for await (const chunk of process.stdin) parts.push(chunk as Buffer);
  return Buffer.concat(parts).toString('utf8');
}

async function run(file: string, args: string[]): Promise<number> {
  const launch = await resolveLaunch(file);
  // A .cmd that is not an npm shim runs through cmd.exe, which re-reads its arguments: refused.
  if (launch.viaCmd) throw new Error(`${file} is a batch file that cannot be started safely; run the command shown above yourself.`);
  return new Promise((resolve, reject) => {
    const child = spawn(launch.command, [...launch.args, ...args], { stdio: 'inherit', env: childEnv(), windowsHide: true });
    child.once('error', reject);
    child.once('exit', code => resolve(code ?? 1));
  });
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
  };
}
