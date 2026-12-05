// The Repos view's pure parts: the repositories by company as the owner has them now, filtered and
// sorted; finding a file by name (Ctrl+P); which two branches to compare; what Fetch, Pull and
// Push say; and paths in a repository.
import type { RepoBranch, RepoCopy, RepoGroup, RepoInfo } from '../../../src/shared/protocol/index.ts';

export type RepoSort = 'name' | 'changes' | 'recent';
export type RepoGroupBy = 'company' | 'device' | 'repo';

export interface Filing {
  companies: { id: string; name: string; repos: string[] }[];
  projects: { id: string; companyId: string; name: string; repos: string[]; description?: string }[];
}

export interface CompanyRepos {
  id?: string;
  name: string;
  repos: RepoGroup[];
}

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });

/**
 * The repositories by company as the owner has them now (the devices' list can be older than a
 * repository filed since). Ones in no company come last, as "Other".
 */
export function companiesNow(groups: readonly RepoGroup[], filing: Filing): CompanyRepos[] {
  const byKey = new Map(groups.map(g => [g.key, g]));
  const filed = new Set(filing.companies.flatMap(c => c.repos));
  const other = [...byKey.values()].filter(g => !filed.has(g.key));
  return [
    ...filing.companies.map(c => ({ id: c.id, name: c.name, repos: c.repos.flatMap(key => byKey.get(key) ?? []) })),
    ...(other.length ? [{ name: 'Other', repos: other }] : []),
  ];
}

/** Each repository once, with the companies it is in (it can be in two). */
export function eachRepo(companies: readonly CompanyRepos[]): { company: { id?: string; name: string }; group: RepoGroup }[] {
  const seen = new Map<string, { company: { id?: string; name: string }; group: RepoGroup }>();
  for (const company of companies) {
    for (const group of company.repos) {
      const known = seen.get(group.key);
      if (known) known.company = { ...known.company, name: `${known.company.name}, ${company.name}` };
      else seen.set(group.key, { company: { id: company.id, name: company.name }, group });
    }
  }
  return [...seen.values()];
}

const committedAt = (copy: RepoInfo) => Date.parse(copy.lastCommit?.at ?? '') || 0;

/** How far up a copy goes in the order chosen: uncommitted and unpushed work, or its latest commit. */
export function copyWeight(copy: RepoInfo, sort: RepoSort): number {
  return sort === 'changes' ? copy.changed + (copy.ahead ?? 0) / 1000 : sort === 'recent' ? committedAt(copy) : 0;
}

/** A repository counts for all the work in its copies, and is as recent as its newest one. */
export function groupWeight(copies: readonly RepoInfo[], sort: RepoSort): number {
  return sort === 'recent' ? Math.max(0, ...copies.map(c => copyWeight(c, sort))) : copies.reduce((n, c) => n + copyWeight(c, sort), 0);
}

/** Repositories, each with the copies of it shown, in the order chosen; and the copies of each. */
export function sortGroups<T extends { group: RepoGroup; copies: RepoCopy[] }>(groups: T[], sort: RepoSort, deviceName: (id: string) => string): T[] {
  for (const g of groups) g.copies.sort((a, b) => copyWeight(b, sort) - copyWeight(a, sort) || byName(deviceName(a.deviceId), deviceName(b.deviceId)));
  return groups.sort((a, b) => groupWeight(b.copies, sort) - groupWeight(a.copies, sort) || byName(a.group.name, b.group.name));
}

/** Whether a copy is shown for what is typed in the filter (every word somewhere), and only with work if asked. */
export function copyMatches(words: readonly string[], onlyWork: boolean, text: string, copy: RepoInfo): boolean {
  if (onlyWork && !(copy.changed > 0 || (copy.ahead ?? 0) > 0)) return false;
  const lower = text.toLowerCase();
  return words.every(w => lower.includes(w));
}

/** The words typed in a filter, lower case. */
export const filterWords = (text: string): string[] => text.toLowerCase().split(/\s+/).filter(Boolean);

// ---- Go to file ---------------------------------------------------------------------------------

/**
 * How well a path matches what was typed, as in VS Code: the letters typed are in the path in that
 * order; better in the file's own name, side by side, at the start of words, and in a shorter path.
 * Undefined when they are not all there. `at`: where each letter matched.
 */
