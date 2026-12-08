// Tokens the manager makes, besides the dashboard token in manager.json: a browser's sign-in (by
// the owner's password), an AI app's connection to the session tools, and one session's, made for
// its worker when the owner gives it the tools on its page.
//
// Each is a JWT (HS256, signed with a secret kept in the database) naming its listing. Every
// listing is kept in the database so the owner sees them and can take any one back: a token whose
// listing is gone is refused, however well it is signed.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { AccessToken, AccessTokenKind, ToolAccess } from '../../shared/protocol/index.ts';
import { isFullAccess } from '../../shared/protocol/index.ts';
import type { SettingsStore, TokenStore } from '../store/misc.ts';
import { safeEqual } from './compare.ts';

/**
 * What a request was let in with. A session's tools may reach less than everything (`access`);
 * `remote`: an AI app over remote access, calling the routes in-process.
 */
export type Grant =
  | { kind: 'master' }
  | { kind: AccessTokenKind; id: string; name: string; sessionId?: string; deviceId?: string; access?: ToolAccess; remote?: boolean };

export const NAME_MAX = 40;
/** How long a browser stays signed in (the cookie lasts as long). AI tokens last until taken back. */
export const BROWSER_DAYS = 90;
/** A token's last use is written to the database at most this often. */
const NOTE_USE_MS = 5 * 60_000;

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

