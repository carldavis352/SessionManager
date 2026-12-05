// A repository's branches, and what one branch has that another does not (as a pull request shows
// it). Branch names from the page are only ever looked up as refs/heads/… or refs/remotes/…, never
// taken as an option or a range.
import type { RepoAnswer, RepoBranch, RepoCompareFile } from '../../shared/protocol/index.ts';
import { MAX_COMPARE_COMMITS } from '../../shared/protocol/index.ts';
import { BRANCH_FORMAT, COMMIT_FORMAT, DIFF, parseCommits, parseNameStatus, parseNumstat } from './parse.ts';
import type { RepoPlace } from './paths.ts';
import { GitError, TOO_MUCH, run } from './run.ts';

const MAX_BRANCHES = 1_000;
const MAX_CHANGES = 2_000;

/** Its branches, newest commit first, then the remote's that it has no branch of the same name for. */
export async function branches(place: RepoPlace): Promise<RepoAnswer> {
  const { git, repo } = place;
  const [refs, remoteList] = await Promise.all([
    run(git, repo, ['for-each-ref', '--sort=-committerdate', `--format=${BRANCH_FORMAT}`, 'refs/heads', 'refs/remotes']),
    run(git, repo, ['remote']),
  ]);
  // The longest first: a remote's name may hold a slash.
  const remotes = remoteList.toString('utf8').split('\n').map(r => r.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  const own: RepoBranch[] = [];
  const away: RepoBranch[] = [];
  // Where each remote's HEAD points ("origin" -> "origin/main"): its default branch.
  const heads = new Map<string, string>();
  for (const record of refs.toString('utf8').split('\x1e')) {
    const [ref, head, upstream, at, subject, symref] = record.replace(/^\s+/, '').split('\0');
    if (!ref) continue;
    const last = { ...(at ? { at } : {}), ...(subject ? { subject } : {}) };
    if (ref.startsWith('refs/heads/')) {
      own.push({ name: ref.slice('refs/heads/'.length), ...(head === '*' ? { current: true } : {}), ...(upstream ? { upstream } : {}), ...last });
    } else {
      const name = ref.slice('refs/remotes/'.length);
      const remote = remotes.find(r => name.startsWith(`${r}/`));
      if (!remote) continue;
      if (!symref) away.push({ name, remote, local: name.slice(remote.length + 1), ...last });
      else if (name === `${remote}/HEAD` && symref.startsWith('refs/remotes/')) heads.set(remote, symref.slice('refs/remotes/'.length));
    }
  }
  const names = new Set(own.map(b => b.name));
  const followed = new Set(own.map(b => b.upstream));
  const all = [...own, ...away.filter(b => !names.has(b.local!) && !followed.has(b.name))];
  // The remote's default, by the name of the branch here that follows it (or has its name), if there is one.
  const remoteHead = heads.get('origin') ?? [...heads.values()][0];
  const remoteOf = remoteHead && remotes.find(r => remoteHead.startsWith(`${r}/`));
  const defaultBranch = !remoteHead ? undefined
    : own.find(b => b.upstream === remoteHead)?.name ?? (remoteOf && names.has(remoteHead.slice(remoteOf.length + 1)) ? remoteHead.slice(remoteOf.length + 1) : remoteHead);
  return {
    branches: all.slice(0, MAX_BRANCHES), ...(all.length > MAX_BRANCHES ? { truncated: true } : {}),
    ...(defaultBranch ? { defaultBranch } : {}),
  };
}

/** Whether text could name a branch here, before git is asked about it. */
export function branchText(name: unknown): string {
  if (typeof name !== 'string' || !name.trim()) throw new Error('Which branch?');
  if (name.startsWith('-') || name.length > 250 || /[\s\0~^:?*[\\]|\.\.|@\{/.test(name)) throw new Error(`"${name.slice(0, 100)}" is not a branch name`);
  return name;
}

/** The commit a branch here ("main") or on a remote ("origin/main") points at. */
export async function branchTip(place: RepoPlace, name: unknown): Promise<string> {
  const text = branchText(name);
  for (const ref of [`refs/heads/${text}`, `refs/remotes/${text}`]) {
    const hash = await run(place.git, place.repo, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]).then(out => out.toString('utf8').trim(), () => '');
    if (hash) return hash;
  }
  throw new Error(`There is no branch called ${text} here (as of the last fetch).`);
}

/**
 * What `head` has that `base` does not, as a pull request shows it: the commits on it that base
 * lacks, and the files it changed since the two split, so what base gained since is not counted
 * as head's. With no history in common, the files are compared as they are on each.
 */
export async function compare(place: RepoPlace, baseName: unknown, headName: unknown): Promise<RepoAnswer> {
  const [baseTip, headTip] = await Promise.all([branchTip(place, baseName), branchTip(place, headName)]);
  const git = (args: string[], maxBytes?: number) => run(place.git, place.repo, args, { timeoutMs: 60_000, ...(maxBytes ? { maxBytes } : {}) });
  const mergeBase = await git(['merge-base', baseTip, headTip]).then(out => out.toString('utf8').trim() || undefined, e => {
    if ((e as GitError).code === 1) return undefined; // nothing in common
    throw e;
  });
  const from = mergeBase ?? baseTip;
  const log = (range: string) => git(['log', `--format=${COMMIT_FORMAT}`, '-n', String(MAX_COMPARE_COMMITS), range, '--']).then(out => parseCommits(out.toString('utf8')));
  const changed = (how: string) => git([...DIFF, how, '-z', '-M', from, headTip, '--'], 64 * 1024 * 1024);
  const [counts, commits, behindCommits, names, lines] = await Promise.all([
    // "<on base only>\t<on head only>"
    git(['rev-list', '--left-right', '--count', `${baseTip}...${headTip}`, '--']),
    log(`${baseTip}..${headTip}`),
    log(`${headTip}..${baseTip}`),
    changed('--name-status'),
    changed('--numstat'),
  ]).catch(e => {
    if ((e as GitError).code === TOO_MUCH) throw new Error('These branches differ in too many files to list here.');
    throw e;
  });
  const [behind, ahead] = counts.toString('utf8').trim().split(/\s+/).map(n => Number(n) || 0);
  const numbers = parseNumstat(lines.toString('utf8'));
  const files: RepoCompareFile[] = parseNameStatus(names.toString('utf8')).map(change => ({ ...change, ...numbers.get(change.path) }));
  return {
    compare: {
      base: baseName as string, head: headName as string, baseTip, headTip, ...(mergeBase ? { mergeBase } : {}),
      ahead: ahead ?? 0, behind: behind ?? 0, commits, behindCommits,
      files: files.slice(0, MAX_CHANGES), ...(files.length > MAX_CHANGES ? { truncated: true } : {}),
    },
  };
}
