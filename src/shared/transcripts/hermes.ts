// Hermes Agent names each conversation itself and keeps them all in one SQLite database (state.db
// in its home folder) instead of a file each.
//
// Which conversation a terminal is on, Hermes notes for its own `hermes -c`: a small JSON file per
// terminal in its terminal-sessions folder ("tty-dev-pts-5"), with the conversation ID, folder and
// time. It is rewritten when the ID changes mid-run (a long conversation compressed into a new one,
// or a branch). On Windows a terminal has no such name; there the ID is read off the banner Hermes
// opens with ("Session: 20261010_175829_e17220").
//
// This module only reads. Finding which conversation a new session is on (looking through the
// notes) is the worker's job.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ChatMessage } from '../protocol/index.ts';
import type { Batch, Tail } from './records.ts';
import { MAX_MESSAGE_TEXT, redactShort, textParts } from './text.ts';

/** Where Hermes keeps everything for the account with this home folder: ~/.hermes, or on Windows AppData\Local\hermes. */
export function hermesHome(home: string, platform: string = process.platform): string {
  // HERMES_HOME moves it, for the account the worker itself runs as.
  if (process.env.HERMES_HOME?.trim() && home === homedir()) return process.env.HERMES_HOME.trim();
  return platform === 'win32' ? join(home, 'AppData', 'Local', 'hermes') : join(home, '.hermes');
}
export const hermesDb = (home: string): string => join(hermesHome(home), 'state.db');
export const hermesNotesDir = (home: string): string => join(hermesHome(home), 'terminal-sessions');

/** Hermes's note of the conversation a terminal is on. */
export interface HermesNote {
  sessionId: string;
  cwd?: string;
  /** Epoch ms it was written. */
  at: number;
}

/** A note file's contents, read; undefined when it is not one. */
export function parseHermesNote(text: string): HermesNote | undefined {
  try {
    const data = JSON.parse(text);
    const sessionId = typeof data?.session_id === 'string' ? data.session_id.trim() : '';
    if (!sessionId) return undefined;
    return { sessionId, cwd: typeof data.cwd === 'string' ? data.cwd : undefined, at: Number(data.ts) * 1000 || 0 };
  } catch {
    return undefined;
  }
}

