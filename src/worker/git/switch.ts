// Switching branches from the page: git's own `switch`, never forced. Uncommitted changes either
// come along (git refuses when that would overwrite them) or are left on their branch in git's
// stash, under a message that names it, and come back when that branch is switched to again.
import type { RepoAnswer, RepoChange } from '../../shared/protocol/index.ts';
import { changesOf, headOf, notMidway, whenFree } from './commit.ts';
import { repoInfo } from './discover.ts';
import type { RepoPlace } from './paths.ts';
import { GitError, plural, run } from './run.ts';

/** The message changes left on a branch are stashed under: how they are found again for it. */
export const leftMessage = (branch: string): string => `Left on ${branch} from the dashboard`;

/** What git said when a switch failed, in words that say what to do about it. */
export function explainSwitch(branch: string, said: string): string {
  const files = [...said.matchAll(/^\t(.+)$/gm)].map(m => m[1]!.trim());
  const named = files.length ? ` (${files.slice(0, 8).join(', ')}${files.length > 8 ? `, and ${files.length - 8} more` : ''})` : '';
  if (/untracked working tree files would be (overwritten|removed)/i.test(said)) {
    return `${branch} has files of the same names as new files here${named}. Leave the changes on this branch instead, or commit, move or delete those files first.`;
  }
  if (/would be overwritten by checkout|please commit your changes or stash them/i.test(said)) {
    return `Bringing the uncommitted changes along would overwrite what ${branch} has in the same files${named}. Leave them on this branch instead, or commit them first.`;
  }
  const elsewhere = said.match(/is already (?:checked out|used by worktree) at '([^']+)'/i);
  if (elsewhere) return `${branch} is checked out in another folder (${elsewhere[1]}), and a branch can only be checked out in one place at a time.`;
  if (/you need to resolve your current index first|needs merge/i.test(said)) return 'Some files here are in conflict. Finish or undo that on the device first.';
  return said;
}

/** A name git takes for a branch. */
async function branchName(place: RepoPlace, name: unknown): Promise<string> {
  if (typeof name !== 'string' || !name.trim()) throw new Error('Which branch?');
  const bad = () => new Error(`"${name.slice(0, 100)}" cannot be a branch name: no spaces, and none of ~ ^ : ? * [ \\ or ".."`);
  if (name.startsWith('-') || name.includes('@{') || name.length > 250) throw bad();
  try {
    return (await run(place.git, place.repo, ['check-ref-format', '--branch', name])).toString('utf8').trim();
  } catch {
    throw bad();
  }
}

const hasRef = (place: RepoPlace, ref: string): Promise<boolean> =>
  run(place.git, place.repo, ['show-ref', '--verify', '--quiet', ref]).then(() => true, () => false);

/** The changes left on a branch when another was switched to: the newest stash made for that. */
export async function leftOn(place: RepoPlace, branch: string): Promise<{ hash: string; ref: string; at: string } | undefined> {
  const out = await run(place.git, place.repo, ['stash', 'list', '--format=%H%x00%gd%x00%cI%x00%s%x1e']).catch(() => undefined);
  for (const record of out?.toString('utf8').split('\x1e') ?? []) {
    const [hash, ref, at, subject] = record.replace(/^\s+/, '').split('\0');
    if (hash && ref && at && subject?.endsWith(`: ${leftMessage(branch)}`)) return { hash, ref, at };
  }
  return undefined;
}

/** How many files a stash holds: tracked ones it changed, and new ones. */
export async function leftFiles(place: RepoPlace, hash: string): Promise<number> {
  const list = (args: string[]) => run(place.git, place.repo, args).then(out => out.toString('utf8').split('\0').filter(Boolean), () => []);
  const [tracked, fresh] = await Promise.all([
    list(['diff-tree', '-r', '--name-only', '--no-commit-id', '-z', `${hash}^1`, hash]),
    list(['ls-tree', '-r', '--name-only', '-z', `${hash}^3`]), // none when it held no new files
  ]);
  return new Set([...tracked, ...fresh]).size;
}

