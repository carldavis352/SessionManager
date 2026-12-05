// Sorts the repositories on every device by company, and lines up the copies
// of the same repository on different devices.
//
// Which repositories belong to a company is the owner's own list (kept in the
// manager's database): nothing is worked out from the folders they are kept in
// or from who owns them on GitHub. A repository in no company is under
// "Other"; one the owner put in two companies is listed under both.
import type { Company, RepoBoard, RepoCopy, RepoGroup, RepoInfo } from '../../shared/protocol/index.ts';

export const OTHER_COMPANY = 'Other';

/** The same for every copy of a repository, wherever it is cloned: the host and path of its origin. */
export function repoKey(repo: Pick<RepoInfo, 'remote' | 'path'>, deviceId: string): string {
  const m = repo.remote?.trim().match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+(?=\/))?[/:](.+?)(?:\.git)?\/?$/i);
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : `${deviceId}:${repo.path}`;
}

export interface DeviceRepos {
  deviceId: string;
  repos?: RepoInfo[];
  error?: string;
}

export function repoBoard(devices: DeviceRepos[], companies: Company[]): RepoBoard {
  const groups = new Map<string, RepoGroup>();
  for (const device of devices) {
    for (const repo of device.repos ?? []) {
      const key = repoKey(repo, device.deviceId);
      const copy: RepoCopy = { ...repo, deviceId: device.deviceId };
      const group = groups.get(key);
      if (group) group.copies.push(copy);
      // Named after its origin where it has one: a clone can be in a folder called anything.
      else groups.set(key, { key, name: repo.remote ? repo.remote.replace(/\.git\/?$/, '').split(/[/:]/).pop() || repo.name : repo.name, copies: [copy] });
    }
  }

  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  const sorted = (list: RepoGroup[]) => list.sort((a, b) => byName(a.name, b.name));
  const filed = new Set(companies.flatMap(c => c.repos));
  // A company lists the repositories added to it that a device reported; one that no device has
  // (offline, or gone) stays on its list and is back here when a device reports it again.
  const own = companies.map(c => ({ id: c.id, name: c.name, repos: sorted(c.repos.flatMap(key => groups.get(key) ?? [])) }));
  const other = sorted([...groups.values()].filter(g => !filed.has(g.key)));
  return {
    companies: [...own.sort((a, b) => byName(a.name, b.name)), ...(other.length ? [{ name: OTHER_COMPANY, repos: other }] : [])],
    devices: devices.map(d => ({ deviceId: d.deviceId, ...(d.error ? { error: d.error } : {}) })),
  };
}
