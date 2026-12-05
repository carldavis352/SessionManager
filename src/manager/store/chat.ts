// Sessions' conversations as the manager keeps them: recent messages (numbered per session, each
// kept once however often a worker sends it), the steps the CLI took between them, and summaries.
// A batch from a worker is written in one transaction, never a transaction per message.
import { createHash } from 'node:crypto';
import type { ChatMessage, StepLine, ToolKind, ToolStep } from '../../shared/protocol/index.ts';
import type { Db, Row } from './db.ts';
import { textOf } from './db.ts';

/** Backstop for sessions that never get summarized. */
export const MAX_MESSAGES = 2_000;
/** A single huge message (a pasted log, say) is cut to this size when stored. */
export const MAX_MESSAGE_CHARS = 32_768;
/** The steps kept for a session, the newest; and how much of what each was given and got back. */
export const MAX_STEPS = 3_000;
const MAX_STEP_CHARS = 8_192;

export type StoredMessage = ChatMessage & { seq: number };
/** A step as kept, with the message it came after. */
export type StoredStep = ToolStep & { afterSeq: number };

export interface StoredSummary {
  text: string;
  throughSeq: number;
  covered: number;
  /** Newest timestamp among deleted messages; replays at or before it are ignored. */
  prunedThrough?: string;
  updatedAt: string;
  model?: string;
}

const messageKey = (m: ChatMessage) => createHash('sha256').update(`${m.role}\n${m.timestamp ?? ''}\n${m.text}`).digest('hex').slice(0, 32);

function capText(text: string): string {
  if (text.length <= MAX_MESSAGE_CHARS) return text;
  return `${text.slice(0, MAX_MESSAGE_CHARS)}\n[… ${text.length - MAX_MESSAGE_CHARS} more characters not stored]`;
}

const messageOf = (r: Row): StoredMessage => ({
  seq: Number(r.seq), role: r.role === 'user' ? 'user' : 'assistant', text: String(r.text), ...(r.timestamp ? { timestamp: String(r.timestamp) } : {}),
});

function lineOf(r: Row): StepLine {
  return {
    id: String(r.id), afterSeq: Number(r.after_seq),
    ...(r.tool ? { tool: String(r.tool) } : {}), ...(r.kind ? { kind: String(r.kind) as ToolKind } : {}), ...(r.title ? { title: String(r.title) } : {}),
    ...(r.done ? { done: true } : {}), ...(r.failed ? { failed: true } : {}),
    ...(r.added !== null ? { added: Number(r.added) } : {}), ...(r.removed !== null ? { removed: Number(r.removed) } : {}),
    ...(r.timestamp ? { timestamp: String(r.timestamp) } : {}), ...(r.has_detail ? { detail: true } : {}),
  };
}

const STEP_COLUMNS = 'id, after_seq, tool, kind, title, done, failed, added, removed, timestamp, (input IS NOT NULL OR output IS NOT NULL) AS has_detail';

export class ChatStore {
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  /** Messages after `seq`, oldest first; with `limit`, only the newest that many of them. */
  messagesAfter(sessionId: string, seq: number, limit?: number): StoredMessage[] {
    if (limit === undefined) {
      return this.db.all('SELECT seq, role, text, timestamp FROM messages WHERE session_id = ? AND seq > ? ORDER BY seq', sessionId, seq).map(messageOf);
    }
    return this.db.all('SELECT seq, role, text, timestamp FROM messages WHERE session_id = ? AND seq > ? ORDER BY seq DESC LIMIT ?', sessionId, seq, limit)
      .map(messageOf).reverse();
  }

  messages(sessionId: string): ChatMessage[] {
    return this.messagesAfter(sessionId, 0).map(({ seq: _seq, ...m }) => m);
  }

  /** One message, with the CLI's own ID for it where it has one. */
  message(sessionId: string, seq: number): StoredMessage | undefined {
    const r = this.db.get('SELECT seq, role, text, timestamp, record_id FROM messages WHERE session_id = ? AND seq = ?', sessionId, seq);
    return r ? { ...messageOf(r), ...(r.record_id ? { id: String(r.record_id) } : {}) } : undefined;
  }

  lastSeq(sessionId: string): number {
    return Number(this.db.get('SELECT COALESCE(MAX(seq), 0) AS seq FROM messages WHERE session_id = ?', sessionId)?.seq ?? 0);
  }

  lastMessage(sessionId: string): StoredMessage | undefined {
    const r = this.db.get('SELECT seq, role, text, timestamp FROM messages WHERE session_id = ? ORDER BY seq DESC LIMIT 1', sessionId);
    return r ? messageOf(r) : undefined;
  }

  /** The number of the newest message anyone but the AI wrote (0 for none). */
  lastUserSeq(sessionId: string): number {
    return Number(this.db.get("SELECT COALESCE(MAX(seq), 0) AS seq FROM messages WHERE session_id = ? AND role = 'user'", sessionId)?.seq ?? 0);
  }

