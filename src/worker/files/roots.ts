// The approved folders (worker.json `roots`): sessions run, and folders and files are listed, only
// inside them. Every check is made on the real path, after symlinks and junctions are resolved, so a
// link inside an approved folder cannot lead out of it. Nothing inside a repository's .git is ever
// a place to work in. A path from the network is first checked as text: a network share or device
// path is refused before any file call, so looking it up never reaches another computer.
import { realpath, stat } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import { insideOrEqual } from '../../shared/transcripts/index.ts';

/**
 * Whether a path names something on this device's own disks: not a network share or device path
 * (\\server\share, //server/share, \\?\…, \\.\…, \??\…) and without NUL. Text only, no file call.
 */
export function isLocalPath(path: string): boolean {
  if (!path || path.includes('\0')) return false;
  return !/^[\\/]{2}/.test(path) && !/^[\\/]\?\?[\\/]/.test(path);
}

/** `path` as it is when isLocalPath; throws a sentence the owner can read otherwise. */
export function localPath(path: string, what = 'Folder'): string {
  if (!isLocalPath(path)) throw new Error(`${what} must be on this device, not a network or device path: ${path.slice(0, 200)}`);
  return path;
}

/** The real paths of the approved folders that exist, each once. */
export async function realRoots(roots: string[]): Promise<string[]> {
  const real = await Promise.all(roots.map(root => realpath(root).catch(() => undefined)));
  return [...new Set(real.filter((r): r is string => !!r))];
}

const isGit = (part: string) => (process.platform === 'linux' ? part === '.git' : part.toLowerCase() === '.git');

/** Whether `real` (below `root`) is inside a .git folder, or is one. */
export const insideGit = (root: string, real: string): boolean => relative(root, real).split(sep).some(isGit);

/** The approved folder (real root) that holds `real`, if any. */
export const rootOf = (roots: string[], real: string): string | undefined => roots.find(root => insideOrEqual(root, real));

/**
 * `dir` as a real path, when it is a folder inside an approved one (and not inside .git). Throws a
 * sentence the owner can read otherwise.
 */
export async function approvedFolder(roots: string[], dir: string): Promise<string> {
  localPath(dir);
  let real: string;
  try {
    real = await realpath(dir);
    if (!(await stat(real)).isDirectory()) throw new Error('not a folder');
  } catch {
    throw new Error(`Folder does not exist: ${dir}`);
  }
  const root = rootOf(await realRoots(roots), real);
  if (!root) throw new Error(`Folder is not in an approved area: ${dir}`);
  if (insideGit(root, real)) throw new Error(`Folders inside .git are not allowed: ${dir}`);
  return real;
}
