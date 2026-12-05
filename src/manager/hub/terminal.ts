// What the manager keeps of each session's terminal: the latest output (bounded, as chunks so an
// append never copies what is there), when it last drew, its size, and how far it has the
// session's streams from its worker (for asking only for what it lacks after a reconnect).
import type { SessionHead } from '../../shared/protocol/index.ts';
import { withoutQueries } from '../../shared/termqueries.ts';

/** The most kept of a session's output. */
export const KEEP_OUTPUT = 256 * 1024;
/** The most a page is sent when it opens a session or catches up: a bounded tail, never the whole buffer. */
export const REPLAY_MAX = 64 * 1024;
/** The size a worker gives a terminal when it is not told one. */
export const DEFAULT_SIZE = { cols: 120, rows: 32 };

export class TerminalBuffer {
  private chunks: string[] = [];
  private size = 0;
  private max: number;

  constructor(max = KEEP_OUTPUT) {
    this.max = max;
  }

  get length(): number {
    return this.size;
  }

  append(data: string): void {
    if (!data) return;
    this.chunks.push(data);
    this.size += data.length;
    while (this.chunks.length > 1 && this.size - this.chunks[0]!.length >= this.max) this.size -= this.chunks.shift()!.length;
    if (this.chunks.length > 512) this.compact();
  }

  /** A snapshot: what the terminal shows now, in place of what came before. */
  replace(data: string): void {
    const kept = data.length > this.max ? data.slice(-this.max) : data;
    this.chunks = kept ? [kept] : [];
    this.size = kept.length;
  }

  /** The last `n` characters (or fewer), joining only the chunks needed. */
  tail(n: number): string {
    const parts: string[] = [];
    let got = 0;
    for (let i = this.chunks.length - 1; i >= 0 && got < n; i--) {
      parts.push(this.chunks[i]!);
      got += this.chunks[i]!.length;
    }
    const text = parts.reverse().join('');
    return text.length > n ? text.slice(-n) : text;
  }

  private compact(): void {
    const all = this.chunks.join('');
    this.chunks = [all.length > this.max ? all.slice(-this.max) : all];
    this.size = this.chunks[0]!.length;
  }
}

/**
 * A tail of output a terminal can draw from scratch: from the last time the screen was cleared when
 * that is in it, else from a line start near the cut (never inside an escape sequence).
 */
export function replayTail(buffer: TerminalBuffer, max = REPLAY_MAX): string {
  // Without the queries the CLI asked its terminal: a page drawing them again would answer them (termqueries.ts).
  return withoutQueries(cutTail(buffer, max));
}

function cutTail(buffer: TerminalBuffer, max: number): string {
  const text = buffer.tail(max);
  const cleared = Math.max(text.lastIndexOf('\x1b[2J'), text.lastIndexOf('\x1b[?1049h'), text.lastIndexOf('\x1bc'));
  if (cleared > 0) return text.slice(cleared);
  if (buffer.length <= max) return text;
  const next = text.slice(0, 1024).search(/[\n\x1b]/);
  if (next < 0) return text;
  return text.slice(text[next] === '\n' ? next + 1 : next);
}

/** A session's terminal as the manager follows it. */
export class Terminal {
  readonly buffer = new TerminalBuffer();
  /** When it last drew (epoch ms). */
  outputAt = 0;
  size = DEFAULT_SIZE;
  /** Its screen was seen (output or a snapshot) since the session or its worker's link last started. */
  known = false;
  /** SessionHead as far as the manager has it. */
  head: SessionHead;

  constructor(head: SessionHead = { messages: 0, output: 0 }) {
    this.head = { ...head };
  }
}
