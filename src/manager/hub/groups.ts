// How the owner arranges the session list: groups of their own (from any devices, inside each
// other up to eight deep), sessions pinned at the top, and names of their own for sessions.
// Nothing here is said to the sessions.
import type { SessionGroup } from '../../shared/protocol/index.ts';
import type { HubContext } from './context.ts';
import { HubError, fields } from './errors.ts';
import type { Sessions } from './sessions.ts';
import { sessionName } from './sessions.ts';

const MAX_GROUP_DEPTH = 8;
const MAX_GROUP_NAME = 80;

export interface Place {
  pinned: boolean;
  groups: number[];
  name?: string;
}

export class Groups {
  private ctx: HubContext;
  private sessions: Sessions;

  constructor(ctx: HubContext, sessions: Sessions) {
    this.ctx = ctx;
    this.sessions = sessions;
    ctx.onDrop.push(() => ctx.changes.part('groups', 'pinned', 'origins'));
  }

  private get store() {
    return this.ctx.store.sessions;
  }

  private changed(): void {
    this.ctx.changes.part('groups', 'pinned');
  }

  private name(name: unknown): string {
    if (typeof name !== 'string' || !name.trim()) throw new HubError('Give the group a name');
    if (name.trim().length > MAX_GROUP_NAME) throw new HubError(`The name is longer than ${MAX_GROUP_NAME} characters`);
    return name.trim();
  }

  group(id: unknown): SessionGroup {
    const group = this.store.groups().find(g => g.id === Number(id));
    if (!group) throw new HubError('Unknown group', 404);
    return group;
  }

  /** The group another goes inside (undefined: the top); never inside itself or its own, never too deep. */
  private parent(parentId: unknown, moving?: number): number | undefined {
    if (parentId === undefined || parentId === null) return undefined;
    const groups = this.store.groups();
    const byId = new Map(groups.map(g => [g.id, g]));
    const parent = byId.get(Number(parentId));
    if (!parent) throw new HubError('Unknown group', 404);
    let depth = 0;
    for (let g: SessionGroup | undefined = parent; g && depth <= groups.length; g = g.parentId === undefined ? undefined : byId.get(g.parentId)) {
      if (g.id === moving) throw new HubError(g === parent ? 'A group cannot go inside itself' : 'A group cannot go inside a group that is in it');
      depth++;
    }
    const height = (id: number): number => 1 + Math.max(0, ...groups.filter(g => g.parentId === id).map(g => height(g.id)));
    if (depth + (moving === undefined ? 1 : height(moving)) > MAX_GROUP_DEPTH) throw new HubError(`Groups go at most ${MAX_GROUP_DEPTH} deep`);
    return parent.id;
  }

  add(body: unknown): SessionGroup {
    const f = fields(body);
    if (f.sessionIds !== undefined && !Array.isArray(f.sessionIds)) throw new HubError('sessionIds must be a list');
    const ids = ((f.sessionIds ?? []) as unknown[]).map(id => this.ctx.session(String(id)).id);
    const id = this.store.addGroup(this.name(f.name), [...new Set(ids)], this.parent(f.parentId));
    this.changed();
    return this.group(id);
  }

  update(groupId: unknown, body: unknown): SessionGroup {
    const { id } = this.group(groupId);
    const f = fields(body);
    if (f.name === undefined && f.parentId === undefined) throw new HubError('Give the group a name');
    const name = f.name === undefined ? undefined : this.name(f.name);
    const parent = f.parentId === undefined ? undefined : { id: this.parent(f.parentId, id) };
    if (name !== undefined) this.store.renameGroup(id, name);
    if (parent) this.store.moveGroup(id, parent.id);
    this.changed();
    return this.group(id);
  }

  delete(groupId: unknown): void {
    this.store.deleteGroup(this.group(groupId).id);
    this.changed();
  }

  /** `{ pinned?, groups?, name? }`: pins it or not, puts it in exactly these groups, names it ('' or null: its title again). */
  place(sessionId: string, body: unknown): Place {
    this.ctx.session(sessionId);
    const f = fields(body);
    if (f.pinned !== undefined && typeof f.pinned !== 'boolean') throw new HubError('pinned is true or false');
    if (f.groups !== undefined && !Array.isArray(f.groups)) throw new HubError('groups must be a list of group ids');
    const ids = Array.isArray(f.groups) ? f.groups.map(g => this.group(g).id) : undefined;
    const named = f.name === undefined ? undefined : sessionName(f.name) ?? '';
    if (f.pinned !== undefined) this.store.setPinned(sessionId, f.pinned as boolean);
    if (ids) this.store.setGroupsOf(sessionId, [...new Set(ids)]);
    if (named !== undefined) {
      this.sessions.nameSession(sessionId, named || undefined);
      this.ctx.refresh(sessionId);
    }
    this.changed();
    return this.of(sessionId);
  }

  of(sessionId: string): Place {
    const name = this.ctx.names.get(sessionId);
    return {
      pinned: this.store.pinned().includes(sessionId),
      groups: this.store.groups().filter(g => g.sessionIds.includes(sessionId)).map(g => g.id),
      ...(name ? { name } : {}),
    };
  }

  /** The session that carries on another's work (moved or taken over) takes its place in the list, its pin and name. */
  takePlace(place: Place, from: string, to: string): void {
    if (place.name && !this.ctx.names.has(to)) {
      this.sessions.nameSession(to, place.name);
      this.ctx.refresh(to);
    }
    const origins = this.store.origins();
    const origin = origins.get(from);
    if (origin && !origins.has(to) && origin.from !== to) {
      this.store.setOrigin(to, origin.from, origin.how);
      this.ctx.changes.part('origins');
    }
    if (place.groups.length) this.store.setGroupsOf(to, [...new Set([...this.of(to).groups, ...place.groups])]);
    if (place.pinned) {
      this.store.setPinned(to, true);
      this.store.setPinned(from, false);
    }
    this.changed();
  }
}