/** What is uncommitted, apart from repositories inside this one (which git's stash leaves where they are). */
const uncommitted = async (place: RepoPlace): Promise<RepoChange[]> => (await changesOf(place)).filter(c => !c.path.endsWith('/'));

/**
 * Puts a stash back into a working tree with nothing uncommitted, and drops it. On the commit it
 * was made from that is exact; when the branch moved on since, only if git finds no conflict.
 */
async function bringBack(place: RepoPlace, hash: string): Promise<void> {
  const { git, repo } = place;
  const [head, base] = await Promise.all([headOf(place), run(git, repo, ['rev-parse', `${hash}^1`]).then(out => out.toString('utf8').trim())]);
  const moved = head !== base;
  if (moved) {
    const clean = await run(git, repo, ['merge-tree', '--write-tree', `--merge-base=${base}`, head ?? base, hash]).then(() => true, e => {
      if ((e as GitError).code === 1) return false;
      throw new Error(`git on this device could not check whether they still fit (${(e as Error).message}); ask a session to bring them back.`);
    });
    if (!clean) throw new Error('the branch has new commits since, which they would conflict with. Ask a session to bring them back (they are in git\'s stash).');
  }
  // What was staged is staged again, where it can be.
  await whenFree(place, ['stash', 'apply', ...(moved ? [] : ['--index']), '--quiet', hash], { timeoutMs: 120_000, fullError: true });
  // Dropped by its place in the list, which other stashes may have moved meanwhile.
  const listed = await run(git, repo, ['stash', 'list', '--format=%H%x00%gd']).then(out => out.toString('utf8').split('\n'), () => []);
  const ref = listed.map(line => line.split('\0')).find(([h]) => h === hash)?.[1];
  if (ref && /^stash@\{\d+\}$/.test(ref)) await run(git, repo, ['stash', 'drop', '--quiet', ref]);
}

export interface SwitchAsk { branch: unknown; track?: unknown; create?: unknown; leave?: unknown }