  /** The time of each session's newest message that has one, as an ISO time like the hub notes (so they compare). */
  lastMessageTimes(): Map<string, string> {
    return new Map(this.db.all('SELECT session_id, MAX(timestamp) AS ts FROM messages WHERE timestamp IS NOT NULL GROUP BY session_id')
      .flatMap(r => {
        const at = Date.parse(String(r.ts));
        return Number.isNaN(at) ? [] : [[String(r.session_id), new Date(Math.min(at, Date.now())).toISOString()] as [string, string]];
      }));
  }

  /**
   * Adds the messages not stored yet (workers resend recent history after a reconnect; repeats and
   * messages a summary replaced are ignored), with the steps taken: each message's own, and
   * `leading`, those after the last message stored before these. One transaction for all of it.
   * Returns how many messages were new, and the steps that are new or changed.
   */
  take(sessionId: string, messages: ChatMessage[], leading: ToolStep[] = []): { added: number; steps: StepLine[] } {
    return this.db.tx(() => {
      const pruned = this.summary(sessionId)?.prunedThrough;
      const cutoff = pruned ? Date.parse(pruned) : NaN;
      let seq = this.lastSeq(sessionId);
      let added = 0;
      const changed = new Map<string, StepLine>();
      const keep = (afterSeq: number, steps: ToolStep[] | undefined) => {
        for (const step of steps ?? []) {
          const line = this.keepStep(sessionId, afterSeq, step);
          if (line) changed.set(line.id, line);
        }
      };
      if (seq) keep(seq, leading);
      for (const m of messages) {
        if (m.timestamp && Date.parse(m.timestamp) <= cutoff) continue;
        const key = messageKey(m);
        const recordId = typeof m.id === 'string' ? m.id.slice(0, 200) : null;
        let at: number | undefined;
        if (this.db.run('INSERT OR IGNORE INTO messages (session_id, seq, key, role, text, timestamp, record_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
          sessionId, seq + 1, key, m.role, capText(m.text), m.timestamp ?? null, recordId).changes) {
          at = ++seq;
          added++;
        } else {
          at = Number(this.db.get('SELECT seq FROM messages WHERE session_id = ? AND key = ?', sessionId, key)?.seq) || undefined;
          if (at && recordId) this.db.run('UPDATE messages SET record_id = ? WHERE session_id = ? AND seq = ? AND record_id IS NULL', recordId, sessionId, at);
        }
        if (at) keep(at, m.steps);
      }
      if (added) {
        this.db.run('DELETE FROM messages WHERE session_id = ? AND seq <= ?', sessionId, seq - MAX_MESSAGES);
        this.dropStepsBefore(sessionId);
      }
      if (changed.size) {
        this.db.run('DELETE FROM steps WHERE session_id = ? AND rowid NOT IN (SELECT rowid FROM steps WHERE session_id = ? ORDER BY rowid DESC LIMIT ?)',
          sessionId, sessionId, MAX_STEPS);
      }
      return { added, steps: [...changed.values()] };
    });
  }

