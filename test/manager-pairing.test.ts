// Pairing codes: short, single-use, run out, kept only as hashes, made only by the owner, and
// limited in how often a wrong one may be tried. A worker that brings a good one is given its own
// token at once over the socket, without waiting in the approval list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { PairingCodes } from '../src/manager/auth/pairing.ts';
import { CODE_ALPHABET, PAIRING_PREFIX, formatCode, joinCommands, normalizeCode, parseMinutes } from '../src/shared/pairing.ts';
import type { ManagerMessage } from '../src/shared/protocol/index.ts';
import { device, until } from './manager-helpers.ts';
import { WORKER_TOKEN, signIn, socketWorker, startServer } from './manager-server-helpers.ts';

const CODE = /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/;
const bearer = (code: string) => `${PAIRING_PREFIX}${normalizeCode(code)}`;

test('a code is 16 characters of Crockford base32 in four groups, read back however it is typed', () => {
  assert.equal(CODE_ALPHABET.length, 32);
  assert.equal(formatCode(new Uint8Array(10)), '0000-0000-0000-0000');
  assert.equal(formatCode(new Uint8Array(10).fill(255)), 'ZZZZ-ZZZZ-ZZZZ-ZZZZ');
  const codes = new Set(Array.from({ length: 50 }, () => new PairingCodes().create().code));
  assert.equal(codes.size, 50);
  for (const code of codes) assert.match(code, CODE);
  assert.equal(normalizeCode('abcd-efgh-jkmn-pqrs'), 'ABCDEFGHJKMNPQRS');
  assert.equal(normalizeCode(' ABCD EFGH JKMN PQRS '), 'ABCDEFGHJKMNPQRS');
  assert.equal(normalizeCode('OOOO-IIII-LLLL-0000'), '0000111111110000', 'O is 0; I and L are 1');
  assert.equal(normalizeCode('ABCD-EFGH-JKMN-PQR'), undefined);
  assert.equal(normalizeCode('ABCD-EFGH-JKMN-PQRU'), undefined, 'U is not in the alphabet');
  assert.deepEqual([parseMinutes('15m'), parseMinutes('2h'), parseMinutes('30'), parseMinutes('0'), parseMinutes('25h'), parseMinutes('soon')], [15, 120, 30, undefined, undefined, undefined]);
});

test('a code is good once, runs out, can be cancelled, and is never listed', () => {
  let now = 1_000_000;
  const codes = new PairingCodes(() => now);
  const a = codes.create({ name: 'pi-kitchen' });
  assert.deepEqual(codes.list(), [{ id: a.id, name: 'pi-kitchen', expiresAt: a.expiresAt }]);
  assert.ok(!JSON.stringify(codes.list()).includes(a.code.slice(0, 4) + a.code.slice(5, 9)));
  assert.deepEqual(codes.redeem(bearer(a.code), '100.64.0.10'), { ok: { id: a.id, name: 'pi-kitchen', expiresAt: a.expiresAt } });
  assert.deepEqual(codes.redeem(bearer(a.code), '100.64.0.10'), { refused: 'wrong' }, 'used once already');
  const b = codes.create({ minutes: 15 });
  now += 15 * 60_000;
  assert.deepEqual(codes.redeem(bearer(b.code), '100.64.0.11'), { refused: 'wrong' }, 'ran out');
  const c = codes.create();
  assert.ok(codes.cancel(c.id));
  assert.deepEqual(codes.redeem(bearer(c.code), '100.64.0.12'), { refused: 'wrong' }, 'cancelled');
  assert.throws(() => codes.create({ name: 'no/slashes' }), /letters, digits/);
});

test('wrong codes are limited per address and overall, so a good one cannot be found by guessing', () => {
  let now = 0;
  const codes = new PairingCodes(() => now);
  const good = codes.create({ minutes: 60 });
  const guess = `${PAIRING_PREFIX}${'0'.repeat(16)}`;
  for (let i = 0; i < 5; i++) assert.deepEqual(codes.redeem(guess, '100.64.0.20'), { refused: 'wrong' });
  assert.deepEqual(codes.redeem(bearer(good.code), '100.64.0.20'), { refused: 'too many' }, 'even the right code, from that address');
  // From elsewhere the right one still works, until the overall limit is reached.
  for (let i = 0; i < 25; i++) codes.redeem(guess, `100.64.1.${i}`);
  assert.deepEqual(codes.redeem(bearer(good.code), '100.64.0.21'), { refused: 'too many' });
  now += 15 * 60_000;
  assert.ok('ok' in codes.redeem(bearer(good.code), '100.64.0.20'), 'the window passes');
});