export async function switchTo(place: RepoPlace, ask: SwitchAsk): Promise<RepoAnswer> {
  const name = await branchName(place, ask.branch);
  const { changes: had = [], ...before } = await repoInfo(place.git, place.root, place.repo);
  if (before.error) throw new Error(before.error);
  await notMidway(place);
  const exists = await hasRef(place, `refs/heads/${name}`);
  let args: string[];
  let said: string;
  if (ask.track !== undefined) {
    const track = ask.track;
    if (typeof track !== 'string' || track.startsWith('-') || /[\s\0]|\.\./.test(track) || !(await hasRef(place, `refs/remotes/${track}`))) {
      throw new Error(`${String(track).slice(0, 100)} is not a branch on a remote here (as of the last fetch). Fetch, then try again.`);
    }
    if (exists) throw new Error(`There is a branch called ${name} here already: switch to that one.`);
    args = ['switch', '--no-guess', '--track', '-c', name, `refs/remotes/${track}`];
    said = `Made the branch ${name} from ${track} and switched to it; it follows ${track}.`;
  } else if (ask.create === true) {
    if (exists) throw new Error(`There is a branch called ${name} here already: switch to that one, or choose another name.`);
    args = ['switch', '--no-guess', '-c', name];
    said = `Made the branch ${name}${before.branch ? ` from ${before.branch}` : ''} and switched to it.`;
  } else {
    if (!exists) throw new Error(`There is no branch called ${name} here.`);
    if (name === before.branch) return { info: before, said: `${name} is checked out already.` };
    args = ['switch', '--no-guess', name];
    said = `Switched to ${name}.`;
  }

  const changed = had.filter(c => !c.path.endsWith('/')).length;
  let left: { hash: string } | undefined;
  if (ask.leave === true && changed) {
    if (!before.branch) throw new Error('No branch is checked out here, so there is no branch to leave the changes on. Bring them along instead.');
    if (await leftOn(place, before.branch)) {
      throw new Error(`Changes were left on ${before.branch} before and are still set aside. Bring those back first, or bring these along.`);
    }
    try {
      await whenFree(place, ['stash', 'push', '--include-untracked', '--message', leftMessage(before.branch)], { timeoutMs: 120_000, fullError: true });
    } catch (e) {
      throw new Error(`The changes could not be set aside, so nothing was switched: ${(e as Error).message}`);
    }
    left = await leftOn(place, before.branch);
  }

  try {
    await whenFree(place, args, { timeoutMs: 120_000, fullError: true });
  } catch (e) {
    const why = explainSwitch(name, (e as Error).message);
    if (!left) throw new Error(why);
    // Nothing was switched: the changes set aside go back where they were.
    const back = await bringBack(place, left.hash).then(() => '', (again: Error) =>
      ` The changes set aside could not be put back (${again.message}); they are kept in git's stash as "${leftMessage(before.branch!)}".`);
    throw new Error(`${why}${back}`);
  }

  if (left) said += ` Your changes (${plural(changed, 'file')}) are left on ${before.branch}, and come back when you switch to it again.`;
  else if (changed) said += ` Your uncommitted changes (${plural(changed, 'file')}) came with it.`;
  // Changes left on the branch switched to come back, when nothing else is uncommitted here now.
  const waiting = await leftOn(place, name);
  if (waiting) {
    if ((await uncommitted(place)).length) {
      said += ` Changes left on ${name} before are still set aside: bring them back once the changes here are committed or left elsewhere.`;
    } else {
      said += await bringBack(place, waiting.hash).then(
        () => ` The changes left on ${name} before are back.`,
        (e: Error) => ` The changes left on ${name} before are still set aside: ${e.message}`);
    }
  }
  const { changes: _changes, ...info } = await repoInfo(place.git, place.root, place.repo);
  return { info, said };
}

/** Brings back the changes left on the branch checked out. */
export async function restore(place: RepoPlace): Promise<RepoAnswer> {
  const before = await repoInfo(place.git, place.root, place.repo);
  if (before.error) throw new Error(before.error);
  if (!before.branch) throw new Error('No branch is checked out here.');
  const left = await leftOn(place, before.branch);
  if (!left) throw new Error(`No changes are left on ${before.branch}.`);
  await notMidway(place);
  if ((await uncommitted(place)).length) {
    throw new Error(`There are uncommitted changes here now. Commit them, or switch away leaving them on ${before.branch}, before bringing back the changes left here.`);
  }
  await bringBack(place, left.hash);
  const { changes: _changes, ...info } = await repoInfo(place.git, place.root, place.repo);
  return { info, said: `The changes left on ${before.branch} are back.` };
}

/** Throws away the changes left on the branch checked out, when they are still the ones the page showed (`id`). */
export async function dropLeft(place: RepoPlace, id: unknown): Promise<RepoAnswer> {
  const before = await repoInfo(place.git, place.root, place.repo);
  if (before.error) throw new Error(before.error);
  if (!before.branch) throw new Error('No branch is checked out here.');
  const left = await leftOn(place, before.branch);
  if (!left) throw new Error(`No changes are left on ${before.branch} any more.`);
  if (left.hash !== id) throw new Error(`The changes left on ${before.branch} are not the ones shown any more, so nothing was discarded. Look at them again.`);
  const files = await leftFiles(place, left.hash);
  if (!/^stash@\{\d+\}$/.test(left.ref)) throw new Error('git named the changes left in a way this does not follow; ask a session to drop them.');
  await run(place.git, place.repo, ['stash', 'drop', '--quiet', left.ref]);
  const { changes: _changes, ...info } = await repoInfo(place.git, place.root, place.repo);
  return { info, said: `Discarded the changes left on ${before.branch} (${plural(files, 'file')}).` };
}
