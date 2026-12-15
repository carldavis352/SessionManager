// A company's or project's tasks as a board: To do, In progress, In review, Done. Each card is kept
// by its task's id and redrawn only when what it shows changed; an update moves, adds and removes
// only the cards that changed. A card is dragged to another column to change its status. On a
// phone the columns are one above another and each folds to its heading (Done to begin with).
import type { BoardTask, TaskStatus } from '../../../../src/shared/protocol/index.ts';
import { h, setText, show } from '../../lib/dom.ts';
import { KeyedViews, arrange } from '../../lib/keyed.ts';
import { loadJson, save, saveJson } from '../../lib/storage.ts';
import type { StatusClass } from '../../logic/sessions.ts';
import { ago, plural } from '../../logic/sessions.ts';
import { COLUMNS, boardColumns, cardMarks, dropChange } from '../../logic/work.ts';
import { narrow } from '../../app/state.ts';

export interface BoardHooks {
  openTask(task: BoardTask): void;
  run(task: BoardTask): void;
  /** A change to the manager; errors are shown by the view. */
  change(method: string, path: string, body?: unknown): Promise<unknown>;
  /** The address that opens a task, for its link. */
  taskHref(task: BoardTask): string;
  projectName(id: string): string | undefined;
  sessionStatuses(task: BoardTask): StatusClass[];
}

interface CardView {
  node: HTMLDivElement;
  title: HTMLAnchorElement;
  text: Text;
  id: HTMLSpanElement;
  meta: HTMLSpanElement;
  /** What it last showed: redrawn only when this changes. */
  sig: string;
  task: BoardTask;
}

interface ColumnView {
  caption: Text;
  total: HTMLElement;
  size: number;
  status: TaskStatus;
  section: HTMLElement;
  count: HTMLSpanElement;
  cards: HTMLDivElement;
  shelve: HTMLButtonElement | null;
  toggle: HTMLButtonElement | null;
}

/** A plain click goes there in this page; with a key held (or the middle button) the browser opens a tab as usual. */
export function leads(a: HTMLAnchorElement, go: () => void): HTMLAnchorElement {
  a.addEventListener('click', event => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go();
  });
  return a;
}

export class Board {
  readonly element: HTMLDivElement;
  private hooks: BoardHooks;
  private columns: ColumnView[];
  private views: KeyedViews<BoardTask, CardView>;
  private tasks = new Map<number, BoardTask>();
  private paddedCounts = false;
  private folded = new Set(loadJson<string[]>('work-folded-columns', ['done'], v => Array.isArray(v)));
  private showArchived = false;
  private showProject = false;
  private now = Date.now();

  constructor(hooks: BoardHooks) {
    this.hooks = hooks;
    this.showArchived = loadJson('work-archived', false, v => typeof v === 'boolean');
    this.views = new KeyedViews(task => this.makeCard(task), (view, task) => this.updateCard(view, task));
    this.columns = COLUMNS.map(([status, label]) => this.makeColumn(status, label));
    this.element = h('div', { className: 'board' }, ...this.columns.map(c => c.section));
  }

  setLabels(labels?: Partial<Record<TaskStatus, string>>, overview?: HTMLElement): void {
    this.paddedCounts = !!overview;
    for (const [i, column] of this.columns.entries()) {
      this.updateCount(column, column.size);
      const standard = COLUMNS[i]![1];
      const custom = labels?.[column.status];
      if (overview) {
        const item = h('div', { className: 'board-stat' }, h('small', { textContent: custom || standard }), column.total);
        item.style.color = 'var(--' + column.status + ')';
        overview.append(item);
      }
      column.caption.data = overview ? custom || standard : custom ? custom + ' / ' + standard : standard;
    }
  }

  private updateCount(column: ColumnView, size: number): void {
    column.size = size;
    const count = String(size);
    setText(column.count, this.paddedCounts ? count.padStart(2, '0') : count);
    if (this.paddedCounts) setText(column.total, count.padStart(2, '0'));
  }

