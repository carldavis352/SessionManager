// The pairing codes the owner made and has not used yet. Only a hash of each is kept, in memory (a
// code lives minutes; a restart simply means making a new one). A code is good once: the socket
// that brings it takes it, whether or not the computer then finishes joining. A code may be made
// for one computer already known (re-pairing it); any other code only joins a computer new to the
// manager. Wrong codes are counted per address and overall; past either limit every try (right or
// wrong) waits its turn, one at a time, so a right code still works but guessing cannot go fast.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DEFAULT_PAIRING_MINUTES, MAX_PAIRING_MINUTES, PAIRING_PREFIX, cleanDeviceName, formatCode, normalizeCode } from '../../shared/pairing.ts';

/** Wrong codes from one address in the window, and from every address together, before tries are slowed. */
const WRONG_PER_ADDRESS = 5;
const WRONG_OVERALL = 30;
const WINDOW_MS = 15 * 60_000;
/** Past a limit, each try waits this long after the one before it. */
const SLOW_MS = 1_000;
/** Codes waiting at once, at most. */
const MAX_CODES = 20;
/** A device id as the worker sends it. */
const DEVICE_ID = /^[\w-]{1,80}$/;

const hashOf = (plain: string) => createHash('sha256').update(plain).digest('hex');

export interface PairingInfo {
  id: string;
  /** What the owner called the computer it is for, if anything. */
  name?: string;
  /** Re-pairing: the one known computer this code is for. */
  deviceId?: string;
  expiresAt: string;
}

export type Redeemed = { ok: PairingInfo } | { refused: 'wrong' };

export class PairingCodes {
  private codes = new Map<string, PairingInfo & { expires: number }>();
  private wrong = new Map<string, number[]>();
  private now: () => number;
  private slowMs: number;
  /** Tries past a limit, one after another. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(now: () => number = Date.now, slowMs = SLOW_MS) {
    this.now = now;
    this.slowMs = slowMs;
  }

  /** A new code, shown to the owner once; only its hash is kept. */
  create(options: { name?: unknown; minutes?: number; deviceId?: unknown } = {}): PairingInfo & { code: string } {
    this.prune();
    if (this.codes.size >= MAX_CODES) throw new Error(`There are ${MAX_CODES} codes waiting already: use or cancel one first`);
    if (options.name !== undefined && options.name !== '' && !cleanDeviceName(options.name)) {
      throw new Error('A name is letters, digits, spaces, dots and dashes, at most 40');
    }
    if (options.deviceId !== undefined && (typeof options.deviceId !== 'string' || !DEVICE_ID.test(options.deviceId))) throw new Error('Not a device id');
    const minutes = Math.min(Math.max(Math.round(options.minutes ?? DEFAULT_PAIRING_MINUTES), 1), MAX_PAIRING_MINUTES);
    const code = formatCode(randomBytes(10));
    const expires = this.now() + minutes * 60_000;
    const name = cleanDeviceName(options.name);
    const info: PairingInfo = {
      id: randomUUID(), ...(name ? { name } : {}), ...(typeof options.deviceId === 'string' ? { deviceId: options.deviceId } : {}),
      expiresAt: new Date(expires).toISOString(),
    };
    this.codes.set(hashOf(normalizeCode(code)!), { ...info, expires });
    return { ...info, code };
  }

  list(): PairingInfo[] {
    this.prune();
    return [...this.codes.values()].map(({ expires: _, ...info }) => info);
  }

  cancel(id: string): boolean {
    for (const [hash, c] of this.codes) {
      if (c.id === id) return this.codes.delete(hash);
    }
    return false;
  }

  /** Whether a bearer token is a pairing code's (and so goes through redeem, never the token checks). */
  static isPairing(token: string): boolean {
    return token.startsWith(PAIRING_PREFIX);
  }

  private limited(address: string): boolean {
    const now = this.now();
    const recent = (key: string) => (this.wrong.get(key) ?? []).filter(t => now - t < WINDOW_MS).length;
    return recent(address) >= WRONG_PER_ADDRESS || recent('*') >= WRONG_OVERALL;
  }

  /** Takes a code: good once, before it runs out. Past a limit the answer waits its turn. */
  async redeem(token: string, address = 'unknown'): Promise<Redeemed> {
    if (!this.limited(address)) return this.take(token, address);
    const turn = this.queue.then(() => new Promise(resolve => setTimeout(resolve, this.slowMs)));
    this.queue = turn;
    await turn;
    return this.take(token, address);
  }

  private take(token: string, address: string): Redeemed {
    this.prune();
    const plain = normalizeCode(token.slice(PAIRING_PREFIX.length));
    const hash = plain ? hashOf(plain) : '';
    const found = plain ? this.codes.get(hash) : undefined;
    if (!found) {
      const now = this.now();
      for (const key of [address, '*']) this.wrong.set(key, [...(this.wrong.get(key) ?? []), now]);
      return { refused: 'wrong' };
    }
    this.codes.delete(hash);
    const { expires: _, ...info } = found;
    return { ok: info };
  }

  private prune(): void {
    const now = this.now();
    for (const [hash, c] of this.codes) if (c.expires <= now) this.codes.delete(hash);
    for (const [key, times] of this.wrong) {
      const kept = times.filter(t => now - t < WINDOW_MS);
      if (kept.length) this.wrong.set(key, kept);
      else this.wrong.delete(key);
    }
  }
}