export async function readHermesNote(file: string): Promise<HermesNote | undefined> {
  try {
    return parseHermesNote(await readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The note file Hermes keeps for a terminal ("/dev/pts/5"): everything but letters, digits, . _ - becomes a dash. */
export function hermesNoteFile(home: string, terminal: string): string {
  return join(hermesNotesDir(home), `tty-${terminal.trim().replace(/^\/+|\/+$/g, '').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 120)}`);
}

/** The conversation ID in the banner Hermes opens with; the last one, when it was started more than once in the terminal. */
export function bannerSession(output: string): string | undefined {
  const plain = output.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
  return [...plain.matchAll(/Session:\s+(\d{8}_\d{6}_[0-9a-f]{4,16})\b/g)].at(-1)?.[1];
}

type Database = InstanceType<typeof import('node:sqlite').DatabaseSync>;

/** Opened for reading only, and only while it is being read: Hermes is writing to it. */
export function withReadOnlyDb<T>(path: string, work: (db: Database) => T): T {
  // Loaded when first needed, so devices without Hermes or agy never load it.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(path, { readOnly: true });
  try { return work(db); } finally { db.close(); }
}

/**
 * A long conversation is compressed into a new one that carries on from it: the old one ends with
 * the reason "compression" and the new one names it as its parent. This is the whole line, oldest
 * first, for the given member.
 */
export function lineage(db: Database, sessionId: string): string[] {
  const session = db.prepare('SELECT id, parent_session_id, end_reason FROM sessions WHERE id = ?');
  const child = db.prepare("SELECT id, end_reason FROM sessions WHERE parent_session_id = ? AND source != 'subagent' ORDER BY started_at LIMIT 1");
  const ids = [sessionId];
  let row = session.get(sessionId) as any;
  if (!row) return ids;
  for (let up = row; up?.parent_session_id && ids.length < 50;) {
    const parent = session.get(up.parent_session_id) as any;
    if (parent?.end_reason !== 'compression' || ids.includes(parent.id)) break;
    ids.unshift(parent.id);
    up = parent;
  }
  while (row?.end_reason === 'compression' && ids.length < 50) {
    const next = child.get(row.id) as any;
    if (!next || ids.includes(next.id)) break;
    ids.push(next.id);
    row = next;
  }
  return ids;
}

/** A row of Hermes's messages table as a chat message; undefined for what nobody said. */
export function hermesMessage(row: any): ChatMessage | undefined {
  if (row?.role !== 'user' && row?.role !== 'assistant') return undefined;
  // Notices Hermes inserts itself, and the summary that stands in for compressed turns, were not said by anyone.
  if (row.display_kind || row._compressed_summary) return undefined;
  let text = typeof row.content === 'string' ? row.content : '';
  // Too large to read (see MAX_HERMES_ROW): said so, rather than read in part.
  if (!text && Number(row.content_length) > 0) text = `[A message of ${Number(row.content_length).toLocaleString('en')} characters, too large to show]`;
  // A message with a picture is stored as a list of parts: read whole, its pictures left out, then bounded.
  if (text.startsWith('[')) {
    try { text = textParts(JSON.parse(text)) || text; } catch { /* plain text that starts with a bracket */ }
  }
  if (!text.trim()) return undefined; // an assistant turn that only called tools
  const at = Number(row.timestamp);
  return { role: row.role, text: redactShort(text, MAX_MESSAGE_TEXT), ...(at > 0 ? { timestamp: new Date(at * 1000).toISOString() } : {}) };
}

export interface HermesTailOptions {
  /** Joining a conversation, start this many messages from its end. Default 2000. */
  backlogRows?: number;
  /** The most rows read in one poll; the rest is left for the next. Default 1000. */
  maxRowsPerPoll?: number;
  /** The most characters of messages read in one poll (at least one row is). Default 8 Mi. */
  maxCharsPerPoll?: number;
}

/** The columns read from Hermes's messages table, where it has them (older versions may lack some). */
const MESSAGE_COLUMNS = ['id', 'role', 'content', 'timestamp', 'active', 'display_kind', '_compressed_summary'];

/**
 * The most characters of one message read. A message with a picture holds it as base64 in a list of
 * parts, so it is read whole (a part cut off would not parse) unless it is larger than this.
 */
export const MAX_HERMES_ROW = 16 * 1024 * 1024;

/** The columns to select: only those named above, and each message's length; content over MAX_HERMES_ROW is not read. */
function messageColumns(db: Database): string {
  const have = new Set((db.prepare('PRAGMA table_info(messages)').all() as { name: string }[]).map(c => c.name));
  return MESSAGE_COLUMNS.filter(c => have.has(c)).map(c => (c === 'content' ? `CASE WHEN length(content) > ${MAX_HERMES_ROW} THEN NULL ELSE content END AS content, length(content) AS content_length` : c)).join(', ');
}

/** Follows one Hermes conversation in the database, like JsonlTail follows a file. */
export class HermesTail implements Tail {
  /** The conversation being followed; it changes when Hermes moves the terminal on to a new one. */
  providerSessionId: string;
  private db: string;
  private note?: string;
  private lastId = 0;
  /** Still reading what was there before this reader arrived. */
  private catchingUp = true;
  private started = false;
  private backlogRows: number;
  private maxRows: number;
  private maxChars: number;

  constructor(db: string, sessionId: string, noteFile?: string, options: HermesTailOptions = {}) {
    this.db = db;
    this.providerSessionId = sessionId;
    this.note = noteFile;
    this.backlogRows = options.backlogRows ?? 2000;
    this.maxRows = options.maxRowsPerPoll ?? 1000;
    this.maxChars = options.maxCharsPerPoll ?? 8 * 1024 * 1024;
  }

  async poll(limit = Infinity): Promise<Batch> {
    // The terminal's note says when Hermes has moved on (a branch, or a compression not seen as one).
    const moved = this.note ? (await readHermesNote(this.note))?.sessionId : undefined;
    const { messages, rows, more } = withReadOnlyDb(this.db, db => {
      let ids = lineage(db, this.providerSessionId);
      if (moved && !ids.includes(moved)) ids = [...ids, ...lineage(db, moved)];
      this.providerSessionId = ids.at(-1)!;
      const among = `session_id IN (${ids.map(() => '?').join(', ')}) AND role IN ('user', 'assistant')`;
      if (!this.started) {
        // Joining: start near the end of a long conversation.
        const from = db.prepare(`SELECT id FROM messages WHERE ${among} ORDER BY id DESC LIMIT 1 OFFSET ?`).get(...ids, this.backlogRows - 1) as any;
        if (from) this.lastId = Number(from.id) - 1;
        this.started = true;
      }
      // Bounded in rows and in characters, each message's content cut too: one huge paste cannot stall a poll.
      const query = db.prepare(`SELECT ${messageColumns(db)} FROM messages WHERE ${among} AND id > ? ORDER BY id LIMIT ?`);
      const page: any[] = [];
      let chars = 0;
      let more = false;
      for (const row of query.iterate(...ids, this.lastId, this.maxRows + 1) as Iterable<any>) {
        if (page.length >= this.maxRows || (page.length && chars >= this.maxChars)) { more = true; break; }
        page.push(row);
        chars += typeof row.content === 'string' ? row.content.length : 0;
      }
      const out: ChatMessage[] = [];
      for (const row of page) {
        this.lastId = Math.max(this.lastId, Number(row.id));
        // What was undone or compressed away before this reader arrived is not part of the conversation any more.
        if (this.catchingUp && row.active === 0) continue;
        const message = hermesMessage(row);
        if (message) out.push(message);
      }
      return { messages: out, rows: page.length, more };
    });
    if (!more) this.catchingUp = false;
    return { messages: messages.length > limit ? messages.slice(-limit) : messages, reset: false, bytes: rows, more };
  }
}
