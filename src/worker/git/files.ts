// A repository's files for the page: folders to look through, every file to find one by name, a
// file to read (as it is, or as it was in a commit), to save (refused if it changed meanwhile), and
// new files and folders. Everything is checked to stay inside the approved folders and out of .git.
import { constants } from 'node:fs';
import { lstat, mkdir, open, opendir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { RepoAnswer, RepoEntry, RepoFile } from '../../shared/protocol/index.ts';
import { MAX_TEXT_BYTES, MAX_UPLOAD_BYTES } from '../../shared/protocol/index.ts';
import { byName } from './discover.ts';
import { textOf, versionOf } from './parse.ts';
import { actual, below, isGitFolder } from './paths.ts';
import type { RepoPlace } from './paths.ts';
import { GitError, TOO_MUCH, run } from './run.ts';

const MAX_ENTRIES = 2_000;
/** The most files listed for finding one by name. */
const MAX_PATHS = 50_000;
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

// ENOTDIR: a part of the path is a file (Linux and macOS say so where Windows says ENOENT).
const missing = (e: unknown) => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '');

/** Every file git has or would add (what it ignores is left out), for finding one by name. */
export async function allFiles(place: RepoPlace): Promise<RepoAnswer> {
  let out: Buffer;
  try {
    out = await run(place.git, place.repo, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { maxBytes: 64 * 1024 * 1024, timeoutMs: 30_000 });
  } catch (e) {
    if ((e as GitError).code !== TOO_MUCH) throw e;
    throw new Error('This repository has too many files to list for searching');
  }
  // A file in conflict is listed once per side.
  const paths = [...new Set(out.toString('utf8').split('\0').filter(Boolean))];
  return { paths: paths.slice(0, MAX_PATHS), ...(paths.length > MAX_PATHS ? { truncated: true } : {}) };
}

/** What is in a folder of the repository: folders first, what git ignores marked. */
export async function entries(place: RepoPlace, dir: string): Promise<RepoAnswer> {
  let folder: string;
  try { folder = await actual(place, below(place.repo, dir, true)); } catch (e) {
    throw missing(e) ? new Error(`Folder does not exist: ${dir}`) : e;
  }
  const list: RepoEntry[] = [];
  let truncated = false;
  for await (const entry of await opendir(folder)) {
    if (isGitFolder(entry.name)) continue;
    if (list.length >= MAX_ENTRIES) { truncated = true; break; }
    let isFolder = entry.isDirectory();
    if (entry.isSymbolicLink()) {
      try { isFolder = (await stat(join(folder, entry.name))).isDirectory(); } catch { continue; } // a dangling link
    } else if (!isFolder && !entry.isFile()) continue;
    list.push({ name: entry.name, ...(isFolder ? { folder: true } : {}) });
  }
  list.sort((a, b) => Number(!!b.folder) - Number(!!a.folder) || byName(a.name, b.name));
  // Greyed out on the page: what git ignores is rarely what someone came to edit.
  const prefix = dir ? `${dir}/` : '';
  const ignored = await run(place.git, place.repo, ['check-ignore', '-z', '--stdin'], { input: list.map(e => prefix + e.name).join('\0') })
    .then(out => new Set(out.toString('utf8').split('\0')), () => new Set<string>());
  for (const entry of list) if (ignored.has(prefix + entry.name)) entry.ignored = true;
  return { entries: list, ...(truncated ? { truncated: true } : {}) };
}

/** The file on disk. located: told where it really is, once it is known to be text the page can show. */
export async function readFileAt(place: RepoPlace, file: string, located?: (real: string) => void): Promise<RepoFile> {
  const target = below(place.repo, file);
  let real: string;
  try { real = await actual(place, target); } catch (e) {
    if (missing(e)) return { path: file, missing: true };
    throw e;
  }
  const found = await stat(real);
  if (found.isDirectory()) throw new Error('That is a folder');
  // Larger than this is not sent to the page, and not accepted from it.
  if (found.size > MAX_TEXT_BYTES) return { path: file, tooBig: true, limit: MAX_TEXT_BYTES };
  const bytes = await readFile(real);
  const text = textOf(bytes);
  if (text === undefined) return { path: file, binary: true };
  located?.(real);
  return { path: file, text: bytes.subarray(0, 3).equals(BOM) ? text.replace(/^﻿/, '') : text, version: versionOf(bytes) };
}

/** A commit the page may name: HEAD or a hash, or its parent. */
export const REV = /^(HEAD|[0-9a-f]{7,64})\^?$/;

/** The file as it was in a commit. */
export async function readFileIn(place: RepoPlace, file: string, rev: unknown): Promise<RepoFile> {
  below(place.repo, file);
  if (typeof rev !== 'string' || !REV.test(rev)) throw new Error('That is not a commit');
  let bytes: Buffer;
  try {
    bytes = await run(place.git, place.repo, ['cat-file', 'blob', `${rev}:${file}`], { maxBytes: MAX_TEXT_BYTES });
  } catch (e) {
    if ((e as GitError).code === TOO_MUCH) return { path: file, tooBig: true, limit: MAX_TEXT_BYTES };
    // Not in that commit (added later, or the commit has no parent): the empty side of a comparison.
    if (/does not exist in|exists on disk, but not in|invalid object name|bad revision|unknown revision|not a valid object name/i.test((e as Error).message)) {
      return { path: file, missing: true };
    }
    throw e;
  }
  const text = textOf(bytes);
  return text === undefined ? { path: file, binary: true } : { path: file, text: text.replace(/^﻿/, '') };
}

