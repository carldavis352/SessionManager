// Folders on this device that a session could be started in, for the dashboard's folder picker.
// Nothing outside the approved folders is listed, and nothing inside .git.
import { opendir, realpath, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type { FolderEntry, FolderListing } from '../../shared/protocol/index.ts';
import { insideGit, localPath, plainPath, realRoots, rootOf } from './roots.ts';

export interface FolderLimits {
  /** Entries returned when listing one folder. */
  listed?: number;
  /** Matches returned by a search. */
  found?: number;
  /** Levels below the starting folder a search looks into. */
  depth?: number;
  /** A search stops after this long and returns what it has. */
  searchMs?: number;
}

export const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base' });

/**
 * How well `name` (at `below`, its path under where the search started) matches the search words:
 * undefined when it does not. Every word must be in its path and at least one in its own name, so
 * "acme tools" finds acme-site/tools but not every folder under acme-site.
 */
export function matchRank(words: string[], name: string, below: string): number | undefined {
  const lower = name.toLowerCase();
  const path = below.toLowerCase();
  if (!words.every(w => path.includes(w)) || !words.some(w => lower.includes(w))) return undefined;
  return lower === words.join(' ') ? 0 : lower.startsWith(words[0]!) ? 1 : 2;
}

export const searchWords = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

/**
 * `path` as a real folder inside one of the real `places`, never inside .git; throws otherwise.
 */
export async function placeFolder(places: string[], path: string): Promise<string> {
  const plain = localPath(path, 'Folder', places);
  let real: string;
  try { real = plainPath(await realpath(plain)); } catch { throw new Error(`Folder does not exist: ${path}`); }
  const root = rootOf(places, real);
  if (!root) throw new Error(`Folder is not in an approved area: ${path}`);
  if (insideGit(root, real)) throw new Error(`Folders inside .git are not allowed: ${path}`);
  return real;
}

// Hidden folders and dependencies are never where a session is started, and they are most of the tree.
const skipped = (name: string) => name.startsWith('.') || name === 'node_modules';

/** Names of the folders directly inside `dir`. A link counts when it leads to a folder that is itself approved. */
async function subfolders(dir: string, roots: string[]): Promise<string[]> {
  const names: string[] = [];
  try {
    for await (const entry of await opendir(dir)) {
      if (skipped(entry.name)) continue;
      if (entry.isDirectory()) names.push(entry.name);
      else if (entry.isSymbolicLink()) {
        try {
          const target = plainPath(await realpath(join(dir, entry.name)));
          const root = rootOf(roots, target);
          if (root && !insideGit(root, target) && (await stat(target)).isDirectory()) names.push(entry.name);
        } catch {
          // A dangling link is not a folder.
        }
      }
    }
  } catch {
    // Unreadable folders are simply empty to the picker.
  }
  return names.sort(byName);
}

/** Folders whose path below where the search started matches `query`, nearest and best first. */
async function search(roots: string[], from: string[], query: string, limits: FolderLimits): Promise<FolderListing> {
  const words = searchWords(query);
  const deadline = Date.now() + (limits.searchMs ?? 2_000);
  const found: (FolderEntry & { rank: number })[] = [];
  let cutShort = false;
  let level = from.map(dir => ({ dir, top: dir }));
  // Level by level, so nearby folders are found first if time runs out.
  for (let depth = 1; depth <= (limits.depth ?? 5) && level.length && !cutShort; depth++) {
    const next: typeof level = [];
    for (const { dir, top } of level) {
      if (Date.now() > deadline) { cutShort = true; break; }
      for (const name of await subfolders(dir, roots)) {
        const path = join(dir, name);
        next.push({ dir: path, top });
        const below = relative(top, path);
        const rank = matchRank(words, name, below);
        if (rank !== undefined) found.push({ path, name: below, rank: rank * 100 + depth });
      }
    }
    level = next;
  }
  found.sort((a, b) => a.rank - b.rank || byName(a.name, b.name));
  const max = limits.found ?? 50;
  return {
    folders: found.slice(0, max).map(({ path, name }) => ({ path, name })),
    ...(cutShort || found.length > max ? { truncated: true } : {}),
  };
}

/** The approved folders (no path), the folders inside one, or those found by name below it (or below all). */
export async function listFolders(approved: string[], path?: string, query?: string, limits: FolderLimits = {}): Promise<FolderListing> {
  const roots = await realRoots(approved);
  const base = path ? await placeFolder(roots, path) : undefined;
  if (query?.trim()) return search(roots, base ? [base] : roots, query, limits);
  if (!base) return { folders: roots.map(root => ({ path: root, name: root })) };
  const names = await subfolders(base, roots);
  const max = limits.listed ?? 500;
  return {
    path: base,
    ...(roots.includes(base) ? {} : { parent: dirname(base) }),
    folders: names.slice(0, max).map(name => ({ path: join(base, name), name })),
    ...(names.length > max ? { truncated: true } : {}),
  };
}
