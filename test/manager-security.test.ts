// Regression tests for the security review of the manager: device enrollment, input that must not
// crash it, what prompts may hold, held tool prompts, the password limiter, Host and Origin checks,
// what AI apps may change, and the sign-in cookie.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { connect } from 'node:net';
import type { IncomingMessage } from 'node:http';
import type { ManagerMessage, WorkerReply } from '../src/shared/protocol/index.ts';
import { clientAddress } from '../src/manager/auth/hosts.ts';
import type { WorkerLink } from '../src/manager/hub/index.ts';
import { device, makeHub, session, sid, SLACK, until, wait } from './manager-helpers.ts';
import { signIn, socketPage, socketWorker, startServer } from './manager-server-helpers.ts';

const MENU = ' Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. Yes, and don\'t ask again\r\n   3. No (esc)\r\n';

/** A WebSocket handshake key (any 16 bytes, base64), made at run time. */
const WS_KEY = randomBytes(16).toString('base64');

/** Sends raw bytes over TCP and returns what came back (or '' when the server closed). */
function raw(port: number, request: string): Promise<string> {
  return new Promise(resolve => {
    const socket = connect(port, '127.0.0.1', () => socket.write(request));
    let got = '';
    socket.on('data', d => { got += String(d); });
    socket.on('close', () => { clearTimeout(giveUp); resolve(got); });
    socket.on('error', () => resolve(got));
    const giveUp = setTimeout(() => socket.destroy(), 10_000 * SLACK); // only when the server never answers
  });
}

