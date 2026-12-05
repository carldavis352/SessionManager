// Making and changing companies and projects: a company's name and commit email; a project's name,
// what it is, and the company it is in (moving it takes its tasks along); deleting either, asked
// once more with what goes with it.
import type { Company, Project } from '../../../../src/shared/protocol/index.ts';
import { h, show } from '../../lib/dom.ts';
import { api, path } from '../../lib/api.ts';
import { plural } from '../../logic/sessions.ts';
import { tasksIn } from '../../logic/work.ts';
import { work } from '../../app/work.ts';
import { field, hint, lazy, makeDialog } from '../../ui/dialog.ts';

type Done = (made?: { companyId: string; projectId?: string } | null) => void;
let after: Done = () => {};
let editing: { company?: Company; project?: Project; companyId?: string } = {};

const parts = lazy(() => {
  const name = h('input', { maxLength: 80, autocomplete: 'off', required: true });
  const description = h('textarea', { rows: 3, maxLength: 20_000 });
  const company = h('select');
  const email = h('input', { type: 'email', maxLength: 254, autocomplete: 'off', placeholder: 'name@example.com' });
  const about = hint();
  const rows = {
    description: field('What it is (optional)', description),
    company: field('Company', company),
    email: field('Commit email (optional)', email),
  };
  const dialog = makeDialog({ id: 'name-dialog', title: '', submit: 'Save', onSubmit: () => saveIt() },
    field('Name', name), rows.description, rows.company, rows.email, about);
  return { dialog, name, description, company, email, about, rows };
});

async function saveIt(): Promise<void> {
  const p = parts();
  const { company, project, companyId } = editing;
  if (project) {
    const moved = p.company.value !== project.companyId;
    await api('PATCH', path`/api/projects/${project.id}`, { name: p.name.value, description: p.description.value, ...(moved ? { companyId: p.company.value } : {}) });
    after(moved ? { companyId: p.company.value, projectId: project.id } : undefined);
  } else if (company) {
    await api('PATCH', path`/api/companies/${company.id}`, { name: p.name.value, commitEmail: p.email.value });
    after();
  } else if (companyId) {
    const made = await api<Project>('POST', '/api/projects', { companyId, name: p.name.value, description: p.description.value });
    after({ companyId, projectId: made.id });
  } else {
    const made = await api<Company>('POST', '/api/companies', { name: p.name.value, commitEmail: p.email.value });
    after({ companyId: made.id });
  }
}

function open(title: string, action: string, values: { name?: string; description?: string; email?: string; companies?: Company[]; companyId?: string }, about = ''): void {
  const p = parts();
  p.dialog.heading.textContent = title;
  if (p.dialog.submit) p.dialog.submit.textContent = action;
  p.name.value = values.name ?? '';
  show(p.rows.description, values.description !== undefined);
  p.description.value = values.description ?? '';
  show(p.rows.email, values.email !== undefined);
  p.email.value = values.email ?? '';
  show(p.rows.company, !!values.companies);
  p.company.replaceChildren(...(values.companies ?? []).map(c => h('option', { value: c.id, textContent: c.name })));
  if (values.companyId) p.company.value = values.companyId;
  p.about.textContent = about;
  p.dialog.open();
  p.name.select();
}

const EMAIL_ABOUT = 'The commit email is the one every commit in its repositories is made with, set in each copy\'s own git settings where its device can.';

export function newCompany(done: Done): void {
  editing = {};
  after = done;
  open('New company', 'Add company', { email: '' }, `Then give it projects and tasks, and its repositories. ${EMAIL_ABOUT}`);
}

export function newProject(companyId: string, done: Done): void {
  editing = { companyId };
  after = done;
  const c = work.now.companies.find(x => x.id === companyId);
  open(`New project in ${c?.name ?? 'the company'}`, 'Add project', { description: '' }, 'A project is a set of the company\'s repositories worked on together, and the tasks for them.');
}

export function editCompany(company: Company, done: Done): void {
  editing = { company };
  after = done;
  open('Company', 'Save', { name: company.name, email: company.commitEmail ?? '' }, EMAIL_ABOUT);
}

/** Renamed, described, or moved to another company (with its tasks; its repositories join that company). */
export function editProject(project: Project, done: Done): void {
  editing = { project };
  after = done;
  open('Project', 'Save', { name: project.name, description: project.description, companies: work.now.companies, companyId: project.companyId },
    'Moved to another company, its tasks go with it and its repositories join that company too.');
}

// ---- Deleting, asked once more ----

let deleting: (() => Promise<void>) | null = null;
const sureParts = lazy(() => {
  const what = h('p');
  const dialog = makeDialog({ id: 'work-delete-dialog', title: '', submit: 'Delete', onSubmit: () => deleting?.() }, what);
  dialog.submit?.classList.add('danger');
  return { dialog, what };
});

export function sure(title: string, text: string, action: string, act: () => Promise<void>): void {
  const p = sureParts();
  deleting = act;
  p.dialog.heading.textContent = title;
  p.what.textContent = text;
  if (p.dialog.submit) p.dialog.submit.textContent = action;
  p.dialog.open();
}

export function deleteProject(project: Project, done: Done): void {
  const c = work.now.companies.find(x => x.id === project.companyId);
  const tasks = tasksIn(work.now.tasks, { companyId: project.companyId, projectId: project.id });
  sure(`Delete the project ${project.name}?`, `Its ${plural(tasks.length, 'task')} and its repositories stay with ${c?.name ?? 'its company'}, outside any project.`, 'Delete project',
    async () => { await api('DELETE', path`/api/projects/${project.id}`); done({ companyId: project.companyId }); });
}

export function deleteCompany(company: Company, done: Done): void {
  const projects = work.now.projects.filter(p => p.companyId === company.id).length;
  const tasks = tasksIn(work.now.tasks, { companyId: company.id });
  sure(`Delete ${company.name}?`,
    `Its ${plural(projects, 'project')} and ${plural(tasks.length, 'task')} are deleted with it, and its list of ${plural(company.repos.length, 'repository', 'repositories')}. ` +
    'Nothing on the devices is touched: not the repositories, and not the sessions.', 'Delete company',
    async () => { await api('DELETE', path`/api/companies/${company.id}`); done(null); });
}
