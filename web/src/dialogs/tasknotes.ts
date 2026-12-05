// A task's notes, in its dialog: its sessions' reports, the overseer's and the owner's own, each with
// who wrote it; any can be rewritten or deleted, and a note can be given to the task's sessions in
// their prompts. Tasks come without their notes (reports make them large): the ones of the task shown
// are fetched, and fetched again when its notesKey says they changed. Under them, the files its
// sessions changed, as each one's latest report found them.
import type { BoardTask, TaskNote } from '../../../src/shared/protocol/index.ts';
import { h, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { ago, plural } from '../logic/sessions.ts';
import { noteKind } from '../logic/work.ts';
import { repoAddress } from '../logic/repoboard.ts';
import { nav } from '../app/nav.ts';
import { deviceById } from '../app/state.ts';
import { check, field } from '../ui/dialog.ts';
import { markdown } from '../ui/markdown.ts';

const LETTERS: Record<string, string> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R', untracked: 'U', conflict: '!' };

export class TaskNotes {
  readonly element: HTMLElement;
  private list = h('ul', { className: 'task-notes' });
  private files = h('div', { className: 'task-files', hidden: true });
  private title = h('input', { maxLength: 200, placeholder: 'Title (optional)', autocomplete: 'off', attrs: { 'aria-label': 'Title of the note' } });
  private text = h('textarea', { rows: 3, placeholder: 'A note: what was found, decided or is still to do', attrs: { 'aria-label': 'Note' } });
  private context = check('Give it to its sessions (added to their prompts)', true);
  private add = h('button', { type: 'button', textContent: 'Add note' });
  private task: BoardTask | null = null;
  private here: { taskId: number; key: string; notes: TaskNote[] } | null = null;
  private coming: { taskId: number; key: string; promise: Promise<TaskNote[]> } | null = null;
  /** The note being rewritten, as it is in its boxes. */
  private draft: { id: number; title: string; text: string; context: boolean } | null = null;
  private opened = new Set<number>();
  private error: (message?: string) => void;
  /** Closes the dialog the notes are in (a file opened in Repos). */
  private leave: () => void;

  constructor(error: (message?: string) => void, leave: () => void) {
    this.error = error;
    this.leave = leave;
    this.add.addEventListener('click', () => void this.addNote());
    this.element = h('div', { className: 'task-notes-part' }, h('h3', { textContent: 'Notes' }), this.list, this.files,
      h('div', { className: 'note-new' }, this.title, this.text, h('div', { className: 'note-new-row' }, this.context.label, this.add)));
  }

  /** A note written and not added yet. */
  pending(): boolean {
    return !!this.text.value.trim();
  }

  /** For another task (or a new one: no notes until it is saved). */
  reset(task: BoardTask | null): void {
    this.task = task;
    this.draft = null;
    this.opened.clear();
    this.title.value = '';
    this.text.value = '';
    this.context.box.checked = true;
    show(this.element, !!task);
    this.list.replaceChildren();
    this.list.dataset.task = '';
    if (task) this.show(task);
  }

  /** The task as it is now: its notes as they are here, fetched again when they changed. */
  show(task: BoardTask): void {
    this.task = task;
    const notes = this.here?.taskId === task.id ? this.here.notes : [];
    this.fill(task, notes);
    if (this.here?.taskId === task.id && this.here.key === task.notesKey) return;
    this.fetch(task).then(() => { if (this.task?.id === task.id) this.fill(this.task, this.here!.notes); },
      e => this.error(`Its notes could not be fetched: ${(e as Error).message}`));
  }

  private fetch(task: BoardTask): Promise<TaskNote[]> {
    if (this.coming?.taskId === task.id && this.coming.key === task.notesKey) return this.coming.promise;
    const promise = api<TaskNote[]>('GET', path`/api/tasks/${task.id}/notes`).then(notes => {
      if (this.task?.id === task.id) this.here = { taskId: task.id, key: task.notesKey, notes };
      return notes;
    }).finally(() => { if (this.coming?.promise === promise) this.coming = null; });
    this.coming = { taskId: task.id, key: task.notesKey, promise };
    return promise;
  }

  /** A change the manager answered, shown at once (the notes are fetched again when the tasks come with it). */
  private changedHere(change: (notes: TaskNote[]) => TaskNote[]): void {
    if (!this.task) return;
    if (this.here?.taskId === this.task.id) this.here = { ...this.here, notes: change(this.here.notes) };
    this.fill(this.task, this.here?.taskId === this.task.id ? this.here.notes : []);
  }

  private async call<T>(method: string, url: string, body?: unknown): Promise<T | undefined> {
    this.error();
    try {
      return await api<T>(method, url, body);
    } catch (e) {
      this.error((e as Error).message);
      return undefined;
    }
  }

  /** Adds the note written; true when there was none or it was added. */
  async addNote(): Promise<boolean> {
    const task = this.task;
    const text = this.text.value.trim();
    if (!text || !task) return true;
    this.add.disabled = true;
    const added = await this.call<TaskNote>('POST', path`/api/tasks/${task.id}/notes`, { title: this.title.value.trim() || undefined, text, context: this.context.box.checked });
    this.add.disabled = false;
    if (!added) return false;
    this.text.value = '';
    this.title.value = '';
    this.changedHere(notes => [...notes, added]);
    return true;
  }

  private fill(task: BoardTask, notes: TaskNote[]): void {
    // A note being rewritten stays as it is while others come in.
    if (this.draft && this.list.querySelector('.editing') && notes.some(n => n.id === this.draft!.id)) return;
    if (this.draft && !notes.some(n => n.id === this.draft!.id)) this.draft = null;
    const atBottom = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 40;
    this.list.replaceChildren(...(notes.length || !task.noteCount
      ? notes.map((n, i) => this.item(n, i === notes.length - 1))
      : [h('li', { className: 'hint', textContent: `Fetching ${plural(task.noteCount, 'note')}…` })]));
    // The newest is what matters most, and it is at the bottom.
    if (atBottom || this.list.dataset.task !== String(task.id)) requestAnimationFrame(() => { this.list.scrollTop = this.list.scrollHeight; });
    this.list.dataset.task = String(task.id);
    show(this.list, notes.length > 0 || task.noteCount > 0);
    this.fillFiles(notes);
  }

  private item(n: TaskNote, last: boolean): HTMLLIElement {
    if (this.draft?.id === n.id) return this.editor(n);
    const kind = noteKind(n.text);
    // A long one is folded, but for the newest.
    const long = !last && n.text.length > 700 && !this.opened.has(n.id);
    const edit = h('button', { type: 'button', className: 'subtle', textContent: 'Edit', on: { click: () => {
      this.draft = { id: n.id, title: n.title ?? '', text: n.text, context: !!n.context };
      if (this.task) this.fill(this.task, this.here?.notes ?? []);
      this.list.querySelector<HTMLTextAreaElement>('.editing textarea')?.focus();
    } } });
    let armed = false;
    const remove = h('button', { type: 'button', className: 'subtle', textContent: 'Delete' });
    remove.addEventListener('click', async () => {
      if (!armed) { armed = true; remove.textContent = 'Delete it?'; remove.classList.add('danger'); return; }
      if (this.task && await this.call('DELETE', path`/api/tasks/${this.task.id}/notes/${n.id}`) !== undefined) this.changedHere(notes => notes.filter(x => x.id !== n.id));
    });
    return h('li', { className: n.context ? 'context' : '' },
      h('div', { className: 'note-head' },
        h('span', { className: 'note-by', textContent: `${n.by} · ${ago(n.at, Date.now())}${n.editedAt ? ' · edited' : ''}` }),
        kind ? h('span', { className: `mark${/blocked|needs changes/.test(kind) ? ' waiting' : ''}`, textContent: kind }) : null,
        n.context ? h('span', { className: 'mark ahead', textContent: 'in its prompts', title: 'Every session for this task is given it in its prompt, as context' }) : null,
        h('span', { className: 'note-actions' }, edit, remove)),
      n.title ? h('strong', { className: 'note-title', textContent: n.title }) : null,
      h('div', { className: `md${long ? ' folded' : ''}` }, markdown(n.text)),
      long ? h('button', { type: 'button', className: 'subtle', textContent: 'Show all', on: { click: () => { this.opened.add(n.id); if (this.task) this.fill(this.task, this.here?.notes ?? []); } } }) : null);
  }

  private editor(n: TaskNote): HTMLLIElement {
    const d = this.draft!;
    const title = h('input', { maxLength: 200, value: d.title, placeholder: 'Title (optional)', autocomplete: 'off', attrs: { 'aria-label': 'Title' } });
    const text = h('textarea', { rows: 6, value: d.text, attrs: { 'aria-label': 'Note' } });
    const context = check('Give it to its sessions (added to their prompts)', d.context);
    title.addEventListener('input', () => { d.title = title.value; });
    text.addEventListener('input', () => { d.text = text.value; });
    context.box.addEventListener('change', () => { d.context = context.box.checked; });
    const cancel = h('button', { type: 'button', textContent: 'Cancel', on: { click: () => { this.draft = null; if (this.task) this.fill(this.task, this.here?.notes ?? []); } } });
    const save = h('button', { type: 'button', className: 'primary', textContent: 'Save note' });
    save.addEventListener('click', async () => {
      if (!this.task) return;
      save.disabled = true;
      const saved = await this.call<TaskNote>('PATCH', path`/api/tasks/${this.task.id}/notes/${n.id}`, { title: title.value, text: text.value, context: context.box.checked });
      save.disabled = false;
      if (!saved) return;
      this.draft = null;
      this.changedHere(notes => notes.map(x => (x.id === saved.id ? saved : x)));
    });
    return h('li', { className: 'editing' }, field('Title', title), text, context.label, h('div', { className: 'note-actions' }, cancel, save));
  }

  /** The files its sessions changed, as each one's latest report found them, by repository. */
  private fillFiles(notes: TaskNote[]): void {
    const latest = new Map<string, TaskNote>();
    for (const n of notes) if (n.files?.length) latest.set(n.by, n);
    const files = [...latest.values()].flatMap(n => n.files ?? []);
    show(this.files, files.length > 0);
    if (!files.length) return this.files.replaceChildren();
    const where = (f: { deviceId: string; repo: string }) => `${f.deviceId}\n${f.repo}`;
    this.files.replaceChildren(
      h('h3', { textContent: 'Files changed' }),
      h('p', { className: 'hint', textContent: `As ${latest.size === 1 ? 'its latest report' : 'its sessions\' latest reports'} found them. Starred ones are named in the report.` }),
      ...[...new Set(files.map(where))].map(key => {
        const here = files.filter(f => where(f) === key);
        const { deviceId, repo } = here[0]!;
        return h('div', { className: 'task-file-repo' },
          h('span', { className: 'field-name', textContent: `${repo.split(/[\\/]/).filter(Boolean).pop()} on ${deviceById(deviceId)?.name ?? 'a device'}` }),
          h('ul', {}, ...here.map(f => {
            // Its change, in Repos (a file committed since opens as it is now).
            const href = repoAddress({ deviceId, path: repo }, f.commit ? { diff: `${f.commit}:${f.path}` } : { change: f.path });
            const a = h('a', { className: `task-file${f.named ? ' named' : ''}`, href, title: `${f.path} · ${f.commit ? `in commit ${f.commit.slice(0, 7)}` : f.kind}` },
              h('span', { className: `kind ${f.kind}`, textContent: LETTERS[f.kind] ?? '?' }),
              h('span', { textContent: `${f.named ? '★ ' : ''}${f.path}` }),
              f.commit ? h('span', { className: 'hint', textContent: f.commit.slice(0, 7) }) : null);
            a.addEventListener('click', event => {
              if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              this.leave();
              nav.openRepos(new URL(href, location.origin).searchParams);
            });
            return h('li', {}, a);
          })));
      }));
  }
}