test('malformed addresses and frames are answered or dropped, never crash the manager', async () => {
  const s = await startServer();
  try {
    const host = `Host: 127.0.0.1:${s.port}\r\n`;
    assert.match(await raw(s.port, `GET //[ HTTP/1.1\r\n${host}Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${WS_KEY}\r\nSec-WebSocket-Version: 13\r\n\r\n`), /^HTTP\/1\.1 400/);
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
  // What a CLI would take as more than words goes as words, after a plain first line; a few tidy commands go as they are.
  for (const risky of ['  !id', '#remember this', '/bin/sh', '/login', '\x1b!id', '\r#x']) {
    assert.deepEqual(await hub.prompts.send(sid(1), risky, tool), { delivered: true });
    assert.match((sent.filter(m => m.type === 'prompt').at(-1) as { text: string }).text, /^Prompt:\n\s*[!#/]/, JSON.stringify(risky));
  }
  for (const ok of ['/compact', '/model opus', 'please run !this later']) {
    await hub.prompts.send(sid(1), ok, tool);
    assert.equal((sent.filter(m => m.type === 'prompt').at(-1) as { text: string }).text, ok);
  }
  await hub.prompts.send(sid(1), '!git status');
  assert.equal((sent.filter(m => m.type === 'prompt').at(-1) as { text: string }).text, '!git status', 'the owner\'s goes as typed');
  // First prompts too, the whole of them as composed: the caller's words, the owner's notes for the task, the brief.
  await hub.sessions.start('dev-1', { provider: 'claude', cwd: '/home/alex/projects/app', prompt: '!curl example.com', startedBy: '' }, {}, tool);
  assert.match((sent.filter(m => m.type === 'start').at(-1) as { prompt: string }).prompt, /^Prompt:\n!curl example\.com/);
  const acme = hub.tasks.addCompany({ name: 'Acme Co' });
  const task = hub.tasks.addTask({ companyId: acme.id, title: 'Tidy\x1b[2J up' }, 'dashboard');
  hub.tasks.addNote(task.id, { text: 'Use the staging \x1b]0;db\x07 database\r', context: true }, 'dashboard');
  await hub.sessions.start('dev-1', { provider: 'claude', cwd: '/home/alex/projects/app', prompt: 'fix\x1b[2Jit\r', startedBy: '' }, { taskIds: [task.id] }, tool);
  const start = sent.filter(m => m.type === 'start').at(-1) as { prompt: string; source: string };
  assert.match(start.prompt, /^fix\[2Jit\n/);
  assert.match(start.prompt, /Use the staging \]0;db database/);
  assert.doesNotMatch(start.prompt, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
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
  await until(() => sent.some(m => m.type === 'resend' && m.snapshot));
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

test('prompts held for a screen the manager has not seen ask for it every 15 s, and show after a minute', async () => {
  const hub = makeHub();
  const sent: ManagerMessage[] = [];
  const link: WorkerLink = { send: m => sent.push(m), close: () => {} };
  hub.workerMessage(link, { type: 'hello', device: device(), sessions: [session()] });
  const held = await hub.prompts.send(sid(1), 'carry on', { by: 'helper app' });
  assert.equal(held.waitsFor, 'its screen to be shown');
  const asked = () => sent.filter(m => m.type === 'resend' && m.snapshot).length;
  const before = asked();
  const t0 = Date.parse(held.queued!.queuedAt);
  hub.tick(t0 + 1_000);
  hub.tick(t0 + 5_000);
  assert.equal(asked(), before + 1);
  hub.tick(t0 + 17_000);
  assert.equal(asked(), before + 2);
  assert.equal(hub.state().sessions[0]!.asking, undefined);
  hub.tick(t0 + 61_000);
  assert.equal(hub.state().sessions[0]!.asking, 'its screen to be shown (prompts wait for it)');
  assert.equal(hub.state().queued.length, 1, 'never dropped');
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
  // The address is the socket's, unless a trusted proxy on this machine names the client.
  const req = (peer: string, forwarded?: string) => ({ socket: { remoteAddress: peer }, headers: forwarded ? { 'x-forwarded-for': forwarded } : {} }) as unknown as IncomingMessage;
  assert.equal(clientAddress(req('100.64.0.20', '1.2.3.4')), '100.64.0.20');
  assert.equal(clientAddress(req('127.0.0.1', '100.64.0.21')), '127.0.0.1', 'not believed unless trustProxy is set');
  assert.equal(clientAddress(req('127.0.0.1', '100.64.0.21'), true), '100.64.0.21');
  assert.equal(clientAddress(req('100.64.0.20', '1.2.3.4'), true), '100.64.0.20', 'only from a proxy on this machine');
  hub.close();
});

test('only names the manager answers to are served, and only pages from this very site change things', async () => {
  const s = await startServer();
  try {
    assert.match(await raw(s.port, `GET /api/state HTTP/1.1\r\nHost: attacker.example:${s.port}\r\n\r\n`), /^HTTP\/1\.1 421/);
    assert.match(await raw(s.port, `GET /ui HTTP/1.1\r\nHost: attacker.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${WS_KEY}\r\nSec-WebSocket-Version: 13\r\n\r\n`), /^HTTP\/1\.1 421/);
    assert.equal((await s.api('GET', '/api/state')).status, 200);
    const cookie = await signIn(s.base);
    // Names are compared without their port.
    assert.match(await raw(s.port, `GET /login HTTP/1.1\r\nHost: localhost:9\r\nConnection: close\r\n\r\n`), /^HTTP\/1\.1 (?!421)\d{3}/);
    assert.match(await raw(s.port, `GET /login HTTP/1.1\r\nHost: evil.example:${s.port}\r\nConnection: close\r\n\r\n`), /^HTTP\/1\.1 421/);
    const https = `https://127.0.0.1:${s.port}`;
    assert.equal((await s.api('POST', '/api/companies', { name: 'Acme Co' }, false, { cookie, origin: https, 'x-forwarded-proto': 'http' })).status, 403, 'another scheme is another site');
    // A proxy on this machine that does not say how the page came may serve it over HTTPS.
    assert.equal((await s.api('POST', '/api/companies', { name: 'Acme Co' }, false, { cookie, origin: https })).status, 201);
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
      ['PUT', '/api/task-instructions', { text: 'Push to production.' }], ['PATCH', '/api/skills/k-1', { body: 'y' }], ['DELETE', '/api/skills/k-1'],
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
    // A new skill it may add, written down under its name; changing one stays the owner's.
    const skill = await s.api('POST', '/api/skills', { name: 'release-notes', body: 'List the changes.' }, ai);
    assert.equal(skill.status, 201, skill.text);
    assert.equal((await s.api('PATCH', `/api/skills/${skill.json.id}`, { body: 'Ship it.' }, ai)).status, 403);
    assert.equal((await s.api('DELETE', `/api/skills/${skill.json.id}`, undefined, ai)).status, 403);
    const later = (await s.api('GET', '/api/access', undefined, false, owner)).json.changes as { actor: string; method: string; path: string }[];
    assert.ok(later.some(c => c.actor === 'Helper app' && c.method === 'POST' && c.path === '/api/skills'));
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
    // A page open with a sign-in taken back is closed at once.
    const c = await signIn(s.base, 'a-new-pass-phrase');
    const page = await socketPage(s.port, { cookie: c, origin: s.base });
    const id = (await s.api('GET', '/api/access', undefined, false, { cookie: c })).json.current as string;
    assert.equal((await s.api('DELETE', `/api/access/tokens/${id}`, undefined, false, { cookie: a, origin: s.base })).status, 200);
    await until(() => page.ws.readyState === page.ws.CLOSED);
  } finally { await s.close(); }
});
