// The Explorer: folders and files in the approved folders and the uploads folder, to copy a path
// or give it to a session. Nothing outside those places is listed, hidden ones (a name starting
// with '.') only when asked for, and nothing inside .git is ever entered or searched.
import { opendir, realpath, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type { BrowseEntry, BrowseListing } from '../../shared/protocol/index.ts';
import { byName, matchRank, placeFolder, searchWords } from './folders.ts';
import type { FolderLimits } from './folders.ts';
import { insideGit, plainPath, realRoots, rootOf } from './roots.ts';

// Looked into by nothing: git's own folder and dependencies (listed, but a search does not go in).
const heavy = (name: string) => name.toLowerCase() === '.git' || name === 'node_modules';

/** What is directly in `dir`: folders, then files, by name. A link counts when it leads to something inside the places. */
async function entriesOf(dir: string, places: string[], hidden: boolean): Promise<{ folders: string[]; files: string[] }> {
  const folders: string[] = [];
  const files: string[] = [];
  try {
    for await (const entry of await opendir(dir)) {
      if (!hidden && entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) folders.push(entry.name);
      else if (entry.isFile()) files.push(entry.name);
      else if (entry.isSymbolicLink()) {
        try {
          const target = plainPath(await realpath(join(dir, entry.name)));
          const root = rootOf(places, target);
          if (!root || insideGit(root, target)) continue;
          ((await stat(target)).isDirectory() ? folders : files).push(entry.name);
        } catch {
          // A dangling link is nothing.
        }
      }
    }
  } catch {
    // An unreadable folder is empty here.
  }
  return { folders: folders.sort(byName), files: files.sort(byName) };
}

/** Its size and when it changed, where they can be read. */
async function described(path: string, name: string, folder: boolean): Promise<BrowseEntry> {
  try {
    const s = await stat(path);
    return { path, name, ...(folder ? { folder: true } : { size: s.size }), modified: s.mtime.toISOString() };
  } catch {
    return { path, name, ...(folder ? { folder: true } : {}) };
  }
}

/** What is found by name below `base` (or below every place), nearest and best first. */
async function find(places: string[], base: string | undefined, query: string, hidden: boolean, limits: FolderLimits): Promise<BrowseListing> {
  const words = searchWords(query);
  const deadline = Date.now() + (limits.searchMs ?? 3_000);
  const found: { path: string; name: string; folder: boolean; rank: number }[] = [];
  let cutShort = false;
  let level = (base ? [base] : places).map(dir => ({ dir, top: base ?? dir }));
  for (let depth = 1; depth <= (limits.depth ?? 8) && level.length && !cutShort; depth++) {
    const next: typeof level = [];
    for (const { dir, top } of level) {
      if (Date.now() > deadline) { cutShort = true; break; }
      const { folders, files } = await entriesOf(dir, places, hidden);
      for (const [name, folder] of [...folders.map(n => [n, true] as const), ...files.map(n => [n, false] as const)]) {
        const at = join(dir, name);
        if (folder && !heavy(name)) next.push({ dir: at, top });
        const below = relative(top, at);
        const rank = matchRank(words, name, below);
        if (rank !== undefined) found.push({ path: at, name: below, folder, rank: rank * 100 + depth });
      }
    }
    level = next;
  }
  found.sort((a, b) => a.rank - b.rank || byName(a.name, b.name));
  const max = limits.found ?? 100;
  return {
    ...(base ? { path: base } : {}),
    entries: await Promise.all(found.slice(0, max).map(f => described(f.path, f.name, f.folder))),
    ...(cutShort || found.length > max ? { truncated: true } : {}),
  };
}

/**
 * For the Explorer: with no folder, the places to look in (the approved folders, and the uploads
 * folder); in one, what is in it (folders first); with a query, what is found by name below it (or
 * below every place): every word in its path below the place, and one in its own name.
 */
export async function browse(approved: string[], uploads: string | undefined, path?: string, query?: string, hidden = false, limits: FolderLimits = {}): Promise<BrowseListing> {
  const roots = await realRoots(approved);
  const upload = uploads ? (await realRoots([uploads]))[0] : undefined;
  const places = [...roots, ...(upload && !roots.includes(upload) ? [upload] : [])];
  let base: string | undefined;
  if (path) {
    base = await placeFolder(places, path);
    if (!(await stat(base)).isDirectory()) throw new Error(`Not a folder: ${path}`);
  }
  if (query?.trim()) return find(places, base, query, hidden, limits);
  if (!base) return { entries: places.map(p => ({ path: p, name: p, folder: true, ...(p === upload ? { uploads: true } : {}) })) };
  const { folders, files } = await entriesOf(base, places, hidden);
  const max = limits.listed ?? 1000;
  const all = [...folders.map(n => [n, true] as const), ...files.map(n => [n, false] as const)];
  const at = base;
  return {
    path: at,
    ...(places.includes(at) ? {} : { parent: dirname(at) }),
    entries: await Promise.all(all.slice(0, max).map(([name, folder]) => described(join(at, name), name, folder))),
    ...(all.length > max ? { truncated: true } : {}),
  };
}
