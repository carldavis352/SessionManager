// Arranging the list by hand. Select ticks sessions to act on several at once: a click on a session
// ticks it instead of opening it, a tick in a section's head ticks all listed under it, and the bar
// moves them into a group (out of the others) or out of every group, or removes them (a running one
// only when ticked to be stopped first). Dragging a session onto Pinned, a group or its own device,
// or a group onto another group (or the top), places it there (logic/dragdrop.ts).
import type { SessionInfo } from '../../../src/shared/protocol/index.ts';
import { $, h, setText, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import type { DropPlace, Dragged } from '../logic/dragdrop.ts';
import { dropChange } from '../logic/dragdrop.ts';
import { groupTree } from '../logic/listing.ts';
import { countText } from '../logic/sessions.ts';
import { app, sessionById } from '../app/state.ts';
import { check, hint, lazy, makeDialog } from './dialog.ts';

/** The sessions ticked while selecting; null when not selecting. */
let picked: Set<string> | null = null;
let dragging: Dragged | null = null;
let hooks = { changed: () => {}, listBy: () => 'devices', showGroup: (_id: number) => {} };

export const picking = (): ReadonlySet<string> | null => picked;

/** Something went wrong arranging: said above the list for a few seconds. */
export function listError(text: string): void {
  const line = $('list-error');
  line.textContent = text;
  line.hidden = false;
  setTimeout(() => { line.hidden = true; }, 6_000);
}

export function initArrange(o: typeof hooks): void {
  hooks = o;
  $('select-mode').addEventListener('click', () => {
    picked = picked ? null : new Set();
    hooks.changed();
  });
  $('sel-move').addEventListener('change', () => void moveTicked());
  $('sel-remove').addEventListener('click', openRemove);
  const top = $('group-top');
  zone(top, () => ({ kind: 'top' }));
}

/** Ticks a session, or takes the tick off. */
export function toggle(id: string): void {
  if (!picked) return;
  if (!picked.delete(id)) picked.add(id);
  hooks.changed();
}

/** Ticks all of these, or (all ticked already) none. */
export function tickAll(ids: readonly string[], on: boolean): void {
  if (!picked) return;
  for (const id of ids) if (on) picked.add(id); else picked.delete(id);
  hooks.changed();
}

let barKey = '';
/** The bar under the list's buttons while selecting. */
export function renderSelectBar(): void {
  const button = $('select-mode');
  button.setAttribute('aria-pressed', String(!!picked));
  setText(button, picked ? 'Done' : 'Select');
  button.title = picked ? 'Stop selecting' : 'Tick sessions to move them into a group or remove them, several at once';
  show($('select-bar'), !!picked);
  if (!picked) return;
  for (const id of picked) if (!sessionById(id)) picked.delete(id);
  // Built again only when it changes, so an open list of groups is not closed under the pointer.
  const key = JSON.stringify([picked.size, app.state.groups]);
  if (key === barKey) return;
  barKey = key;
  setText($('sel-count'), picked.size ? `${countText(picked.size)} selected` : 'Tick sessions');
  const move = $<HTMLSelectElement>('sel-move');
  move.replaceChildren(h('option', { value: '', textContent: 'Move to group…' }),
    ...groupTree(app.state.groups ?? []).map(({ group, depth }) => h('option', { value: String(group.id), textContent: `${'  '.repeat(depth)}${group.name}` })),
    h('option', { value: 'none', textContent: 'Out of every group' }));
  move.disabled = !picked.size;
  $<HTMLButtonElement>('sel-remove').disabled = !picked.size;
}

/** Into exactly that group (out of the others they were in), or out of every group. */
async function moveTicked(): Promise<void> {
  const move = $<HTMLSelectElement>('sel-move');
  const value = move.value;
  if (!value || !picked?.size) return;
  const groups = value === 'none' ? [] : [Number(value)];
  move.disabled = true;
  const failed: string[] = [];
  for (const id of [...picked]) {
    try { await api('PATCH', path`/api/sessions/${id}`, { groups }); } catch (e) { failed.push((e as Error).message); }
  }
  if (failed.length) listError(`${countText(failed.length)} could not be moved: ${[...new Set(failed)].join('; ')}`);
  picked.clear();
  barKey = '';
  // Seen where they went: listed by groups, with the group unfolded.
  if (groups.length) hooks.showGroup(groups[0]!);
  hooks.changed();
}

// ---- Removing the ticked ----

let removing: { stopped: string[]; running: string[] } | null = null;
const removeParts = lazy(() => {
  const what = hint();
  const stop = check('');
  const dialog = makeDialog({
    id: 'remove-dialog', title: 'Remove them?', submit: 'Remove',
    onSubmit: async () => {
      if (!removing) return;
      const stopRunning = stop.box.checked;
      const ids = [...removing.stopped, ...(stopRunning ? removing.running : [])];
      const { removed, left } = await api<{ removed: string[]; left: { id: string; why: string }[] }>('POST', '/api/sessions/remove', { ids, stopRunning });
      for (const id of removed) picked?.delete(id);
      if (left.length) listError(`${countText(left.length)} not removed: ${[...new Set(left.map(l => l.why))].join('; ')}`);
      barKey = '';
      hooks.changed();
    },
  }, what, stop.label);
  stop.box.addEventListener('change', () => renderRemoveCount());
  return { dialog, what, stop };
});

function renderRemoveCount(): void {
  const p = removeParts();
  if (!removing) return;
  const n = removing.stopped.length + (p.stop.box.checked ? removing.running.length : 0);
  p.dialog.heading.textContent = n ? `Remove ${countText(n)}?` : 'Nothing to remove';
  if (p.dialog.submit) p.dialog.submit.disabled = !n;
}

/** Only those that can go: not ones started outside the app, and running ones only when ticked to be stopped. */
function openRemove(): void {
  if (!picked?.size) return;
  const p = removeParts();
  const chosen = [...picked].map(id => sessionById(id)).filter((s): s is SessionInfo => !!s);
  const outside = chosen.filter(s => s.external);
  const running = chosen.filter(s => !s.external && s.status === 'running');
  const stopped = chosen.filter(s => !s.external && s.status !== 'running');
  removing = { stopped: stopped.map(s => s.id), running: running.map(s => s.id) };
  const be = (n: number) => (n === 1 ? 'is' : 'are');
  p.what.textContent = [
    'Taken off this page, with what the manager kept of them: their conversation here, summary, name, groups and pin. Their CLIs keep their own history on the devices.',
    outside.length ? `${countText(outside.length)} started outside the app ${outside.length === 1 ? 'stays' : 'stay'}, shown while ${outside.length === 1 ? 'it is' : 'they are'} there.` : '',
    running.length ? `${countText(running.length)} ${be(running.length)} running, and ${be(running.length)} left unless ticked below.` : '',
  ].filter(Boolean).join(' ');
  show(p.stop.label, running.length > 0);
  p.stop.box.checked = false;
  p.stop.label.lastChild!.textContent = ` Stop the ${running.length} running too, and remove ${running.length === 1 ? 'it' : 'them'}: whatever ${running.length === 1 ? 'it is' : 'they are'} doing is cut off` +
    (running.some(s => s.provider === 'tmux') ? ' (a tmux terminal stays on its device, and can be opened again from there)' : '');
  renderRemoveCount();
  p.dialog.open();
}

// ---- Dragging ----

/** A session or group starts being dragged. */
export function startDrag(event: DragEvent, d: Dragged): void {
  dragging = d;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = d.kind === 'session' ? 'copyMove' : 'move';
    event.dataTransfer.setData('text/plain', d.kind === 'session' ? d.id : String(d.id));
  }
  document.body.classList.add(d.kind === 'session' ? 'dragging-session' : 'dragging-group');
  if (d.kind === 'group' && d.parentId !== null) document.body.classList.add('dragging-inner-group');
}

