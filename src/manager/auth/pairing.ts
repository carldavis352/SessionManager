// The pairing codes the owner made and has not used yet. Only a hash of each is kept, in memory (a
// code lives minutes; a restart simply means making a new one). A code is good once: the socket
// that brings it takes it, whether or not the computer then finishes joining. Wrong codes are
// counted per address and overall, so the 80 bits cannot be guessed at speed either way.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DEFAULT_PAIRING_MINUTES, MAX_PAIRING_MINUTES, PAIRING_PREFIX, cleanDeviceName, formatCode, normalizeCode } from '../../shared/pairing.ts';

/** Wrong codes allowed from one address in the window, and from every address together. */
const WRONG_PER_ADDRESS = 5;
const WRONG_OVERALL = 30;
const WINDOW_MS = 15 * 60_000;
/** Codes waiting at once, at most. */
const MAX_CODES = 20;

const hashOf = (plain: string) => createHash('sha256').update(plain).digest('hex');

export interface PairingInfo {
  id: string;
  /** What the owner called the computer it is for, if anything. */
  name?: string;
  expiresAt: string;
}

export type Redeemed = { ok: PairingInfo } | { refused: 'wrong' | 'too many' };

export class PairingCodes {
  private codes = new Map<string, PairingInfo & { expires: number }>();
  private wrong = new Map<string, number[]>();
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** A new code, shown to the owner once; only its hash is kept. */
  create(options: { name?: unknown; minutes?: number } = {}): PairingInfo & { code: string } {
    this.prune();
    if (this.codes.size >= MAX_CODES) throw new Error(`There are ${MAX_CODES} codes waiting already: use or cancel one first`);
    if (options.name !== undefined && options.name !== '' && !cleanDeviceName(options.name)) {
      throw new Error('A name is letters, digits, spaces, dots and dashes, at most 40');
    }
    const minutes = Math.min(Math.max(Math.round(options.minutes ?? DEFAULT_PAIRING_MINUTES), 1), MAX_PAIRING_MINUTES);
    const code = formatCode(randomBytes(10));
    const expires = this.now() + minutes * 60_000;
    const name = cleanDeviceName(options.name);
    const info = { id: randomUUID(), ...(name ? { name } : {}), expiresAt: new Date(expires).toISOString() };
    this.codes.set(hashOf(normalizeCode(code)!), { ...info, expires });
    return { ...info, code };
  }

  list(): PairingInfo[] {
    this.prune();
    return [...this.codes.values()].map(({ id, name, expiresAt }) => ({ id, ...(name ? { name } : {}), expiresAt }));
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

  /** Takes a code: good once, before it runs out, and only while the address has tries left. */
  redeem(token: string, address = 'unknown'): Redeemed {
    const now = this.now();
    this.prune();
    const recent = (key: string) => (this.wrong.get(key) ?? []).filter(t => now - t < WINDOW_MS);
    if (recent(address).length >= WRONG_PER_ADDRESS || recent('*').length >= WRONG_OVERALL) return { refused: 'too many' };
    const plain = normalizeCode(token.slice(PAIRING_PREFIX.length));
    const hash = plain ? hashOf(plain) : '';
    const found = plain ? this.codes.get(hash) : undefined;
    if (!found) {
      for (const key of [address, '*']) this.wrong.set(key, [...recent(key), now]);
      return { refused: 'wrong' };
    }
    this.codes.delete(hash);
    const { id, name, expiresAt } = found;
    return { ok: { id, ...(name ? { name } : {}), expiresAt } };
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
