// Arranging the session list by hand: what a session or group dragged onto a place in the list
// does there, and which sessions a tick in a section's head ticks while selecting. Pure.
import type { SessionGroup } from '../../../src/shared/protocol/index.ts';
import type { Section } from './listing.ts';

/** What is dragged: a session, from the section it is listed in (its key), or a group, from the one it is inside (null: the top). */
export type Dragged =
  | { kind: 'session'; id: string; deviceId: string; from: string }
  | { kind: 'group'; id: number; parentId: number | null };

/** Where it can be dropped: Pinned, a group, a device, or (for a group) the top. */
export type DropPlace =
  | { kind: 'pinned' }
  | { kind: 'group'; id: number }
  | { kind: 'device'; id: string }
  | { kind: 'top' };

/** What a drop asks of the manager: a session's pin and groups, or a group's place. */
export type DropChange =
  | { session: string; pinned?: boolean; groups?: number[] }
  | { group: number; parentId: number | null };

/** The group with this id and every group it is inside, innermost first. */
export function groupAncestry(groups: readonly SessionGroup[], id: number): number[] {
  const byId = new Map(groups.map(g => [g.id, g]));
  const out: number[] = [];
  for (let g = byId.get(id); g && out.length < 21; g = g.parentId === undefined ? undefined : byId.get(g.parentId)) out.push(g.id);
  return out;
}

/**
 * What dropping `d` on `place` does, or null where it cannot go: a session onto Pinned is pinned;
 * onto a group it joins it (from another group it moves, unless `copy`, Ctrl or Alt held; from
 * Pinned it is unpinned into it); back onto its own device it is unpinned, and (listed by groups)
 * out of its groups. A group goes inside another, never into itself or one inside it, or to the top.
 */
export function dropChange(d: Dragged, place: DropPlace, o: { groups: readonly SessionGroup[]; listBy: string; copy: boolean }): DropChange | null {
  if (d.kind === 'group') {
    if (place.kind === 'top') return d.parentId === null ? null : { group: d.id, parentId: null };
    if (place.kind !== 'group' || place.id === d.parentId || groupAncestry(o.groups, place.id).includes(d.id)) return null;
    return { group: d.id, parentId: place.id };
  }
  const inGroups = o.groups.filter(g => g.sessionIds.includes(d.id)).map(g => g.id);
  switch (place.kind) {
    case 'pinned': return d.from === 'pinned' ? null : { session: d.id, pinned: true };
    case 'group': {
      if (d.from === `group:${place.id}`) return null;
      const from = d.from.startsWith('group:') ? Number(d.from.slice(6)) : undefined;
      const next = o.copy || from === undefined ? [...inGroups, place.id] : [...inGroups.filter(id => id !== from), place.id];
      return { session: d.id, groups: [...new Set(next)], ...(d.from === 'pinned' ? { pinned: false } : {}) };
    }
    case 'device':
      if (place.id !== d.deviceId || d.from.startsWith('device:')) return null;
      return { session: d.id, pinned: false, ...(o.listBy === 'groups' ? { groups: [] } : {}) };
    default: return null;
  }
}

/** The sessions a tick in a section's head ticks: those listed in it, and in the groups inside it, each once. */
export function sectionIds(section: Section): string[] {
  return [...new Set([...section.rows.map(r => r.session.id), ...(section.inner ?? []).flatMap(sectionIds)])];
}

/** How a head's tick stands for what is ticked. */
export function tickState(ids: readonly string[], picked: ReadonlySet<string>): 'all' | 'some' | 'none' {
  const n = ids.filter(id => picked.has(id)).length;
  return ids.length && n === ids.length ? 'all' : n ? 'some' : 'none';
}