  private makeColumn(status: TaskStatus, label: string): ColumnView {
    const count = h('span', { className: 'count' });
    const done = status === 'done';
    const shelve = done ? h('button', { type: 'button', className: 'subtle column-action', textContent: 'Archive all' }) : null;
    const toggle = done ? h('button', { type: 'button', className: 'subtle show-archived' }) : null;
    const caption = document.createTextNode(label);
    const head = h('h2', {}, h('span', { className: 'column-fold', attrs: { 'aria-hidden': 'true' } }), caption, count, shelve);
    const cards = h('div', { className: 'cards' });
    const section = h('section', { className: `column${this.folded.has(status) ? ' folded' : ''}`, data: { status } }, head, cards);
    shelve?.addEventListener('click', () => {
      const ids = [...this.tasks.values()].filter(t => t.status === 'done' && !t.archivedAt).map(t => t.id);
      if (ids.length) void this.hooks.change('POST', '/api/tasks/archive', { taskIds: ids });
    });
    toggle?.addEventListener('click', () => {
      this.showArchived = !this.showArchived;
      saveJson('work-archived', this.showArchived);
      this.render([...this.tasks.values()], this.showProject);
    });
    // On a phone each folds to its heading, so what is in progress is not below a long To do.
    head.addEventListener('click', event => {
      if (!narrow.matches || (event.target as HTMLElement).closest('button')) return;
      if (!this.folded.delete(status)) this.folded.add(status);
      save('work-folded-columns', JSON.stringify([...this.folded]));
      section.classList.toggle('folded', this.folded.has(status));
    });
    section.addEventListener('dragover', event => { event.preventDefault(); section.classList.add('dropping'); });
    section.addEventListener('dragleave', event => { if (!section.contains(event.relatedTarget as Node | null)) section.classList.remove('dropping'); });
    section.addEventListener('drop', event => {
      event.preventDefault();
      section.classList.remove('dropping');
      const id = Number(event.dataTransfer?.getData('text/plain'));
      const task = this.tasks.get(id);
      const change = dropChange(task, status);
      if (task && change) void this.hooks.change('PATCH', `/api/tasks/${task.id}`, change);
    });
    return { size: 0, total: h('strong', { textContent: '00' }), caption, status, section, count, cards, shelve, toggle };
  }

  private makeCard(task: BoardTask): CardView {
    const id = h('span', { className: 'card-id' });
    const text = document.createTextNode('');
    const title = leads(h('a', { className: 'card-title', draggable: false }, id, text), () => this.hooks.openTask(this.tasks.get(task.id) ?? task));
    const meta = h('span', { className: 'meta' });
    const node = h('div', { className: 'card', draggable: true }, title, meta);
    node.addEventListener('dragstart', event => {
      event.dataTransfer?.setData('text/plain', String(task.id));
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    return { node, title, text, id, meta, sig: '', task };
  }

  private updateCard(view: CardView, task: BoardTask): void {
    view.task = task;
    const statuses = this.hooks.sessionStatuses(task);
    const project = this.showProject && task.projectId ? this.hooks.projectName(task.projectId) : undefined;
    const marks = cardMarks(task, statuses, project);
    const when = ago(task.updatedAt, this.now);
    const sig = JSON.stringify([task.title, task.status, task.archivedAt, marks, when]);
    if (sig === view.sig) return;
    view.sig = sig;
    setText(view.id, `#${task.id}`);
    setText(view.text, task.title);
    view.title.href = this.hooks.taskHref(task);
    view.node.classList.toggle('archived', !!task.archivedAt);
    // What is to do can be run from its card; what is done can go in the archive, or come back out.
    const action = task.status === 'todo'
      ? h('button', { type: 'button', className: 'card-run', textContent: 'Run', title: 'Start an AI session for this task', on: { click: event => { event.stopPropagation(); this.hooks.run(view.task); } } })
      : task.status === 'done'
        ? h('button', {
          type: 'button', className: 'card-run', textContent: task.archivedAt ? 'Unarchive' : 'Archive',
          title: task.archivedAt ? 'Take it out of the archive, back onto the board' : 'Put it in the archive: off the board until you show archived tasks',
          on: { click: event => { event.stopPropagation(); void this.hooks.change('PATCH', `/api/tasks/${task.id}`, { archived: !view.task.archivedAt }); } },
        })
        : null;
    view.meta.replaceChildren(...marks.map(m => h('span', { className: `mark${m.tone ? ` ${m.tone}` : ''}`, textContent: m.text, title: m.title ?? '' })),
      h('span', { className: 'when', textContent: when }), ...(action ? [action] : []));
  }

  /** Shows these tasks; `showProject`: the company's board, where a card names its project. */
  render(tasks: BoardTask[], showProject: boolean): void {
    this.now = Date.now();
    this.showProject = showProject;
    this.tasks = new Map(tasks.map(t => [t.id, t]));
    const columns = boardColumns(tasks);
    const all = this.views.sync([...columns.flatMap(c => [...c.cards, ...c.archived])], t => String(t.id));
    const byId = new Map(all.map(v => [v.task.id, v]));
    for (const [i, column] of columns.entries()) {
      const view = this.columns[i]!;
      this.updateCount(view, column.cards.length);
      if (view.shelve) {
        show(view.shelve, column.cards.length > 0);
        view.shelve.title = `Put the ${plural(column.cards.length, 'done task')} here in the archive, off the board`;
      }
      const wanted: HTMLElement[] = column.cards.map(t => byId.get(t.id)!.node);
      if (view.toggle) {
        setText(view.toggle, this.showArchived ? `Hide ${column.archived.length} archived` : `Show ${column.archived.length} archived`);
        if (column.archived.length) wanted.push(view.toggle);
        if (this.showArchived) wanted.push(...column.archived.map(t => byId.get(t.id)!.node));
      }
      arrange(view.cards, wanted);
    }
  }
}
