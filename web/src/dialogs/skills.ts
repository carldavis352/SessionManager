// Skills (top bar): the owner's instructions for kinds of work, kept on the manager and given to
// sessions in their prompt. A list on the left; on the right the one chosen: its name, what it is
// for, and its instructions for any CLI or a version of its own for one CLI. Copy, Write with AI
// (the version shown, for its CLI), import a SKILL.md file. Changes not saved are asked about once.
import type { Skill, SkillCli } from '../../../src/shared/protocol/index.ts';
import { h, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { copyText } from '../lib/copy.ts';
import type { SkillTexts } from '../logic/skills.ts';
import { SKILL_CLIS, formOf, skillChanged, skillCliName, skillHeader, skillReach, textsOf, versionShown } from '../logic/skills.ts';
import { app } from '../app/state.ts';
import { work } from '../app/work.ts';
import { field, hint, lazy, makeDialog, sureButton } from '../ui/dialog.ts';

let list: Skill[] = [];
/** The skill in the form; a new one has no id. */
let editing: Partial<Skill> | null = null;
let shown: '' | SkillCli = '';
let texts: SkillTexts = {};
let note = '';
/** A second try to leave changes unsaved, until then. */
let leaving = 0;

const parts = lazy(() => {
  const items = h('ul', { className: 'skill-list' });
  const add = h('button', { type: 'button', textContent: 'New skill', on: { click: () => choose(null) } });
  const name = h('input', { maxLength: 80, autocomplete: 'off', required: true });
  const description = h('input', { maxLength: 1000, autocomplete: 'off', placeholder: 'When it applies, in a sentence' });
  const version = h('select', { attrs: { 'aria-label': 'Instructions for' } });
  const body = h('textarea', { rows: 14, spellcheck: false });
  const copy = h('button', { type: 'button', className: 'subtle', textContent: 'Copy', title: 'Copy the version shown' });
  const draft = h('button', { type: 'button', className: 'subtle', textContent: 'Write with AI', title: 'Have the manager\'s AI write (or improve) the version shown, from the name and what it is for' });
  const file = h('input', { type: 'file', accept: '.md,text/markdown,text/plain', hidden: true });
  const load = h('button', { type: 'button', className: 'subtle', textContent: 'Import SKILL.md', title: 'Fill this skill from a SKILL.md file' });
  const about = hint();
  const remove = sureButton('Delete', 'Delete it for good?', () => removeSkill(), 'subtle');
  const form = h('div', { className: 'skill-form' },
    field('Name', name), field('What it is for', description),
    h('div', { className: 'skill-version-row' }, field('Instructions for', version), copy, draft, load, file),
    body, about);
  const dialog = makeDialog({ id: 'skills-dialog', title: 'Skills', className: 'wide-dialog', submit: 'Save', cancel: 'Close', onSubmit: () => save() },
    h('div', { className: 'skills-layout' }, h('div', { className: 'skill-side' }, add, items), form));
  dialog.extra.append(remove);
  version.addEventListener('change', () => { keep(); shown = version.value as '' | SkillCli; body.value = texts[shown] ?? ''; renderVersions(); });
  for (const input of [name, description, body]) input.addEventListener('input', () => { if (note) { note = ''; renderHint(); } });
  // A SKILL.md pasted in whole: its header names it.
  body.addEventListener('paste', () => setTimeout(() => fillFromHeader(body.value)));
  copy.addEventListener('click', async () => {
    const text = body.value.trim() || (shown ? texts['']?.trim() ?? '' : '');
    copy.textContent = !text ? 'Nothing to copy' : (await copyText(text)) ? 'Copied' : 'Select it and copy';
    setTimeout(() => { copy.textContent = 'Copy'; }, 2000);
  });
  draft.addEventListener('click', () => void writeWithAi());
  load.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const chosen = file.files?.[0];
    file.value = '';
    if (!chosen) return;
    if (chosen.size > 200_000) return dialog.error('That file is too big for a skill.');
    body.value = await chosen.text();
    fillFromHeader(body.value);
    keep();
    renderVersions();
  });
  // Closing with changes left: once more to leave them.
  const unsaved = (event: Event) => {
    if (!changed() || Date.now() < leaving) return;
    event.preventDefault();
    leaving = Date.now() + 5000;
    dialog.error('Your changes are not saved. Save them, or close again to leave them.');
  };
  dialog.dialog.addEventListener('cancel', unsaved);
  dialog.form.addEventListener('submit', event => { if ((event.submitter as HTMLButtonElement | null)?.value === 'cancel') unsaved(event); });
  return { dialog, items, name, description, version, body, draft, about, remove };
});

const keep = () => { if (editing) texts[shown] = parts().body.value; };
const current = () => { keep(); return formOf(parts().name.value, parts().description.value, texts); };
const changed = () => !!editing && skillChanged(current(), editing.id ? editing : null);

function fillFromHeader(text: string): void {
  const p = parts();
  const header = skillHeader(text);
  if (!p.name.value.trim() && header.name) p.name.value = header.name;
  if (!p.description.value.trim() && header.description) p.description.value = header.description;
}

