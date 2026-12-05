// The session list as data: Needs you and Pinned above, groups nested, devices with what is left,
// stopped sessions hidden when asked, and the search.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DeviceView, SessionGroup, SessionInfo } from '../src/shared/protocol/index.ts';
import type { ListOptions, Section } from '../web/src/logic/listing.ts';
import { firstListed, groupTree, listSessions } from '../web/src/logic/listing.ts';

const device = (id: string, name: string, connected = true): DeviceView => ({
  id, name, hostname: name, platform: 'linux', arch: 'x64', clis: [], roots: [], connected,
});
const session = (id: string, deviceId: string, more: Partial<SessionInfo> = {}): SessionInfo => ({
  id, deviceId, provider: 'claude', cwd: `/home/alex/${id}`, status: 'running', createdAt: `2026-01-0${id.length}T00:00:00Z`, startedBy: 'dashboard', ...more,
});

const devices = [device('d1', 'workstation'), device('d2', 'laptop', false)];
const sessions = [
  session('a', 'd1', { asking: 'an approval' }), session('bb', 'd1', { status: 'stopped' }), session('ccc', 'd2', { name: 'docs site', lastMessageAt: '2026-02-01T00:00:00Z' }),
  session('dddd', 'd2', { providerSessionId: '0f3a9c2e-1111-2222-3333-444455556666' }),
];
const groups: SessionGroup[] = [{ id: 1, name: 'Acme Co', sessionIds: ['ccc'] }, { id: 2, name: 'example-project', parentId: 1, sessionIds: ['dddd'] }];
const options = (more: Partial<ListOptions> = {}): ListOptions => ({
  listBy: 'devices', sortBy: 'running', hideStopped: false, search: '', open: null, folded: new Set(), asking: s => !!s.asking, ...more,
});
const ids = (s: Section | undefined) => s?.rows.map(r => r.session.id);

test('by device: Needs you and Pinned first, then each device (connected first) with the rest', () => {
  const list = listSessions(sessions, devices, groups, ['ccc'], options());
  assert.deepEqual(list.map(s => s.key), ['asking', 'pinned', 'device:d1', 'device:d2']);
  assert.deepEqual(ids(list[0]), ['a']);
  assert.deepEqual(ids(list[1]), ['ccc']);
  // Running before stopped; one asking stays under its device too.
  assert.deepEqual(ids(list[2]), ['a', 'bb']);
  assert.deepEqual(ids(list[3]), ['dddd']);
  assert.equal(list[2]!.rows[0]!.named, false, 'its device is the heading');
  assert.equal(list[0]!.rows[0]!.named, true);
});

test('stopped sessions hide when asked, except the one open', () => {
  assert.deepEqual(ids(listSessions(sessions, devices, groups, [], options({ hideStopped: true }))[2]), ['a']);
  assert.deepEqual(ids(listSessions(sessions, devices, groups, [], options({ hideStopped: true, open: 'bb' }))[2]), ['a', 'bb']);
});

test('by group: groups nest, their sessions leave the devices, and the rest follow', () => {
  const list = listSessions(sessions, devices, groups, [], options({ listBy: 'groups', folded: new Set(['group:2']) }));
  assert.deepEqual(list.map(s => s.key), ['asking', 'pinned', 'group:1', 'heading:ungrouped', 'device:d1', 'device:d2']);
  const acme = list[2]!;
  assert.deepEqual(ids(acme), ['ccc']);
  assert.equal(acme.sub, '1 group · 2 sessions');
  assert.deepEqual(acme.inner!.map(s => [s.key, ids(s), s.folded]), [['group:2', ['dddd'], true]]);
  assert.deepEqual(ids(list[5]), []);
  assert.deepEqual(groupTree(groups).map(g => [g.group.name, g.depth]), [['Acme Co', 0], ['example-project', 1]]);
});

test('recent: all in one list, the latest active first', () => {
  const list = listSessions(sessions, devices, groups, [], options({ listBy: 'recent' }));
  assert.deepEqual(list.map(s => s.key), ['asking', 'pinned', 'recent']);
  assert.equal(ids(list[2])![0], 'ccc');
});

test('the search finds an ID without its dashes, a name or a folder', () => {
  const found = (search: string) => ids(listSessions(sessions, devices, groups, [], options({ search }))[0]);
  assert.deepEqual(found('0F3A9C2E1111'), ['dddd']);
  assert.deepEqual(found('docs'), ['ccc']);
  assert.deepEqual(found('/home/alex/bb'), ['bb']);
  assert.deepEqual(found('nothing-like-it'), []);
  assert.equal(firstListed(listSessions(sessions, devices, groups, [], options({ search: 'docs' })))?.id, 'ccc');
});
