// The list on the left: Needs you, Pinned, the owner's groups, each device (or all in one Recent
// list, or what a search found). Worked out as data on each change (logic/listing.ts), then put
// on the page by key: every section and row keeps its element, only rows whose words changed are
// touched, and only those out of place are moved. Nothing redraws on a timer: times ("5m ago")
// are brought up to date every half minute, and a session turns from Working to Idle when its
// time comes.
import type { SessionInfo } from '../../../src/shared/protocol/index.ts';
import { $, h, setText, show } from '../lib/dom.ts';
import { KeyedViews, arrange } from '../lib/keyed.ts';
import { load, save, storedSet } from '../lib/storage.ts';
import type { ListBy, Section } from '../logic/listing.ts';
import { firstListed, listSessions } from '../logic/listing.ts';
import type { SortBy } from '../logic/sessions.ts';
import { ago, countText, isStopped, isTerminal, nextStatusChange } from '../logic/sessions.ts';
import type { SeenRecord } from '../logic/unread.ts';
import { app, narrow, status } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { groupHooks, openGroupEditor } from '../dialogs/groups.ts';
import { openNewSession } from '../dialogs/newsession.ts';
import type { RowContext } from './sessionrow.ts';
import { SessionRow } from './sessionrow.ts';

const folded = storedSet('folded');
const stored = load('list-by');
let listBy: ListBy = stored === 'devices' || stored === 'groups' || stored === 'recent' ? stored : narrow.matches ? 'recent' : 'devices';
let sortBy: SortBy = load('sort-by') === 'active' ? 'active' : 'running';
let hideStopped = load('hide-stopped') === '1';
let search = '';
let seen: () => SeenRecord = () => ({ since: new Date().toISOString(), seen: {} });

interface SectionView {
  el: HTMLElement;
  head: HTMLElement;
  fold: HTMLSpanElement;
  dot: HTMLSpanElement;
  name: HTMLSpanElement;
  count: HTMLSpanElement;
  sub: HTMLSpanElement;
  tool: HTMLButtonElement;
  body: HTMLElement;
  inner: HTMLElement;
  rows: HTMLUListElement;
  empty: HTMLLIElement;
  section: Section;
}

const rows = new KeyedViews<{ key: string; session: SessionInfo; named: boolean }, SessionRow>(r => new SessionRow(r.named), () => {});
const sections = new KeyedViews<Section, SectionView>(makeSection, () => {});

function toggleFold(key: string): void {
  folded.toggle(key);
  renderList();
}

function makeSection(section: Section): SectionView {
  const fold = h('span', { className: 'fold' });
  const dot = h('span', { className: 'dot', hidden: true });
  const name = h('span', { className: 'device-name' });
  const count = h('span', { className: 'device-count', hidden: true });
  const sub = h('span', { className: 'device-sub' });
  const tool = h('button', { type: 'button', className: 'add-terminal', hidden: true });
  const head = h('div', { className: 'device-head', tabIndex: 0, attrs: { role: 'button' } }, fold, dot, name, count, sub, tool);
  const view: SectionView = {
    el: h('section'), head, fold, dot, name, count, sub, tool, body: h('div', { className: 'group-body' }),
    inner: h('div', { className: 'group-inner' }), rows: h('ul', { className: 'sessions' }),
    empty: h('li', { className: 'no-sessions' }), section,
  };
  head.addEventListener('click', () => toggleFold(view.section.key));
  head.addEventListener('keydown', event => {
    if (event.target === head && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); toggleFold(view.section.key); }
  });
  tool.addEventListener('click', event => {
    event.stopPropagation();
    const s = view.section;
    if (s.group) openGroupEditor(s.group);
    const terminal = s.device?.clis.find(c => isTerminal(c.provider));
    if (s.device && terminal) openNewSession(s.device.id, terminal.provider);
  });
  tool.addEventListener('keydown', event => event.stopPropagation());
  view.body.append(view.inner, view.rows);
  view.el.append(head, view.body);
  return view;
}

function updateSection(view: SectionView, s: Section, ctx: RowContext): void {
  view.section = s;
  const kindClass = s.kind === 'device' ? '' : ` ${s.kind === 'asking' ? 'asking-list' : s.kind}`;
  view.el.className = `device${kindClass}${s.kind === 'pinned' && !s.rows.length ? ' empty' : ''}`;
  const headed = s.kind !== 'recent' && s.kind !== 'heading';
  show(view.head, headed);
  view.head.setAttribute('aria-expanded', String(!s.folded));
  view.head.title = s.folded ? 'Show its sessions' : 'Hide its sessions';
  setText(view.fold, s.folded ? '▸' : '▾');
  setText(view.name, s.title);
  const device = s.device;
  show(view.dot, !!device);
  if (device) {
    const busy = app.state.sessions.some(x => x.deviceId === device.id && status(x, ctx.now)[0] === 'working');
    view.dot.className = `dot ${device.connected ? (busy ? 'busy' : 'on') : 'off'}`;
  }
  setText(view.sub, device && !device.connected ? `offline · ${ago(device.lastSeen, ctx.now)}` : s.sub);
  show(view.count, s.folded && s.rows.length > 0);
  setText(view.count, countText(s.rows.length));
  const terminal = device?.connected ? device.clis.find(c => isTerminal(c.provider)) : undefined;
  show(view.tool, !!s.group || !!terminal);
  setText(view.tool, s.group ? 'Edit' : '+ Terminal');
  view.tool.className = s.group ? 'add-terminal subtle' : 'add-terminal';
  view.tool.title = s.group ? `Rename, move or delete the group "${s.group.name}"` : device ? `New terminal on ${device.name}` : '';
  show(view.body, !s.folded);
  if (s.kind === 'heading') {
    view.head.hidden = true;
    view.rows.replaceChildren(...(s.title ? [h('h3', { className: 'list-heading', textContent: s.title })] : []));
    if (s.empty) view.rows.append(h('p', { className: 'list-note', textContent: s.empty }));
    return;
  }
  const items: Node[] = [];
  for (const r of s.rows) {
    const row = rowsMade.get(r.key);
    if (row) items.push(row.li);
  }
  if (!items.length && s.empty && !(s.inner?.length)) {
    setText(view.empty, s.empty);
    items.push(view.empty);
  }
  arrange(view.rows, items as HTMLElement[]);
  arrange(view.inner, (s.inner ?? []).map(inner => sectionsMade.get(inner.key)?.el).filter((x): x is HTMLElement => !!x));
}