function renderVersions(): void {
  const p = parts();
  p.version.replaceChildren(...[['', 'Any CLI'] as const, ...SKILL_CLIS].map(([c, label]) => h('option', {
    value: c, textContent: c && texts[c]?.trim() ? `${label} (its own)` : label,
  })));
  p.version.value = shown;
  p.body.placeholder = shown
    ? `What ${skillCliName(shown)} sessions get in place of the instructions for any CLI. Left empty, they get those.`
    : 'What to do, step by step, in Markdown. Or paste a whole SKILL.md. Left empty, only the CLIs with a version of their own get the skill.';
}

function renderList(): void {
  const p = parts();
  p.items.replaceChildren(...list.map(s => h('li', {}, h('button', {
    type: 'button', className: 'skill-item', attrs: { 'aria-current': String(editing?.id === s.id) }, on: { click: () => choose(s) },
  }, h('span', { className: 'skill-name', textContent: s.name }),
  h('span', { className: 'skill-what', textContent: [skillReach(s), s.description || 'No description'].filter(Boolean).join(' · ') })))));
  if (!list.length) p.items.append(h('li', { className: 'hint', textContent: 'No skills yet.' }));
}

function renderHint(): void {
  const p = parts();
  const id = editing?.id;
  const tasks = id ? work.now.tasks.filter(t => t.skills.includes(id) && t.status !== 'done') : [];
  const where = [id && work.now.overseerSkills.includes(id) ? 'the overseer' : '', tasks.length ? `${tasks.length === 1 ? 'task' : 'tasks'} ${tasks.map(t => `#${t.id}`).join(', ')}` : ''].filter(Boolean);
  p.about.textContent = [
    note, where.length ? `Given to ${where.join(' and ')}.` : '',
    'A session gets it in its prompt: choose skills when you start one, on a task (every session for it gets them), for the overseer, or for a running session (Skills on it).',
    'Each session gets the version for its CLI, else the one for any CLI.',
    id ? '' : 'Pasting or importing a whole SKILL.md fills the name and what it is for from its header.',
  ].filter(Boolean).join(' ');
  show(p.remove, !!id);
  show(p.draft, !!app.state.assistant?.available);
  if (p.dialog.submit) p.dialog.submit.textContent = id ? 'Save' : 'Add skill';
}

function choose(skill: Skill | null): void {
  const p = parts();
  if (skill && skill.id === editing?.id) return;
  if (changed() && Date.now() >= leaving) {
    leaving = Date.now() + 5000;
    return p.dialog.error(`Your changes to ${editing?.name || 'the new skill'} are not saved. Save them, or click again to leave them.`);
  }
  leaving = 0;
  editing = skill ? { ...skill } : { name: '', description: '', body: '' };
  note = '';
  texts = textsOf({ body: editing.body ?? '', versions: editing.versions });
  shown = versionShown({ body: editing.body ?? '', versions: editing.versions });
  p.name.value = editing.name ?? '';
  p.description.value = editing.description ?? '';
  p.body.value = texts[shown] ?? '';
  p.dialog.error();
  renderVersions();
  renderList();
  renderHint();
  if (!skill) p.name.focus();
}

async function save(): Promise<false> {
  const form = current();
  const saved = editing?.id
    ? await api<Skill>('PATCH', path`/api/skills/${editing.id}`, form)
    : await api<Skill>('POST', '/api/skills', form);
  list = await api<Skill[]>('GET', '/api/skills');
  editing = null;
  leaving = 0;
  choose(list.find(s => s.id === saved.id) ?? saved);
  note = 'Saved.';
  renderHint();
  return false;
}

async function removeSkill(): Promise<void> {
  const p = parts();
  if (!editing?.id) return;
  try {
    await api('DELETE', path`/api/skills/${editing.id}`);
    list = await api<Skill[]>('GET', '/api/skills');
    editing = null;
    choose(list[0] ?? null);
  } catch (e) {
    p.dialog.error((e as Error).message);
  }
}

async function writeWithAi(): Promise<void> {
  const p = parts();
  p.draft.disabled = true;
  p.draft.textContent = 'Writing…';
  p.dialog.error();
  try {
    const { name, description } = current();
    const { body } = await api<{ body: string }>('POST', '/api/skills/draft', { name, description, body: p.body.value, ...(shown ? { cli: shown } : {}) });
    p.body.value = body;
    keep();
    renderVersions();
  } catch (e) {
    p.dialog.error((e as Error).message);
  } finally {
    p.draft.disabled = false;
    p.draft.textContent = 'Write with AI';
  }
}

/** Opens the library, on a skill when given. */
export async function openSkills(id?: string): Promise<void> {
  const p = parts();
  editing = null;
  leaving = 0;
  p.dialog.open();
  try {
    list = await api<Skill[]>('GET', '/api/skills');
  } catch (e) {
    p.dialog.error((e as Error).message);
  }
  choose(list.find(s => s.id === id) ?? list[0] ?? null);
}
