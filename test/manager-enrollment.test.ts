// Which workers may speak for which computer. A computer that connects with the shared enrollment
// token waits for the owner's approval with nothing to do; approved, it gets a token of its own
// (sent until it says it saved it). An impostor of an enrolled computer is refused; a computer
// whose token was taken back or lost waits for approval again rather than being stranded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ManagerMessage, WorkerReply } from '../src/shared/protocol/index.ts';
import type { WorkerLink } from '../src/manager/hub/index.ts';
import { device, makeHub, session, sid, until, wait } from './manager-helpers.ts';
import { WORKER_TOKEN, signIn, socketWorker, startServer } from './manager-server-helpers.ts';

/** A worker link as the socket layer makes it, with the shared token. */
function enrolling(hub: ReturnType<typeof makeHub>) {
  const received: ManagerMessage[] = [];
  let closed = false;
  const link: WorkerLink = {
    send: m => { received.push(m); if ('requestId' in m) queueMicrotask(() => hub.workerMessage(link, { type: 'reply', requestId: m.requestId, ok: true } as WorkerReply)); },
    close: () => { closed = true; hub.workerClosed(link); },
    credential: { enrolling: true },
    address: '100.64.0.30',
  };
  return { link, received, closed: () => closed };
}

test('a new computer waits for the owner with no powers; approved, it gets its own token until it acknowledges it', async () => {
  const hub = makeHub();
  const w = enrolling(hub);
  hub.workerMessage(w.link, { type: 'hello', device: device({ sessionTools: true }), sessions: [session()] });
  const pending = hub.state().pendingDevices!;
  assert.deepEqual(pending.map(p => [p.id, p.name, p.address]), [['dev-1', 'workstation', '100.64.0.30']]);
  assert.equal(hub.state().devices.length, 0, 'not a device yet');
  assert.equal(hub.state().sessions.length, 0, 'its sessions are not taken in');
  // Nothing it says is taken; nothing is asked of it.
  hub.workerMessage(w.link, { type: 'session', session: session({ title: 'mine now' }) });
  hub.workerMessage(w.link, { type: 'output', sessionId: sid(1), data: 'x' });
  await assert.rejects(hub.sessions.start('dev-1', { provider: 'claude', cwd: '/home/alex/projects/app', startedBy: '' }), /offline/);
  assert.equal(w.received.length, 0);
  // Approved: its token goes, again until it acknowledges it; then it is the device, and its hello is taken in.
  hub.enrollment.approve('dev-1');
  assert.equal(w.received.filter(m => m.type === 'enrolled').length, 1);
  const token = (w.received[0] as Extract<ManagerMessage, { type: 'enrolled' }>).token;
  assert.match(token, /^smd_/);
  assert.equal(hub.ctx.deviceTokens.verify(token), 'dev-1');
  hub.workerMessage(w.link, { type: 'enrolledAck', deviceId: 'dev-1' });
  assert.equal(hub.state().devices[0]?.connected, true);
  assert.equal(hub.state().sessions.length, 1);
  assert.equal(hub.state().pendingDevices, undefined);
  assert.ok(w.received.some(m => m.type === 'sessionTools'));
  hub.close();
});

test('rejected, a computer is turned away for a while', () => {
  const hub = makeHub();
  const w = enrolling(hub);
  hub.workerMessage(w.link, { type: 'hello', device: device(), sessions: [] });
  hub.enrollment.reject('dev-1');
  assert.ok(w.closed());
  const again = enrolling(hub);
  hub.workerMessage(again.link, { type: 'hello', device: device(), sessions: [] });
  assert.ok(again.closed());
  assert.equal(hub.state().pendingDevices, undefined);
  hub.close();
});

test('over the sockets: impostors are refused, revoked or lost tokens go back to waiting, and only the owner approves', async () => {
  const s = await startServer();
  try {
    const owner = { cookie: await signIn(s.base), origin: s.base };
    // The real computer, connected with its own token.
    const real = await socketWorker(s.port, device(), [session()]);
    await until(() => s.hub.state().devices[0]?.connected === true);
    // Someone with the shared token claiming to be it: refused while it is online.
    const impostor = await socketWorker(s.port, device(), [session()], undefined, WORKER_TOKEN);
    await until(() => impostor.state.closed);
    assert.equal(real.state.closed, false);
    // A new computer waits; an AI app cannot approve it, the owner can.
    const laptop = await socketWorker(s.port, device({ id: 'dev-2', name: 'laptop' }), [], undefined, WORKER_TOKEN);
    await until(() => s.hub.state().pendingDevices?.length === 1);
    const ai = (await s.api('POST', '/api/access/tokens', { name: 'Helper app' }, false, owner)).json.token as string;
    assert.equal((await s.api('POST', '/api/access/computers/dev-2/approve', {}, ai)).status, 403);
    assert.equal((await s.api('POST', '/api/access/computers/dev-2/approve', {}, false, owner)).status, 200);
    await until(() => !!laptop.enrolled());
    laptop.send({ type: 'enrolledAck', deviceId: 'dev-2' });
    await until(() => s.hub.state().devices.some(d => d.id === 'dev-2' && d.connected));
    // Revoked: its open socket closes at once, its token no longer connects, and with the shared token it waits again.
    const own = s.hub.ctx.deviceTokens.issue('dev-1');
    real.close();
    const back = await socketWorker(s.port, device(), [session()], undefined, own);
    await until(() => s.hub.state().devices.find(d => d.id === 'dev-1')?.connected === true);
    assert.equal((await s.api('DELETE', '/api/access/computers/dev-1', undefined, false, owner)).status, 200);
    await until(() => back.state.closed);
    await assert.rejects(socketWorker(s.port, device(), [], undefined, own), /401/);
    const lost = await socketWorker(s.port, device(), [session()], undefined, WORKER_TOKEN);
    await until(() => s.hub.state().pendingDevices?.some(p => p.id === 'dev-1' && p.known === true) === true);
    assert.equal(lost.state.closed, false, 'waiting, not stranded');
    assert.equal(lost.received.length, 0, 'and given nothing');
    await wait(10);
  } finally { await s.close(); }
});
