// Committing from the page: one file's change read into hunks to choose lines from, and a commit
// of what was chosen. A commit is made in a staging area of its own, started from the last commit,
// with only what was chosen put in it. Whatever is staged in the repository itself (by a session,
// or by hand) is not committed with it, and is still staged afterwards, except for the files
// committed. The repository's hooks run and its signing settings apply, as with `git commit`.
import { randomUUID } from 'node:crypto';
import { rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { RepoAnswer, RepoChange, RepoDiff, RepoPick } from '../../shared/protocol/index.ts';
import { COMMIT_FORMAT, DIFF, LITERAL, parseCommits, parseStatus, textOf, versionOf } from './parse.ts';
import { choosePatch, parseDiff } from './patch.ts';
import type { ParsedDiff } from './patch.ts';
import { below } from './paths.ts';
import type { RepoPlace } from './paths.ts';
import { GitError, TOO_MUCH, run } from './run.ts';
import type { RunOptions } from './run.ts';

/** A file's diff larger than this, or longer, can only be committed whole. */
const MAX_DIFF_BYTES = 4 * 1024 * 1024;
const MAX_DIFF_LINES = 20_000;
const MAX_PICKS = 10_000;
const MAX_MESSAGE = 100_000;

/** The last commit, or undefined before the first one. */
export function headOf(place: RepoPlace): Promise<string | undefined> {
  return run(place.git, place.repo, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']).then(out => out.toString('utf8').trim() || undefined, () => undefined);
}

/** Runs `work` with the environment for a staging area of its own, which is gone afterwards. */
export async function ownIndex<T>(work: (env: Record<string, string>) => Promise<T>): Promise<T> {
  const file = join(tmpdir(), `sm-index-${randomUUID()}`);
  try {
    return await work({ ...LITERAL, GIT_INDEX_FILE: file });
  } finally {
    await rm(file, { force: true });
    await rm(`${file}.lock`, { force: true });
  }
}

/** What is uncommitted now, as `git status` sees it (one file's, with `file`). */
export async function changesOf(place: RepoPlace, file?: string): Promise<RepoChange[]> {
  const args = ['status', '--porcelain=v2', '-z', '--untracked-files=all', ...(file ? ['--', file] : [])];
  return parseStatus((await run(place.git, place.repo, args, { env: LITERAL })).toString('utf8')).changes;
}

async function emptyTree(place: RepoPlace): Promise<string> {
  return (await run(place.git, place.repo, ['hash-object', '-t', 'tree', '--stdin'], { input: '' })).toString('utf8').trim();
}

/** One file's uncommitted change against the last commit, read into hunks, and what identifies it. */
export async function fileDiff(place: RepoPlace, file: string): Promise<{ parsed: ParsedDiff; id: string }> {
  below(place.repo, file);
  const { git, repo } = place;
  const change = (await changesOf(place, file)).find(c => c.path === file);
  if (!change) throw new Error(`${file} has no uncommitted changes`);
  let raw: Buffer;
  try {
    raw = change.kind === 'untracked'
      // A new file git does not know yet: shown as new by naming it in a staging area of its own.
      ? await ownIndex(async env => {
        await run(git, repo, ['add', '-N', '--', file], { env });
        return run(git, repo, [...DIFF, '--', file], { env, maxBytes: MAX_DIFF_BYTES });
      })
      : await run(git, repo, [...DIFF, (await headOf(place)) ?? await emptyTree(place), '--', file], { env: LITERAL, maxBytes: MAX_DIFF_BYTES });
  } catch (e) {
    if ((e as GitError).code !== TOO_MUCH) throw e;
    return { parsed: { head: [], hunks: [], whole: 'it changed too much to choose lines from' }, id: 'large' };
  }
  const id = versionOf(raw);
  const text = textOf(raw);
  if (text === undefined) return { parsed: { head: [], hunks: [], whole: 'it is not UTF-8 text' }, id };
  const parsed = parseDiff(text);
  const reason = change.kind === 'renamed' ? 'it is renamed' : change.kind === 'conflict' ? 'it is in conflict' : change.kind === 'deleted' ? 'it is deleted' : undefined;
  if (reason) parsed.whole = reason;
  if (parsed.hunks.reduce((n, h) => n + h.lines.length, 0) > MAX_DIFF_LINES) {
    parsed.whole = 'it changed too much to choose lines from';
    parsed.hunks = []; // too much to show line by line either
  }
  return { parsed, id };
}

/** One file's change for the page; one that only goes in whole (deleted, say) is still shown line by line. */
export async function diffOf(place: RepoPlace, file: string): Promise<RepoDiff> {
  const { parsed, id } = await fileDiff(place, file);
  return { path: file, id, hunks: parsed.hunks, ...(parsed.whole ? { whole: parsed.whole } : {}) };
}

/** The files a page chose, checked: paths inside the repository, lines as numbers. */
export function picksOf(place: RepoPlace, files: unknown, what = 'commit'): RepoPick[] {
  if (!Array.isArray(files) || !files.length) throw new Error(`Choose at least one file to ${what}`);
  if (files.length > MAX_PICKS) throw new Error(`That is more than ${MAX_PICKS} files`);
  return files.map((pick: unknown) => {
    if (!pick || typeof pick !== 'object') throw new Error(`That is not a file to ${what}`);
    const p = pick as Record<string, unknown>;
    below(place.repo, p.path);
    if (p.from !== undefined) below(place.repo, p.from);
    const path = p.path as string;
    if (p.lines === undefined) return { path, ...(typeof p.from === 'string' && p.from ? { from: p.from } : {}) };
    if (!Array.isArray(p.lines) || !p.lines.every(n => Number.isInteger(n) && (n as number) >= 0) || typeof p.diff !== 'string') {
      throw new Error(`The lines chosen in ${path} are not understood`);
    }
    return { path, lines: p.lines as number[], diff: p.diff };
  });
}

/** Refuses while git is in the middle of something a commit would get mixed up with. */
export async function notMidway(place: RepoPlace): Promise<void> {
  const states = [['MERGE_HEAD', 'A merge'], ['CHERRY_PICK_HEAD', 'A cherry-pick'], ['REVERT_HEAD', 'A revert'], ['rebase-merge', 'A rebase'], ['rebase-apply', 'A rebase']] as const;
  const paths = (await run(place.git, place.repo, ['rev-parse', ...states.flatMap(([name]) => ['--git-path', name])])).toString('utf8').split('\n');
  for (const [index, [, what]] of states.entries()) {
    const path = paths[index]?.trim();
    if (path && await stat(resolve(place.repo, path)).then(() => true, () => false)) {
      throw new Error(`${what} is under way in this repository on the device. Finish it there first.`);
    }
  }
}

/** Runs git on the repository's own staging area, waiting a moment while something else (a session's git) has it. */
export async function whenFree(place: RepoPlace, args: string[], options: RunOptions): Promise<Buffer> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run(place.git, place.repo, args, options);
    } catch (e) {
      if (attempt >= 5 || !/index\.lock/.test((e as Error).message)) throw e;
      await new Promise(done => setTimeout(done, 500));
    }
  }
}