test('the join commands quote what needs it and never pipe a download into a shell', () => {
  const c = joinCommands('http://manager.example.ts.net:7400', 'ABCD-EFGH-JKMN-PQRS', 'pi kitchen');
  assert.equal(c.windows, "session-manager worker join http://manager.example.ts.net:7400 ABCD-EFGH-JKMN-PQRS --name 'pi kitchen'");
  assert.match(c.linux, /bash install-session-manager\.sh worker http:\/\/manager\.example\.ts\.net:7400 ABCD-EFGH-JKMN-PQRS --name 'pi kitchen'$/);
  assert.ok(!/\|\s*(ba)?sh/.test(c.linux));
});

/** Opens the worker socket with a token; the status it was refused with, or the open socket. */
function connect(port: number, token: string): Promise<{ status?: number; ws?: WebSocket; received: ManagerMessage[] }> {
  return new Promise(resolve => {
    const received: ManagerMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/worker`, { headers: { authorization: `Bearer ${token}` }, perMessageDeflate: false });
    ws.on('message', raw => received.push(JSON.parse(String(raw))));
    ws.on('unexpected-response', (_q, res) => resolve({ status: res.statusCode, received }));
    ws.on('error', () => {});
    ws.on('open', () => resolve({ ws, received }));
  });
}

test('over the API and the socket: only the owner makes codes; a good one joins at once, once', async () => {
  const s = await startServer();
  try {
    const owner = { cookie: await signIn(s.base), origin: s.base };
    const ai = (await s.api('POST', '/api/access/tokens', { name: 'Helper app' }, false, owner)).json.token as string;
    assert.equal((await s.api('POST', '/api/access/pairing', {}, ai)).status, 403, 'an AI app cannot add computers');
    assert.equal((await s.api('POST', '/api/access/pairing', { minutes: 0 })).status, 400);
    const made = await s.api('POST', '/api/access/pairing', { name: 'pi-kitchen', minutes: 15 });
    assert.equal(made.status, 201);
    assert.match(made.json.code, CODE);
    const listed = await s.api('GET', '/api/access/pairing');
    assert.deepEqual(listed.json.codes.map((c: { name: string }) => c.name), ['pi-kitchen']);
    assert.ok(!listed.text.includes(made.json.code));

    // The code joins: the token comes at once, and the computer is never listed as waiting.
    const joined = await connect(s.port, bearer(made.json.code));
    assert.ok(joined.ws);
    const pi = device({ id: 'dev-pi', name: 'pi-kitchen' });
    joined.ws!.send(JSON.stringify({ type: 'hello', device: pi, sessions: [] }));
    await until(() => joined.received.some(m => m.type === 'enrolled'));
    assert.equal(s.hub.state().pendingDevices, undefined);
    const token = (joined.received.find(m => m.type === 'enrolled') as { token: string }).token;
    assert.equal(s.hub.ctx.deviceTokens.verify(token), 'dev-pi');
    joined.ws!.send(JSON.stringify({ type: 'enrolledAck', deviceId: 'dev-pi' }));
    await until(() => s.hub.state().devices.some(d => d.id === 'dev-pi' && d.connected));
    assert.deepEqual((await s.api('GET', '/api/access/pairing')).json.codes, [], 'used up');
    joined.ws!.close();

    // Used once: refused. A code for another computer cannot take over one online with its own token.
    assert.equal((await connect(s.port, bearer(made.json.code))).status, 401);
    const live = await socketWorker(s.port, device({ id: 'dev-live', name: 'workstation' }));
    const other = (await s.api('POST', '/api/access/pairing', {})).json.code as string;
    const impostor = await connect(s.port, bearer(other));
    impostor.ws!.send(JSON.stringify({ type: 'hello', device: device({ id: 'dev-live', name: 'workstation' }), sessions: [] }));
    await new Promise(resolve => impostor.ws!.once('close', resolve));
    assert.equal(live.state.closed, false);
    assert.ok(!impostor.received.some(m => m.type === 'enrolled'));

    // Cancelled by the owner: refused. The shared token still works as before, waiting for approval.
    const cancelled = (await s.api('POST', '/api/access/pairing', {})).json;
    assert.equal((await s.api('DELETE', `/api/access/pairing/${cancelled.id}`)).status, 200);
    assert.equal((await connect(s.port, bearer(cancelled.code))).status, 401);
    const waiting = await socketWorker(s.port, device({ id: 'dev-3', name: 'laptop' }), [], undefined, WORKER_TOKEN);
    await until(() => s.hub.state().pendingDevices?.length === 1);
    waiting.close();
    live.close();
  } finally {
    await s.close();
  }
});

test('over the socket, an address that keeps guessing is told to wait (429)', async () => {
  const s = await startServer();
  try {
    const statuses: (number | undefined)[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await connect(s.port, `${PAIRING_PREFIX}${'0'.repeat(16)}`)).status);
    assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429]);
    const good = (await s.api('POST', '/api/access/pairing', {})).json.code as string;
    assert.equal((await connect(s.port, bearer(good))).status, 429);
  } finally {
    await s.close();
  }
});
