// Follows a CLI's transcript, a file of JSON lines that only grows, and hands over new messages.
//
// It never reads a whole large file in one go: one worker serves every session on its computer,
// so a long synchronous read would freeze every terminal there. Instead:
// - on opening (and after the file is replaced) it starts near the end (catchUpBytes) and skips
//   to the next whole line, so a long conversation does not have to be read from the start;
// - each poll reads and parses at most maxBytesPerPoll and says `more` when there is more to do;
// - reads use fs/promises, so other work runs between chunks.
import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import type { ChatMessage, RanWith, ToolStep } from '../protocol/index.ts';
import type { Batch, ParsedMessage, Parser, Tail } from './records.ts';

export interface JsonlTailOptions {
  /** On opening, or after the file was replaced, start this many bytes from its end. Default 2 MiB. */
  catchUpBytes?: number;
  /** The most bytes read and parsed in one poll; the rest is left for the next. Default 1 MiB. */
  maxBytesPerPoll?: number;
  /** A line longer than this (in characters) is dropped and counted as malformed. Default 4 Mi. */
  maxLineLength?: number;
  /** The most IDs and contents remembered as handed over (the oldest are let go). Default 20,000. */
  maxLedger?: number;
  /**
   * Run on each poll once the file is open, before anything is read from it; throw to refuse it
   * (e.g. the file moved outside the allowed folder). The open file must still be the one at the
   * path afterwards, so a file swapped in between is refused too.
   */
  validate?: () => void | Promise<void>;
}

const CHUNK = 64 * 1024;
/** The bytes just before the offset, compared on each poll to notice a file rewritten in place. */
const WINDOW = 4 * 1024;

/** Adds to a ledger, letting the oldest entries go beyond max. */
function remember<K, V>(ledger: Map<K, V>, key: K, value: V, max: number): void {
  ledger.delete(key);
  ledger.set(key, value);
  while (ledger.size > max) ledger.delete(ledger.keys().next().value as K);
}

interface Collected {
  messages: ChatMessage[];
  leading: ToolStep[];
  limit: number;
}

/**
 * Append-only reader. The file is identified by its handle's fstat (device, inode, birth time), so
 * an atomic replacement is noticed. A ledger of what was handed over prevents replays after a
 * truncate or replace, while keeping identical messages that have no IDs. No mtime and no
 * fs.watch: CLIs' mtimes proved unreliable on Windows.
 */
export class JsonlTail implements Tail {
  readonly file: string;
  /** The next byte to read. */
  offset = 0;
  /** Lines that were not JSON, or were too long to keep. */
  malformed = 0;
  /** Bytes skipped at the start of the file when catching up near its end. */
  skipped = 0;
  private parse: Parser;
  private options: Required<Omit<JsonlTailOptions, 'validate'>>;
  private validate: () => void | Promise<void>;
  private decoder = new StringDecoder('utf8');
  /** The unfinished last line, in pieces (joined only once its end arrives). */
  private parts: string[] = [];
  private partsLength = 0;
  /** Dropping everything up to the next line break (a partial first line, or one too long). */
  private discarding = false;
  private identity = '';
  private seen = new Map<string, number>();
  private occurrences = new Map<string, number>();
  private stepsSeen = new Map<string, true>();
  /** A hash of the WINDOW bytes before offset, as they were read. */
  private before = '';
  /** The model and effort the conversation last noted. */
  private ran: RanWith = {};

  constructor(file: string, parser: Parser, options: JsonlTailOptions = {}) {
    this.file = file;
    this.parse = parser;
    this.validate = options.validate ?? (() => {});
    this.options = {
      catchUpBytes: options.catchUpBytes ?? 2 * 1024 * 1024,
      maxBytesPerPoll: options.maxBytesPerPoll ?? 1024 * 1024,
      maxLineLength: options.maxLineLength ?? 4 * 1024 * 1024,
      maxLedger: options.maxLedger ?? 20_000,
    };
  }

  async poll(limit = Infinity): Promise<Batch> {
    const out: Collected = { messages: [], leading: [], limit };
    const ranBefore = JSON.stringify(this.ran);
    let bytes = 0;
    let reset = false;
    let more = false;
    const fh = await open(this.file, 'r');
    try {
      // The open file is what is checked and read: validated by path, then made sure to be the very
      // file at that path, not a link (a link, or a file swapped in after the check, is refused).
      const st = await fh.stat();
      const opened = await fh.stat({ bigint: true });
      await this.validate();
      const atPath = await lstat(this.file, { bigint: true });
      if (atPath.isSymbolicLink()) throw new Error('The transcript is a link; only a file itself is read');
      if (atPath.dev !== opened.dev || atPath.ino !== opened.ino) throw new Error('The transcript changed while it was being opened');
      const identity = `${st.dev}:${st.ino}:${st.birthtimeMs}`;
      reset = !!this.identity && (identity !== this.identity || st.size < this.offset || !(await this.sameBefore(fh)));
      if (reset) this.restart();
      this.identity = identity;
      if (this.offset === 0 && st.size > this.options.catchUpBytes) await this.skipTo(fh, st.size - this.options.catchUpBytes);
      const end = Math.min(st.size, this.offset + this.options.maxBytesPerPoll);
      const buffer = Buffer.allocUnsafe(Math.min(CHUNK, Math.max(1, end - this.offset)));
      while (this.offset < end) {
        const { bytesRead } = await fh.read(buffer, 0, Math.min(buffer.length, end - this.offset), this.offset);
        if (!bytesRead) break;
        this.offset += bytesRead;
        bytes += bytesRead;
        this.take(this.decoder.write(buffer.subarray(0, bytesRead)), out);
      }
      more = this.offset < st.size;
      this.before = await this.hashBefore(fh);
    } finally {
      await fh.close();
    }
    const ranNow = JSON.stringify(this.ran);
    return {
      messages: out.messages, reset, bytes, more,
      ...(out.leading.length ? { steps: out.leading } : {}),
      ...(ranNow !== ranBefore ? { ran: { ...this.ran } } : {}),
    };
  }

