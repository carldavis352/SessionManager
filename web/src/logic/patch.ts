// The state a page holds, kept up to date from the manager's messages: the whole of it once, then
// what changed (patches). Pure, so the tests can check it; the page decides what to redraw from
// what each patch says changed.
import type { DashboardMessage, DashboardState, SessionInfo } from '../../../src/shared/protocol/index.ts';

export type Patch = Extract<DashboardMessage, { type: 'patch' }>;

export interface Changed {
  /** Sessions that changed or are new. */
  sessions: Set<string>;
  /** Sessions gone. */
  removed: Set<string>;
  /** Other parts of the state set or unset. */
  parts: Set<string>;
  /** The whole state was replaced: everything may have changed. */
  all: boolean;
}

export const emptyState = (): DashboardState => ({
  devices: [], tailnet: [], sessions: [], queued: [], assistant: { available: false }, models: {},
});

/** Applies a patch to a state (which is not changed) and says what it changed. */
export function applyPatch(state: DashboardState, patch: Patch): { state: DashboardState; changed: Changed } {
  const changedById = new Map(patch.sessions.map(s => [s.id, s]));
  const gone = new Set(patch.removed);
  const sessions: SessionInfo[] = [];
  const known = new Set<string>();
  for (const s of state.sessions) {
    if (gone.has(s.id)) continue;
    sessions.push(changedById.get(s.id) ?? s);
    known.add(s.id);
  }
  for (const s of patch.sessions) if (!known.has(s.id) && !gone.has(s.id)) { sessions.push(s); known.add(s.id); }
  const next = { ...state, ...patch.set, sessions } as DashboardState & Record<string, unknown>;
  for (const key of patch.unset) {
    if (key !== 'sessions') delete next[key];
  }
  return {
    state: next,
    changed: {
      sessions: new Set(patch.sessions.map(s => s.id).filter(id => !gone.has(id))),
      removed: gone,
      parts: new Set([...Object.keys(patch.set), ...patch.unset]),
      all: false,
    },
  };
}

/** What a whole new state changed: everything. */
export const allChanged = (state: DashboardState): Changed => ({
  sessions: new Set(state.sessions.map(s => s.id)), removed: new Set(), parts: new Set(Object.keys(state)), all: true,
});
