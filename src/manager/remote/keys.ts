// The keys remote access tokens are signed with (Ed25519, "EdDSA"), and the tokens themselves:
// short-lived JWTs for one resource (the /mcp address) from one issuer (the public address).
//
// The keys are made when remote access is turned on and kept in a folder of their own in the data
// folder (remote/keys.json), for this account only: the folder 0700 and the file 0600, and on
// Windows the folder's access list given to this account alone. The first key signs; the one before it still verifies
// (tokens live at most an hour), so rotating does not cut off connections mid-use.
//
// Verifying trusts nothing the token says about how to check it: the algorithm must be EdDSA
// (never "none", never HS256 with a public key as its secret), the key is looked up by its id
// among this manager's own, and issuer, audience and lifetime are all checked.
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ensurePrivateDir, writeJsonAtomic } from '../../shared/files.ts';
import { restrictToUser } from '../../worker/sessiontools.ts';

export interface StoredKey {
  kid: string;
  alg: 'EdDSA';
  createdAt: string;
  /** PKCS#8 PEM. */
  privateKey: string;
  /** SPKI PEM. */
  publicKey: string;
}

/** The longest an access token may live. */
export const MAX_TOKEN_SECONDS = 3600;
/** How far a clock may be off before a token issued "in the future" is refused. */
const SKEW_SECONDS = 60;
const PART = /^[A-Za-z0-9_-]+$/;

export const keysPath = (dataDir: string): string => join(dataDir, 'remote', 'keys.json');

/** How a folder is made this account's alone: on Windows by its access list (icacls); elsewhere 0700 is enough. */
export type Restrict = (folder: string) => Promise<void>;
export const restrictFolder: Restrict = folder => (process.platform === 'win32' ? restrictToUser(folder) : Promise.resolve());

export function newKey(now = new Date()): StoredKey {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    kid: randomUUID(), alg: 'EdDSA', createdAt: now.toISOString(),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

/** The keys in the file: none when there is no file; an error when it is not this app's keys. */
export async function readKeys(path: string): Promise<StoredKey[]> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error(`Cannot read ${path}: ${(e as Error).message}`);
  }
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error(`${path} is not valid JSON: remove it and run \`session-manager remote enable\` again.`); }
  const keys = (value as { keys?: unknown })?.keys;
  if (!Array.isArray(keys) || !keys.every(k => k && typeof k.kid === 'string' && k.alg === 'EdDSA' && typeof k.privateKey === 'string' && typeof k.publicKey === 'string')) {
    throw new Error(`${path} does not hold remote access keys: remove it and run \`session-manager remote enable\` again.`);
  }
  return keys as StoredKey[];
}

/** Writes the keys, into a folder for this account only (restricted before anything goes in it). */
export async function writeKeys(path: string, keys: StoredKey[], restrict: Restrict = restrictFolder): Promise<void> {
  await ensurePrivateDir(dirname(path));
  await restrict(dirname(path));
  await writeJsonAtomic(path, { keys });
}

/**
 * The keys to use: those in the file, or a new one when there are none. `rotate` puts a new key
 * first and keeps only the one before it. Says whether the file was written.
 */
export async function ensureKeys(path: string, options: { rotate?: boolean; dryRun?: boolean; restrict?: Restrict } = {}): Promise<{ keys: StoredKey[]; written: boolean }> {
  const kept = await readKeys(path);
  if (kept.length && !options.rotate) return { keys: kept, written: false };
  const keys = [newKey(), ...kept.slice(0, 1)];
  if (!options.dryRun) await writeKeys(path, keys, options.restrict);
  return { keys, written: !options.dryRun };
}

export interface AccessClaims {
  iss: string;
  aud: string;
  /** Always "owner": every connection acts for the one owner. */
  sub: string;
  client_id: string;
  scope: string;
  /** The grant (connection) it belongs to: taken back, every token of it is refused. */
  gid: string;
  jti: string;
  iat: number;
  exp: number;
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

function decode(part: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

export type Verified = { ok: true; claims: AccessClaims } | { ok: false; reason: string };

export class KeyRing {
  private signing: { kid: string; key: KeyObject };
  private verifying = new Map<string, KeyObject>();

  constructor(keys: StoredKey[]) {
    const first = keys[0];
    if (!first) throw new Error('No signing key');
    this.signing = { kid: first.kid, key: createPrivateKey(first.privateKey) };
    for (const k of keys) {
      const key = createPublicKey(k.publicKey);
      if (key.asymmetricKeyType !== 'ed25519') throw new Error(`Key ${k.kid} is not an Ed25519 key`);
      this.verifying.set(k.kid, key);
    }
  }

  get kid(): string {
    return this.signing.kid;
  }

  /** An access token with these claims (iat and exp included), signed with the current key. */
  sign(claims: AccessClaims): string {
    if (claims.exp - claims.iat > MAX_TOKEN_SECONDS) throw new Error('An access token lives at most an hour');
    const unsigned = `${encode({ alg: 'EdDSA', typ: 'at+jwt', kid: this.signing.kid })}.${encode(claims)}`;
    return `${unsigned}.${sign(null, Buffer.from(unsigned), this.signing.key).toString('base64url')}`;
  }

  /** The token's claims, if it was signed here, is for this audience from this issuer, and is still good at `now` (seconds). */
  verify(token: string, expect: { issuer: string; audience: string }, now = Math.floor(Date.now() / 1000)): Verified {
    if (token.length > 4096) return { ok: false, reason: 'too long' };
    const parts = token.split('.');
    if (parts.length !== 3 || !parts.every(p => PART.test(p))) return { ok: false, reason: 'not a token' };
    const header = decode(parts[0]!);
    if (!header || header.alg !== 'EdDSA' || header.typ !== 'at+jwt' || 'crit' in header || 'jku' in header || 'jwk' in header || 'x5u' in header) {
      return { ok: false, reason: 'wrong algorithm or type' };
    }
    const key = typeof header.kid === 'string' ? this.verifying.get(header.kid) : undefined;
    if (!key) return { ok: false, reason: 'unknown key' };
    const signature = Buffer.from(parts[2]!, 'base64url');
    if (signature.length !== 64 || !verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), key, signature)) return { ok: false, reason: 'bad signature' };
    const c = decode(parts[1]!);
    if (!c) return { ok: false, reason: 'unreadable claims' };
    if (c.iss !== expect.issuer) return { ok: false, reason: 'wrong issuer' };
    if (c.aud !== expect.audience) return { ok: false, reason: 'wrong audience' };
    if (typeof c.exp !== 'number' || typeof c.iat !== 'number') return { ok: false, reason: 'no lifetime' };
    if (c.exp <= now) return { ok: false, reason: 'expired' };
    if (c.iat > now + SKEW_SECONDS || c.exp - c.iat > MAX_TOKEN_SECONDS) return { ok: false, reason: 'bad lifetime' };
    if (typeof c.nbf === 'number' && c.nbf > now + SKEW_SECONDS) return { ok: false, reason: 'not yet valid' };
    for (const k of ['sub', 'client_id', 'scope', 'gid', 'jti'] as const) if (typeof c[k] !== 'string') return { ok: false, reason: `no ${k}` };
    return { ok: true, claims: c as unknown as AccessClaims };
  }
}
