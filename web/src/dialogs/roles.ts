// Roles (top bar): the owner's standing instructions for how a session works, saved with the skills
// and the session tools that work needs. A list on the left; on the right the one chosen. Given to a
// session when it starts (New session) or later (Role on its page). Its instructions can be imported
// from a Markdown file (an agent's .md fills the name and description from its header) or written by
// the manager's AI. Changes not saved are asked about once.
import type { Role } from '../../../src/shared/protocol/index.ts';
import { MAX_ROLE_DESCRIPTION, MAX_ROLE_INSTRUCTIONS, MAX_ROLE_NAME, readSkillFile } from '../../../src/shared/protocol/index.ts';
import { h, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { accessSummary } from '../logic/access.ts';
import { loadRoles } from '../app/roles.ts';
import { app } from '../app/state.ts';
import { work } from '../app/work.ts';
import { accessPicker } from '../ui/accesspick.ts';
import { check, field, hint, lazy, makeDialog, sureButton } from '../ui/dialog.ts';
import { skillPicker } from '../ui/skillpick.ts';

let list: Role[] = [];
/** The role in the form; a new one has no id. */
let editing: Partial<Role> | null = null;
let saved = '';
let note = '';
/** A second try to leave changes unsaved, until then. */
let leaving = 0;

const PLACEHOLDER = 'For example:\nYou lead the work on a project. Break it into tasks, start a session for each, check what they report, and review it before you call it done. Keep the task notes up to date.';

const companyName = (id: string) => work.now.companies.find(c => c.id === id)?.name ?? 'a deleted company';

const parts = lazy(() => {
  const items = h('ul', { className: 'skill-list' });
  const add = h('button', { type: 'button', textContent: 'New role', on: { click: () => choose(null) } });
  const name = h('input', { maxLength: MAX_ROLE_NAME, autocomplete: 'off', required: true, placeholder: 'Project lead' });
  const description = h('input', { maxLength: MAX_ROLE_DESCRIPTION, autocomplete: 'off', placeholder: 'What it is for, in a sentence' });
  const instructions = h('textarea', { rows: 12, maxLength: MAX_ROLE_INSTRUCTIONS, spellcheck: true, placeholder: PLACEHOLDER, attrs: { 'aria-label': 'Instructions' } });
  const draft = h('button', { type: 'button', className: 'subtle', textContent: 'Write with AI', title: 'Have the manager\'s AI write (or improve) the instructions, from the name and what it is for' });
  const file = h('input', { type: 'file', accept: '.md,.markdown,.txt,text/markdown,text/plain', hidden: true });
  const load = h('button', { type: 'button', className: 'subtle', textContent: 'Import…', title: 'Fill the instructions from a Markdown file (an agent\'s .md fills the name and what it is for from its header)' });
  const skills = skillPicker(undefined, { label: 'Add a skill to the role' });
  const give = check('Give it the session tools');
  const access = accessPicker({ onChange: () => { /* read on save */ } });
  const about = hint();
  const remove = sureButton('Delete', 'Delete it for good?', () => removeRole(), 'subtle');
  const form = h('div', { className: 'skill-form' },
    field('Name', name), field('What it is for', description),
    h('div', { className: 'skill-version-row' }, h('span', { className: 'field-name role-instructions-label', textContent: 'Instructions (Markdown)' }), draft, load, file),
    instructions,
    h('div', { className: 'skills-row' }, h('span', { className: 'field-name', textContent: 'Skills it gives' }), skills.element),
    give.label, access.element, about);
  const dialog = makeDialog({ id: 'roles-dialog', title: 'Roles', className: 'wide-dialog', submit: 'Save', cancel: 'Close', onSubmit: () => save() },
    h('div', { className: 'skills-layout' }, h('div', { className: 'skill-side' }, add, items), form));
  dialog.extra.append(remove);
  give.box.addEventListener('change', () => show(access.element, give.box.checked));
  draft.addEventListener('click', () => void writeWithAi());
  load.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const chosen = file.files?.[0];
    file.value = '';
    if (!chosen) return;
    dialog.error();
    if (chosen.size > MAX_ROLE_INSTRUCTIONS * 4) return dialog.error('That file is too big for a role.');
    fillFrom(await chosen.text());
  });
  // A whole agent or role file pasted in: its header names it.
  instructions.addEventListener('paste', () => setTimeout(() => { if (/^\uFEFF?---\s*\r?\n/.test(instructions.value)) fillFrom(instructions.value); }));
  for (const input of [name, description, instructions]) input.addEventListener('input', () => { if (note) { note = ''; renderHint(); } });
  const unsaved = (event: Event) => {
    if (!changed() || Date.now() < leaving) return;
    event.preventDefault();
    leaving = Date.now() + 5000;
    dialog.error('Your changes are not saved. Save them, or close again to leave them.');
  };
  dialog.dialog.addEventListener('cancel', unsaved);
  dialog.form.addEventListener('submit', event => { if ((event.submitter as HTMLButtonElement | null)?.value === 'cancel') unsaved(event); });
  return { dialog, items, name, description, instructions, draft, skills, give, access, about, remove };
});

