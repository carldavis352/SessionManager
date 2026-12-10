// Skills (top bar): the owner's instructions for kinds of work, kept on the manager and given to
// sessions in their prompt. A list on the left; on the right the one chosen: its name, what it is
// for, and its instructions for any CLI or a version of its own for one CLI. Copy, Write with AI
// (the version shown, for its CLI), import a SKILL.md file or a skill folder as a zip (its files are
// kept with it and put in each session's folder when it is given). Changes not saved are asked about once.
import type { Skill, SkillCli } from '../../../src/shared/protocol/index.ts';
import { h, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { base64Of } from '../lib/base64.ts';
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
/** The files it brings, as shown: saved, or just imported. */
let files: { paths: string[]; bytes: number } | undefined;
/** A change to its files not saved yet: an import's id, or null to remove them; undefined: none. */
let filesChange: string | null | undefined;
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
  const file = h('input', { type: 'file', accept: '.md,.zip,text/markdown,text/plain,application/zip', hidden: true });
  const load = h('button', { type: 'button', className: 'subtle', textContent: 'Import…', title: 'Fill this skill from a SKILL.md file, or from a skill folder as a zip (SKILL.md with its scripts and other files)' });
  const filesLine = h('div', { className: 'skill-files hint' });
  const dropFiles = h('button', { type: 'button', className: 'subtle', textContent: 'Remove the files' });
  const about = hint();
  const remove = sureButton('Delete', 'Delete it for good?', () => removeSkill(), 'subtle');
  const form = h('div', { className: 'skill-form' },
    field('Name', name), field('What it is for', description),
    h('div', { className: 'skill-version-row' }, field('Instructions for', version), copy, draft, load, file),
    body, h('div', { className: 'skill-files-row' }, filesLine, dropFiles), about);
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
    dialog.error();
    if (/\.zip$/i.test(chosen.name) || chosen.type === 'application/zip' || chosen.type === 'application/x-zip-compressed') return void importZip(chosen);
    if (chosen.size > 200_000) return dialog.error('That file is too big for a skill.');
    body.value = await chosen.text();
    fillFromHeader(body.value);
    keep();
    renderVersions();
  });
  dropFiles.addEventListener('click', () => {
    filesChange = editing?.files ? null : undefined;
    files = undefined;
    renderFiles();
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
  return { dialog, items, name, description, version, body, draft, load, about, remove, filesLine, dropFiles };
});

const keep = () => { if (editing) texts[shown] = parts().body.value; };
const current = () => { keep(); return formOf(parts().name.value, parts().description.value, texts); };
const changed = () => !!editing && (filesChange !== undefined || skillChanged(current(), editing.id ? editing : null));

function fillFromHeader(text: string): void {
  const p = parts();
  const header = skillHeader(text);
  if (!p.name.value.trim() && header.name) p.name.value = header.name;
  if (!p.description.value.trim() && header.description) p.description.value = header.description;
}

/** The largest zip of a skill folder (as the manager takes it). */
const MAX_ZIP = 8 * 1024 * 1024;

/** A skill folder as a zip: the manager reads it; its SKILL.md fills the form, and its files go with the skill when saved. */
async function importZip(chosen: File): Promise<void> {
  const p = parts();
  if (chosen.size > MAX_ZIP) return p.dialog.error('That zip is larger than 8 MB.');
  p.load.disabled = true;
  p.load.textContent = 'Reading…';
  try {
    const got = await api<{ files: string; paths: string[]; bytes: number; name?: string; description?: string; body: string }>(
      'POST', '/api/skills/unpack', { data: await base64Of(chosen) });
    keep();
    shown = '';
    texts[''] = got.body;
    p.body.value = got.body;
    if (!p.name.value.trim() && got.name) p.name.value = got.name;
    if (!p.description.value.trim() && got.description) p.description.value = got.description;
    files = { paths: got.paths, bytes: got.bytes };
    filesChange = got.files;
    renderVersions();
    renderFiles();
  } catch (e) {
    p.dialog.error((e as Error).message);
  } finally {
    p.load.disabled = false;
    p.load.textContent = 'Import…';
  }
}

const size = (bytes: number) => (bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

function renderFiles(): void {
  const p = parts();
  show(p.dropFiles, !!files);
  if (!files) {
    p.filesLine.textContent = filesChange === null ? 'Its files will be removed when you save.' : '';
    show(p.filesLine, filesChange === null);
    return;
  }
  show(p.filesLine, true);
  // Every file, so nothing in a zip goes unseen (a session may open or run any of them).
  p.filesLine.replaceChildren(
    `Brings ${files.paths.length === 1 ? '1 file' : `${files.paths.length} files`} (${size(files.bytes)}). ` +
      'A session given this skill finds them in a folder of its own, and is told where.' + (filesChange ? ' They are kept when you save.' : ''),
    h('details', { className: 'skill-file-list' }, h('summary', { textContent: 'Show the files' }),
      h('ul', {}, ...files.paths.map(path => h('li', { textContent: path })))));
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
  h('span', { className: 'skill-what', textContent: [skillReach(s), s.files ? `${s.files.paths.length} ${s.files.paths.length === 1 ? 'file' : 'files'}` : '', s.description || 'No description'].filter(Boolean).join(' · ') })))));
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
    id ? '' : 'Pasting or importing a whole SKILL.md fills the name and what it is for from its header. Import a skill folder as a zip to keep its scripts and other files with it.',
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
  files = editing.files ? { paths: editing.files.paths, bytes: editing.files.bytes } : undefined;
  filesChange = undefined;
  shown = versionShown({ body: editing.body ?? '', versions: editing.versions });
  p.name.value = editing.name ?? '';
  p.description.value = editing.description ?? '';
  p.body.value = texts[shown] ?? '';
  p.dialog.error();
  renderVersions();
  renderFiles();
  renderList();
  renderHint();
  if (!skill) p.name.focus();
}

async function save(): Promise<false> {
  const form = { ...current(), ...(filesChange !== undefined ? { files: filesChange } : {}) };
  const saved = editing?.id
    ? await api<Skill>('PATCH', path`/api/skills/${editing.id}`, form)
    : await api<Skill>('POST', '/api/skills', form);
  filesChange = undefined;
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
