// The session list as data: which sections it has (Needs you, Pinned, the owner's groups, each
// device, or all in one Recent list, or what a search found) and the sessions in each, in order.
// Pure, so the page can work it out on every change cheaply and then touch only the rows that
// differ; and so the tests can check it.
import type { DeviceView, SessionGroup, SessionInfo } from '../../../src/shared/protocol/index.ts';
import type { SortBy } from './sessions.ts';
import { byRecent, countText, isStopped, plural, sessionOrder } from './sessions.ts';
import { idsFound, nameFound } from './search.ts';

export type ListBy = 'devices' | 'groups' | 'recent';

export interface ListOptions {
  listBy: ListBy;
  sortBy: SortBy;
  hideStopped: boolean;
  search: string;
  /** The session open, which stays listed even when stopped and hidden. */
  open: string | null;
  /** Folded sections, by key. */
  folded: ReadonlySet<string>;
  /** Whether each session waits for the owner (statusOf … 'asking'). */
  asking: (s: SessionInfo) => boolean;
}

export interface Row {
  key: string;
  session: SessionInfo;
  /** Its device is named on the row (where the section is not that device). */
  named: boolean;
}

export interface Section {
  key: string;
  kind: 'asking' | 'pinned' | 'recent' | 'found' | 'group' | 'device' | 'heading';
  title: string;
  sub: string;
  rows: Row[];
  /** What is said where it has no rows. */
  empty?: string;
  folded: boolean;
  /** Groups inside a group, listed before its sessions. */
  inner?: Section[];
  device?: DeviceView;
  group?: SessionGroup;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/** The groups inside `parentId` (null: at the top), by name. A group whose parent is gone is at the top. */
export function groupsIn(groups: readonly SessionGroup[], parentId: number | null): SessionGroup[] {
  const ids = new Set(groups.map(g => g.id));
  return groups.filter(g => (g.parentId !== undefined && ids.has(g.parentId) ? g.parentId : null) === parentId).sort(byName);
}

/** Every group under `parentId` in the order listed, each with its depth (0 at the top). */
export function groupTree(groups: readonly SessionGroup[], parentId: number | null = null, depth = 0): { group: SessionGroup; depth: number }[] {
  if (depth > 20) return [];
  return groupsIn(groups, parentId).flatMap(group => [{ group, depth }, ...groupTree(groups, group.id, depth + 1)]);
}

export function listSessions(sessions: readonly SessionInfo[], devices: readonly DeviceView[], groups: readonly SessionGroup[],
  pinnedIds: readonly string[], o: ListOptions): Section[] {
  const deviceName = (s: SessionInfo) => devices.find(d => d.id === s.deviceId)?.name ?? 'unknown device';
  const row = (prefix: string, s: SessionInfo, named: boolean): Row => ({ key: `${prefix}/${s.id}`, session: s, named });
  const fold = (key: string) => o.folded.has(key);

  if (o.search) {
    const found = sessions.filter(s => idsFound(s, o.search).length > 0 || nameFound(s, o.search)).sort(sessionOrder(o.sortBy));
    return [{ key: 'found', kind: 'found', title: 'Found', sub: countText(found.length), rows: found.map(s => row('found', s, true)), folded: false,
      empty: `No session has “${o.search}” in its ID, name or folder.` }];
  }

  const listed = new Map(sessions.filter(s => !o.hideStopped || !isStopped(s) || s.id === o.open).map(s => [s.id, s]));
  const above = new Set<string>();
  const out: Section[] = [];

  const asking = [...listed.values()].filter(o.asking).sort(byRecent);
  if (asking.length) {
    out.push({ key: 'asking', kind: 'asking', title: 'Needs you', sub: `${countText(asking.length)} waiting for an answer`,
      rows: asking.map(s => row('asking', s, true)), folded: fold('asking') });
  }

  const pinned = pinnedIds.filter(id => listed.has(id));
  for (const id of pinned) above.add(id);
  out.push({ key: 'pinned', kind: 'pinned', title: 'Pinned', sub: countText(pinned.length),
    rows: pinned.map(id => row('pinned', listed.get(id)!, true)), folded: fold('pinned') });

  if (o.listBy === 'recent') {
    const recent = [...listed.values()].filter(s => !above.has(s.id)).sort(byRecent);
    const hidden = sessions.length - listed.size;
    out.push({ key: 'recent', kind: 'recent', title: '', sub: '', rows: recent.map(s => row('recent', s, true)), folded: false,
      empty: !sessions.length ? 'No sessions yet. New session starts one.' : hidden && !pinned.length ? `${countText(hidden)} stopped, hidden.` : 'They are all pinned above.' });
    return out;
  }

  if (o.listBy === 'groups') {
    const section = (g: SessionGroup, depth: number): Section => {
      const inner = depth < 20 ? groupsIn(groups, g.id).map(x => section(x, depth + 1)) : [];
      const members = g.sessionIds.filter(id => listed.has(id));
      for (const id of members) above.add(id);
      const rows = members.filter(id => !pinned.includes(id)).map(id => listed.get(id)!).sort(sessionOrder(o.sortBy)).map(s => row(`group:${g.id}`, s, true));
      const all = new Set([g, ...groupTree(groups, g.id).map(x => x.group)].flatMap(x => x.sessionIds.filter(id => listed.has(id))));
      return {
        key: `group:${g.id}`, kind: 'group', title: g.name, group: g,
        sub: [inner.length ? plural(inner.length, 'group') : '', countText(all.size)].filter(Boolean).join(' · '),
        rows, inner, folded: fold(`group:${g.id}`),
        empty: inner.length ? undefined : members.length ? 'Its sessions are pinned above.' : 'Nothing in it yet. Use Groups on a session to put it here.',
      };
    };
    for (const g of groupsIn(groups, null)) out.push(section(g, 0));
    out.push({ key: 'heading:ungrouped', kind: 'heading', title: groups.length ? 'Not in a group' : '', sub: '', rows: [], folded: false,
      empty: groups.length ? undefined : 'No groups yet. New group makes one.' });
  }

  const ordered = [...devices].sort((a, b) => Number(b.connected) - Number(a.connected) || byName(a, b));
  for (const d of ordered) {
    const all = sessions.filter(s => s.deviceId === d.id);
    const mine = all.filter(s => !above.has(s.id) && listed.has(s.id)).sort(sessionOrder(o.sortBy));
    const hidden = all.filter(s => !above.has(s.id) && !listed.has(s.id)).length;
    out.push({
      key: `device:${d.id}`, kind: 'device', title: d.name, device: d,
      sub: d.connected ? `${d.platform} · online` : 'offline',
      rows: mine.map(s => row(`device:${d.id}`, s, false)), folded: fold(`device:${d.id}`),
      empty: !all.length ? 'No sessions' : hidden ? `${countText(hidden)} stopped, hidden.${hidden < all.length ? ' The others are above.' : ''}`
        : o.listBy === 'groups' ? 'Its sessions are pinned or in groups above.' : 'Its sessions are pinned above.',
    });
  }
  return out;
}

/** The first session a list shows (Enter in the search opens it). */
export function firstListed(sections: readonly Section[]): SessionInfo | undefined {
  for (const s of sections) {
    const first = s.rows[0]?.session ?? (s.inner ? firstListed(s.inner) : undefined);
    if (first) return first;
  }
  return undefined;
}
