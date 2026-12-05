// How many requests of one kind the worker works on at once. A request that starts a process (a
// fork runs Claude, Check now runs every CLI) or reads much (a whole conversation, a folder search)
// waits for its turn past a few of its kind, and past a bounded line of them is refused, so a burst
// of requests can never start processes or reads without end beside every terminal. One that takes
// too long is answered with an error and gives its turn up, so a stuck one cannot hold the rest.
import type { ManagerMessage } from '../shared/protocol/index.ts';

/** The kinds that are limited, and how many of each run at once. Keystrokes and prompts are never held. */
export const LIMITS: Partial<Record<ManagerMessage['type'], number>> = {
  fork: 1, checkClis: 1, takeover: 1, start: 4, resume: 4, chat: 4, subagents: 4, browse: 4, folders: 4,
  file: 4, doc: 4, terminals: 2, endTerminal: 2, capture: 2, repos: 2, repo: 4,
};

/** How long a limited request may take before it is answered with an error. */
export const TIMEOUT_MS = 120_000;
/**
 * Kinds with their own, longer limit: a fork (5 minutes), Check now (each CLI in turn), and git in a
 * repository (a switch sets changes aside and checks out a tree; a draft runs an AI CLI).
 */
export const TIMEOUTS: Partial<Record<ManagerMessage['type'], number>> = { fork: 6 * 60_000, checkClis: 6 * 60_000, repo: 6 * 60_000 };

/** Requests of one kind that may wait for their turn; more are refused. */
export const MAX_WAITING = 16;

export interface LimiterOptions {
  maxWaiting?: number;
  timeoutMs?: number;
  timeouts?: Partial<Record<string, number>>;
}

export class Limiter {
  private running = new Map<string, number>();
  private waiting = new Map<string, (() => void)[]>();
  private limits: Partial<Record<string, number>>;
  private maxWaiting: number;
  private timeoutMs: number;
  private timeouts: Partial<Record<string, number>>;

  constructor(limits: Partial<Record<string, number>> = LIMITS, options: LimiterOptions = {}) {
    this.limits = limits;
    this.maxWaiting = options.maxWaiting ?? MAX_WAITING;
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    this.timeouts = options.timeouts ?? TIMEOUTS;
  }

  /**
   * Runs `work` when a request of `kind` may; throws at once when too many already wait, and when
   * it has not finished in time (its turn is then given to the next).
   */
  async run<T>(kind: string, work: () => T | Promise<T>): Promise<T> {
    const max = this.limits[kind];
    if (max === undefined) return work();
    const busy = this.running.get(kind) ?? 0;
    if (busy >= max) {
      const line = this.waiting.get(kind) ?? [];
      if (line.length >= this.maxWaiting) throw new Error('This device is busy with requests like this one; try again shortly.');
      this.waiting.set(kind, line);
      // The turn is handed over by the one that finishes: the count stays as it is.
      await new Promise<void>(resolve => line.push(resolve));
    } else {
      this.running.set(kind, busy + 1);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ms = this.timeouts[kind] ?? this.timeoutMs;
    try {
      return await Promise.race([
        Promise.resolve().then(work),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`This took longer than ${Math.round(ms / 1000)} s; it was given up.`)), ms);
          timer.unref?.();
        }),
      ]);
    } finally {
      clearTimeout(timer);
      const next = this.waiting.get(kind)?.shift();
      if (next) next();
      else this.running.set(kind, (this.running.get(kind) ?? 1) - 1);
    }
  }
}
