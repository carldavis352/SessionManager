// Arranging the list by hand: what a drop does, and what a head's tick ticks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionGroup, SessionInfo } from '../src/shared/protocol/index.ts';
import { dropChange, groupAncestry, sectionIds, tickState } from '../web/src/logic/dragdrop.ts';
import type { Section } from '../web/src/logic/listing.ts';

const groups: SessionGroup[] = [
  { id: 1, name: 'Acme Co', sessionIds: ['a'] },
  { id: 2, name: 'Website', parentId: 1, sessionIds: ['a', 'b'] },
  { id: 3, name: 'Chores', sessionIds: [] },
];
const session = (id: string, from: string) => ({ kind: 'session' as const, id, deviceId: 'laptop', from });
const o = { groups, listBy: 'groups', copy: false };

test('a session dropped on a group moves there from another group, or joins it with Ctrl or Alt', () => {
  assert.deepEqual(dropChange(session('a', 'group:2'), { kind: 'group', id: 3 }, o), { session: 'a', groups: [1, 3] });
  assert.deepEqual(dropChange(session('a', 'group:2'), { kind: 'group', id: 3 }, { ...o, copy: true }), { session: 'a', groups: [1, 2, 3] });
  assert.deepEqual(dropChange(session('b', 'device:laptop'), { kind: 'group', id: 3 }, o), { session: 'b', groups: [2, 3] });
  assert.deepEqual(dropChange(session('b', 'pinned'), { kind: 'group', id: 3 }, o), { session: 'b', groups: [2, 3], pinned: false }, 'from Pinned: unpinned into it');
  assert.equal(dropChange(session('b', 'group:2'), { kind: 'group', id: 2 }, o), null, 'where it is already');
});

test('onto Pinned it is pinned; back onto its own device it is unpinned, and by groups out of them', () => {
  assert.deepEqual(dropChange(session('a', 'group:1'), { kind: 'pinned' }, o), { session: 'a', pinned: true });
  assert.equal(dropChange(session('a', 'pinned'), { kind: 'pinned' }, o), null);
  assert.deepEqual(dropChange(session('a', 'pinned'), { kind: 'device', id: 'laptop' }, o), { session: 'a', pinned: false, groups: [] });
  assert.deepEqual(dropChange(session('a', 'pinned'), { kind: 'device', id: 'laptop' }, { ...o, listBy: 'devices' }), { session: 'a', pinned: false });
  assert.equal(dropChange(session('a', 'pinned'), { kind: 'device', id: 'pi-kitchen' }, o), null, 'not another device');
  assert.equal(dropChange(session('a', 'device:laptop'), { kind: 'device', id: 'laptop' }, o), null);
});

test('a group goes inside another, never into itself or one inside it, or out to the top', () => {
  assert.deepEqual(groupAncestry(groups, 2), [2, 1]);
  const g = (id: number, parentId: number | null) => ({ kind: 'group' as const, id, parentId });
  assert.deepEqual(dropChange(g(3, null), { kind: 'group', id: 2 }, o), { group: 3, parentId: 2 });
  assert.equal(dropChange(g(1, null), { kind: 'group', id: 2 }, o), null, 'not into one inside it');
  assert.equal(dropChange(g(1, null), { kind: 'group', id: 1 }, o), null);
  assert.equal(dropChange(g(2, 1), { kind: 'group', id: 1 }, o), null, 'already there');
  assert.deepEqual(dropChange(g(2, 1), { kind: 'top' }, o), { group: 2, parentId: null });
  assert.equal(dropChange(g(3, null), { kind: 'top' }, o), null);
  assert.equal(dropChange(g(3, null), { kind: 'pinned' }, o), null);
});

test('a head\'s tick ticks the sessions under it and in the groups inside it, each once', () => {
  const s = (id: string) => ({ key: id, session: { id } as SessionInfo, named: false });
  const inner: Section = { key: 'group:2', kind: 'group', title: 'Website', sub: '', rows: [s('a'), s('b')], folded: false };
  const outer: Section = { key: 'group:1', kind: 'group', title: 'Acme Co', sub: '', rows: [s('a'), s('c')], folded: false, inner: [inner] };
  assert.deepEqual(sectionIds(outer), ['a', 'c', 'b']);
  assert.equal(tickState(['a', 'b'], new Set(['a', 'b', 'x'])), 'all');
  assert.equal(tickState(['a', 'b'], new Set(['b'])), 'some');
  assert.equal(tickState([], new Set(['b'])), 'none');
});