export function endDrag(): void {
  dragging = null;
  document.body.classList.remove('dragging-session', 'dragging-group', 'dragging-inner-group');
  for (const z of document.querySelectorAll('.drop')) z.classList.remove('drop');
}

const changeFor = (place: DropPlace | null, copy: boolean) =>
  dragging && place ? dropChange(dragging, place, { groups: app.state.groups ?? [], listBy: hooks.listBy(), copy }) : null;

/**
 * Makes part of the list a place to drop on: `place` says what it is now (null: nothing goes here).
 * Where one is inside another (a group in a group), the innermost under the pointer is the one.
 */
export function zone(node: HTMLElement, place: () => DropPlace | null): void {
  node.addEventListener('dragover', event => {
    if (!dragging) return;
    event.stopPropagation();
    for (const z of document.querySelectorAll('.drop')) if (z !== node) z.classList.remove('drop');
    const copy = event.ctrlKey || event.altKey;
    if (!changeFor(place(), copy)) return node.classList.remove('drop');
    event.preventDefault();
    // Ctrl or Alt puts a session in one more group; a group is only ever in one.
    if (event.dataTransfer) event.dataTransfer.dropEffect = dragging.kind === 'session' && copy ? 'copy' : 'move';
    node.classList.add('drop');
  });
  node.addEventListener('dragleave', event => { if (!node.contains(event.relatedTarget as Node | null)) node.classList.remove('drop'); });
  node.addEventListener('drop', event => {
    if (!dragging) return;
    event.stopPropagation();
    const change = changeFor(place(), event.ctrlKey || event.altKey);
    node.classList.remove('drop');
    if (!change) return;
    event.preventDefault();
    endDrag();
    void apply(change);
  });
}

async function apply(change: NonNullable<ReturnType<typeof changeFor>>): Promise<void> {
  try {
    if ('group' in change) {
      await api('PATCH', path`/api/groups/${change.group}`, { parentId: change.parentId });
      if (change.parentId !== null) hooks.showGroup(change.parentId);
    } else {
      const { session, ...rest } = change;
      await api('PATCH', path`/api/sessions/${session}`, rest);
    }
  } catch (e) {
    listError((e as Error).message);
  }
}
