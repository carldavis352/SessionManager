// A limit on requests a minute for each key (an address, a connection): fixed one-minute windows,
// counted in memory. A key over its limit is told when to try again. Windows that ended are swept
// on a timer; when there are too many keys even so (a flood from many addresses), the oldest
// windows go first, so a flood never resets everyone's count at once.

const WINDOW_MS = 60_000;
/** Keys remembered at most. */
const MAX_KEYS = 20_000;
/** Longer keys are cut: a key is never more than this much memory. */
const MAX_KEY = 120;

/**
 * The key for a client address: an IPv4 address as it is, an IPv6 address by its /64 (one
 * customer's network: rotating through it does not escape the limit).
 */
export function addressKey(address: string): string {
  const a = address.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (v4) return v4[1]!;
  if (!a.includes(':') || !/^[0-9a-f:]+$/.test(a)) return a.slice(0, 64);
  const [head = '', tail = ''] = a.split('::');
  const left = head ? head.split(':') : [];
  const right = a.includes('::') ? (tail ? tail.split(':') : []) : [];
  const groups = a.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

export class RateLimiter {
  private perMinute: number;
  private now: () => number;
  private windows = new Map<string, { start: number; count: number }>();
  private timer: ReturnType<typeof setInterval>;

  constructor(perMinute: number, now: () => number = Date.now) {
    this.perMinute = perMinute;
    this.now = now;
    this.timer = setInterval(() => this.sweep(), WINDOW_MS);
    this.timer.unref();
  }

  /** Counts one request; how many seconds to wait when it is over the limit. */
  take(given: string): { ok: true } | { ok: false; retryAfter: number } {
    const key = given.slice(0, MAX_KEY);
    const now = this.now();
    let w = this.windows.get(key);
    if (!w || now - w.start >= WINDOW_MS) {
      this.windows.delete(key);
      // Full: the oldest windows make room (a Map keeps the order they were started in).
      for (const old of this.windows.keys()) {
        if (this.windows.size < MAX_KEYS) break;
        this.windows.delete(old);
      }
      w = { start: now, count: 0 };
      this.windows.set(key, w);
    }
    w.count++;
    return w.count <= this.perMinute ? { ok: true } : { ok: false, retryAfter: Math.max(1, Math.ceil((w.start + WINDOW_MS - now) / 1000)) };
  }

  get size(): number {
    return this.windows.size;
  }

  /** Forgets windows that ended. */
  sweep(): void {
    const now = this.now();
    for (const [key, w] of this.windows) if (now - w.start >= WINDOW_MS) this.windows.delete(key);
  }

  stop(): void {
    clearInterval(this.timer);
  }
}
