// A session's terminal output: kept (bounded) for snapshots and screen checks, and handed on in
// batches. Typing never waits for any of this: input goes straight to the terminal.
import { TermModes } from '../../shared/termmodes.ts';
import { withoutQueries } from '../../shared/termqueries.ts';

/** How much of a terminal's output is kept: enough for screen checks and a redraw. */
export const MAX_BUFFER = 256 * 1024;
/** The most a snapshot sends: a bounded tail, never the whole buffer. */
export const MAX_SNAPSHOT = 64 * 1024;
/** Output is handed on at most this often per session (about a frame). */
export const OUTPUT_FLUSH_MS = 16;
/**
 * More than this waiting at once (a CLI flooding its terminal) is not handed on whole: nobody can
 * read it, and serialising megabytes stalls every session. A snapshot of the screen goes instead.
 */
export const MAX_PENDING = 256 * 1024;

const CLEARS = ['\x1b[2J', '\x1b[?1049h', '\x1bc'];
const ALT_ON = '\x1b[?1049h';
const ALT_OFF = '\x1b[?1049l';

/**
 * What a new viewer needs to draw the terminal as it is: the last `max` characters, starting where
 * the screen was last cleared when that is in them (what came before is gone from the screen), else
 * at a line or escape sequence near the cut. A full-screen CLI that is in its own screen gets that
 * switched on first, in case the cut left it out. modes: the modes the CLI has on (termmodes.ts),
 * put in front so the new viewer has them too (mouse reports, paste mode, cursor keys).
 */
export function screenTail(buffer: string, max = MAX_SNAPSHOT, modes?: TermModes): string {
  let tail = buffer.length > max ? buffer.slice(-max) : buffer;
  const from = buffer.length - tail.length;
  const clear = Math.max(...CLEARS.map(c => tail.lastIndexOf(c)));
  if (clear >= 0) {
    tail = tail.slice(clear);
  } else if (from > 0) {
    const next = tail.slice(0, 256).search(/[\n\x1b]/);
    if (next > 0) tail = tail.slice(next);
  }
  const alt = buffer.lastIndexOf(ALT_ON) > buffer.lastIndexOf(ALT_OFF);
  // Queries the CLI asked its terminal are for the terminal that was there then: a page drawing
  // this again would answer them, into the session (termqueries.ts). The live stream keeps them.
  tail = withoutQueries(tail);
  if (modes) return modes.prefix() + tail;
  return alt && !tail.startsWith(ALT_ON) && !tail.includes(ALT_ON) ? ALT_ON + tail : tail;
}

export class TerminalOutput {
  /** The latest output, at most MAX_BUFFER (cut at a line break where one is near). */
  buffer = '';
  /** Characters of output so far: the position a manager has reached (SessionHead.output). */
  end = 0;
  /** The modes the CLI has switched on. */
  readonly modes = new TermModes();
  private pending = '';
  /** Output was dropped since the last batch: the next one is a snapshot. */
  private skipped = false;
  private timer?: ReturnType<typeof setTimeout>;
  private flushMs: number;
  private send: (data: string, end: number, snapshot: boolean) => void;

  /** send: a batch of output, or (snapshot) a fresh screen in place of output that was dropped. */
  constructor(send: (data: string, end: number, snapshot: boolean) => void, flushMs = OUTPUT_FLUSH_MS) {
    this.send = send;
    this.flushMs = flushMs;
  }

  write(data: string): void {
    this.buffer += data;
    this.modes.feed(data);
    if (this.buffer.length > MAX_BUFFER) {
      const cut = this.buffer.length - Math.floor(MAX_BUFFER * 0.75);
      const newline = this.buffer.indexOf('\n', cut);
      this.buffer = this.buffer.slice(newline >= 0 && newline - cut < 4096 ? newline + 1 : cut);
    }
    this.end += data.length;
    if (this.skipped) {
      // Already dropping: the snapshot at the next batch has this too.
    } else if (this.pending.length + data.length > MAX_PENDING) {
      this.pending = '';
      this.skipped = true;
    } else {
      this.pending += data;
    }
    this.timer ??= setTimeout(() => this.flush(), this.flushMs);
  }

  /** Hands on what is waiting now. */
  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.skipped) {
      this.skipped = false;
      this.send(this.snapshot(), this.end, true);
      return;
    }
    if (!this.pending) return;
    const data = this.pending;
    this.pending = '';
    this.send(data, this.end, false);
  }

  snapshot(): string {
    return screenTail(this.buffer, MAX_SNAPSHOT, this.modes);
  }

  /** A snapshot that stands in for the output still waiting, which is dropped (the snapshot has it). */
  snapshotNow(): string {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = '';
    this.skipped = false;
    return this.snapshot();
  }

  /** The last `chars` characters, for screen checks and finding what a CLI printed. */
  recent(chars: number): string {
    return this.buffer.length > chars ? this.buffer.slice(-chars) : this.buffer;
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = '';
    this.skipped = false;
  }
}
