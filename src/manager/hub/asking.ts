// "Needs you": a session whose terminal waits for a key (an approval, a yes or no, its trust
// question). Read only from terminals that drew something and have been quiet a moment since, and
// only from the last 16 KB of their output, so a busy terminal costs nothing here.
import { isTerminal } from '../../shared/protocol/index.ts';
import { SCREEN_TAIL, plainScreen, waitingForKey } from '../../shared/screen.ts';
import type { HubContext } from './context.ts';

export class Asking {
  private ctx: HubContext;
  /** Sessions that drew something since they were last read. */
  private drawn = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;
  private quietMs: number;
  /** Sessions the owner typed into while they asked something: read again a moment later, drawn or not. */
  private typedAt = new Map<string, number>();
  private settleMs: number;
  /** Called when a quiet session's screen was read and asks nothing (held prompts can go). */
  onAnswered: (sessionId: string) => void = () => {};

  constructor(ctx: HubContext) {
    this.ctx = ctx;
    this.quietMs = ctx.options.askQuietMs ?? 300;
    this.settleMs = ctx.options.askSettleMs ?? 1_500;
    const every = ctx.options.askEveryMs ?? 250;
    if (every > 0) {
      this.timer = setInterval(() => this.check(), every);
      this.timer.unref?.();
    }
    ctx.onDrop.push(id => { this.drawn.delete(id); this.typedAt.delete(id); });
  }

  drew(sessionId: string): void {
    this.drawn.add(sessionId);
  }

  /**
   * Keys typed into a session that asks something (its answer, most likely): read again once it is
   * quiet, and once more a moment later, so "Needs you" goes as soon as the question has.
   */
  typed(sessionId: string, now = Date.now()): void {
    if (!this.ctx.asking.has(sessionId)) return;
    this.drawn.add(sessionId);
    this.typedAt.set(sessionId, now);
  }

  /** What a running session's screen waits for now, read fresh (for a prompt about to be sent). */
  waitsForKey(sessionId: string): string | undefined {
    const s = this.ctx.sessions.get(sessionId);
    if (!s || s.status !== 'running' || s.external || isTerminal(s.provider) || !this.ctx.online(s.deviceId)) return undefined;
    const t = this.ctx.terminals.get(sessionId);
    return t ? waitingForKey(plainScreen(t.buffer.tail(SCREEN_TAIL), 40)) : undefined;
  }

  /** Reads the quiet terminals that drew something. `now` is for tests. */
  check(now = Date.now()): void {
    for (const [id, at] of this.typedAt) {
      if (now - at < this.settleMs) continue;
      this.typedAt.delete(id);
      if (this.ctx.asking.has(id)) this.drawn.add(id);
    }
    for (const id of this.drawn) {
      const t = this.ctx.terminals.get(id);
      if (t && now - t.outputAt < this.quietMs) continue;
      this.drawn.delete(id);
      const asked = this.waitsForKey(id);
      this.set(id, asked);
      if (!asked) this.onAnswered(id);
    }
  }

  private set(id: string, asked: string | undefined): void {
    const was = this.ctx.asking.get(id);
    if (asked === was) return;
    if (asked) this.ctx.asking.set(id, asked);
    else this.ctx.asking.delete(id);
    this.ctx.changes.session(id);
  }

  /** A device went: its sessions no longer wait on anyone here. */
  deviceGone(deviceId: string): void {
    for (const id of [...this.ctx.asking.keys()]) if (this.ctx.sessions.get(id)?.deviceId === deviceId) this.set(id, undefined);
  }

  close(): void {
    clearInterval(this.timer);
  }
}
