// The owner's groups of sessions, from any devices: which groups a session is in (and its pin), and
// a group itself (its name, the group it is inside, or deleting it). Groups nest up to eight deep.
import type { SessionGroup } from '../../../src/shared/protocol/index.ts';
import { h } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { groupTree, groupsIn } from '../logic/listing.ts';
import { countText, plural, sessionName } from '../logic/sessions.ts';
import { app, current, deviceOf, sessionById } from '../app/state.ts';
import { check, hint, lazy, makeDialog, sureButton } from '../ui/dialog.ts';

export const groupsOf = (id: string): SessionGroup[] => (app.state.groups ?? []).filter(g => g.sessionIds.includes(id));
const groupById = (id: number | undefined) => (app.state.groups ?? []).find(g => g.id === id);

/** Called when a group is made or moved, to show it where groups are listed (unfolded). */
export const groupHooks = { shown: (_groupId: number | null): void => {} };

// ---- A session's groups ----

let grouping: { id: string; picks: { id?: number; name: string; depth: number; checked: boolean }[] } | null = null;

const pickParts = lazy(() => {
  const what = hint();
  const pinned = check('Pinned at the top of the list');
  const list = h('ul', { className: 'pick-list short' });
  const name = h('input', { maxLength: 80, placeholder: 'New group', autocomplete: 'off', attrs: { 'aria-label': 'Name of a new group' }, data: { enter: 'own' } });
  const add = h('button', { type: 'button', textContent: 'Add' });
  const dialog = makeDialog({
    id: 'groups-dialog', title: 'Groups for this session', submit: 'Save',
    onSubmit: async () => {
      if (!grouping) return;
      if (name.value.trim()) add.click();
      for (const p of grouping.picks) if (p.checked && p.id === undefined) p.id = (await api<SessionGroup>('POST', '/api/groups', { name: p.name })).id;
      await api('PATCH', path`/api/sessions/${grouping.id}`, { pinned: pinned.box.checked, groups: grouping.picks.filter(p => p.checked).map(p => p.id) });
    },
  }, what, pinned.label, list, h('div', { className: 'with-button' }, name, add));
  add.addEventListener('click', () => {
    const text = name.value.trim();
    if (!text || !grouping) return name.focus();
    const same = grouping.picks.find(p => p.name.toLowerCase() === text.toLowerCase());
    if (same) same.checked = true;
    else grouping.picks.push({ name: text, depth: 0, checked: true });
    name.value = '';
    renderPicks();
  });
  name.addEventListener('enter', () => add.click());
  return { dialog, what, pinned, list, name };
});

function renderPicks(): void {
  const p = pickParts();
  if (!grouping) return;
  p.list.replaceChildren(...grouping.picks.map(pick => {
    const box = h('input', { type: 'checkbox', checked: pick.checked, on: { change: () => { pick.checked = box.checked; } } });
    const label = h('label', { className: `pick-item depth-${Math.min(pick.depth, 8)}` }, box,
      h('span', { className: 'pick-name', textContent: pick.name }), pick.id === undefined ? h('span', { className: 'pick-more', textContent: 'new' }) : null);
    return h('li', {}, label);
  }));
  if (!grouping.picks.length) p.list.append(h('li', { className: 'no-sessions', textContent: 'No groups yet: name one below.' }));
}

export function openGroups(id: string): void {
  const s = sessionById(id);
  if (!s) return;
  const p = pickParts();
  const mine = groupsOf(id).map(g => g.id);
  grouping = { id, picks: groupTree(app.state.groups ?? []).map(({ group, depth }) => ({ id: group.id, name: group.name, depth, checked: mine.includes(group.id) })) };
  p.what.textContent = `${sessionName(s)}, on ${deviceOf(s)?.name ?? 'its device'}. Listed by groups, it is under each group ticked here; in none, it stays under its device.`;
  p.pinned.box.checked = (app.state.pinned ?? []).includes(id);
  p.name.value = '';
  renderPicks();
  p.dialog.open();
}

// ---- A group ----

let editing: SessionGroup | null = null;

const editParts = lazy(() => {
  const name = h('input', { maxLength: 80, autocomplete: 'off' });
  const parent = h('select');
  const withOpen = check('');
  const about = hint();
  const remove = sureButton('Delete group', 'Delete it?', async () => {
    if (!editing) return;
    await api('DELETE', path`/api/groups/${editing.id}`);
    dialog.close();
  }, 'subtle');
  const dialog = makeDialog({
    id: 'group-dialog', title: 'New group', submit: 'Save',
    onSubmit: async () => {
      const parentId = parent.value ? Number(parent.value) : null;
      const s = current();
      let id: number;
      if (editing) id = (await api<SessionGroup>('PATCH', path`/api/groups/${editing.id}`, { name: name.value, parentId })).id;
      else id = (await api<SessionGroup>('POST', '/api/groups', { name: name.value, parentId, ...(withOpen.box.checked && s ? { sessionIds: [s.id] } : {}) })).id;
      groupHooks.shown(parentId ?? id);
    },
  }, h('label', {}, 'Name', name), h('label', {}, 'Inside', parent), withOpen.label, about);
  dialog.extra.append(remove);
  return { dialog, name, parent, withOpen, about, remove };
});

export function openGroupEditor(group: SessionGroup | null = null): void {
  const p = editParts();
  editing = group;
  const groups = app.state.groups ?? [];
  const s = current();
  p.dialog.heading.textContent = group ? 'Group' : 'New group';
  p.name.value = group?.name ?? '';
  // Where it goes: at the top, or inside any group but itself and the ones inside it.
  const inside = new Set(group ? [group.id, ...groupTree(groups, group.id).map(x => x.group.id)] : []);
  p.parent.replaceChildren(h('option', { value: '', textContent: 'No group (at the top)' }),
    ...groupTree(groups).filter(({ group: g }) => !inside.has(g.id)).map(({ group: g, depth }) => h('option', { value: String(g.id), textContent: `${' '.repeat(depth * 2)}${g.name}` })));
  p.parent.value = group?.parentId !== undefined && groupById(group.parentId) ? String(group.parentId) : '';
  p.withOpen.label.hidden = !!group || !s;
  p.withOpen.box.checked = !group && !!s;
  p.withOpen.label.lastChild!.textContent = s ? ` Put ${sessionName(s)} in it` : '';
  const inner = group ? groupsIn(groups, group.id).length : 0;
  p.about.textContent = group
    ? `${countText(group.sessionIds.length)}${inner ? ` and ${plural(inner, 'group')}` : ''} in it. Deleting the group leaves its sessions as they are${inner ? ', and its groups move up' : ''}.`
    : 'Sessions from any devices can be in it, and a session can be in several groups. A group can be inside another.';
  p.remove.hidden = !group;
  p.dialog.open();
  p.name.focus();
}