let rowsMade = new Map<string, SessionRow>();
let sectionsMade = new Map<string, SectionView>();

/** Every section, inner groups included, in the order listed. */
const flatten = (list: readonly Section[]): Section[] => list.flatMap(s => [s, ...flatten(s.inner ?? [])]);

let statusTimer: ReturnType<typeof setTimeout> | undefined;

export function renderList(): void {
  const now = Date.now();
  for (const by of ['devices', 'groups', 'recent'] as const) $(`by-${by}`).setAttribute('aria-selected', String(listBy === by));
  $('sidebar').dataset.listBy = listBy;
  show($('sort-label'), listBy !== 'recent');
  const stopped = app.state.sessions.filter(isStopped).length;
  setText($('stopped-count'), stopped ? `(${stopped})` : '');
  const list = listSessions(app.state.sessions, app.state.devices, app.state.groups ?? [], app.state.pinned ?? [], {
    listBy, sortBy, hideStopped, search, open: app.selected, folded: folded.values(), asking: s => status(s, now)[0] === 'asking',
  });
  if (!app.state.devices.length && !search) list.push({ key: 'none', kind: 'heading', title: '', sub: '', rows: [], folded: false, empty: 'No workers have connected yet.' });
  const all = flatten(list);
  const ctx: RowContext = { now, seen: seen(), search };
  const rowViews = rows.sync(all.flatMap(s => s.rows), r => r.key);
  rowsMade = new Map(all.flatMap(s => s.rows).map((r, i) => [r.key, rowViews[i]!]));
  for (const s of all) for (const r of s.rows) rowsMade.get(r.key)?.update(r.session, ctx);
  const views = sections.sync(all, s => s.key);
  sectionsMade = new Map(all.map((s, i) => [s.key, views[i]!]));
  // Inner groups first: a group's section takes its inner groups' elements.
  for (const s of [...all].reverse()) updateSection(sectionsMade.get(s.key)!, s, ctx);
  arrange($('device-list'), list.map(s => sectionsMade.get(s.key)!.el));
  // A session turns from Working to Idle by itself a while after its output stops.
  clearTimeout(statusTimer);
  const next = nextStatusChange(app.state.sessions, now);
  if (next !== undefined) statusTimer = setTimeout(renderList, next - now + 50);
  const kept = app.state.storage;
  setText($('storage'), kept ? `Kept on the manager: ${kept.messages.toLocaleString()} message${kept.messages === 1 ? '' : 's'}, ${kept.bytes < 1048576 ? `${Math.round(kept.bytes / 1024)} KB` : `${(kept.bytes / 1048576).toFixed(1)} MB`}.` : '');
}

/** Times move on: every half minute, only the rows' words are looked at again. */
setInterval(() => { if (document.visibilityState === 'visible' && app.loaded) renderList(); }, 30_000);

function arrangeBy(by: ListBy): void {
  listBy = by;
  save('list-by', by);
  renderList();
}

export function initSidebar(seenRecord: () => SeenRecord): void {
  seen = seenRecord;
  $('by-devices').addEventListener('click', () => arrangeBy('devices'));
  $('by-groups').addEventListener('click', () => arrangeBy('groups'));
  $('by-recent').addEventListener('click', () => arrangeBy('recent'));
  $('group-new').addEventListener('click', () => openGroupEditor());
  groupHooks.shown = id => {
    if (id !== null) folded.toggle(`group:${id}`, false);
    arrangeBy('groups');
  };
  const hide = $<HTMLInputElement>('hide-stopped');
  hide.checked = hideStopped;
  hide.addEventListener('change', () => { hideStopped = hide.checked; save('hide-stopped', hideStopped ? '1' : '0'); renderList(); });
  const sort = $<HTMLSelectElement>('session-sort');
  sort.value = sortBy;
  sort.addEventListener('change', () => { sortBy = sort.value === 'active' ? 'active' : 'running'; save('sort-by', sortBy); renderList(); });
  const box = $<HTMLInputElement>('session-search');
  box.addEventListener('input', () => { search = box.value.trim(); renderList(); });
  box.addEventListener('keydown', event => {
    if (event.key === 'Escape' && box.value) {
      event.preventDefault();
      box.value = '';
      search = '';
      renderList();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const first = firstListed(listSessions(app.state.sessions, app.state.devices, app.state.groups ?? [], app.state.pinned ?? [], {
        listBy, sortBy, hideStopped, search, open: app.selected, folded: new Set(), asking: () => false,
      }));
      if (first) nav.openSession(first.id);
    }
  });
}

/** Shows the list with those waiting for an answer at the top (from a phone's top bar). */
export function showNeedsYou(): void {
  folded.toggle('asking', false);
  renderList();
  $('sidebar').scrollTop = 0;
}

export const listedBy = (): ListBy => listBy;