/**
 * Puts what was chosen into a staging area of its own (env) that starts as the last commit.
 * Returns the paths it covers. A file chosen whole that is no longer changed is passed over.
 */
export async function stage(place: RepoPlace, picks: RepoPick[], env: Record<string, string>, head: string | undefined): Promise<string[]> {
  const { git, repo } = place;
  if (head) await run(git, repo, ['read-tree', head], { env });
  const changed = new Set((await changesOf(place)).flatMap(c => [c.path, ...(c.from ? [c.from] : [])]));
  const wholeFiles = picks.filter(p => !p.lines);
  const whole = [...new Set(wholeFiles.flatMap(p => [p.path, ...(p.from ? [p.from] : [])]))].filter(path => changed.has(path));
  if (whole.length) await run(git, repo, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input: whole.join('\0') });
  const covered = [...whole];
  for (const pick of picks) {
    if (!pick.lines || wholeFiles.some(p => p.path === pick.path) || !changed.has(pick.path)) continue;
    const { parsed, id } = await fileDiff(place, pick.path);
    if (id !== pick.diff) throw new Error(`${pick.path} changed on the device after its lines were chosen. Look at its lines again.`);
    if (parsed.whole) throw new Error(`${pick.path} can only be committed whole: ${parsed.whole}.`);
    const patch = choosePatch(parsed, new Set(pick.lines));
    if (!patch) continue;
    try {
      await run(git, repo, ['apply', '--cached', '--recount', '--whitespace=nowarn', '-'], { env, input: patch });
    } catch (e) {
      throw new Error(`git could not take only those lines of ${pick.path} (${(e as Error).message}). Choose more of it, or all of it.`);
    }
    covered.push(pick.path);
  }
  return covered;
}

/** Commits what was chosen and only that. */
export async function newCommit(place: RepoPlace, message: unknown, files: unknown): Promise<RepoAnswer> {
  if (typeof message !== 'string' || !message.trim()) throw new Error('Write a commit message first');
  if (message.length > MAX_MESSAGE) throw new Error('That commit message is too long');
  const picks = picksOf(place, files);
  await notMidway(place);
  const head = await headOf(place);
  const { git, repo } = place;
  const covered = await ownIndex(async env => {
    const covered = await stage(place, picks, env, head);
    const same = await run(git, repo, ['diff', '--cached', '--quiet', '--no-ext-diff', '--no-textconv'], { env }).then(() => true, e => {
      if ((e as GitError).code === 1) return false;
      throw e;
    });
    if (same) throw new Error('Nothing to commit: what was chosen is the same as the last commit.');
    // As `git commit` always does: the repository's hooks run, and its signing settings apply.
    await run(git, repo, ['commit', '-q', '-F', '-'], { env, input: message, timeoutMs: 110_000, fullError: true });
    return covered;
  });
  // The repository's own staging area: the files committed are as committed now; nothing else in it changes.
  if (covered.length) try {
    await whenFree(place, ['reset', '-q', '--pathspec-from-file=-', '--pathspec-file-nul'], { env: LITERAL, input: covered.join('\0') });
  } catch (e) {
    throw new Error(`Committed, but git on the device was busy, so the files committed may still show as changed (${(e as Error).message}). Refresh in a moment.`);
  }
  const committed = parseCommits((await run(git, repo, ['log', '-1', `--format=${COMMIT_FORMAT}`])).toString('utf8'))[0];
  return committed ? { committed } : {};
}
