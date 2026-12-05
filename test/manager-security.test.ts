// Regression tests for the security review of the manager: device enrollment, input that must not
// crash it, what prompts may hold, held tool prompts, the password limiter, Host and Origin checks,
// what AI apps may change, and the sign-in cookie.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import type { IncomingMessage } from 'node:http';
import type { ManagerMessage, WorkerReply } from '../src/shared/protocol/index.ts';
import { clientAddress } from '../src/manager/auth/hosts.ts';
import type { WorkerLink } from '../src/manager/hub/index.ts';
import { device, makeHub, session, sid, until, wait } from './manager-helpers.ts';
import { signIn, socketWorker, startServer } from './manager-server-helpers.ts';

const MENU = ' Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. Yes, and don\'t ask again\r\n   3. No (esc)\r\n';

/** Sends raw bytes over TCP and returns what came back (or '' when the server closed). */
function raw(port: number, request: string): Promise<string> {
  return new Promise(resolve => {
    const socket = connect(port, '127.0.0.1', () => socket.write(request));
    let got = '';
    socket.on('data', d => { got += String(d); });
    socket.on('close', () => resolve(got));
    socket.on('error', () => resolve(got));
    setTimeout(() => socket.destroy(), 1_000);
  });
}

test('the shared worker token enrolls a new device once; it cannot take over an enrolled one', async () => {
  const s = await startServer();
  try {
    const first = await socketWorker(s.port, device(), [session()]);
    await until(() => !!first.enrolled());
    const own = first.enrolled()!;
    assert.match(own, /^smd_/);
    // An impostor with the shared token claiming the same device is refused; the real one stays.
    const impostor = await socketWorker(s.port, device(), []);
    await until(() => impostor.state.closed);
    assert.equal(first.state.closed, false);
    assert.equal(s.hub.state().sessions.length, 1);
    // A device's own token speaks for that device only.
    first.close();
    await until(() => s.hub.state().devices[0]?.connected === false);
    const other = await socketWorker(s.port, device({ id: 'dev-2', name: 'laptop' }), [], undefined, own);
    await until(() => other.state.closed);
    const back = await socketWorker(s.port, device(), [session()], undefined, own);
    await until(() => s.hub.state().devices[0]?.connected === true);
    assert.equal(back.enrolled(), undefined, 'no new token for an enrolled device');
    // Listed under Access, and taken back there: it is cut off, and its token no longer connects.
    const access = await s.api('GET', '/api/access');
    assert.deepEqual(access.json.computers.map((c: { deviceId: string; name: string }) => [c.deviceId, c.name]), [['dev-1', 'workstation']]);
    assert.equal((await s.api('DELETE', '/api/access/computers/dev-1')).status, 200);
    await until(() => back.state.closed);
    await assert.rejects(socketWorker(s.port, device(), [], undefined, own), /401/);
  } finally { await s.close(); }
});

test('malformed addresses and frames are answered or dropped, never crash the manager', async () => {
  const s = await startServer();
  try {
    const host = `Host: 127.0.0.1:${s.port}\r\n`;
    assert.match(await raw(s.port, `GET //[ HTTP/1.1\r\n${host}Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`), /^HTTP\/1\.1 400/);
    assert.match(await raw(s.port, `GET //[ HTTP/1.1\r\n${host}\r\n`), /^HTTP\/1\.1 400/);
    assert.match(await raw(s.port, `GET /api/sessions/%E0%A4%A/screen HTTP/1.1\r\n${host}Authorization: Bearer x\r\n\r\n`), /^HTTP\/1\.1 (400|401)/);
    assert.match(await raw(s.port, 'NOT HTTP AT ALL\r\n\r\n'), /^HTTP\/1\.1 400|^$/);
    const w = await socketWorker(s.port, device(), [session()]);
    for (const frame of ['not json', '{"type":"output"}', '{"type":"hello","device":{"id":"__proto__"}}', '[]', 'null']) w.ws.send(frame);
    w.ws.send(Buffer.from([0, 1, 2, 3]));
    await wait(100);
    assert.equal((await s.api('GET', '/api/state')).status, 200, 'still answering');
    w.close();
  } finally { await s.close(); }
});

