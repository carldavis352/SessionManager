// Remote access tokens: signed with Ed25519 and checked without trusting what the token says about
// how to check it (no "none", no HS256 with the public key as a secret, no foreign key), for this
// issuer and audience only, within its lifetime; and keys that rotate without cutting anyone off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AccessClaims, StoredKey } from '../src/manager/remote/keys.ts';
import { KeyRing, ensureKeys, keysPath, newKey, readKeys } from '../src/manager/remote/keys.ts';

const ISSUER = 'https://session.example.com';
const AUDIENCE = `${ISSUER}/mcp`;
const NOW = 1_800_000_000;
const expect = { issuer: ISSUER, audience: AUDIENCE };
const claims = (over: Partial<AccessClaims> = {}): AccessClaims => ({
  iss: ISSUER, aud: AUDIENCE, sub: 'owner', client_id: 'c-1', scope: 'sessions:read', gid: 'g-1', jti: 'j-1', iat: NOW, exp: NOW + 1800, ...over,
});
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

test('a token signed here verifies; one for another issuer, audience or time does not', () => {
  const ring = new KeyRing([newKey()]);
  const token = ring.sign(claims());
  const ok = ring.verify(token, expect, NOW + 10);
  assert.ok(ok.ok && ok.claims.gid === 'g-1');
  assert.deepEqual(ring.verify(ring.sign(claims({ iss: 'https://other.example.com' })), expect, NOW), { ok: false, reason: 'wrong issuer' });
  assert.deepEqual(ring.verify(ring.sign(claims({ aud: `${ISSUER}/other` })), expect, NOW), { ok: false, reason: 'wrong audience' });
  assert.deepEqual(ring.verify(token, expect, NOW + 1800), { ok: false, reason: 'expired' });
  assert.deepEqual(ring.verify(ring.sign(claims({ iat: NOW + 600, exp: NOW + 1200 })), expect, NOW), { ok: false, reason: 'bad lifetime' });
  assert.throws(() => ring.sign(claims({ exp: NOW + 7200 })), /at most an hour/);
});

test('algorithm confusion, "none", tampering and foreign keys are refused', () => {
  const key = newKey();
  const ring = new KeyRing([key]);
  const good = ring.sign(claims());
  const [header, payload, signature] = good.split('.') as [string, string, string];
  // HS256 with the public key as the HMAC secret.
  const hsHeader = b64({ alg: 'HS256', typ: 'at+jwt', kid: key.kid });
  const hs = `${hsHeader}.${payload}.${createHmac('sha256', key.publicKey).update(`${hsHeader}.${payload}`).digest('base64url')}`;
  assert.deepEqual(ring.verify(hs, expect, NOW), { ok: false, reason: 'wrong algorithm or type' });
  // alg none, with and without a signature.
  const noneHeader = b64({ alg: 'none', typ: 'at+jwt', kid: key.kid });
  assert.equal(ring.verify(`${noneHeader}.${payload}.`, expect, NOW).ok, false);
  assert.equal(ring.verify(`${noneHeader}.${payload}.${signature}`, expect, NOW).ok, false);
  // A wider scope written into a signed token.
  const widened = b64(claims({ scope: 'sessions:read sessions:control tasks:write' }));
  assert.deepEqual(ring.verify(`${header}.${widened}.${signature}`, expect, NOW), { ok: false, reason: 'bad signature' });
  // Signed by someone else's key under this key's id.
  const { privateKey } = generateKeyPairSync('ed25519');
  const forged = `${header}.${payload}.${sign(null, Buffer.from(`${header}.${payload}`), privateKey).toString('base64url')}`;
  assert.deepEqual(ring.verify(forged, expect, NOW), { ok: false, reason: 'bad signature' });
  // A key the token brings along, or a key id not this manager's.
  const jwkHeader = b64({ alg: 'EdDSA', typ: 'at+jwt', kid: key.kid, jwk: { kty: 'OKP' } });
  assert.equal(ring.verify(`${jwkHeader}.${payload}.${signature}`, expect, NOW).ok, false);
  assert.deepEqual(new KeyRing([newKey()]).verify(good, expect, NOW), { ok: false, reason: 'unknown key' });
  // Another type of JWT (an ID token, say) is not an access token.
  const idHeader = b64({ alg: 'EdDSA', typ: 'JWT', kid: key.kid });
  assert.equal(ring.verify(`${idHeader}.${payload}.${signature}`, expect, NOW).ok, false);
  assert.equal(ring.verify('not.a.token!', expect, NOW).ok, false);
  assert.equal(ring.verify('x'.repeat(5000), expect, NOW).ok, false);
});

test('keys are made once, kept for this account only, and rotate keeping the one before', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-keys-')));
  try {
    const path = keysPath(dir);
    assert.deepEqual(await readKeys(path), []);
    const dry = await ensureKeys(path, { dryRun: true });
    assert.equal(dry.written, false);
    assert.deepEqual(await readKeys(path), []);
    const made = await ensureKeys(path);
    assert.equal(made.written, true);
    if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal((await ensureKeys(path)).written, false, 'kept, not made again');
    const first = made.keys[0]!;
    const oldToken = new KeyRing(made.keys).sign(claims());

    const rotated = await ensureKeys(path, { rotate: true });
    assert.deepEqual(rotated.keys.map((k: StoredKey) => k.kid).slice(1), [first.kid]);
    const ring = new KeyRing(await readKeys(path));
    assert.notEqual(ring.kid, first.kid, 'new tokens are signed with the new key');
    assert.ok(ring.verify(oldToken, expect, NOW).ok, 'tokens signed before still work for their hour');
    assert.equal(JSON.parse(Buffer.from(ring.sign(claims()).split('.')[0]!, 'base64url').toString()).kid, ring.kid);

    await ensureKeys(path, { rotate: true });
    const twice = new KeyRing(await readKeys(path));
    assert.deepEqual(twice.verify(oldToken, expect, NOW), { ok: false, reason: 'unknown key' }, 'two rotations later it is gone');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
