// What the page says about a session: its name, its status, when it was last active, and the order
// sessions are listed in. Pure: the time is passed in.
import type { DeviceView, ProviderName, SessionInfo } from '../../../src/shared/protocol/index.ts';

export type StatusClass = 'working' | 'idle' | 'asking' | 'offline' | 'interrupted' | 'exited' | 'stopped';

export const terminalNames: Partial<Record<ProviderName, string>> = { tmux: 'Terminal (tmux)', powershell: 'Terminal (PowerShell)' };
export const isTerminal = (provider: ProviderName): boolean => provider === 'tmux' || provider === 'powershell';

/** A busy session counts as working this long after its last output (one found running: its conversation). */
export const WORKING_MS = 8_000;
export const WORKING_FOUND_MS = 30_000;

export const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() || path;

/** What a session is called: the owner's name for it, else its title, else its folder. */
export const sessionName = (s: SessionInfo): string => s.name || s.title || folderName(s.cwd);

export const timeOf = (iso: string | undefined): number => (iso ? Date.parse(iso) || 0 : 0);

/** When it was last active: its conversation's latest message, else its latest output; a terminal's latest output. */
export const activeAt = (s: SessionInfo): string =>
  (isTerminal(s.provider) ? s.lastActivityAt : s.lastMessageAt || s.lastActivityAt) || s.createdAt;

/** Its status: a class for its colour and the words for it. */
export function statusOf(s: SessionInfo, online: boolean, now: number): [StatusClass, string] {
  if (s.status === 'running') {
    if (!online) return ['offline', 'Device offline'];
    if (s.asking) return ['asking', 'Needs you'];
    const recent = !!s.lastActivityAt && now - timeOf(s.lastActivityAt) < (s.external ? WORKING_FOUND_MS : WORKING_MS);
    return (s.external?.busy ?? recent) ? ['working', 'Working'] : ['idle', 'Idle'];
  }
  if (s.status === 'interrupted') return ['interrupted', online ? 'Interrupted' : 'Resumes when device is back'];
  if (s.external) return ['exited', 'Ended'];
  return s.status === 'exited' ? ['exited', 'Exited'] : ['stopped', 'Stopped'];
}

/**
 * When the status of any of these sessions next changes by itself (Working turns Idle once its
 * output stops): the time to look again, or undefined when none will.
 */
export function nextStatusChange(sessions: Iterable<SessionInfo>, now: number): number | undefined {
  let next: number | undefined;
  for (const s of sessions) {
    if (s.status !== 'running' || s.asking || s.external?.busy !== undefined || !s.lastActivityAt) continue;
    const at = timeOf(s.lastActivityAt) + (s.external ? WORKING_FOUND_MS : WORKING_MS);
    if (at > now && (next === undefined || at < next)) next = at;
  }
  return next;
}

const statusRank = (s: SessionInfo) => ({ running: 0, interrupted: 1, exited: 2, stopped: 3 })[s.status] ?? 4;

export type SortBy = 'running' | 'active';

/** The order of sessions in a list: running first (the app's before found ones, newest first), or by last activity. */
export function sessionOrder(sortBy: SortBy): (a: SessionInfo, b: SessionInfo) => number {
  return sortBy === 'active'
    ? (a, b) => timeOf(activeAt(b)) - timeOf(activeAt(a)) || b.createdAt.localeCompare(a.createdAt)
    : (a, b) => Number(!!a.external) - Number(!!b.external) || statusRank(a) - statusRank(b) || b.createdAt.localeCompare(a.createdAt);
}

export const byRecent = (a: SessionInfo, b: SessionInfo): number =>
  timeOf(activeAt(b)) - timeOf(activeAt(a)) || b.createdAt.localeCompare(a.createdAt);

export const isStopped = (s: SessionInfo): boolean => s.status === 'exited' || s.status === 'stopped';

export function ago(iso: string | undefined, now: number): string {
  if (!iso) return '';
  const s = Math.max(0, (now - timeOf(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
export const countText = (n: number): string => plural(n, 'session');

export const deviceOnline = (devices: readonly DeviceView[], deviceId: string): boolean =>
  devices.some(d => d.id === deviceId && d.connected);

/** The words for how many wait for the owner ("2 need you"). */
export const needsText = (n: number): string => `${n} need${n === 1 ? 's' : ''} you`;

/** The browser tab's title: how many wait for an answer first, then what is open. */
export function pageTitle(asking: number, what: string): string {
  return `${asking ? `(${asking}) ` : ''}${what ? `${what} · Session Manager` : 'Session Manager'}`;
}

/** The tmux sessions on a device that are not open as terminals in the app. */
export function tmuxNotOpen<T extends { name: string }>(list: readonly T[], sessions: readonly Pick<SessionInfo, 'deviceId' | 'provider' | 'providerSessionId'>[], deviceId: string): T[] {
  const mine = new Set(sessions.filter(s => s.deviceId === deviceId && s.provider === 'tmux').map(s => s.providerSessionId));
  return list.filter(t => !mine.has(t.name));
}
