// The git repositories in this device's approved folders, each with its branch and how much is
// uncommitted. Found by walking the approved folders a few levels deep (asynchronously, with a time
// limit), then a few repositories asked about at a time. The walk is kept a while and the whole list
// a few seconds, so pages and the manager asking again and again cost nothing; `fresh` looks again.
import { opendir } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import type { RepoChange, RepoInfo } from '../../shared/protocol/index.ts';
import { realRoots } from '../files/roots.ts';
import { COMMIT_FORMAT, parseCommits, parseConfig, parseStatus } from './parse.ts';
import { ownTop } from './paths.ts';
import { cleanRemote, inTurn, run } from './run.ts';
import { RepoTrust, untrusted } from './trust.ts';

export interface RepoLimits {
  /** Levels below an approved folder a repository may be. */
  depth?: number;
  /** Looking for repositories stops after this long and returns what it has. */
  searchMs?: number;
  /** The most repositories listed. */
  found?: number;
  /** How long the folders found are kept before the approved folders are walked again. */
  walkMs?: number;
  /** How long the whole list (with each one's status) is kept. */
  listMs?: number;
}

const skipped = (name: string) => name.startsWith('.') || name === 'node_modules';
export const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base' });
/** Repositories asked about at once: each is three git commands. */
const AT_ONCE = 6;

/** A folder holding .git is a repository; what is inside one is not searched further. */
export async function findRepos(roots: string[], limits: RepoLimits = {}): Promise<{ root: string; path: string }[]> {
  const found = new Map<string, { root: string; path: string }>();
  const deadline = Date.now() + (limits.searchMs ?? 4_000);
  let level = roots.map(root => ({ root, dir: root }));
  for (let depth = 0; depth <= (limits.depth ?? 3) && level.length; depth++) {
    const next: typeof level = [];
    for (const { root, dir } of level) {
      if (Date.now() > deadline || found.size >= (limits.found ?? 300)) return [...found.values()];
      const folders: string[] = [];
      let isRepo = false;
      try {
        for await (const entry of await opendir(dir)) {
          if (entry.name === '.git') { isRepo = true; break; }
          if (entry.isDirectory() && !skipped(entry.name)) folders.push(entry.name);
        }
      } catch {
        continue; // unreadable: nothing to show
      }
      if (isRepo) { if (!found.has(dir)) found.set(dir, { root, path: dir }); }
      else for (const name of folders.sort(byName)) next.push({ root, dir: join(dir, name) });
    }
    level = next;
  }
  return [...found.values()];
}

/** A repository's name, and the folders between its approved folder and it. */
function baseInfo(root: string, path: string): RepoInfo {
  const info: RepoInfo = { path, name: basename(path), changed: 0 };
  const group = path === root ? '' : relative(root, dirname(path)).replaceAll('\\', '/');
  if (group) info.group = group;
  return info;
}

/** One repository's branch, counts, last commit, origin and commit email; its changes too. */
export async function repoInfo(git: string, root: string, path: string): Promise<RepoInfo & { changes?: RepoChange[] }> {
  const info = baseInfo(root, path);
  try {
    const [status, last, config] = await Promise.all([
      // Every new file by itself, not just the folder it is in.
      run(git, path, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']),
      run(git, path, ['log', '-1', `--format=${COMMIT_FORMAT}`]).catch(() => undefined), // no commits yet
      // Its origin and the email commits are made with, in one go (neither may be set).
      run(git, path, ['config', '--get-regexp', '^(remote\\.origin\\.url|user\\.email)$']).catch(() => undefined),
    ]);
    const { changes, ...branch } = parseStatus(status.toString('utf8'));
    Object.assign(info, branch, { changed: changes.length });
    const lastCommit = last && parseCommits(last.toString('utf8'))[0];
    if (lastCommit) info.lastCommit = lastCommit;
    const { remote, email } = parseConfig(config?.toString('utf8') ?? '');
    const origin = remote && cleanRemote(remote);
    if (origin) info.remote = origin;
    if (email) info.email = email;
    return { ...info, changes };
  } catch (e) {
    return { ...info, error: (e as Error).message };
  }
}

/** The repositories in the approved folders, kept as described above. */
export class RepoList {
  private approved: string[];
  private git: () => string | undefined;
  private limits: RepoLimits;
  private trust: RepoTrust;
  private walked?: { at: number; found: Promise<{ root: string; path: string }[]> };
  private listed?: { at: number; list: Promise<RepoInfo[]> };

  constructor(approved: string[], git: () => string | undefined, limits: RepoLimits = {}, trust = new RepoTrust()) {
    this.approved = approved;
    this.git = git;
    this.limits = limits;
    this.trust = trust;
  }

  /** Every repository, by path. Several asking at once share one look. */
  list(fresh = false): Promise<RepoInfo[]> {
    const now = Date.now();
    if (!fresh && this.listed && now - this.listed.at < (this.limits.listMs ?? 3_000)) return this.listed.list;
    const list = this.look(fresh);
    this.listed = { at: now, list };
    list.catch(() => { if (this.listed?.list === list) this.listed = undefined; });
    return list;
  }

  /** Something changed in a repository (a commit, a switch, a trust): the next list looks again. */
  changed(): void {
    this.listed = undefined;
  }

  private async look(fresh: boolean): Promise<RepoInfo[]> {
    const git = this.git();
    if (!git) throw new Error('git is not installed on this device');
    const now = Date.now();
    if (fresh || !this.walked || now - this.walked.at > (this.limits.walkMs ?? 30_000)) {
      const found = realRoots(this.approved).then(roots => findRepos(roots, this.limits));
      this.walked = { at: now, found };
      found.catch(() => { if (this.walked?.found === found) this.walked = undefined; });
    }
    const found = [...await this.walked.found].sort((a, b) => byName(a.path, b.path));
    const infos = await inTurn(found, AT_ONCE, async ({ root, path }): Promise<RepoInfo | undefined> => {
      // A folder git does not take as a repository of its own (its .git empty or broken) is not one.
      try { await ownTop(git, path); } catch { return undefined; }
      // One whose own config names programs for git to run: listed, and git asked nothing more.
      let doubt: RepoInfo['untrusted'];
      try { doubt = await untrusted(git, path, this.trust); } catch (e) { return { ...baseInfo(root, path), error: (e as Error).message }; }
      if (doubt) return { ...baseInfo(root, path), untrusted: doubt };
      const { changes: _changes, ...info } = await repoInfo(git, root, path);
      return info;
    });
    return infos.filter((i): i is RepoInfo => !!i);
  }
}
