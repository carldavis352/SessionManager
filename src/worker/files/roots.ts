// The approved folders (worker.json `roots`): sessions run, and folders and files are listed, only
// inside them. Every check is made on the real path, after symlinks and junctions are resolved, so a
// link inside an approved folder cannot lead out of it. Nothing inside a repository's .git is ever
// a place to work in. A path from the network is first checked as text: a network share is taken
// only inside an approved folder the owner set on one (\\wsl.localhost\…, a share), and a device
// path never, before any file call, so looking a path up never reaches another computer unasked.
import { realpath, stat } from 'node:fs/promises';
import path, { relative, sep } from 'node:path';
import { insideOrEqual } from '../../shared/transcripts/index.ts';

/**
 * A path as Windows's long forms of it are read: \\?\UNC\server\share → \\server\share and
 * \\?\C:\x → C:\x (what realpath can give for a share or a long path). Anything else as it is.
 */
export function plainPath(p: string): string {
  const unc = /^[\\/]{2}\?[\\/]UNC[\\/](.*)$/i.exec(p);
  if (unc) return `\\\\${unc[1]}`;
  const drive = /^[\\/]{2}\?[\\/]([A-Za-z]:[\\/].*)$/.exec(p);
  return drive ? drive[1]! : p;
}

/** A device path (\\?\…, \\.\…, \??\… that plainPath leaves as such): never a place to work in. */
const isDevice = (p: string) => /^[\\/]{2}[?.][\\/]/.test(p) || /^[\\/]\?\?[\\/]/.test(p);
/** A network share (\\server\share, //server/share). */
const isShare = (p: string) => /^[\\/]{2}/.test(p) && !isDevice(p);

/** Whether `p` is `root` or inside it, as text (no file call), on this platform's rules. */
function insideText(root: string, p: string): boolean {
  const lib = process.platform === 'win32' || root.startsWith('\\') ? path.win32 : path.posix;
  const rel = lib.relative(lib.resolve(root), lib.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !lib.isAbsolute(rel));
}

/**
 * Whether a path may be looked up on this device, from its text alone (no file call): not a device
 * path, without NUL, and a network share only inside one of `shareRoots` (approved folders the
 * owner set on a share).
 */
export function isLocalPath(p: string, shareRoots: string[] = []): boolean {
  if (!p || p.includes('\0') || isDevice(p)) return false;
  if (!isShare(p)) return true;
  // The approved folders in their plain form: realpath can give \\?\UNC\… for one on a share.
  return shareRoots.map(plainPath).some(root => isShare(root) && insideText(root, p));
}

/** `p` as it is when isLocalPath; throws a sentence the owner can read otherwise. */
export function localPath(p: string, what = 'Folder', shareRoots: string[] = []): string {
  if (!isLocalPath(p, shareRoots)) throw new Error(`${what} must be on this device, not a network or device path outside the approved folders: ${p.slice(0, 200)}`);
  return p;
}

/** The real paths of the approved folders that exist, each once (in plain form, see plainPath). */
export async function realRoots(roots: string[]): Promise<string[]> {
  const real = await Promise.all(roots.map(root => realpath(root).then(plainPath, () => undefined)));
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
  // The approved folders as set and as they really are (a mapped drive is really a share).
  const reals = await realRoots(roots);
  const plain = localPath(dir, 'Folder', [...roots, ...reals]);
  let real: string;
  try {
    real = plainPath(await realpath(plain));
    if (!(await stat(real)).isDirectory()) throw new Error('not a folder');
  } catch {
    throw new Error(`Folder does not exist: ${dir}`);
  }
  const root = rootOf(reals, real);
  if (!root) throw new Error(`Folder is not in an approved area: ${dir}`);
  if (insideGit(root, real)) throw new Error(`Folders inside .git are not allowed: ${dir}`);
  return real;
}
