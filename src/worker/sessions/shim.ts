// How a CLI is started on Windows, where npm installs it as a .cmd shim. Run through cmd.exe, its
// arguments would be parsed again (& | % " ^ ...), so a prompt or a folder could become a command.
// A shim npm wrote is read instead (resolveLaunch, shared/executables.ts), and its script run with
// node (or its .exe run directly); only when that fails is cmd.exe used, and then only with a path
// and arguments that hold none of its special characters, each quoted. Prompts never go through
// it: they are typed into the terminal.
import { spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { resolveLaunch } from '../../shared/executables.ts';
import type { Launch } from '../../shared/executables.ts';

export const isShim = (path: string): boolean => /\.(cmd|bat)$/i.test(path);

/** What cmd.exe would read as anything but a plain word, even inside quotes. */
const CMD_SPECIAL = /["%!&|<>^\r\n\0]/;
export const cmdSafe = (arg: string): boolean => !CMD_SPECIAL.test(arg);

export interface Command {
  file: string;
  args: string[];
  /** Started through cmd.exe: arguments with untrusted text must not be passed (cmdSafe). */
  viaCmd: boolean;
  /**
   * Through cmd.exe: the command line after the program, to be passed as it is (node-pty takes a
   * string; child_process takes `args` with windowsVerbatimArguments).
   */
  line?: string;
}

/**
 * cmd.exe running `path` with `args`: /d (no AutoRun), /s /c "…" so only the outer quotes are
 * taken off, and the path and each argument quoted. Refused when any of them holds a character
 * cmd.exe would read even inside quotes. The program the .cmd starts reads its arguments by the
 * usual Windows rules, where backslashes before a closing quote escape it ("D:\" would swallow the
 * next argument), so trailing backslashes are doubled; none is followed by a quote otherwise.
 */
export function viaCmdExe(path: string, args: string[], comspec = process.env.ComSpec ?? 'cmd.exe'): Command {
  if (!cmdSafe(path)) throw new Error('This program can only be started through cmd.exe here, and its path holds characters cmd.exe would read as commands.');
  if (args.some(a => !cmdSafe(a))) throw new Error('This CLI can only be started through cmd.exe here, and an argument holds characters cmd.exe would read as commands.');
  const quote = (a: string) => `"${a.replace(/(\\+)$/, '$1$1')}"`;
  const inner = `"${[path, ...args].map(quote).join(' ')}"`;
  return { file: comspec, args: ['/d', '/s', '/c', inner], viaCmd: true, line: `/d /s /c ${inner}` };
}

const launches = new Map<string, Promise<Launch>>();

/** How to start `path` with `args` without a shell re-reading them. */
export async function resolveCommand(path: string, args: string[], comspec = process.env.ComSpec ?? 'cmd.exe'): Promise<Command> {
  if (!isShim(path)) return { file: path, args, viaCmd: false };
  let read = launches.get(path);
  if (!read) {
    read = resolveLaunch(path);
    launches.set(path, read);
  }
  const launch = await read;
  if (!launch.viaCmd) return { file: launch.command, args: [...launch.args, ...args], viaCmd: false };
  // Not read as a shim: read again next time (it may have been fixed), and meanwhile only plain words.
  launches.delete(path);
  return viaCmdExe(path, args, comspec);
}

/** Forgets what shims were read (a CLI was updated). */
export const forgetShims = (): void => launches.clear();

/** Starts a resolved command outside a terminal, with no window; cmd.exe gets its line as it is. */
export function spawnCommand(command: Command, options: { cwd?: string; env: Record<string, string> }): ChildProcessByStdio<null, Readable, Readable> {
  return spawn(command.file, command.args, {
    ...options, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...(command.line ? { windowsVerbatimArguments: true } : {}),
  });
}
