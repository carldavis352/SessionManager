// Finding the CLIs on a device, how to start them, and the environment they are started with.
//
// On Windows a .cmd or .bat file is run by cmd.exe, which parses its whole command line again: a
// quote, & or | in an argument can end it and start another command. So text that did not come
// from this program (a prompt, a name, a path or anything else from the network) must never be an
// argument to a .cmd or .bat. npm installs most CLIs as .cmd shims; resolveLaunch reads such a shim
// and starts what it would start (node and the CLI's script, or its .exe) directly instead.
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

/** Install locations often missing from PATH when started from a scheduled task or systemd. */
export function extraDirs(env: Record<string, string | undefined> = process.env, platform = process.platform): string[] {
  const home = homedir();
  const { join } = platform === 'win32' ? path.win32 : path.posix;
  const local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  return [
    join(home, '.local', 'bin'),
    join(home, '.grok', 'bin'),
    join(home, '.npm-global', 'bin'),
    ...(platform === 'win32'
      ? [
        join(local, 'Programs', 'OpenAI', 'Codex', 'bin'),
        join(local, 'agy', 'bin'),
        // The GitHub CLI's installer on Windows (for all users).
        join(env.ProgramFiles ?? 'C:\\Program Files', 'GitHub CLI'),
      ]
      : ['/usr/local/bin', '/usr/bin']),
  ];
}

/**
 * Whether a folder is a full path on the platform: on Windows with a drive (C:\) or a UNC share
 * (\\server\share), not "\folder" (relative to the current drive) or "C:folder"; elsewhere from /.
 */
export function isFullPath(dir: string, platform = process.platform): boolean {
  if (platform !== 'win32') return dir.startsWith('/');
  return /^[A-Za-z]:[\\/]/.test(dir) || /^[\\/]{2}[^\\/]+[\\/]+[^\\/]+/.test(dir);
}

const searchPath = (platform = process.platform) => [...(process.env.PATH ?? '').split(path.delimiter), ...extraDirs(process.env, platform)];

/**
 * The full path of a program by name ("claude"), or undefined. Folders are searched in PATH order;
 * in each, on Windows, real executables come before .cmd and .bat. Folders that are not full paths
 * (".", "bin", "\tools") are skipped, so a program is never picked up from whatever folder the
 * worker happens to be in.
 */
export async function findExecutable(name: string, dirs: string[] = searchPath(), platform = process.platform): Promise<string | undefined> {
  if (!/^\w[\w.-]*$/.test(name)) throw new Error(`Not a program name: ${JSON.stringify(name.slice(0, 64))}`);
  const { join } = platform === 'win32' ? path.win32 : path.posix;
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  for (const dir of dirs) {
    if (!dir || !isFullPath(dir, platform)) continue;
    for (const ext of exts) {
      const candidate = join(dir, name + ext);
      try {
        if ((await stat(candidate)).isFile()) return candidate;
      } catch { /* not here */ }
    }
  }
  return undefined;
}

/** How to start a program: the file to run and the arguments that come before any of ours. */
export interface Launch {
  command: string;
  args: string[];
  /**
   * Only a .cmd or .bat that could not be read as an npm shim: it runs through cmd.exe. Never give
   * it an argument that did not come from this program.
   */
  viaCmd?: boolean;
}

/**
 * What an npm .cmd shim starts, read from its text: node with the CLI's script, or the program it
 * names (an .exe). `dir` is the shim's folder (its %~dp0). undefined when it is not one.
 */
export function parseCmdShim(text: string, dir: string, nodePath: string): Launch | undefined {
  // The line that runs the program passes on the shim's own arguments (%*).
  const line = text.split(/\r?\n/).reverse().find(l => l.includes('%*'));
  if (!line) return undefined;
  const local = (p: string) => p.replace(/^%~?dp0%?[\\/]?/i, '');
  const quoted = [...line.matchAll(/"([^"]*)"/g)].map(m => m[1]!);
  const paths = quoted.filter(q => /^%~?dp0%?[\\/]/i.test(q)).map(local);
  if (!paths.length) return undefined;
  for (const p of paths) {
    // Every part of it is a plain name inside the shim's folder: no .., no variables, no drive.
    if (p.split(/[\\/]/).some(part => !part || part === '..' || part === '.' || /[%!^&|<>:*?]/.test(part))) return undefined;
  }
  const full = paths.map(p => path.win32.join(dir, p));
  const script = full.find(p => /\.(?:c|m)?js$/i.test(p));
  if (script) {
    const node = full.find(p => /[\\/]node\.exe$/i.test(p));
    return { command: node ?? nodePath, args: [script] };
  }
  const exe = full.find(p => /\.exe$/i.test(p));
  return exe ? { command: exe, args: [] } : undefined;
}

const isFile = (p: string) => stat(p).then(s => s.isFile(), () => false);

/**
 * How to start the program at `file` (from findExecutable) without cmd.exe. An npm .cmd shim is
 * read and what it starts is started directly: node (the shim folder's node.exe where there is one,
 * else the node running this program) with the CLI's script, or the .exe it names. A .cmd or .bat
 * that is not such a shim comes back with viaCmd: it must never be given untrusted text.
 */
export async function resolveLaunch(file: string): Promise<Launch> {
  if (!/\.(?:cmd|bat)$/i.test(file)) return { command: file, args: [] };
  const dir = path.win32.dirname(file);
  try {
    const text = await readFile(file, 'utf8');
    if (text.length > 64 * 1024) return { command: file, args: [], viaCmd: true };
    const ownNode = path.win32.join(dir, 'node.exe');
    const launch = parseCmdShim(text, dir, (await isFile(ownNode)) ? ownNode : process.execPath);
    if (launch && (await isFile(launch.command)) && (await Promise.all(launch.args.map(isFile))).every(Boolean)) return launch;
  } catch { /* unreadable: as it is */ }
  return { command: file, args: [], viaCmd: true };
}

// Markers a parent Claude Code session sets for its own children. Inherited by a process started
// from inside Claude Code, they make a new Claude think it is nested (and turn off transcript saving).
const parentSessionVar = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SSE_PORT|CHILD_SESSION|SESSION_\w+|MESSAGING_\w+))$/;

/** Environment for CLIs we start: no Session Manager settings or secrets (SM_*), no parent-session markers. */
export function childEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (/^SM_/i.test(key) || parentSessionVar.test(key)) continue;
    out[key] = value;
  }
  return out;
}
