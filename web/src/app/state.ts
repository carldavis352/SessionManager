// The page's state: what the manager says (devices, sessions, groups…), the session open and how
// it is shown, and who wants to hear of changes. Changes are told with what changed, so each part
// of the page redraws only what it shows of that, once a frame at most.
import type { DashboardState, DeviceView, SessionInfo } from '../../../src/shared/protocol/index.ts';
import type { Changed, Patch } from '../logic/patch.ts';
import { allChanged, applyPatch, emptyState } from '../logic/patch.ts';
import { statusOf } from '../logic/sessions.ts';

export type Tab = 'terminal' | 'chat' | 'summary' | 'docs';
export type View = 'sessions' | 'repos' | 'work' | 'artifacts' | 'explorer';

export const app = {
  state: emptyState(),
  /** The manager has sent the state at least once. */
  loaded: false,
  connected: false,
  /** The session open, if any. */
  selected: null as string | null,
  tab: 'terminal' as Tab,
  view: 'sessions' as View,
};

type Listener = (changed: Changed) => void;
const listeners: Listener[] = [];
let pending: Changed | undefined;
let frame = 0;

/** Called (once a frame at most) with what changed since the last call. */
export function onChange(listener: Listener): void {
  listeners.push(listener);
}

function merge(into: Changed, more: Changed): Changed {
  for (const id of more.sessions) into.sessions.add(id);
  for (const id of more.removed) { into.removed.add(id); into.sessions.delete(id); }
  for (const p of more.parts) into.parts.add(p);
  into.all ||= more.all;
  return into;
}

/** Tells the listeners, in the next frame, that this changed. */
export function changed(what: Partial<Changed>): void {
  const full: Changed = { sessions: what.sessions ?? new Set(), removed: what.removed ?? new Set(), parts: what.parts ?? new Set(), all: what.all ?? false };
  pending = pending ? merge(pending, full) : full;
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const now = pending!;
    pending = undefined;
    for (const listener of listeners) {
      try { listener(now); } catch (e) { console.error(e); }
    }
  });
}

/** Something about the page itself changed (the session open, the tab, how the list is shown). */
export const pageChanged = (...parts: string[]): void => changed({ parts: new Set(parts) });

export function setState(state: DashboardState): void {
  app.state = state;
  app.loaded = true;
  changed(allChanged(state));
}

export function patchState(patch: Patch): void {
  const { state, changed: what } = applyPatch(app.state, patch);
  app.state = state;
  changed(what);
}

/** A session the page learned of from an answer (started, moved, forked), before the manager's patch says so. */
export function adoptSession(session: SessionInfo): void {
  patchState({ type: 'patch', sessions: [session], removed: [], set: {}, unset: [] });
}

export const sessionById = (id: string | null | undefined): SessionInfo | undefined =>
  id ? app.state.sessions.find(s => s.id === id) : undefined;
export const current = (): SessionInfo | undefined => sessionById(app.selected);
export const deviceById = (id: string | undefined): DeviceView | undefined => app.state.devices.find(d => d.id === id);
export const deviceOf = (s: SessionInfo | undefined): DeviceView | undefined => (s ? deviceById(s.deviceId) : undefined);
export const online = (s: SessionInfo): boolean => !!deviceOf(s)?.connected;
export const status = (s: SessionInfo, now = Date.now()) => statusOf(s, online(s), now);
export const needingYou = (): SessionInfo[] => app.state.sessions.filter(s => status(s)[0] === 'asking');
/** A phone's width: one thing at a time (the stylesheet has the same width). */
export const narrow = matchMedia('(max-width: 760px)');
export const touch = matchMedia('(pointer: coarse)');