/** Saves text over a file (or as a new one in a folder that is there), unless it is no longer `version`. */
export async function writeFileAt(place: RepoPlace, file: string, text: unknown, version?: string): Promise<RepoFile> {
  if (typeof text !== 'string') throw new Error('The text to save is missing');
  if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) throw new Error(`That is larger than ${MAX_TEXT_BYTES / 1024 / 1024} MB, which is more than can be saved from here`);
  const target = below(place.repo, file);
  let real: string;
  let existing: Buffer | undefined;
  try {
    real = await actual(place, target);
    if ((await stat(real)).isDirectory()) throw new Error('That is a folder');
    existing = await readFile(real);
  } catch (e) {
    if (!missing(e)) throw e;
    // A new file: its folder has to be there already, and be somewhere it may be written.
    try { real = join(await actual(place, dirname(target)), basename(target)); } catch (inner) {
      throw missing(inner) ? new Error('The folder for that file does not exist') : inner;
    }
  }
  // Sessions edit these files too: do not write over a change the page has not seen.
  if (version !== undefined && (!existing || versionOf(existing) !== version)) {
    return { path: file, conflict: true, ...(existing ? { version: versionOf(existing) } : { missing: true }) };
  }
  // The page never sees a byte-order mark; a file that had one keeps it.
  const bytes = Buffer.concat([existing?.subarray(0, 3).equals(BOM) ? BOM : Buffer.alloc(0), Buffer.from(text, 'utf8')]);
  if (existing) await overwrite(real, bytes);
  else await createNew(real, bytes);
  return { path: file, version: versionOf(bytes) };
}

const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const LINK = 'There is a link there that leads nowhere; nothing is written through it';

/**
 * Writes over the file at `real` (a path with no link left in it): only that very file. It is
 * opened without following a link, and refused when what was opened is not the file looked at
 * (a link or another file put there meanwhile).
 */
async function overwrite(real: string, bytes: Buffer): Promise<void> {
  const before = await lstat(real, { bigint: true });
  if (!before.isFile()) throw new Error('That is not a plain file, so it is not written over');
  const handle = await open(real, constants.O_WRONLY | NOFOLLOW);
  try {
    const now = await handle.stat({ bigint: true });
    if (!now.isFile() || now.dev !== before.dev || now.ino !== before.ino) throw new Error('The file was replaced while it was being saved; nothing was written');
    await handle.truncate(0);
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
}

/** Makes a new file at `path`, never over anything there already: a file, or a link leading anywhere. */
async function createNew(path: string, bytes: Buffer): Promise<void> {
  if (await lstat(path).then(s => s.isSymbolicLink(), () => false)) throw new Error(LINK);
  try {
    await writeFile(path, bytes, { flag: constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('Something appeared at that name meanwhile; nothing was written');
    throw e;
  }
}

/** A new folder, or a new file (empty, or the bytes given in base64), with the folders it needs. */
export async function createAt(place: RepoPlace, file: string, folder: boolean, data: unknown, replace: boolean): Promise<RepoFile> {
  const target = below(place.repo, file);
  const parts = file.split('/');
  if (data !== undefined && (typeof data !== 'string' || data.length > Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data))) {
    throw new Error('The file\'s contents are not readable, or larger than can be uploaded from here');
  }
  const bytes = folder ? Buffer.alloc(0) : Buffer.from(data ?? '', 'base64');
  if (bytes.length > MAX_UPLOAD_BYTES) throw new Error(`That is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB, which is more than can be uploaded from here`);
  let there: string | undefined;
  try { there = await actual(place, target); } catch (e) {
    if (!missing(e)) throw e;
  }
  if (there) {
    const isFolder = (await stat(there)).isDirectory();
    if (folder || isFolder) throw new Error(`There is already a ${isFolder ? 'folder' : 'file'} named ${file}`);
    if (!replace) return { path: file, exists: true };
    // Written over where it really is, as a save is.
    await overwrite(there, bytes);
    return { path: file, version: versionOf(bytes) };
  }
  if (folder) {
    await makeFolders(place, parts);
    return { path: file };
  }
  const into = await makeFolders(place, parts.slice(0, -1));
  // Not over a file (or a link) that is there or appeared meanwhile.
  await createNew(join(into, parts.at(-1)!), bytes);
  return { path: file, version: versionOf(bytes) };
}

/**
 * The folder `parts` (below the repository) where it really is, made where it is not there yet.
 * The deepest folder that is there already is checked where it leads, like any other path, and
 * the rest are made inside that, so nothing is made outside the approved folders or in .git.
 */
async function makeFolders(place: RepoPlace, parts: string[]): Promise<string> {
  for (let have = parts.length; have >= 0; have--) {
    let real: string;
    try { real = await actual(place, have ? below(place.repo, parts.slice(0, have).join('/')) : place.repo); } catch (e) {
      if (missing(e)) continue;
      throw e;
    }
    if (!(await stat(real)).isDirectory()) throw new Error(`${parts.slice(0, have).join('/')} is a file, not a folder`);
    // One at a time, each new: a name there already (a link leading nowhere, say) is never gone through.
    let made = real;
    for (const part of parts.slice(have)) {
      made = join(made, part);
      try {
        await mkdir(made);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        const there = await lstat(made);
        if (there.isSymbolicLink()) throw new Error(LINK);
        if (!there.isDirectory()) throw new Error(`${part} is a file, not a folder`);
      }
    }
    return made;
  }
  throw new Error('The repository\'s folder is not there');
}
