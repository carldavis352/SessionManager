// The owner's roles, asked of the manager when wanted and kept; asked again after each change made
// here (the manager does not push them).
import type { Role } from '../../../src/shared/protocol/index.ts';
import { api } from '../lib/api.ts';

let roles: Role[] = [];
let loaded = false;
let asking: Promise<Role[]> | null = null;

/** The roles as last asked for; `fresh` asks again. */
export function loadRoles(fresh = false): Promise<Role[]> {
  if (loaded && !fresh) return Promise.resolve(roles);
  asking ??= api<Role[]>('GET', '/api/roles').then(list => { roles = list; loaded = true; return list; }).finally(() => { asking = null; });
  return asking;
}

/** The roles known now (empty until first asked for). */
export const knownRoles = (): Role[] => roles;
export const roleName = (id: string): string => roles.find(r => r.id === id)?.name ?? (loaded ? 'a deleted role' : 'its role');
