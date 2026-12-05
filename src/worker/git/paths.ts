// Where a request may reach in a repository: the repository itself must be inside an approved
// folder (after links are followed), a file is named below it with forward slashes and no "..",
// and nothing ends up inside .git or outside the approved folders once links are followed.
import { realpath, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { insideOrEqual } from '../../shared/transcripts/index.ts';
import { localPath, plainPath, realRoots } from '../files/roots.ts';

/** A repository a request is about: where it is, the approved folder it is in, and all of them. */
export interface RepoPlace {
  git: string;
  repo: string;
  root: string;
  roots: string[];
}

// On Windows ".git." and ".git " open .git, and so can its short name.
export const isGitFolder = (name: string): boolean => {
  const plain = name.toLowerCase().replace(/[. ]+$/, '');
  return plain === '.git' || /^git~\d+$/.test(plain);
};

/** The longest path below a repository that a request may name. */
const MAX_PATH = 2_000;

/** The path of something below the repository; `file` uses forward slashes. Text checks only. */
export function below(repo: string, file: unknown, allowTop = false): string {
  if (file === '' && allowTop) return repo;
  const parts = typeof file === 'string' ? file.split('/') : [];
  const bad = (part: string) => !part || part === '.' || part === '..' || isGitFolder(part)
    || (process.platform === 'win32' && /[:<>"|?*]/.test(part));
  if (!parts.length || String(file).length > MAX_PATH || /[\0\\]/.test(String(file)) || parts.some(bad)) {
    throw new Error('That is not a path inside the repository');
  }
  return join(repo, ...parts);
}

/** Follows links, and refuses what ends up outside the approved folders or inside .git. */
export async function actual(place: Pick<RepoPlace, 'repo' | 'roots'>, target: string): Promise<string> {
  const real = plainPath(await realpath(target));
  if (!place.roots.some(r => insideOrEqual(r, real))) throw new Error('That leads outside the approved folders');
  if (insideOrEqual(place.repo, real) && relative(place.repo, real).split(/[\\/]/).some(isGitFolder)) {
    throw new Error('That is not a path inside the repository');
  }
  return real;
}

/** `path` as a repository inside an approved folder, or a sentence saying why not. */
export async function repoAt(approved: string[], git: string, path: unknown): Promise<RepoPlace> {
  if (typeof path !== 'string' || !path) throw new Error('A repository is required');
  const roots = await realRoots(approved);
  let repo: string;
  try {
    repo = plainPath(await realpath(localPath(path, 'A repository', [...approved, ...roots])));
  } catch (e) {
    throw /must be on this device/.test((e as Error).message) ? e : new Error(`Folder does not exist: ${path.slice(0, 300)}`);
  }
  const root = roots.find(r => insideOrEqual(r, repo));
  if (!root) throw new Error(`Folder is not in an approved area: ${path.slice(0, 300)}`);
  if (relative(root, repo).split(/[\\/]/).some(isGitFolder)) throw new Error('Folders inside .git are not repositories to work in');
  try { await stat(join(repo, '.git')); } catch { throw new Error(`Not a git repository: ${path.slice(0, 300)}`); }
  return { git, repo, root, roots };
}