test('prompts are text only; a tool\'s may not run a command, keep a memory, or use other slash commands', async () => {
  const hub = makeHub();
  const sent: ManagerMessage[] = [];
  const link: WorkerLink = {
    send: m => {
      sent.push(m);
      if ('requestId' in m) queueMicrotask(() => hub.workerMessage(link, { type: 'reply', requestId: m.requestId, ok: true, ...(m.type === 'start' ? { session: session({ id: sid(5) }) } : {}) } as WorkerReply));
    },
    close: () => {},
  };
  hub.workerMessage(link, { type: 'hello', device: device(), sessions: [session()] });
  hub.workerMessage(link, { type: 'snapshot', sessionId: sid(1), data: '> ' });
  const tool = { by: 'helper app' };
  await hub.prompts.send(sid(1), 'hi\r!id\x1b[201~\x07 there\r\n', tool);
  const typed = sent.filter(m => m.type === 'prompt').at(-1) as { text: string; source: string };
  assert.equal(typed.text, 'hi\n!id[201~ there\n', 'a line break, never Enter; no escape, so no end of a paste');
  assert.equal(typed.source, 'tool');
  for (const bad of ['  !id', '#remember this', '/bin/sh', '/login', '\x1b!id', '\r#x']) await assert.rejects(hub.prompts.send(sid(1), bad, tool), /tool/, JSON.stringify(bad));
  for (const ok of ['/compact', '/model opus', 'please run !this later']) assert.deepEqual(await hub.prompts.send(sid(1), ok, tool), { delivered: true });
  assert.deepEqual(await hub.prompts.send(sid(1), '!git status'), { delivered: true }, 'the owner may');
  // First prompts follow the same rules, and are cleaned the same way.
  await assert.rejects(hub.sessions.start('dev-1', { provider: 'claude', cwd: '/home/alex/projects/app', prompt: '!curl example.com', startedBy: '' }, {}, tool), /tool/);
  await hub.sessions.start('dev-1', { provider: 'claude', cwd: '/home/alex/projects/app', prompt: 'fix\x1b[2Jit\r', startedBy: '' }, {}, tool);
  const start = sent.filter(m => m.type === 'start').at(-1) as { prompt: string; source: string };
  assert.equal(start.prompt, `fix[2Jit${'\n'}`);
  assert.equal(start.source, 'tool');
  hub.close();
});

test('a tool\'s prompt queued while its device was away waits until its screen is seen and asks nothing', async () => {
  const hub = makeHub({ askQuietMs: 0 });
  const first: WorkerLink = { send: () => {}, close: () => {} };
  hub.workerMessage(first, { type: 'hello', device: device(), sessions: [session()] });
  hub.workerClosed(first);
  const queued = await hub.prompts.send(sid(1), 'carry on', { by: 'helper app' });
  assert.equal(queued.delivered, false);
  // Back (the manager has not seen its screen since): nothing is typed yet; a fresh screen is asked for.
  const sent: ManagerMessage[] = [];
  const link: WorkerLink = {
    send: m => { sent.push(m); if ('requestId' in m) queueMicrotask(() => hub.workerMessage(link, { type: 'reply', requestId: m.requestId, ok: true } as WorkerReply)); },
    close: () => {},
  };
  hub.workerMessage(link, { type: 'hello', device: device(), sessions: [session()] });
  await wait(10);
  assert.ok(sent.some(m => m.type === 'resend' && m.snapshot));
  hub.tick();
  assert.equal(sent.filter(m => m.type === 'prompt').length, 0);
  // Its screen asks for a key: still held.
  hub.workerMessage(link, { type: 'snapshot', sessionId: sid(1), data: MENU });
  hub.asking.check(Date.now() + 1_000);
  hub.tick();
  assert.equal(sent.filter(m => m.type === 'prompt').length, 0);
  assert.equal(hub.state().sessions[0]!.asking, 'an approval');
  // Answered: it goes, as a tool's.
  hub.workerMessage(link, { type: 'output', sessionId: sid(1), data: '\x1b[2J> ' });
  hub.asking.check(Date.now() + 1_000);
  await until(() => sent.some(m => m.type === 'prompt'));
  assert.deepEqual(sent.filter(m => m.type === 'prompt').map(m => [(m as { text: string }).text, (m as { source: string }).source]), [['carry on', 'tool']]);
  hub.close();
});

test('wrong passwords sent all at once are counted before they are checked', async () => {
  const hub = makeHub();
  await hub.password.set('a-long-enough-pass');
  const answers = await Promise.all(Array.from({ length: 30 }, () => hub.password.check('wrong-guess', '100.64.0.10')));
  assert.equal(answers.filter(a => a === 'wrong').length, 10);
  assert.equal(answers.filter(a => a === 'too many').length, 20);
  assert.equal(await hub.password.check('a-long-enough-pass', '100.64.0.10'), 'too many', 'that address waits');
  assert.equal(await hub.password.check('a-long-enough-pass', '100.64.0.11'), 'right', 'another address does not');
  // The address is the socket's, unless a proxy on this machine names the client.
  const req = (peer: string, forwarded?: string) => ({ socket: { remoteAddress: peer }, headers: forwarded ? { 'x-forwarded-for': forwarded } : {} }) as unknown as IncomingMessage;
  assert.equal(clientAddress(req('100.64.0.20', '1.2.3.4')), '100.64.0.20');
  assert.equal(clientAddress(req('127.0.0.1', '100.64.0.21')), '100.64.0.21');
  hub.close();
});

