// Putting uncommitted changes back as they are in the last commit: whole files (what is staged for
// them goes too, and a new file is deleted), or some lines of one, in the file itself. Everything
// is checked before anything is changed.
import { lstat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { RepoAnswer, RepoChange } from '../../shared/protocol/index.ts';
import { changesOf, fileDiff, headOf, notMidway, picksOf, whenFree } from './commit.ts';
import { LITERAL } from './parse.ts';
import { discardPatch } from './patch.ts';
import { actual, below } from './paths.ts';
import type { RepoPlace } from './paths.ts';
import { run } from './run.ts';

export async function discard(place: RepoPlace, files: unknown): Promise<RepoAnswer> {
  const { git, repo } = place;
  // git lists a repository inside this one as its folder.
  const inner = Array.isArray(files) ? files.find(f => typeof f?.path === 'string' && f.path.endsWith('/')) : undefined;
  if (inner) throw new Error(`${inner.path} is a repository of its own, so it is left as it is.`);
  const picks = picksOf(place, files, 'discard');
  await notMidway(place);
  const changes = new Map((await changesOf(place)).map(c => [c.path, c]));
  const head = await headOf(place);
  const wholeFiles = picks.filter(p => !p.lines);
  const whole = wholeFiles.map(p => changes.get(p.path)).filter((c): c is RepoChange => !!c);

  // Some lines of a file: a patch that takes back only theirs, from the change they were chosen in.
  const patched: { path: string; tracked: boolean }[] = [];
  let patches = '';
  for (const pick of picks) {
    const change = changes.get(pick.path);
    if (!pick.lines || !change || wholeFiles.some(p => p.path === pick.path)) continue;
    const { parsed, id } = await fileDiff(place, pick.path);
    if (id !== pick.diff) throw new Error(`${pick.path} changed on the device after its lines were chosen. Look at its lines again.`);
    if (parsed.whole) throw new Error(`Only all of ${pick.path} can be discarded: ${parsed.whole}.`);
    const patch = discardPatch(parsed, new Set(pick.lines));
    if (!patch) continue;
    patches += patch;
    patched.push({ path: pick.path, tracked: change.kind !== 'untracked' });
  }
  const unpatch = (check: boolean) => run(git, repo, ['apply', '-R', ...(check ? ['--check'] : []), '--recount', '--whitespace=nowarn', '-'], { env: LITERAL, input: patches })
    .catch(e => { throw new Error(`git could not discard only those lines (${(e as Error).message}). Discard more of the file, or all of it.`); });
  if (patches) await unpatch(true);

  // A new file is deleted where it is, which must be in an approved folder; a folder is not.
  const doomed: string[] = [];
  for (const change of whole.filter(c => c.kind === 'untracked')) {
    const target = below(repo, change.path);
    let at: string;
    try { at = join(await actual(place, dirname(target)), basename(target)); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; // gone already
      throw e;
    }
    const found = await lstat(at).catch(() => undefined);
    if (found?.isDirectory()) throw new Error(`${change.path} is a folder, so it is left as it is.`);
    if (found) doomed.push(at);
  }

  if (patches) {
    await unpatch(false);
    // Every change in a file taken back line by line: what was staged for it goes too, as for a whole file.
    for (const { path, tracked } of patched) {
      if (!tracked || !head) continue;
      const same = await run(git, repo, ['diff', '--quiet', '--no-ext-diff', '--no-textconv', 'HEAD', '--', path], { env: LITERAL }).then(() => true, () => false);
      if (same) await whenFree(place, ['reset', '-q', '--', path], { env: LITERAL });
    }
  }
  // Back as committed, in the staging area too; a rename is undone. Before the first commit, everything is new and goes.
  const tracked = [...new Set(whole.filter(c => c.kind !== 'untracked').flatMap(c => [c.path, ...(c.from ? [c.from] : [])]))];
  if (tracked.length) {
    const how = head ? ['restore', '--source=HEAD', '--staged', '--worktree'] : ['rm', '-q', '-f'];
    await whenFree(place, [...how, '--pathspec-from-file=-', '--pathspec-file-nul'], { env: LITERAL, input: tracked.join('\0') });
  }
  for (const at of doomed) {
    await unlink(at).catch(e => { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; });
  }
  return { discarded: [...patched.map(p => p.path), ...whole.map(c => c.path)] };
}