  /** A hash of the bytes just before the offset, as the file holds them now. */
  private async hashBefore(fh: FileHandle): Promise<string> {
    const length = Math.min(WINDOW, this.offset);
    if (!length) return '';
    const b = Buffer.alloc(length);
    const { bytesRead } = await fh.read(b, 0, length, this.offset - length);
    return createHash('sha256').update(b.subarray(0, bytesRead)).digest('hex');
  }

  /** Whether what was read last time is still there: a file rewritten in place (same size or longer) is not. */
  private async sameBefore(fh: FileHandle): Promise<boolean> {
    return !this.before || (await this.hashBefore(fh)) === this.before;
  }

  /** The file was replaced or cut short: read it again, keeping the ledger of what was handed over. */
  private restart(): void {
    this.offset = 0;
    this.before = '';
    this.skipped = 0;
    this.parts = [];
    this.partsLength = 0;
    this.discarding = false;
    this.decoder = new StringDecoder('utf8');
    this.occurrences.clear();
  }

  /** Starts reading at `start`, dropping the partial line there unless a line ends just before it. */
  private async skipTo(fh: FileHandle, start: number): Promise<void> {
    const before = Buffer.alloc(1);
    const { bytesRead } = await fh.read(before, 0, 1, start - 1);
    this.offset = start;
    this.skipped = start;
    this.discarding = !(bytesRead === 1 && before[0] === 0x0a);
  }

  /** Splits decoded text into lines, parsing each whole one. */
  private take(chunk: string, out: Collected): void {
    let from = 0;
    let nl: number;
    while ((nl = chunk.indexOf('\n', from)) >= 0) {
      let line = chunk.slice(from, nl);
      from = nl + 1;
      if (this.parts.length) {
        line = this.parts.join('') + line;
        this.parts = [];
        this.partsLength = 0;
      }
      if (this.discarding) {
        this.discarding = false;
        continue;
      }
      this.line(line, out);
    }
    if (from >= chunk.length || this.discarding) return;
    const rest = chunk.slice(from);
    this.parts.push(rest);
    this.partsLength += rest.length;
    if (this.partsLength > this.options.maxLineLength) {
      // Too long to be a record worth keeping: drop it and everything up to its end.
      this.parts = [];
      this.partsLength = 0;
      this.discarding = true;
      this.malformed++;
    }
  }

  private line(line: string, out: Collected): void {
    if (!line.trim()) return;
    let m: ParsedMessage | null;
    try {
      // A record the parser cannot make sense of (bad JSON, nulls where objects belong, nesting too
      // deep to walk) is counted and skipped; it never costs the rest of the poll.
      m = this.parse(JSON.parse(line));
    } catch {
      this.malformed++;
      return;
    }
    if (!m) return;
    if (m.ran) this.ran = { ...this.ran, ...m.ran };
    // Steps go with the message they follow, each call and each result once.
    const steps = (m.steps ?? []).filter(step => {
      const key = `${step.done ? 'result' : 'call'}:${step.id}`;
      if (this.stepsSeen.has(key)) return false;
      remember(this.stepsSeen, key, true, this.options.maxLedger);
      return true;
    });
    if (m.text) this.message(m, out);
    if (!steps.length) return;
    const last = out.messages.at(-1);
    if (last) last.steps = [...(last.steps ?? []), ...steps];
    else out.leading.push(...steps);
  }

  /** Hands a message over unless it was handed over before (by its ID, or by its content and how often it occurred). */
  private message(m: ChatMessage, out: Collected): void {
    const { steps: _steps, ...words } = m;
    const key = m.id ? `id:${m.role}:${m.id}` : createHash('sha256').update(JSON.stringify(words)).digest('hex');
    const count = (this.occurrences.get(key) ?? 0) + 1;
    remember(this.occurrences, key, count, this.options.maxLedger);
    if (m.id ? this.seen.has(key) : count <= (this.seen.get(key) ?? 0)) return;
    remember(this.seen, key, count, this.options.maxLedger);
    out.messages.push({ role: m.role, text: m.text, timestamp: m.timestamp, ...(m.id ? { id: m.id } : {}) });
    if (out.messages.length > out.limit) {
      out.messages.splice(0, out.messages.length - out.limit);
      out.leading = [];
    }
  }
}

/** Bounded metadata read: the complete records in the first and last 128 KB of a file. */
export async function edgeRecords(file: string, limit = 128 * 1024): Promise<any[]> {
  const fh = await open(file, 'r');
  try {
    const size = (await fh.stat()).size;
    const read = async (start: number, length: number) => {
      const b = Buffer.alloc(length);
      const { bytesRead } = await fh.read(b, 0, length, start);
      return b.subarray(0, bytesRead).toString('utf8');
    };
    const head = await read(0, Math.min(limit, size));
    const tail = size > limit ? await read(Math.max(limit, size - limit), Math.min(limit, size - limit)) : '';
    return [...head.split('\n').slice(0, -1), ...tail.split('\n').slice(1, -1)].flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
  } finally {
    await fh.close();
  }
}
