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

test('a code is good once, runs out, can be cancelled, and is never listed', async () => {
  let now = 1_000_000;
  const codes = new PairingCodes(() => now);
  const a = codes.create({ name: 'pi-kitchen' });
  assert.deepEqual(codes.list(), [{ id: a.id, name: 'pi-kitchen', expiresAt: a.expiresAt }]);
  assert.ok(!JSON.stringify(codes.list()).includes(a.code.slice(0, 4) + a.code.slice(5, 9)));
  assert.deepEqual(await codes.redeem(bearer(a.code), '100.64.0.10'), { ok: { id: a.id, name: 'pi-kitchen', expiresAt: a.expiresAt } });
  assert.deepEqual(await codes.redeem(bearer(a.code), '100.64.0.10'), { refused: 'wrong' }, 'used once already');
  const b = codes.create({ minutes: 15 });
  now += 15 * 60_000;
  assert.deepEqual(await codes.redeem(bearer(b.code), '100.64.0.11'), { refused: 'wrong' }, 'ran out');
  const c = codes.create();
  assert.ok(codes.cancel(c.id));
  assert.deepEqual(await codes.redeem(bearer(c.code), '100.64.0.12'), { refused: 'wrong' }, 'cancelled');
  assert.throws(() => codes.create({ name: 'no/slashes' }), /letters, digits/);
  assert.throws(() => codes.create({ deviceId: '../x' }), /device id/);
  assert.equal(codes.create({ deviceId: 'dev-1' }).deviceId, 'dev-1', 'a re-pairing code names its computer');
});

test('past the limits every try waits its turn, one at a time, but a right code is still taken', async () => {
  const codes = new PairingCodes(Date.now, 40);
  const good = codes.create({ minutes: 60 });
  const guess = `${PAIRING_PREFIX}${'0'.repeat(16)}`;
  for (let i = 0; i < 5; i++) assert.deepEqual(await codes.redeem(guess, '127.0.0.1'), { refused: 'wrong' });
  // Behind tailscale serve every client is 127.0.0.1: a guesser there must not lock the owner out.
  const started = Date.now();
  const [wrong, right] = await Promise.all([codes.redeem(guess, '127.0.0.1'), codes.redeem(bearer(good.code), '127.0.0.1')]);
  assert.deepEqual(wrong, { refused: 'wrong' });
  assert.ok('ok' in right, 'the right code is taken, only later');
  assert.ok(Date.now() - started >= 75, 'two tries past the limit took two turns');
});

test('the join commands never hold the code, quote what needs it, and never pipe a download into a shell', () => {
  const c = joinCommands('https://manager.example.ts.net:7443', 'pi kitchen', '1.4.0');
  assert.equal(c.windows, "session-manager worker join https://manager.example.ts.net:7443 --name 'pi kitchen'");
  assert.match(c.linux, /raw\.githubusercontent\.com\/[\w-]+\/SessionManager\/v1\.4\.0\/deploy\/install\.sh/);
  assert.match(c.linux, /bash install-session-manager\.sh worker https:\/\/manager\.example\.ts\.net:7443 --name 'pi kitchen' --version v1\.4\.0$/);
  assert.ok(!/\|\s*(ba)?sh/.test(c.linux));
  const dev = joinCommands('http://100.64.0.10:7400', undefined, '0.0.0-development');
  assert.ok(!dev.linux.includes('--version') && dev.linux.includes('/master/deploy/install.sh'));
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
    assert.equal(typeof made.json.version, 'string', 'the manager says which version it is, for the join commands');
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

test('one code makes one token for one computer: more hellos on its link name no other, and get nothing more', async () => {
  const s = await startServer();
  try {
    const code = (await s.api('POST', '/api/access/pairing', {})).json.code as string;
    const link = await connect(s.port, bearer(code));
    const hello = (id: string) => link.ws!.send(JSON.stringify({ type: 'hello', device: device({ id, name: id }), sessions: [] }));
    hello('dev-new');
    hello('dev-new');
    await until(() => link.received.some(m => m.type === 'enrolled'));
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(link.received.filter(m => m.type === 'enrolled').length, 1, 'issued once');
    hello('dev-other');
    await new Promise(resolve => link.ws!.once('close', resolve));
    assert.equal(s.hub.ctx.deviceTokens.enrolled('dev-other'), false, 'no token for a second device');
    assert.deepEqual(s.hub.ctx.deviceTokens.list().map(d => d.deviceId), ['dev-new']);
  } finally {
    await s.close();
  }
});

test('a plain code cannot take over a known computer that is offline: it waits for the owner; a re-pair code for it may', async () => {
  const s = await startServer();
  try {
    // An enrolled computer, offline now; its token must keep working.
    const kept = s.hub.ctx.deviceTokens.issue('dev-known');
    const code = (await s.api('POST', '/api/access/pairing', {})).json.code as string;
    const link = await connect(s.port, bearer(code));
    link.ws!.send(JSON.stringify({ type: 'hello', device: device({ id: 'dev-known', name: 'workstation' }), sessions: [] }));
    await until(() => s.hub.state().pendingDevices?.length === 1);
    assert.equal(s.hub.state().pendingDevices![0]!.known, true);
    assert.ok(!link.received.some(m => m.type === 'enrolled'));
    assert.equal(s.hub.ctx.deviceTokens.verify(kept), 'dev-known', 'its token still works');
    link.ws!.close();

    // Re-pairing: only for an id the manager knows, and that code serves that computer alone.
    assert.equal((await s.api('POST', '/api/access/pairing', { deviceId: 'dev-unknown' })).status, 404);
    const repair = (await s.api('POST', '/api/access/pairing', { deviceId: 'dev-known' })).json.code as string;
    const wrong = await connect(s.port, bearer(repair));
    wrong.ws!.send(JSON.stringify({ type: 'hello', device: device({ id: 'dev-else', name: 'laptop' }), sessions: [] }));
    await new Promise(resolve => wrong.ws!.once('close', resolve));
    assert.ok(!wrong.received.some(m => m.type === 'enrolled'));
    const again = (await s.api('POST', '/api/access/pairing', { deviceId: 'dev-known' })).json.code as string;
    const right = await connect(s.port, bearer(again));
    right.ws!.send(JSON.stringify({ type: 'hello', device: device({ id: 'dev-known', name: 'workstation' }), sessions: [] }));
    await until(() => right.received.some(m => m.type === 'enrolled'));
    right.ws!.close();
  } finally {
    await s.close();
  }
});

test('over the socket, guessing is slowed past the limit, and the right code still gets in', async () => {
  const s = await startServer();
  try {
    const statuses: (number | undefined)[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await connect(s.port, `${PAIRING_PREFIX}${'0'.repeat(16)}`)).status);
    assert.deepEqual(statuses, [401, 401, 401, 401, 401, 401]);
    const good = (await s.api('POST', '/api/access/pairing', {})).json.code as string;
    const started = Date.now();
    const joined = await connect(s.port, bearer(good));
    assert.ok(joined.ws, 'taken');
    assert.ok(Date.now() - started >= 900, 'after waiting its turn');
    joined.ws!.close();
  } finally {
    await s.close();
  }
});