/** A Markdown file's instructions in the form; a header (name, description) fills those where they are empty. */
function fillFrom(text: string): void {
  const p = parts();
  const read = readSkillFile(text);
  if (!p.name.value.trim() && read.name) p.name.value = read.name.slice(0, MAX_ROLE_NAME);
  if (!p.description.value.trim() && read.description) p.description.value = read.description.slice(0, MAX_ROLE_DESCRIPTION);
  const body = read.body.trim();
  if (body.length > MAX_ROLE_INSTRUCTIONS) p.dialog.error(`Only the first ${MAX_ROLE_INSTRUCTIONS.toLocaleString('en')} characters fit in a role.`);
  p.instructions.value = body.slice(0, MAX_ROLE_INSTRUCTIONS);
}

async function writeWithAi(): Promise<void> {
  const p = parts();
  p.draft.disabled = true;
  p.draft.textContent = 'Writing…';
  p.dialog.error();
  try {
    const { instructions } = await api<{ instructions: string }>('POST', '/api/roles/draft', {
      name: p.name.value.trim(), description: p.description.value.trim(), instructions: p.instructions.value,
    });
    p.instructions.value = instructions;
  } catch (e) {
    p.dialog.error((e as Error).message);
  } finally {
    p.draft.disabled = false;
    p.draft.textContent = 'Write with AI';
  }
}

/** The form as the manager takes it. */
function formValue(): Omit<Role, 'id' | 'createdAt' | 'updatedAt'> {
  const p = parts();
  return {
    name: p.name.value.trim(), description: p.description.value.trim(), instructions: p.instructions.value, skills: p.skills.get(),
    ...(p.give.box.checked ? { tools: p.access.get() } : {}),
  };
}

const changed = () => !!editing && JSON.stringify(formValue()) !== saved;

function renderList(): void {
  const p = parts();
  p.items.replaceChildren(...list.map(r => h('li', {}, h('button', {
    type: 'button', className: 'skill-item', attrs: { 'aria-current': String(editing?.id === r.id) }, on: { click: () => choose(r) },
  }, h('span', { className: 'skill-name', textContent: r.name }),
  h('span', { className: 'skill-what', textContent: r.description || 'No description' })))));
  if (!list.length) p.items.append(h('li', { className: 'hint', textContent: 'No roles yet.' }));
}

function renderHint(): void {
  const p = parts();
  const tools = editing?.tools;
  p.about.textContent = [
    note,
    'A session given this role is told its instructions, gets its skills, and gets its session tools (what they reach is set above). Give a role when you start a session (New session) or on a session\'s page (Role).',
    tools && editing?.id ? `Saved with session tools: ${accessSummary(tools, companyName)}.` : '',
  ].filter(Boolean).join(' ');
  show(p.remove, !!editing?.id);
  show(p.draft, !!app.state.assistant?.available);
  if (p.dialog.submit) p.dialog.submit.textContent = editing?.id ? 'Save' : 'Add role';
}

function choose(role: Role | null): void {
  const p = parts();
  if (role && role.id === editing?.id) return;
  if (changed() && Date.now() >= leaving) {
    leaving = Date.now() + 5000;
    return p.dialog.error(`Your changes to ${editing?.name || 'the new role'} are not saved. Save them, or click again to leave them.`);
  }
  leaving = 0;
  editing = role ? { ...role } : { name: '', description: '', instructions: '', skills: [] };
  note = '';
  p.name.value = editing.name ?? '';
  p.description.value = editing.description ?? '';
  p.instructions.value = editing.instructions ?? '';
  p.skills.set(editing.skills ?? []);
  p.give.box.checked = !!editing.tools;
  p.access.set(editing.tools);
  show(p.access.element, !!editing.tools);
  saved = JSON.stringify(formValue());
  p.dialog.error();
  renderList();
  renderHint();
  if (!role) p.name.focus();
}

async function save(): Promise<false> {
  const p = parts();
  const form = formValue();
  if (form.tools) {
    const problem = p.access.problem();
    if (problem) throw new Error(problem);
  }
  // Changing a role to none sends `tools: null`; a new one without tools just leaves it out.
  const done = editing?.id
    ? await api<Role>('PATCH', path`/api/roles/${editing.id}`, { ...form, tools: form.tools ?? null })
    : await api<Role>('POST', '/api/roles', form);
  list = await loadRoles(true);
  editing = null;
  leaving = 0;
  choose(list.find(r => r.id === done.id) ?? done);
  note = 'Saved.';
  renderHint();
  return false;
}

async function removeRole(): Promise<void> {
  const p = parts();
  if (!editing?.id) return;
  try {
    await api('DELETE', path`/api/roles/${editing.id}`);
    list = await loadRoles(true);
    editing = null;
    choose(list[0] ?? null);
  } catch (e) {
    p.dialog.error((e as Error).message);
  }
}

/** Opens the library, on a role when given. */
export async function openRoles(id?: string): Promise<void> {
  const p = parts();
  editing = null;
  leaving = 0;
  p.dialog.open();
  try {
    list = await loadRoles(true);
  } catch (e) {
    p.dialog.error((e as Error).message);
  }
  choose(list.find(r => r.id === id) ?? list[0] ?? null);
}
