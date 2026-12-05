// How a CLI is started on Windows, where npm installs it as a .cmd shim. Run through cmd.exe, its
// arguments would be parsed again (& | % " ^ ...), so a prompt or a folder could become a command.
// A shim npm wrote is read instead, and its script run with node (or its .exe run directly); only
// when that fails is cmd.exe used, and then only with arguments that hold none of its special
// characters. Prompts never go through it: they are typed into the terminal.
import { readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize } from 'node:path';

export const isShim = (path: string): boolean => /\.(cmd|bat)$/i.test(path);

/** What cmd.exe would read as anything but a plain word, even inside quotes. */
const CMD_SPECIAL = /["%!&|<>^\r\n\0]/;
export const cmdSafe = (arg: string): boolean => !CMD_SPECIAL.test(arg);

export interface Command {
  file: string;
  args: string[];
  /** Started through cmd.exe: arguments with untrusted text must not be passed (cmdSafe). */
  viaCmd: boolean;
}

const exists = (path: string) => stat(path).then(s => s.isFile(), () => false);

/**
 * The program an npm .cmd shim runs: the last "%dp0%\..." (or "%~dp0\...") path in it, which is a
 * script for node or an executable. Undefined for anything else.
 */
export async function readShim(shim: string): Promise<{ node?: string; target: string } | undefined> {
  let text: string;
  try { text = await readFile(shim, 'utf8'); } catch { return undefined; }
  if (text.length > 64 * 1024) return undefined;
  const found = [...text.matchAll(/"%~?dp0%?\\?([^"%]+)"/g)].map(m => m[1]!).filter(p => !/^node(\.exe)?$/i.test(p));
  const rel = found.at(-1);
  if (!rel || isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) return undefined;
  const dir = dirname(shim);
  const target = normalize(join(dir, rel));
  if (!(await exists(target))) return undefined;
  if (/\.exe$/i.test(target)) return { target };
  if (!/\.(c|m)?js$/i.test(target)) return undefined;
  // npm prefers a node.exe beside the shim; otherwise the node this worker runs on.
  const local = join(dir, 'node.exe');
  return { node: (await exists(local)) ? local : process.execPath, target };
}

const shims = new Map<string, Promise<{ node?: string; target: string } | undefined>>();

/** How to start `path` with `args` without a shell re-reading them. */
export async function resolveCommand(path: string, args: string[], comspec = process.env.ComSpec ?? 'cmd.exe'): Promise<Command> {
  if (!isShim(path)) return { file: path, args, viaCmd: false };
  let read = shims.get(path);
  if (!read) {
    read = readShim(path);
    shims.set(path, read);
  }
  const shim = await read;
  if (!shim) shims.delete(path);
  else if (shim.node) return { file: shim.node, args: [shim.target, ...args], viaCmd: false };
  else return { file: shim.target, args, viaCmd: false };
  const unsafe = args.find(a => !cmdSafe(a));
  if (unsafe !== undefined) throw new Error('This CLI can only be started through cmd.exe here, and an argument holds characters cmd.exe would read as commands.');
  return { file: comspec, args: ['/d', '/c', path, ...args], viaCmd: true };
}

/** Forgets what shims were read (a CLI was updated). */
export const forgetShims = (): void => shims.clear();
