// A session in the list: its CLI, its name, its status, its device and folder and when it was last
// active, and (where a mouse is over it) its pin and groups. Made once per place in the list and
// updated in place: only what changed is touched. While selecting, a click ticks it instead of
// opening it; otherwise it can be dragged onto Pinned, a group or its device (ui/arrange.ts).
import type { SessionInfo } from '../../../src/shared/protocol/index.ts';
import { h, pinIcon, setClass, setText } from '../lib/dom.ts';
import { idsFound } from '../logic/search.ts';
import { activeAt, ago, folderName, sessionName } from '../logic/sessions.ts';
import { isUnread } from '../logic/unread.ts';
import type { SeenRecord } from '../logic/unread.ts';
import { app, deviceOf, status } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { groupsOf, openGroups } from '../dialogs/groups.ts';
import { placeSession } from './session.ts';
import { endDrag, startDrag, toggle } from './arrange.ts';

export interface RowContext {
  now: number;
  seen: SeenRecord;
  search: string;
  /** The sessions ticked, while selecting. */
  picked: ReadonlySet<string> | null;
}

export class SessionRow {
  readonly li: HTMLLIElement;
  private link: HTMLAnchorElement;
  private badge: HTMLSpanElement;
  private title: HTMLSpanElement;
  private pill: HTMLSpanElement;
  private where: HTMLSpanElement;
  private tag: HTMLSpanElement;
  private whereText: Text;
  private found: HTMLSpanElement;
  private pin: HTMLButtonElement;
  private groups: HTMLButtonElement;
  private session!: SessionInfo;
  private box: HTMLInputElement;
  /** The key of the section it is listed in (where a drag starts from), and whether it can be dragged from there. */
  private from = '';
  private picking = false;
  private named: boolean;
  private last = '';

  constructor(named: boolean) {
    this.named = named;
    this.badge = h('span', { className: 'badge' });
    this.title = h('span', { className: 'title' });
    this.pill = h('span', { className: 'pill' });
    this.tag = h('span', { className: 'tag', hidden: true });
    this.whereText = document.createTextNode('');
    this.where = h('span', { className: 'where' }, this.tag, this.whereText);
    this.found = h('span', { className: 'found-ids', hidden: true });
    this.link = h('a', { className: 'session-item' }, this.badge, this.title, this.pill, this.where, this.found);
    this.link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      if (this.picking) toggle(this.session.id);
      else nav.openSession(this.session.id);
    });
    this.link.addEventListener('dragstart', event => {
      if (!this.link.draggable) return event.preventDefault();
      startDrag(event, { kind: 'session', id: this.session.id, deviceId: this.session.deviceId, from: this.from });
    });
    this.link.addEventListener('dragend', endDrag);
    this.box = h('input', { type: 'checkbox', className: 'pick-box', hidden: true, on: { change: () => toggle(this.session.id) } });
    this.pin = h('button', { type: 'button', className: 'row-tool' }, pinIcon());
    this.pin.addEventListener('click', () => void placeSession(this.session.id, { pinned: !(app.state.pinned ?? []).includes(this.session.id) }));
    this.groups = h('button', { type: 'button', className: 'row-tool', title: 'Put it in groups of your own', on: { click: () => openGroups(this.session.id) } });
    this.li = h('li', { className: 'session-row' }, this.box, this.link, h('span', { className: 'row-tools' }, this.pin, this.groups));
  }

  /** Brings it up to date; touches the page only where something it shows changed. */
  update(s: SessionInfo, ctx: RowContext, from = ''): void {
    this.session = s;
    this.from = from;
    this.picking = !!ctx.picked;
    // Nowhere to drop it from a search's or the Recent list, nor while ticking.
    this.link.draggable = !ctx.picked && !!from && from !== 'found' && from !== 'recent' && from !== 'asking';
    const ticked = !!ctx.picked?.has(s.id);
    this.box.hidden = !ctx.picked;
    this.box.checked = ticked;
    this.box.setAttribute('aria-label', `Select ${sessionName(s)}`);
    this.li.classList.toggle('picking', !!ctx.picked);
    this.li.classList.toggle('picked', ticked);
    const [cls, label] = status(s, ctx.now);
    const queued = app.state.queued.filter(q => q.sessionId === s.id).length;
    const where = [this.named ? deviceOf(s)?.name ?? 'unknown device' : '', folderName(s.cwd), ago(activeAt(s), ctx.now), queued ? `${queued} queued` : '']
      .filter(Boolean).join(' · ');
    const unread = isUnread(s, ctx.seen, app.selected);
    const pinned = (app.state.pinned ?? []).includes(s.id);
    const inGroups = groupsOf(s.id).length;
    const tag = s.external ? (s.external.background ? 'background run' : 'view only') : '';
    const key = [s.id, s.provider, sessionName(s), cls, label, where, unread, pinned, inGroups, tag, app.selected === s.id, ctx.search].join('\u0000');
    if (key === this.last) return;
    this.last = key;
    this.link.href = `/sessions/${encodeURIComponent(s.id)}`;
    setClass(this.link, `session-item${unread ? ' unread' : ''}`);
    this.link.setAttribute('aria-current', String(app.selected === s.id));
    setClass(this.badge, `badge ${s.provider}`);
    setText(this.badge, s.provider);
    setText(this.title, sessionName(s));
    this.title.title = unread ? 'New since you last looked at it here' : '';
    setClass(this.pill, `pill ${cls}`);
    setText(this.pill, label);
    this.tag.hidden = !tag;
    setText(this.tag, tag);
    if (this.whereText.data !== where) this.whereText.data = where;
    this.pin.setAttribute('aria-pressed', String(pinned));
    this.pin.title = pinned ? 'Unpin' : 'Pin at the top of the list';
    this.pin.setAttribute('aria-label', this.pin.title);
    setText(this.groups, inGroups ? `Groups (${inGroups})` : 'Groups');
    // Found by the search: the IDs it is in, with the part searched for marked.
    const ids = ctx.search ? idsFound(s, ctx.search) : [];
    this.found.hidden = !ids.length;
    this.found.replaceChildren(...ids.map(({ what, id, at: [a, b] }) =>
      h('span', { className: 'where found-id' }, `${what} `, id.slice(0, a), h('mark', { textContent: id.slice(a, b) }), id.slice(b))));
  }
}
