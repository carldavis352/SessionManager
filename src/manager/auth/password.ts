// The owner's dashboard password: kept as an scrypt hash with a salt of its own, checked with a
// limit on wrong tries (per address, and overall) so it cannot be guessed at speed.
import { randomBytes, scrypt } from 'node:crypto';
import type { SettingsStore } from '../store/misc.ts';
import { safeEqual } from './compare.ts';

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;
/** Wrong tries allowed from one address in the window, and from all addresses together. */
const TRIES_PER_ADDRESS = 10;
const TRIES_OVERALL = 50;
const WINDOW_MS = 10 * 60_000;
/** A wrong try is answered after this, doubling with each more from the same address, up to MAX_DELAY_MS. */
const DELAY_MS = 50;
const MAX_DELAY_MS = 5_000;
/** scrypt cost: about 50 ms a check on a small server. */
const SCRYPT = { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export type PasswordCheck = 'right' | 'wrong' | 'too many';

function hash(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 32, SCRYPT, (e, key) => (e ? reject(e) : resolve(key))));
}

export class Password {
  private settings: SettingsStore;
  /** Wrong tries, by address, as times. */
  private wrong = new Map<string, number[]>();
  private now: () => number;
  private delayMs: number;

  constructor(settings: SettingsStore, now: () => number = Date.now, delayMs = DELAY_MS) {
    this.settings = settings;
    this.now = now;
    this.delayMs = delayMs;
  }

  isSet(): boolean {
    return !!this.settings.get('password');
  }

  async set(password: unknown): Promise<void> {
    if (typeof password !== 'string' || password.length < PASSWORD_MIN) throw new Error(`A password needs at least ${PASSWORD_MIN} characters.`);
    if (password.length > PASSWORD_MAX) throw new Error('That password is too long.');
    const salt = randomBytes(16);
    const key = await hash(password, salt);
    this.settings.set('password', `scrypt:${salt.toString('base64url')}:${key.toString('base64url')}`);
  }

  /**
   * Whether too many wrong tries came lately from this address (refused), and how many from
   * everywhere (slowed down, never refused: the owner's right password always gets through).
   */
  private tally(from: string): { blocked: boolean; overall: number } {
    const now = this.now();
    let overall = 0;
    for (const [address, times] of this.wrong) {
      const recent = times.filter(t => now - t < WINDOW_MS);
      if (recent.length) this.wrong.set(address, recent);
      else this.wrong.delete(address);
      overall += recent.length;
    }
    return { blocked: (this.wrong.get(from)?.length ?? 0) >= TRIES_PER_ADDRESS, overall };
  }

  /**
   * Whether this is the password; refused unchecked after too many wrong tries. Each try counts
   * before it is checked (so tries sent all at once count too), and is taken back only when right.
   * A wrong one is answered after a delay that grows with the wrong ones from that address.
   */
  async check(password: string, from = ''): Promise<PasswordCheck> {
    const { blocked, overall } = this.tally(from);
    if (blocked) return 'too many';
    const at = this.now();
    const times = this.wrong.get(from) ?? [];
    times.push(at);
    this.wrong.set(from, times);
    // Many wrong tries from many addresses: every try waits (counted already), up to MAX_DELAY_MS.
    if (overall >= TRIES_OVERALL) await new Promise(resolve => setTimeout(resolve, Math.min(Math.max(this.delayMs, 1) * 20 * (overall - TRIES_OVERALL + 1), MAX_DELAY_MS)));
    const [kind, salt, key] = (this.settings.get('password') ?? '').split(':');
    if (kind === 'scrypt' && salt && key && password && password.length <= PASSWORD_MAX) {
      const tried = await hash(password, Buffer.from(salt, 'base64url'));
      if (safeEqual(tried.toString('base64url'), key)) {
        const i = times.indexOf(at);
        if (i >= 0) times.splice(i, 1);
        return 'right';
      }
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(this.delayMs * 2 ** Math.max(0, times.length - 1), MAX_DELAY_MS)));
    return 'wrong';
  }
}
