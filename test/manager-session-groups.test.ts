// How the owner arranges the session list: groups (inside each other, up to eight deep), sessions
// pinned at the top, and names of their own; removing several at once; and a session that carries
// on another's work taking its place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HubError } from '../src/manager/hub/index.ts';
import { Store } from '../src/manager/store/index.ts';
import { device, makeHub, session, sid, worker } from './manager-helpers.ts';

const BY = { by: 'dashboard' };
const status = (n: number, re?: RegExp) => (e: unknown) => (e as HubError).status === n && (!re || re.test((e as Error).message));

function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), 'sm-groups-'));
  return { path: join(dir, 'manager.db'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('the owner groups sessions from several devices and pins some at the top', () => {
  const db = tempDb();
  try {
    const store = new Store(db.path);
    const hub = makeHub({}, store);
    worker(hub).hello(device(), [session({ id: sid(1) }), session({ id: sid(2) })]);
    worker(hub).hello(device({ id: 'dev-2', name: 'laptop', hostname: 'laptop' }), [session({ id: sid(3), deviceId: 'dev-2' })]);
    assert.deepEqual([hub.state().groups, hub.state().pinned], [[], []]);

    const release = hub.groups.add({ name: '  Release 2.4 ', sessionIds: [sid(1), sid(3), sid(1)] });
    assert.deepEqual(release, { id: release.id, name: 'Release 2.4', sessionIds: [sid(1), sid(3)] });
    const fixes = hub.groups.add({ name: 'Fixes' });
    // In both, and pinned; it stays where it was in the one it was already in.
    assert.deepEqual(hub.groups.place(sid(3), { pinned: true, groups: [fixes.id, release.id] }), { pinned: true, groups: [release.id, fixes.id] });
    hub.groups.place(sid(1), { pinned: true });
    assert.deepEqual(hub.state().groups!.map(g => [g.name, g.sessionIds]), [['Release 2.4', [sid(1), sid(3)]], ['Fixes', [sid(3)]]]);
    assert.deepEqual(hub.state().pinned, [sid(3), sid(1)]);
    // Out of one group, and unpinned.
    hub.groups.place(sid(3), { pinned: false, groups: [fixes.id] });
    assert.deepEqual(hub.state().groups!.map(g => g.sessionIds), [[sid(1)], [sid(3)]]);
    assert.deepEqual(hub.state().pinned, [sid(1)]);

    assert.throws(() => hub.groups.add({ name: ' ' }), /Give the group a name/);
    assert.throws(() => hub.groups.add({ name: 'x'.repeat(81) }), /longer than 80/);
    assert.throws(() => hub.groups.add({ name: 'Other', sessionIds: ['nope'] }), status(404));
    assert.throws(() => hub.groups.place(sid(2), { groups: [999] }), status(404, /Unknown group/));
    assert.throws(() => hub.groups.place(sid(2), { pinned: 'yes' }), /true or false/);
    assert.equal(hub.state().groups!.length, 2);

    hub.groups.update(String(fixes.id), { name: 'Bug fixes' });
    // Removing a group leaves its sessions as they are.
    hub.groups.delete(String(release.id));
    assert.deepEqual(hub.state().groups!.map(g => [g.name, g.sessionIds]), [['Bug fixes', [sid(3)]]]);
    assert.equal(hub.state().sessions.length, 3);
    hub.close();
    store.close();

    // Kept by the manager over a restart.
    const later = new Store(db.path);
    const again = makeHub({}, later);
    assert.deepEqual([again.state().groups!.map(g => g.name), again.state().pinned], [['Bug fixes'], [sid(1)]]);
    again.close();
    later.close();
  } finally {
    db.cleanup();
  }
});

test('groups go inside groups, never inside themselves, and their groups move up when one is deleted', () => {
  const db = tempDb();
  try {
    const store = new Store(db.path);
    const hub = makeHub({}, store);
    worker(hub).hello(device(), [session({ id: sid(1) }), session({ id: sid(2) })]);
    const clients = hub.groups.add({ name: 'Clients' });
    assert.deepEqual(clients, { id: clients.id, name: 'Clients', sessionIds: [] });

    const acme = hub.groups.add({ name: 'Acme Co', parentId: clients.id, sessionIds: [sid(1)] });
    assert.deepEqual(acme, { id: acme.id, name: 'Acme Co', parentId: clients.id, sessionIds: [sid(1)] });
    const site = hub.groups.add({ name: 'Website', parentId: acme.id });
    const loose = hub.groups.add({ name: 'Loose' });
    // Moved inside another, and renamed, in one go.
    assert.deepEqual(hub.groups.update(String(loose.id), { name: 'Billing', parentId: acme.id }), { id: loose.id, name: 'Billing', parentId: acme.id, sessionIds: [] });

    // Never inside itself, or inside a group that is in it; nothing is changed by a refused one.
    assert.throws(() => hub.groups.update(String(acme.id), { parentId: acme.id }), /cannot go inside itself/);
    assert.throws(() => hub.groups.update(String(clients.id), { name: 'Customers', parentId: site.id }), /inside a group that is in it/);
    assert.equal(hub.state().groups!.find(g => g.id === clients.id)!.name, 'Clients');
    assert.throws(() => hub.groups.add({ name: 'Lost', parentId: 999 }), status(404, /Unknown group/));
    assert.throws(() => hub.groups.update(String(acme.id), {}), /Give the group a name/);

    // At most eight deep: Clients > Acme Co > Website is three, so five more fit under Website.
    let deepest = site;
    for (let i = 4; i <= 8; i++) deepest = hub.groups.add({ name: `Level ${i}`, parentId: deepest.id });
    assert.throws(() => hub.groups.add({ name: 'Level 9', parentId: deepest.id }), /at most 8 deep/);
    // A group with one inside it is two deep, which does not fit under the seventh.
    const level7 = hub.state().groups!.find(g => g.name === 'Level 7')!;
    const pair = hub.groups.add({ name: 'Pair' });
    hub.groups.add({ name: 'Pair inside', parentId: pair.id });
    assert.throws(() => hub.groups.update(String(pair.id), { parentId: level7.id }), /at most 8 deep/);
    // But Billing, alone, does fit under it.
    hub.groups.update(String(loose.id), { parentId: level7.id });
    hub.groups.update(String(loose.id), { parentId: null });
    assert.equal(hub.state().groups!.find(g => g.id === loose.id)!.parentId, undefined);

    // Deleting Acme Co: Website moves up into Clients; its session stays where it is (in no group now).
    hub.groups.delete(String(acme.id));
    const parentOf = (id: number) => hub.state().groups!.find(g => g.id === id)!.parentId;
    assert.equal(parentOf(site.id), clients.id);
    assert.equal(hub.state().sessions.length, 2);
    assert.deepEqual(hub.groups.place(sid(1), {}).groups, []);
    // Deleting a group at the top: what was inside it goes to the top.
    hub.groups.delete(String(clients.id));
    assert.equal(parentOf(site.id), undefined);
    hub.close();
    store.close();

    // Kept by the manager over a restart.
    const later = new Store(db.path);
    const again = makeHub({}, later);
    const groups = again.state().groups!;
    const kept = new Map(groups.map(g => [g.name, g.parentId === undefined ? null : groups.find(p => p.id === g.parentId)!.name]));
    assert.deepEqual(Object.fromEntries(kept), {
      Website: null, 'Level 4': 'Website', 'Level 5': 'Level 4', 'Level 6': 'Level 5', 'Level 7': 'Level 6', 'Level 8': 'Level 7', Billing: null,
      Pair: null, 'Pair inside': 'Pair',
    });
    again.close();
    later.close();
  } finally {
    db.cleanup();
  }
});

test('several sessions are removed at once: running ones only when they are to be stopped, never found ones', async () => {
  const hub = makeHub();
  // The worker says it stopped as it answers, as it does.
  const w = worker(hub, m => (m.type === 'stop' ? session({ id: m.sessionId, status: 'stopped' }) : undefined));
  const [done1, done2, busy] = [sid(1), sid(2), sid(3)];
  w.hello(device(), [
    session({ id: done1, status: 'exited' }), session({ id: done2, status: 'stopped' }),
    session({ id: busy }), session({ id: 'found', status: 'exited', external: { match: 'exact' } }),
  ]);
  const asked = () => w.received.filter(m => 'requestId' in m).map(m => `${m.type} ${'sessionId' in m ? m.sessionId : ''}`);
  const group = hub.groups.add({ name: 'Old work', sessionIds: [done1, busy] });
  hub.groups.place(done2, { pinned: true });

  const first = await hub.sessions.remove({ ids: [done1, done2, busy, 'found', 'nope'] });
  assert.deepEqual(first.removed, [done1, done2]);
  assert.deepEqual(first.left.map(l => [l.id, l.why]), [
    [busy, 'It is running'], ['found', 'It was started outside the app, and is shown while it is there'], ['nope', 'Unknown session'],
  ]);
  assert.deepEqual(asked(), [`forget ${done1}`, `forget ${done2}`]);
  // Out of their groups and off the top with them.
  assert.deepEqual([hub.state().groups![0]!.sessionIds, hub.state().pinned], [[busy], []]);

  // Stopped first when asked to.
  const second = await hub.sessions.remove({ ids: [busy], stopRunning: true });
  assert.deepEqual([second.removed, second.left], [[busy], []]);
  assert.deepEqual(asked().slice(2), [`stop ${busy}`, `forget ${busy}`]);
  assert.deepEqual(hub.state().sessions.map(s => s.id), ['found']);
  assert.equal(hub.state().groups!.find(g => g.id === group.id)!.sessionIds.length, 0);

  await assert.rejects(hub.sessions.remove({ ids: 'busy' }), /list of session ids/);
  await assert.rejects(hub.sessions.remove({ ids: [], stopRunning: 'yes' }), /true or false/);
  hub.close();
});

test('the owner names a session, and its own title is kept beside the name', async () => {
  const db = tempDb();
  try {
    const store = new Store(db.path);
    const hub = makeHub({}, store);
    const w = worker(hub);
    w.hello(device(), [session({ id: sid(1), title: 'What is each computer working on' }), session({ id: sid(2) })]);
    const named = (id: string) => hub.state().sessions.find(s => s.id === id)!;

    // One line, trimmed; pinning and groups are left as they are.
    assert.deepEqual(hub.groups.place(sid(1), { name: '  Fleet\n  status ' }), { pinned: false, groups: [], name: 'Fleet status' });
    assert.deepEqual([named(sid(1)).name, named(sid(1)).title], ['Fleet status', 'What is each computer working on']);
    assert.deepEqual(hub.groups.place(sid(1), { pinned: true }), { pinned: true, groups: [], name: 'Fleet status' });
    // The worker's next word on it keeps the owner's name.
    hub.workerMessage(w.link, { type: 'session', session: session({ id: sid(1), title: 'What is each computer working on', status: 'exited' }) });
    assert.deepEqual([named(sid(1)).name, named(sid(1)).status], ['Fleet status', 'exited']);
    assert.equal(named(sid(2)).name, undefined);

    assert.throws(() => hub.groups.place(sid(2), { name: 'x'.repeat(101) }), /longer than 100/);
    assert.throws(() => hub.groups.place(sid(2), { name: 7 }), /A name is text/);
    assert.throws(() => hub.groups.place('nope', { name: 'Gone' }), status(404));
    hub.groups.place(sid(2), { name: 'To clear' });
    // Empty (or null): back to its own title.
    assert.deepEqual(hub.groups.place(sid(2), { name: ' ' }), { pinned: false, groups: [] });
    assert.equal(named(sid(2)).name, undefined);
    hub.groups.place(sid(2), { name: 'Again' });
    hub.groups.place(sid(2), { name: null });
    assert.equal(named(sid(2)).name, undefined);
    hub.close();
    store.close();

    // Kept by the manager over a restart, and gone with the session when it is removed.
    const later = new Store(db.path);
    const again = makeHub({}, later);
    assert.deepEqual(again.state().sessions.map(s => [s.id, s.name]).sort(), [[sid(1), 'Fleet status'], [sid(2), undefined]]);
    worker(again).hello(device(), [session({ id: sid(1), status: 'exited' }), session({ id: sid(2), status: 'exited' })]);
    assert.equal(again.state().sessions.find(s => s.id === sid(1))!.name, 'Fleet status');
    await again.sessions.forget(sid(1));
    assert.deepEqual(later.sessions.names(), new Map());
    again.close();
    later.close();
  } finally {
    db.cleanup();
  }
});

test('a session can be named as it starts, and the name goes with its work when it is moved', async () => {
  const hub = makeHub();
  let started = 0;
  const w = worker(hub, m => (m.type === 'start' ? session({ id: sid(100 + ++started), cwd: m.cwd, title: m.prompt?.split('\n')[0] }) : undefined));
  w.hello(device(), []);
  const cwd = '/home/alex/projects/app';
  const first = await hub.sessions.start('dev-1', { provider: 'claude', cwd, prompt: 'Is docker installed here?', startedBy: 'dashboard' }, { name: 'Docker check' }, BY);
  assert.deepEqual([first.name, first.title], ['Docker check', 'Is docker installed here?']);
  assert.equal(hub.state().sessions.find(s => s.id === first.id)!.name, 'Docker check');
  // Without one it goes by its title; a bad one starts nothing.
  const plain = await hub.sessions.start('dev-1', { provider: 'claude', cwd, startedBy: 'dashboard' }, {}, BY);
  assert.equal(plain.name, undefined);
  await assert.rejects(hub.sessions.start('dev-1', { provider: 'claude', cwd, startedBy: 'dashboard' }, { name: ['x'] }, BY), /A name is text/);
  assert.equal(started, 2);

  // Moved on (here, to the same device), it carries on under the same name.
  const { session: moved } = await hub.move.move(first.id, { deviceId: 'dev-1', note: 'Carry on', stopOriginal: false }, BY);
  assert.equal(moved.name, 'Docker check');
  assert.match(moved.title ?? '', /Docker check/);
  hub.close();
});

test('a session that goes leaves its groups, and one that takes over its work takes its place', async () => {
  const hub = makeHub();
  const found = session({ id: 'ext-1', status: 'exited', providerSessionId: 'c-1', external: { match: 'exact' } });
  const managed = session({ id: sid(50), providerSessionId: 'c-1' });
  // The worker says the found entry is gone before it answers.
  const w = worker(hub, m => {
    if (m.type !== 'takeover') return undefined;
    hub.workerMessage(w.link, { type: 'gone', sessionId: found.id });
    return managed;
  });
  w.hello(device(), [found, session({ id: 'ext-2', status: 'exited', external: { match: 'exact' } })]);
  const group = hub.groups.add({ name: 'Site', sessionIds: ['ext-1', 'ext-2'] });
  hub.groups.place('ext-1', { pinned: true, name: 'Site build' });
  hub.groups.place('ext-2', { pinned: true });

  const taken = await hub.move.takeOver(found.id, false, BY);
  assert.equal(taken.id, managed.id);
  // By the name the owner gave the one it took over.
  assert.equal(taken.name, 'Site build');
  hub.workerMessage(w.link, { type: 'session', session: managed });
  assert.equal(hub.state().sessions.find(s => s.id === managed.id)!.name, 'Site build');
  assert.deepEqual(hub.state().groups!.map(g => [g.id, g.sessionIds]), [[group.id, ['ext-2', managed.id]]]);
  assert.deepEqual(hub.state().pinned, ['ext-2', managed.id]);

  // Gone for good: out of the group and off the top.
  hub.workerMessage(w.link, { type: 'gone', sessionId: 'ext-2' });
  assert.deepEqual(hub.state().groups![0]!.sessionIds, [managed.id]);
  assert.deepEqual(hub.state().pinned, [managed.id]);
  hub.close();
});
