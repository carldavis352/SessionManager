// The files a skill brings (scripts, references, templates beside its SKILL.md), written where the
// session given it can use them: a hidden folder in that session's own documents folder,
// `.skills/<skill id>`. The CLI already works in that folder (it is one of its folders, trusted),
// the Docs tab does not list hidden files, a moved session does not carry them (the new one is
// given its skills again), and they are removed with the session.
//
// Nothing outside that folder is ever written: the session and skill are IDs this app gives
// (UUIDs), every path is checked again here (skillFileProblem), the folders on the way are checked
// not to be links, and the files are written into a new folder first, then put in place whole.
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { SkillFile } from '../../shared/protocol/index.ts';
import { MAX_SKILL_FILES, MAX_SKILL_FILES_BYTES, isAppSessionId, skillFileProblem, skillFilesHashPattern } from '../../shared/protocol/index.ts';
import { insideOrEqual } from '../../shared/transcripts/index.ts';
import { filesHash } from '../../shared/skillhash.ts';
import { docsFolder, docsPath } from './docs.ts';

/** The file in a skill's folder that says which files (their hash) are there. */
export const MARKER = '.skill-files';
const SKILLS = '.skills';

/** A folder that must be a real folder, not a link to somewhere else. */
async function realFolder(path: string): Promise<void> {
  const s = await lstat(path);
  if (!s.isDirectory() || s.isSymbolicLink()) throw new Error('A skill\'s files cannot be put there');
}

/** The files, checked: each path, none twice (on any system), none inside another, and the sizes. */
export function checkSkillFiles(files: readonly SkillFile[]): { path: string; data: Buffer }[] {
  if (!files.length || files.length > MAX_SKILL_FILES) throw new Error(`A skill brings 1 to ${MAX_SKILL_FILES} files`);
  const seen = new Set<string>();
  let bytes = 0;
  const out = files.map(f => {
    const problem = skillFileProblem(f.path);
    if (problem) throw new Error(problem);
    const key = f.path.toLowerCase();
    if (seen.has(key) || key === MARKER) throw new Error(`${f.path.slice(0, 120)} cannot be one of a skill's files`);
    seen.add(key);
    const data = Buffer.from(f.data, 'base64');
    bytes += data.length;
    if (bytes > MAX_SKILL_FILES_BYTES) throw new Error('A skill\'s files are too large');
    return { path: f.path, data };
  });
  for (const key of seen) {
    for (let at = key.indexOf('/'); at !== -1; at = key.indexOf('/', at + 1)) {
      if (seen.has(key.slice(0, at))) throw new Error(`${key.slice(0, at).slice(0, 120)} is both a file and a folder`);
    }
  }
  return out;
}

/**
 * Puts a skill's files in the session's folder for them, unless the same files (`hash`) are there
 * already. Without `files`, only says whether they are (`missing` when not). Returns the folder.
 */
export async function placeSkillFiles(root: string, sessionId: string, skillId: string, hash: string, files?: readonly SkillFile[]): Promise<{ folder?: string; missing?: true }> {
  if (!isAppSessionId(sessionId) || !isAppSessionId(skillId) || !skillFilesHashPattern.test(hash)) throw new Error('That is not a skill this session can be given');
  const docs = await docsFolder(root, sessionId);
  // The session's folder is directly inside the real documents root, not a link elsewhere.
  if (dirname(await realpath(docs)) !== await realpath(root)) throw new Error('That is not a session with documents');
  await realFolder(docs);
  const base = join(docs, SKILLS);
  await mkdir(base, { recursive: true });
  await realFolder(base);
  const folder = join(base, skillId);
  const there = await readFile(join(folder, MARKER), 'utf8').catch(() => '');
  if (there.trim() === hash) {
    await realFolder(folder);
    return { folder };
  }
  if (!files) return { missing: true };
  const checked = checkSkillFiles(files);
  if (filesHash(checked.map(f => [f.path, f.data])) !== hash) throw new Error('A skill\'s files did not arrive whole');

  const fresh = join(base, `${skillId}.${randomBytes(6).toString('hex')}.tmp`);
  await mkdir(fresh);
  try {
    for (const file of checked) {
      const target = resolve(fresh, ...file.path.split('/'));
      if (target === fresh || !insideOrEqual(fresh, target)) throw new Error('A skill\'s files cannot be put there');
      await mkdir(dirname(target), { recursive: true });
      // wx: never over anything (or through a link) already there.
      await writeFile(target, file.data, { flag: 'wx' });
    }
    await writeFile(join(fresh, MARKER), hash, { flag: 'wx' });
    await rm(folder, { recursive: true, force: true });
    await rename(fresh, folder);
  } catch (e) {
    await rm(fresh, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
  return { folder };
}

/**
 * The skills' files put for a session that then did not start: its `.skills` folder removed, and
 * its own folder too when nothing else is in it. Nothing else of the session's is ever removed.
 */
export async function dropSkillFiles(root: string, sessionId: string): Promise<void> {
  const folder = docsPath(root, sessionId);
  await rm(join(folder, SKILLS), { recursive: true, force: true });
  await rmdir(folder).catch(() => {});
}