export function fuzzy(query: string, path: string): { score: number; at: number[] } | undefined {
  if (!query) return { score: 0, at: [] };
  const lower = path.toLowerCase();
  const base = path.lastIndexOf('/') + 1;
  const wordStart = (p: number) => p === 0 || p === base || /[/._\-\s]/.test(path[p - 1]!) || (/[a-z0-9]/.test(path[p - 1]!) && /[A-Z]/.test(path[p]!));
  let best: { score: number; at: number[] } | undefined;
  for (let start = lower.indexOf(query[0]!), tries = 0; start >= 0 && tries < 12; start = lower.indexOf(query[0]!, start + 1), tries++) {
    const at = [start];
    for (let k = 1, from = start + 1; k < query.length; k++) {
      const p = lower.indexOf(query[k]!, from);
      if (p < 0) return best;
      at.push(p);
      from = p + 1;
    }
    let score = 0;
    at.forEach((p, k) => { score += 1 + (k && at[k - 1] === p - 1 ? 6 : 0) + (wordStart(p) ? 8 : 0) + (p >= base ? 3 : 0); });
    if (at[0]! >= base) score += 10;
    if (lower.startsWith(query, base)) score += 15;
    score -= (at[at.length - 1]! - at[0]!) * 0.05 + path.length * 0.02;
    if (!best || score > best.score) best = { score, at };
  }
  return best;
}

/** The best matches for what was typed, best first. */
export function findFiles(query: string, paths: readonly string[], max = 50): { path: string; at: number[] }[] {
  const q = query.toLowerCase().replace(/\s+/g, '');
  return paths.flatMap(path => { const found = fuzzy(q, path); return found ? [{ path, ...found }] : []; })
    .sort((a, b) => b.score - a.score || a.path.length - b.path.length).slice(0, max).map(({ path, at }) => ({ path, at }));
}

// ---- Comparing branches -------------------------------------------------------------------------

export interface BranchPair { base: string; head: string }
export interface BranchList { branches: RepoBranch[]; defaultBranch?: string }

/** "main...feature" as a pair; branch names hold no "..". */
export function pairOf(text: string | null | undefined): BranchPair | null {
  const at = typeof text === 'string' ? text.indexOf('...') : -1;
  return text && at > 0 && text.length > at + 3 ? { base: text.slice(0, at), head: text.slice(at + 3) } : null;
}

/** Every branch that can be compared: those here, the remote's they follow, and the remote's others. */
export function compareChoices(list: BranchList): string[] {
  const names = list.branches.filter(b => !b.remote).map(b => b.name);
  for (const b of list.branches) if (b.upstream && !names.includes(b.upstream)) names.push(b.upstream);
  for (const b of list.branches) if (b.remote && !names.includes(b.name)) names.push(b.name);
  return names;
}

/** The main branch: the one the remote's HEAD names, or one called main or master. */
export function mainOf(list: BranchList): string | undefined {
  const names = compareChoices(list);
  return [list.defaultBranch, 'main', 'master', 'origin/main', 'origin/master'].find((n): n is string => !!n && names.includes(n));
}

/** Which two to compare for a branch; null when there is nothing to compare it with. */
export function pairFor(list: BranchList, branch: RepoBranch): BranchPair | null {
  const current = list.branches.find(b => b.current);
  const main = mainOf(list);
  const pair = branch.current ? { base: main && main !== branch.name ? main : branch.upstream, head: branch.name }
    : current && branch.name === main ? { base: branch.name, head: current.name }
      : { base: current?.name ?? main, head: branch.name };
  return pair.base && pair.head && pair.base !== pair.head ? { base: pair.base, head: pair.head } : null;
}

/** What to compare when nothing was chosen: the branch checked out against the main one, or the newest other branch against main. */
export function guessPair(list: BranchList): BranchPair {
  const current = list.branches.find(b => b.current);
  const main = mainOf(list);
  const other = list.branches.find(b => !b.current && !b.remote && b.name !== main) ?? list.branches.find(b => !b.current && b.name !== main);
  const names = compareChoices(list);
  if (current && main && current.name === main && other) return { base: main, head: other.name };
  return (current && pairFor(list, current)) ?? (other && pairFor(list, other)) ?? { base: names[1] ?? names[0] ?? '', head: names[0] ?? '' };
}

// ---- Fetch, pull and push -----------------------------------------------------------------------

export interface SyncButton { label: string; disabled: boolean; title: string }

