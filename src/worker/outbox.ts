// What the worker sends the manager, minding how much is still waiting in the socket
// (bufferedAmount). Terminal output for a session is held while the link is backed up and sent as
// one piece when it drains; past a bounded amount it is dropped and a fresh snapshot sent instead,
// so a slow link never makes the worker hold, or the manager replay, unbounded output. Every other
// message (replies, sessions, conversations) waits in line, in order, while the link is backed up;
// a line that grows past its bound means the link is not draining, and it is given up (onOverflow).
import type { WorkerMessage } from '../shared/protocol/index.ts';

export interface SocketLike {
  send(data: string): void;
  readonly bufferedAmount: number;
}

export interface OutboxOptions {
  /** Hold output once this much waits in the socket. */
  highWater?: number;
  /** Send what was held once it is down to this. */
  lowWater?: number;
  /** The most output held per session; past it a snapshot is sent instead. */
  tailMax?: number;
  /** The most bytes of other messages waiting in line; past it the link is given up. */
  lineMax?: number;
  checkMs?: number;
}

/** A message this small is never held back. */
const SMALL = 4 * 1024;

interface Held {
  data: string;
  end?: number;
  /** Too much was held: a fresh snapshot goes instead. */
  snapshot: boolean;
}

export class Outbox {
  private socket: SocketLike;
  private snapshot: (sessionId: string) => { data: string; end: number } | undefined;
  private held = new Map<string, Held>();
  /** Messages other than output waiting for the link, in the order sent. */
  private line: string[] = [];
  private lineBytes = 0;
  private timer?: ReturnType<typeof setInterval>;
  private options: Required<OutboxOptions>;
  private onOverflow: () => void;
  private closed = false;

  constructor(socket: SocketLike, snapshot: (sessionId: string) => { data: string; end: number } | undefined, options: OutboxOptions = {}, onOverflow: () => void = () => {}) {
    this.socket = socket;
    this.snapshot = snapshot;
    this.onOverflow = onOverflow;
    this.options = {
      highWater: options.highWater ?? 1024 * 1024,
      lowWater: options.lowWater ?? 256 * 1024,
      tailMax: options.tailMax ?? 64 * 1024,
      lineMax: options.lineMax ?? 128 * 1024 * 1024,
      checkMs: options.checkMs ?? 25,
    };
  }

  /** Sessions whose output is held now. */
  get holding(): number {
    return this.held.size;
  }

  /** Messages other than output waiting for the link. */
  get waiting(): number {
    return this.line.length;
  }

  send(message: WorkerMessage): void {
    // Given up or closed: the link is going away, and a reconnect sends everything again.
    if (this.closed) return;
    if (message.type === 'output') return this.output(message.sessionId, message.data, message.end);
    if (message.type === 'snapshot') {
      // A snapshot has everything held before it.
      this.held.delete(message.sessionId);
      if (this.socket.bufferedAmount >= this.options.highWater) return this.hold(message.sessionId, { data: '', end: message.end, snapshot: true });
    }
    const frame = JSON.stringify(message);
    // A small one goes at once (activity, a short reply); a large one waits while the link is backed
    // up; once any waits, the rest wait behind it, so they arrive in the order sent.
    if (!this.line.length && (frame.length <= SMALL || this.socket.bufferedAmount < this.options.highWater)) return this.socket.send(frame);
    this.line.push(frame);
    this.lineBytes += frame.length;
    if (this.lineBytes > this.options.lineMax) {
      this.close();
      this.onOverflow();
      return;
    }
    this.wake();
  }

  private output(sessionId: string, data: string, end?: number): void {
    const held = this.held.get(sessionId);
    if (!held && this.socket.bufferedAmount < this.options.highWater) {
      this.socket.send(JSON.stringify({ type: 'output', sessionId, data, ...(end === undefined ? {} : { end }) }));
      return;
    }
    const entry = held ?? { data: '', snapshot: false };
    entry.end = end;
    if (!entry.snapshot) {
      entry.data += data;
      if (entry.data.length > this.options.tailMax) {
        entry.data = '';
        entry.snapshot = true;
      }
    }
    this.hold(sessionId, entry);
  }

  private hold(sessionId: string, entry: Held): void {
    this.held.set(sessionId, entry);
    this.wake();
  }

  private wake(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.drain(), this.options.checkMs);
    this.timer.unref?.();
  }

  private drain(): void {
    if (this.socket.bufferedAmount > this.options.lowWater) return;
    // The line first, in order, as far as the link takes it now.
    while (this.line.length && this.socket.bufferedAmount < this.options.highWater) {
      const frame = this.line.shift()!;
      this.lineBytes -= frame.length;
      this.socket.send(frame);
    }
    if (this.line.length) return;
    const held = [...this.held];
    this.held.clear();
    clearInterval(this.timer);
    this.timer = undefined;
    for (const [sessionId, entry] of held) {
      if (entry.snapshot) {
        const fresh = this.snapshot(sessionId);
        if (fresh) this.socket.send(JSON.stringify({ type: 'snapshot', sessionId, data: fresh.data, end: fresh.end }));
      } else if (entry.data) {
        this.socket.send(JSON.stringify({ type: 'output', sessionId, data: entry.data, ...(entry.end === undefined ? {} : { end: entry.end }) }));
      }
    }
  }

  close(): void {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = undefined;
    this.held.clear();
    this.line = [];
    this.lineBytes = 0;
  }
}