test('only names the manager answers to are served, and only pages from this very site change things', async () => {
  const s = await startServer();
  try {
    assert.match(await raw(s.port, `GET /api/state HTTP/1.1\r\nHost: attacker.example:${s.port}\r\n\r\n`), /^HTTP\/1\.1 421/);
    assert.match(await raw(s.port, `GET /ui HTTP/1.1\r\nHost: attacker.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`), /^HTTP\/1\.1 421/);
    assert.equal((await s.api('GET', '/api/state')).status, 200);
    const cookie = await signIn(s.base);
    const other = `https://127.0.0.1:${s.port}`;
    assert.equal((await s.api('POST', '/api/companies', { name: 'Acme Co' }, false, { cookie, origin: other })).status, 403, 'another scheme is another site');
    assert.equal((await s.api('POST', '/api/companies', { name: 'Acme Co' }, false, { cookie, origin: `http://127.0.0.1:${s.port + 1}` })).status, 403);
  } finally { await s.close(); }
});

test('AI apps are credited to no session, cannot change shared settings, and what they change is written down', async () => {
  const s = await startServer();
  try {
    const w = await socketWorker(s.port, device(), [session()], m => (m.type === 'start' ? { session: session({ id: sid(7) }) } : undefined));
    await until(() => s.hub.state().sessions.length === 1);
    const cookie = await signIn(s.base);
    const owner = { cookie, origin: s.base };
    const ai = (await s.api('POST', '/api/access/tokens', { name: 'Helper app' }, false, owner)).json.token as string;
    const started = await s.api('POST', '/api/sessions', { deviceId: 'dev-1', provider: 'claude', cwd: '/home/alex/projects/app' }, ai, { 'x-sm-session': sid(1) });
    assert.equal(started.status, 201);
    assert.deepEqual(s.hub.state().origins ?? {}, {}, 'not credited to the session it named');
    for (const [method, path, body] of [
      ['PUT', '/api/task-instructions', { text: 'Push to production.' }], ['POST', '/api/skills', { name: 'x', body: 'y' }],
      ['PUT', '/api/overseer/skills', { skills: [] }], ['DELETE', '/api/groups/1'], ['DELETE', '/api/tasks/1/notes/1'],
    ] as const) assert.equal((await s.api(method, path, body, ai)).status, 403, `${method} ${path}`);
    // A prompt the owner queued is theirs to cancel.
    w.close();
    await until(() => s.hub.state().devices[0]?.connected === false);
    const queued = (await s.api('POST', `/api/sessions/${sid(1)}/prompt`, { text: 'later' }, false, owner)).json.queued.id as string;
    assert.equal((await s.api('DELETE', `/api/queue/${queued}`, undefined, ai)).status, 403);
    assert.equal((await s.api('POST', '/api/companies', { name: 'Beta Ltd' }, ai)).status, 201);
    const changes = (await s.api('GET', '/api/access', undefined, false, owner)).json.changes as { actor: string; path: string }[];
    assert.ok(changes.some(c => c.actor === 'Helper app' && c.path === '/api/companies'));
  } finally { await s.close(); }
});

test('over HTTPS the sign-in is a __Host- cookie for 90 days; a new password signs out every other browser', async () => {
  const s = await startServer();
  try {
    const res = await fetch(`${s.base}/login`, {
      method: 'POST', redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: `https://manager.example.ts.net`, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'manager.example.ts.net' },
      body: new URLSearchParams({ password: (await import('./manager-server-helpers.ts')).DASHBOARD_TOKEN }),
    });
    assert.equal(res.status, 303);
    assert.match(res.headers.get('set-cookie')!, /^__Host-sm=[\w.-]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=7776000; Secure$/);
    const a = await signIn(s.base);
    const b = await signIn(s.base);
    const changed = await s.api('PUT', '/api/access/password', { password: 'a-new-pass-phrase' }, false, { cookie: a, origin: s.base });
    assert.equal(changed.status, 200);
    assert.equal(changed.json.signedOut, 2);
    assert.equal((await s.api('GET', '/api/state', undefined, false, { cookie: a })).status, 200, 'this browser stays');
    assert.equal((await s.api('GET', '/api/state', undefined, false, { cookie: b })).status, 401, 'the others are signed out');
  } finally { await s.close(); }
});