/** What the three buttons say and whether they can be pressed, for a copy as it is now. */
export function syncButtons(info: RepoInfo | undefined, can: boolean, busy: 'fetch' | 'pull' | 'push' | null): Record<'fetch' | 'pull' | 'push', SyncButton> {
  const remote = !!(info?.remote || info?.upstream);
  // Following a branch the remote does not have (yet, or any more): the push makes it.
  const unpublished = remote && !!info?.branch && (!info.upstream || info.ahead === undefined);
  const onRemote = !!info?.upstream && info.ahead !== undefined;
  return {
    fetch: { label: busy === 'fetch' ? 'Fetching…' : 'Fetch', disabled: !can || !remote, title: 'Ask the remote what is new, without changing anything here' },
    pull: {
      label: busy === 'pull' ? 'Pulling…' : info?.behind ? `Pull ↓${info.behind}` : 'Pull',
      disabled: !can || !onRemote,
      title: !onRemote ? 'This branch is not on the remote, so there is nothing to pull'
        : `Bring the commits on ${info!.upstream} here. Only when that needs no merge: if both sides have new commits, ask a session.`,
    },
    push: {
      label: busy === 'push' ? 'Pushing…' : unpublished ? 'Publish branch' : info?.ahead ? `Push ↑${info.ahead}` : 'Push',
      disabled: !can || !remote || !info?.branch || (!unpublished && !info.ahead),
      title: !info?.branch ? 'No branch is checked out here'
        : unpublished ? `Put ${info.branch} on the remote, and follow it from then on`
          : info.ahead ? `Send the ${plural(info.ahead, 'commit')} made here to ${info.upstream}${info.behind ? '. The remote has new commits too, so pull first' : ''}`
            : `${info.upstream} has every commit here already`,
    },
  };
}

/** What is said under a repository's name about its branch. */
export function whereText(info: RepoInfo | undefined): string[] {
  if (!info) return [];
  if (info.error) return [info.error];
  return [
    info.branch ? `on ${info.branch}` : 'no branch checked out',
    info.ahead ? `${plural(info.ahead, 'commit')} not pushed` : '',
    info.behind ? `${info.behind} behind ${info.upstream}` : '',
    !info.remote ? 'not pushed anywhere (no remote)' : info.branch && !info.upstream && info.lastCommit ? 'this branch is not on the remote' : '',
  ].filter(Boolean);
}

// ---- Paths --------------------------------------------------------------------------------------

/** The folder a path in a repository is in ('' at the top). */
export const parentOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** What was typed as a path in the repository: forward slashes, none at the ends or doubled. */
export const cleanPath = (text: string): string => text.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\/|\/$/g, '');

/** Where a file of a repository is on its device, written the device's way. */
export function fullPath(repo: string, path: string, windows: boolean): string {
  const base = repo.replace(/[\\/]+$/, '');
  if (!path) return base;
  return windows ? `${base}\\${path.replace(/\//g, '\\')}` : `${base}/${path}`;
}

/** The folders a file is in, from the top: "a/b/c.ts" → ["a", "a/b"]. */
export function foldersOf(path: string): string[] {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

export const sizeText = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

/** The Repos view's address for a copy and what is looked at in it; empty values are left out. */
export function repoAddress(copy: { deviceId: string; path: string } | null, more: Record<string, string | undefined> = {}): string {
  if (!copy) return '/repos';
  const params = new URLSearchParams({ device: copy.deviceId, repo: copy.path });
  for (const [k, v] of Object.entries(more)) if (v) params.set(k, v);
  return `/repos?${params}`;
}

/**
 * What is said of a repository whose own git config names programs git would run (filters, an ssh
 * command, hooks…): which settings, at most `max` of them by name.
 */
export function untrustedText(keys: readonly string[], max = 8): string {
  const named = keys.slice(0, max).join(', ') + (keys.length > max ? `, and ${keys.length - max} more` : '');
  return `Its own git config has settings that make git run programs${named ? ` (${named})` : ''}. Nothing is done in it from here, not even reading its status, until you trust it.`;
}

/** Whether a section beside the file shows: as sections, each that is open; as tabs, only the one chosen. */
export const sectionOpen = <S extends string>(layout: 'sections' | 'tabs', open: ReadonlySet<S>, tab: S, name: S): boolean =>
  (layout === 'tabs' ? name === tab : open.has(name));