  /** Keeps a step's call, or fills in its result. Returns its line if anything changed. */
  private keepStep(sessionId: string, afterSeq: number, step: ToolStep): StepLine | undefined {
    if (!step || typeof step.id !== 'string' || !step.id || step.id.length > 200) return undefined;
    const cap = (t: unknown) => (typeof t === 'string' && t ? t.slice(0, MAX_STEP_CHARS) : null);
    const short = (t: unknown, max: number) => (typeof t === 'string' && t ? t.slice(0, max) : null);
    const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.round(n)) : null);
    const had = this.db.get('SELECT done, failed, output FROM steps WHERE session_id = ? AND id = ?', sessionId, step.id);
    if (step.done) {
      const output = cap(step.output);
      if (had) {
        if (had.done && !!had.failed === !!step.failed && (textOf(had.output) ?? null) === (output ?? textOf(had.output) ?? null)) return undefined;
        this.db.run(`UPDATE steps SET done = 1, failed = ?, output = COALESCE(?, output), added = COALESCE(?, added), removed = COALESCE(?, removed)
          WHERE session_id = ? AND id = ?`, step.failed ? 1 : 0, output, count(step.added), count(step.removed), sessionId, step.id);
      } else {
        this.db.run(`INSERT INTO steps (session_id, id, after_seq, tool, kind, title, input, output, done, failed, added, removed, timestamp)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`, sessionId, step.id, afterSeq, short(step.tool, 200), short(step.kind, 20), short(step.title, 300),
        cap(step.input), output, step.failed ? 1 : 0, count(step.added), count(step.removed), short(step.timestamp, 40));
      }
    } else {
      if (had) return undefined;
      this.db.run(`INSERT INTO steps (session_id, id, after_seq, tool, kind, title, input, added, removed, timestamp)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, sessionId, step.id, afterSeq, short(step.tool, 200), short(step.kind, 20), short(step.title, 300),
      cap(step.input), count(step.added), count(step.removed), short(step.timestamp, 40));
    }
    const row = this.db.get(`SELECT ${STEP_COLUMNS} FROM steps WHERE session_id = ? AND id = ?`, sessionId, step.id);
    return row ? lineOf(row) : undefined;
  }

  private dropStepsBefore(sessionId: string): void {
    this.db.run('DELETE FROM steps WHERE session_id = ? AND after_seq < (SELECT COALESCE(MIN(seq), 0) FROM messages WHERE session_id = ?)', sessionId, sessionId);
  }

  /** A session's steps as lines for the page, in the order taken; with `fromSeq`, those after messages from it on. */
  stepLines(sessionId: string, fromSeq = 0): StepLine[] {
    return this.db.all(`SELECT ${STEP_COLUMNS} FROM steps WHERE session_id = ? AND after_seq >= ? ORDER BY after_seq, rowid`, sessionId, fromSeq).map(lineOf);
  }

  /** One step in full: what it was given and what came back. */
  step(sessionId: string, id: string): StoredStep | undefined {
    const r = this.db.get(`SELECT ${STEP_COLUMNS}, input, output FROM steps WHERE session_id = ? AND id = ?`, sessionId, id);
    if (!r) return undefined;
    const { detail: _detail, ...line } = lineOf(r);
    return { ...line, ...(r.input ? { input: String(r.input) } : {}), ...(r.output ? { output: String(r.output) } : {}) };
  }

  summary(sessionId: string): StoredSummary | undefined {
    const r = this.db.get('SELECT * FROM summaries WHERE session_id = ?', sessionId);
    if (!r) return undefined;
    return {
      text: String(r.text), throughSeq: Number(r.through_seq), covered: Number(r.covered),
      prunedThrough: textOf(r.pruned_through), updatedAt: String(r.updated_at), model: textOf(r.model),
    };
  }

  saveSummary(sessionId: string, s: Omit<StoredSummary, 'prunedThrough'>): void {
    this.db.run(`INSERT INTO summaries (session_id, text, through_seq, covered, updated_at, model) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET text = excluded.text, through_seq = excluded.through_seq, covered = excluded.covered,
      updated_at = excluded.updated_at, model = excluded.model`, sessionId, s.text, s.throughSeq, s.covered, s.updatedAt, s.model ?? null);
  }

  /** How many messages came after `seq`. */
  countAfter(sessionId: string, seq: number): number {
    return Number(this.db.get('SELECT COUNT(*) AS n FROM messages WHERE session_id = ? AND seq > ?', sessionId, seq)?.n ?? 0);
  }

  /** Deletes the messages a summary covers, keeping the newest `keepRecent` verbatim. Returns how many went. */
  pruneSummarized(sessionId: string, keepRecent: number): number {
    return this.db.tx(() => {
      const summary = this.summary(sessionId);
      if (!summary) return 0;
      const upTo = Math.min(summary.throughSeq, this.lastSeq(sessionId) - keepRecent);
      if (upTo <= 0) return 0;
      const newest = textOf(this.db.get('SELECT MAX(timestamp) AS ts FROM messages WHERE session_id = ? AND seq <= ?', sessionId, upTo)?.ts);
      const deleted = this.db.run('DELETE FROM messages WHERE session_id = ? AND seq <= ?', sessionId, upTo).changes;
      if (deleted) this.dropStepsBefore(sessionId);
      if (deleted && newest && (!summary.prunedThrough || Date.parse(newest) > Date.parse(summary.prunedThrough))) {
        this.db.run('UPDATE summaries SET pruned_through = ? WHERE session_id = ?', newest, sessionId);
      }
      return deleted;
    });
  }

  /** How much conversation is kept, for the dashboard. */
  usage(): { bytes: number; messages: number; summaries: number } {
    return {
      bytes: this.db.number('PRAGMA page_count') * this.db.number('PRAGMA page_size'),
      messages: this.db.number('SELECT COUNT(*) FROM messages'),
      summaries: this.db.number('SELECT COUNT(*) FROM summaries'),
    };
  }

  /** Gives space freed by deleted rows back to the disk when a fair share is free. Returns the bytes given back. */
  compact(): number {
    const before = this.db.number('PRAGMA page_count');
    const free = this.db.number('PRAGMA freelist_count');
    if (free >= 64 && free * 4 >= before) this.db.raw.exec('VACUUM');
    try { this.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* busy: the next run does it */ }
    return (before - this.db.number('PRAGMA page_count')) * this.db.number('PRAGMA page_size');
  }
}
