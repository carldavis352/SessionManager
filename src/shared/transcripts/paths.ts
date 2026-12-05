// Path helpers for transcripts and approved folders.
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

/** A UUID as CLIs write conversation IDs, for building patterns (no anchors, lower case). */
export const uuidPattern = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
export const uuidRegex = new RegExp(`^${uuidPattern}$`, 'i');

/**
 * A path as CLIs record it, for comparing records with each other: forward slashes, no trailing
 * slash, lower case. Only for matching; never for deciding what is allowed (see insideOrEqual).
 */
export const normPath = (s: string): string => s.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

/** Whether `file` is below `root` (not root itself). Lexical only: symlinks are not followed. */
export function inside(root: string, file: string): boolean {
  const rel = relative(resolve(root), resolve(file));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Whether `dir` is `root` or below it. Case is ignored only where the platform's paths ignore it
 * (path.relative does that on Windows), so on Linux /home/Alex is not /home/alex.
 */
export function insideOrEqual(root: string, dir: string): boolean {
  return relative(resolve(root), resolve(dir)) === '' || inside(root, dir);
}

/** Resolves symlinks and refuses anything that ends up outside root. Returns the real path. */
export async function confined(root: string, file: string): Promise<string> {
  const [actualRoot, actual] = await Promise.all([realpath(root), realpath(file)]);
  if (!inside(actualRoot, actual)) throw new Error('Path outside the allowed transcript folder');
  return actual;
}
