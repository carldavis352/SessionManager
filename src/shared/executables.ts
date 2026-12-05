// Finding the CLIs on a device, and the environment they are started with.
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

/** Install locations often missing from PATH when started from a scheduled task or systemd. */
export function extraDirs(env: Record<string, string | undefined> = process.env, platform = process.platform): string[] {
  const home = homedir();
  const local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  return [
    join(home, '.local', 'bin'),
    join(home, '.grok', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(local, 'Programs', 'OpenAI', 'Codex', 'bin'),
    join(local, 'agy', 'bin'),
    // The GitHub CLI's installer on Windows (for all users).
    ...(platform === 'win32' ? [join(env.ProgramFiles ?? 'C:\\Program Files', 'GitHub CLI')] : []),
    '/usr/local/bin',
    '/usr/bin',
  ];
}

const searchPath = () => [...(process.env.PATH ?? '').split(delimiter), ...extraDirs()];

/**
 * The full path of a program by name ("claude"), or undefined. Real executables come first on
 * Windows (they can be started directly). Folders on PATH that are not absolute (".") are skipped,
 * so a program is never picked up from whatever folder the worker happens to be in.
 */
export async function findExecutable(name: string, dirs: string[] = searchPath(), platform = process.platform): Promise<string | undefined> {
  if (!/^[\w.-]+$/.test(name)) throw new Error(`Not a program name: ${JSON.stringify(name)}`);
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  for (const ext of exts) {
    for (const dir of dirs) {
      if (!dir || !isAbsolute(dir)) continue;
      const candidate = join(dir, name + ext);
      try {
        if ((await stat(candidate)).isFile()) return candidate;
      } catch { /* not here */ }
    }
  }
  return undefined;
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
