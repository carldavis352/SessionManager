// A limit on requests a minute for each key (an address, a connection): fixed one-minute windows,
// counted in memory. A key over its limit is told when to try again.

const WINDOW_MS = 60_000;
/** Keys remembered at most; past that, windows that ended are forgotten. */
const MAX_KEYS = 20_000;

export class RateLimiter {
  private perMinute: number;
  private now: () => number;
  private windows = new Map<string, { start: number; count: number }>();

  constructor(perMinute: number, now: () => number = Date.now) {
    this.perMinute = perMinute;
    this.now = now;
  }

  /** Counts one request; how many seconds to wait when it is over the limit. */
  take(key: string): { ok: true } | { ok: false; retryAfter: number } {
    const now = this.now();
    let w = this.windows.get(key);
    if (!w || now - w.start >= WINDOW_MS) {
      if (this.windows.size >= MAX_KEYS) this.forgetEnded(now);
      w = { start: now, count: 0 };
      this.windows.set(key, w);
    }
    w.count++;
    return w.count <= this.perMinute ? { ok: true } : { ok: false, retryAfter: Math.max(1, Math.ceil((w.start + WINDOW_MS - now) / 1000)) };
  }

  private forgetEnded(now: number): void {
    for (const [key, w] of this.windows) if (now - w.start >= WINDOW_MS) this.windows.delete(key);
    // Still full (a flood from many addresses): start over rather than grow without end.
    if (this.windows.size >= MAX_KEYS) this.windows.clear();
  }
}