function decode(part: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

/** "Chrome on Windows", from a browser's User-Agent: enough to tell the owner's devices apart. */
export function browserName(userAgent = ''): string {
  const browser = /Edg\//.test(userAgent) ? 'Edge' : /SamsungBrowser\//.test(userAgent) ? 'Samsung Internet'
    : /Firefox\//.test(userAgent) ? 'Firefox' : /Chrome\//.test(userAgent) ? 'Chrome'
      : /Safari\//.test(userAgent) ? 'Safari' : 'A browser';
  const system = /Android/.test(userAgent) ? 'Android' : /iPhone/.test(userAgent) ? 'iPhone' : /iPad/.test(userAgent) ? 'iPad'
    : /Windows/.test(userAgent) ? 'Windows' : /Mac OS X/.test(userAgent) ? 'Mac' : /Linux|CrOS/.test(userAgent) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
}

export class Tokens {
  private store: TokenStore;
  private settings: SettingsStore;
  private listings = new Map<string, AccessToken>();
  private noted = new Map<string, number>();
  private secret?: Buffer;
  /** Told the id of each token taken back, so connections opened with it are closed at once. */
  readonly onRevoke: ((id: string) => void)[] = [];

  constructor(store: TokenStore, settings: SettingsStore) {
    this.store = store;
    this.settings = settings;
    for (const t of store.list()) this.listings.set(t.id, t);
  }

  /** Makes a browser's sign-in or an AI app's token. It is shown once and kept only as its listing. */
  issue(kind: 'browser' | 'ai', name: unknown): { token: string; info: AccessToken } {
    const label = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
    if (!label) throw new Error('Give it a name, such as "Claude Desktop on laptop".');
    if (label.length > NAME_MAX) throw new Error(`A name has at most ${NAME_MAX} characters.`);
    const now = new Date();
    const info: AccessToken = {
      id: randomUUID(), kind, name: label, createdAt: now.toISOString(),
      ...(kind === 'browser' ? { expiresAt: new Date(now.getTime() + BROWSER_DAYS * 86_400_000).toISOString() } : {}),
    };
    this.store.add(info);
    this.listings.set(info.id, info);
    return { token: this.tokenOf(info), info };
  }

  /** The listing of the token a session's tools use, when the owner gave it them. */
  ofSession(sessionId: string): AccessToken | undefined {
    for (const t of this.listings.values()) if (t.kind === 'session' && t.sessionId === sessionId) return t;
    return undefined;
  }

  /** The sessions given the tools. */
  sessionsWithTools(): Set<string> {
    const ids = new Set<string>();
    for (const t of this.listings.values()) if (t.kind === 'session' && t.sessionId) ids.add(t.sessionId);
    return ids;
  }

  /** The sessions given the tools, each with its token's listing (what they reach is its `access`). */
  toolsBySession(): Map<string, AccessToken> {
    const by = new Map<string, AccessToken>();
    for (const t of this.listings.values()) if (t.kind === 'session' && t.sessionId) by.set(t.sessionId, t);
    return by;
  }

  /**
   * The token a session's tools use: the one it has, else a new one reaching `access` (only its
   * listing is kept). The access of one it has already is changed only by setAccess.
   */
  forSession(sessionId: string, deviceId: string, name: string, access?: ToolAccess): string {
    let info = this.ofSession(sessionId);
    if (!info) {
      info = {
        id: randomUUID(), kind: 'session', name: name.slice(0, NAME_MAX), createdAt: new Date().toISOString(), sessionId, deviceId,
        ...(isFullAccess(access) ? {} : { access }),
      };
      this.store.add(info);
      this.listings.set(info.id, info);
    }
    return this.tokenOf(info);
  }

  /** What a session's token reaches from its next call on; everything (or undefined) is kept as no limit. */
  setAccess(id: string, access: ToolAccess | undefined): boolean {
    const info = this.listings.get(id);
    if (!info || info.kind !== 'session') return false;
    if (isFullAccess(access)) delete info.access;
    else info.access = access;
    this.store.setAccess(id, info.access);
    return true;
  }

  private tokenOf(info: AccessToken): string {
    const payload = {
      // No exp: how long a sign-in lasts is its listing's, which a browser in use extends (slide).
      jti: info.id, kind: info.kind, iat: Math.floor(Date.parse(info.createdAt) / 1000),
    };
    const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}`;
    return `${unsigned}.${this.sign(unsigned)}`;
  }

  /** What this token lets in, if anything: signed here, not expired, and still listed. */
  verify(token: string): Grant | undefined {
    if (token.length > 2048) return undefined;
    const parts = token.split('.');
    if (parts.length !== 3 || !safeEqual(this.sign(`${parts[0]}.${parts[1]}`), parts[2]!)) return undefined;
    const header = decode(parts[0]!);
    const payload = decode(parts[1]!);
    if (header?.alg !== 'HS256' || typeof payload?.jti !== 'string') return undefined;
    const info = this.listings.get(payload.jti);
    if (!info || info.kind !== payload.kind) return undefined;
    if (info.expiresAt && Date.parse(info.expiresAt) <= Date.now()) {
      this.revoke(info.id);
      return undefined;
    }
    this.noteUse(info);
    return {
      kind: info.kind, id: info.id, name: info.name, ...(info.sessionId ? { sessionId: info.sessionId } : {}), ...(info.deviceId ? { deviceId: info.deviceId } : {}),
      ...(info.kind === 'session' && info.access ? { access: info.access } : {}),
    };
  }

  /** A browser's sign-in in use runs BROWSER_DAYS from now again (at most once a day). Returns whether it was extended. */
  slide(id: string): boolean {
    const info = this.listings.get(id);
    if (!info || info.kind !== 'browser' || !info.expiresAt) return false;
    const until = Date.now() + BROWSER_DAYS * 86_400_000;
    if (until - Date.parse(info.expiresAt) < 86_400_000) return false;
    info.expiresAt = new Date(until).toISOString();
    this.store.setExpiry(id, info.expiresAt);
    return true;
  }

  /** Takes back every browser's sign-in but `keep` (the password changed). */
  revokeBrowsers(keep?: string): number {
    let n = 0;
    for (const t of [...this.listings.values()]) if (t.kind === 'browser' && t.id !== keep && this.revoke(t.id)) n++;
    return n;
  }

  get(id: string): AccessToken | undefined {
    return this.listings.get(id);
  }

  /** The listings still good, last used first. */
  list(): AccessToken[] {
    const now = Date.now();
    return [...this.listings.values()]
      .filter(t => !t.expiresAt || Date.parse(t.expiresAt) > now)
      .sort((a, b) => (b.lastUsedAt ?? b.createdAt).localeCompare(a.lastUsedAt ?? a.createdAt));
  }

  /** Takes a token back: whatever holds it is refused from then on. */
  revoke(id: string): boolean {
    if (!this.listings.delete(id)) return false;
    this.noted.delete(id);
    this.store.remove(id);
    for (const hook of this.onRevoke) hook(id);
    return true;
  }

  private noteUse(info: AccessToken): void {
    const now = Date.now();
    info.lastUsedAt = new Date(now).toISOString();
    if (now - (this.noted.get(info.id) ?? 0) < NOTE_USE_MS) return;
    this.noted.set(info.id, now);
    this.store.touch(info.id, info.lastUsedAt);
  }

  private sign(unsigned: string): string {
    if (!this.secret) {
      let kept = this.settings.get('access_secret');
      if (!kept) {
        kept = randomBytes(32).toString('base64url');
        this.settings.set('access_secret', kept);
      }
      this.secret = Buffer.from(kept, 'base64url');
    }
    return createHmac('sha256', this.secret).update(unsigned).digest('base64url');
  }
}
