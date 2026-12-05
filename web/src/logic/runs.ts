// What a session runs and what runs it: the sessions an overseer's session (or any session with
// the session tools) started or runs tasks through, and the tasks it handles; and, for a session,
// the one it was started from. Pure.
import type { BoardTask, OverseerInfo, SessionInfo } from '../../../src/shared/protocol/index.ts';

export type Origins = Readonly<Record<string, { from: string; guessed?: boolean }>>;

/** Whether a session is the overseer's (on its computer, in its folder). */
export const isOverseerSession = (s: Pick<SessionInfo, 'deviceId' | 'cwd'>, overseer: OverseerInfo | undefined): boolean =>
  !!overseer && s.deviceId === overseer.deviceId && s.cwd === overseer.folder;

/**
 * The sessions a session runs (started, or working on the tasks given to it), in the order given,
 * and the tasks it handles: open ones first, then done, then archived, the latest changed first.
 */
export function runBy<T extends Pick<BoardTask, 'id' | 'overseer' | 'sessionIds' | 'status' | 'archivedAt' | 'updatedAt'>>(
  sessionId: string, origins: Origins, sessions: readonly SessionInfo[], tasks: readonly T[]): { sessions: SessionInfo[]; tasks: T[] } {
  const ids = new Set(Object.entries(origins).filter(([, o]) => o.from === sessionId).map(([id]) => id));
  for (const t of tasks) if (t.overseer === sessionId) for (const id of t.sessionIds) ids.add(id);
  ids.delete(sessionId);
  const rank = (t: T) => (t.archivedAt ? 2 : t.status === 'done' ? 1 : 0);
  return {
    sessions: sessions.filter(x => ids.has(x.id)),
    tasks: tasks.filter(t => t.overseer === sessionId || t.sessionIds.some(id => ids.has(id)))
      .sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt)),
  };
}

/** "2 tasks and 5 sessions". */
export function runsText(tasks: number, sessions: number): string {
  const n = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
  return [tasks ? n(tasks, 'task') : '', sessions ? n(sessions, 'session') : ''].filter(Boolean).join(' and ');
}
