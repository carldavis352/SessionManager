// Replies not seen yet: a conversation's latest message against when it was last open in this
// browser, as a messaging app marks a conversation. Kept per session (only those still listed);
// before the first time the page was opened here, nothing counts as new. Pure: the page keeps the
// record in localStorage (times only, never anything secret).
import type { SessionInfo } from '../../../src/shared/protocol/index.ts';
import { isTerminal, timeOf } from './sessions.ts';

export interface SeenRecord {
  /** When this browser started keeping the record: older replies are not new. */
  since: string;
  /** Session id → the latest message seen in it. */
  seen: Record<string, string>;
}

/** Whether a session has a reply the owner has not seen here (never the one open now). */
export function isUnread(s: SessionInfo, record: SeenRecord, open: string | null): boolean {
  if (isTerminal(s.provider) || s.id === open || !s.lastMessageAt) return false;
  return timeOf(s.lastMessageAt) > timeOf(record.seen[s.id] ?? record.since);
}

/**
 * The record once a session is open and read up to its latest message, keeping only sessions that
 * are still listed. The same record when nothing changed (so nothing need be saved).
 */
export function markSeen(record: SeenRecord, s: SessionInfo, listed: Iterable<string>): SeenRecord {
  if (!s.lastMessageAt || timeOf(record.seen[s.id]) >= timeOf(s.lastMessageAt)) return record;
  const ids = new Set(listed);
  const seen: Record<string, string> = {};
  for (const [id, at] of Object.entries(record.seen)) if (ids.has(id)) seen[id] = at;
  seen[s.id] = s.lastMessageAt;
  return { since: record.since, seen };
}

/** A record read back from storage, or a new one starting now when there is none (or it is not one). */
export function readRecord(raw: string | null, now: string): SeenRecord {
  try {
    const value = JSON.parse(raw ?? '') as Partial<SeenRecord>;
    if (typeof value.since === 'string' && value.seen && typeof value.seen === 'object') {
      const seen: Record<string, string> = {};
      for (const [id, at] of Object.entries(value.seen)) if (typeof at === 'string') seen[id] = at;
      return { since: value.since, seen };
    }
  } catch {
    // Not a record: start one.
  }
  return { since: now, seen: {} };
}
