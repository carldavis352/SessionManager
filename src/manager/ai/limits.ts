// Who may spend the manager's AI, and how much. Every model call is counted: against the token it
// came with (an AI app or a session's tools each have a budget of their own), against the owner's
// own budget, or against the manager's background work (automatic summaries, re-learning agy's
// format). No token can use the whole of it: a few concurrent calls are kept free for the owner.

export interface Who {
  /** What the budget is kept under: "owner", "ai:<id>", "session:<id>", or "system". */
  key: string;
  owner?: boolean;
}

export const OWNER: Who = { key: 'owner', owner: true };
export const SYSTEM: Who = { key: 'system' };

export interface Budget {
  perHour: number;
  perDay: number;
}

export interface Limits {
  /** Each token (an AI app, a session's tools). */
  token: Budget;
  /** The owner, signed in on the page or with the dashboard token. */
  owner: Budget;
  /** The manager's own background work. */
  system: Budget;
  /** Calls running at once, in all; the owner may use all of them, anyone else all but one, and a token one at a time. */
  concurrent: number;
}

export const DEFAULT_LIMITS: Limits = {
  token: { perHour: 10, perDay: 50 },
  owner: { perHour: 120, perDay: 600 },
  system: { perHour: 30, perDay: 200 },
  concurrent: 4,
};

/** Over a budget, or too many at once: the answer is "wait" (429). */
export class LimitError extends Error {
  readonly status = 429;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export class Limiter {
  limits: Limits;
  private calls = new Map<string, number[]>();
  private running = new Map<string, number>();
  private active = 0;
  private now: () => number;

  constructor(limits: Limits = DEFAULT_LIMITS, now: () => number = Date.now) {
    this.limits = limits;
    this.now = now;
  }

  private budget(who: Who): Budget {
    return who.owner ? this.limits.owner : who.key === SYSTEM.key ? this.limits.system : this.limits.token;
  }

  /** Counts one model call for `who` and returns what to call when it is over; throws LimitError when it may not run now. */
  enter(who: Who): () => void {
    const now = this.now();
    const budget = this.budget(who);
    const times = (this.calls.get(who.key) ?? []).filter(t => now - t < DAY);
    const hour = times.filter(t => now - t < HOUR).length;
    if (hour >= budget.perHour) throw new LimitError(`${who.owner ? 'The AI has been asked' : 'This token has used the AI'} ${hour} times in the last hour, the most allowed: try again later.`);
    if (times.length >= budget.perDay) throw new LimitError(`${who.owner ? 'The AI has been asked' : 'This token has used the AI'} ${times.length} times in the last day, the most allowed: try again tomorrow.`);
    const mine = this.running.get(who.key) ?? 0;
    if (!who.owner && (mine >= 1 || this.active >= this.limits.concurrent - 1)) throw new LimitError('The AI is busy with other requests: try again in a moment.');
    if (who.owner && this.active >= this.limits.concurrent) throw new LimitError('The AI is busy with other requests: try again in a moment.');
    times.push(now);
    this.calls.set(who.key, times);
    this.running.set(who.key, mine + 1);
    this.active++;
    // Keys that have not called for a day are forgotten.
    if (this.calls.size > 200) for (const [key, list] of this.calls) if (!list.some(t => now - t < DAY)) this.calls.delete(key);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.active--;
      const left = (this.running.get(who.key) ?? 1) - 1;
      if (left > 0) this.running.set(who.key, left); else this.running.delete(who.key);
    };
  }

  /** Calls counted for `who` in the last hour and day. */
  used(who: Who): { hour: number; day: number } {
    const now = this.now();
    const times = (this.calls.get(who.key) ?? []).filter(t => now - t < DAY);
    return { hour: times.filter(t => now - t < HOUR).length, day: times.length };
  }
}
