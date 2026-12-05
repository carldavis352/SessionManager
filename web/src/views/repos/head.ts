// Above the copy open: its name and where it is, the companies and projects it is filed in (each can
// be taken off, and it can be added to another), its branch (which opens the branch dialog), Fetch,
// Pull and Push as GitHub Desktop has them, and New session here.
import type { Company, RepoAnswer } from '../../../../src/shared/protocol/index.ts';
import { api, path as apiPath } from '../../lib/api.ts';
import { $, h, icon } from '../../lib/dom.ts';
import { syncButtons, whereText } from '../../logic/repoboard.ts';
import { field, lazy, makeDialog } from '../../ui/dialog.ts';
import { branchesChanged, can, copyOf, deviceName, deviceOf, groupOf, redraw, rs, sameInfo } from './state.ts';
import { renderTrust } from './trust.ts';

const branchIcon = () => icon('', '0 0 16 16', [
  { d: 'M4.5 2a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3ZM4.5 11a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3ZM11.5 3.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z' },
  { d: 'M4.5 5.1v5.8M11.5 6.6c0 3.2-7 2-7 4.3' },
]);

let companyKey = '';

export function renderHead(): void {
  $('r-empty').hidden = !!rs.open;
  $('repo').hidden = !rs.open;
  if (!rs.open) return;
  const info = rs.status?.info ?? copyOf();
  $('r-title').textContent = groupOf()?.name ?? rs.open.path.split(/[\\/]/).filter(Boolean).pop() ?? rs.open.path;
  $('r-sub').textContent = [deviceName(rs.open.deviceId), ...whereText(info), rs.open.path].join(' · ');
  renderSync();
  renderBranchButton();
  $<HTMLButtonElement>('r-session').disabled = !deviceOf()?.connected;
  renderFiled();
  renderTrust();
}

function renderSync(): void {
  const device = deviceOf();
  const info = rs.status?.info ?? copyOf();
  $('r-sync').hidden = !device?.sync;
  const said = $('r-sync-said');
  said.hidden = !rs.syncSaid;
  said.textContent = rs.syncSaid?.text ?? '';
  said.classList.toggle('error', !!rs.syncSaid?.error);
  if (!device?.sync) return;
  const busy = rs.syncing?.at === rs.open ? rs.syncing.what : null;
  const able = !!device.connected && !!info && !info.error && !rs.syncing && !rs.switching;
  for (const [what, b] of Object.entries(syncButtons(info, able, busy))) {
    const button = $<HTMLButtonElement>(`r-${what}`);
    button.textContent = b.label;
    button.disabled = b.disabled;
    button.title = b.title;
  }
}

function renderBranchButton(): void {
  const button = $<HTMLButtonElement>('r-branch');
  const info = rs.status?.info ?? copyOf();
  const busy = rs.switching?.at === rs.open;
  button.replaceChildren(h('span', { className: 'icon' }, branchIcon()),
    h('span', { className: 'branch-label', textContent: 'Branch' }),
    h('span', { className: 'branch-name', textContent: busy ? 'Switching…' : info?.branch ?? 'none' }),
    h('span', { className: 'caret', textContent: '▾' }));
  button.disabled = !deviceOf()?.connected || !info || !!info.error || !!rs.switching || !!rs.syncing;
  button.title = !can.switch() ? `To switch branches or make a new one on ${deviceName(rs.open!.deviceId)}, update the app there`
    : info?.branch ? `On ${info.branch}. Switch to another branch, or make a new one` : 'No branch is checked out. Switch to a branch, or make a new one';
  button.setAttribute('aria-label', button.title);
}

/** The companies and projects it is in, and a list to add it to another; built again only when that would differ. */
function renderFiled(): void {
  const open = rs.open!;
  const work = rs.work ?? { companies: [], projects: [] };
  const key = JSON.stringify([work.companies, work.projects, open.key, !!rs.board]);
  if (key === companyKey) return;
  companyKey = key;
  const inCompanies = work.companies.filter(c => !!open.key && c.repos.includes(open.key));
  const inProjects = work.projects.filter(p => !!open.key && p.repos.includes(open.key));
  const chip = (text: string, title: string, remove: () => void) => {
    const off = h('button', { type: 'button', className: 'chip-off', textContent: '×', title, attrs: { 'aria-label': title } });
    off.addEventListener('click', remove);
    return h('span', { className: 'chip' }, text, off);
  };
  $('r-in').replaceChildren(
    ...(inCompanies.length || !rs.board || !open.key ? [] : [h('span', { className: 'hint', textContent: 'In no company' })]),
    ...inCompanies.flatMap(c => {
      const projects = inProjects.filter(p => p.companyId === c.id);
      // In a project, the project says it all: taking it out of its company is done from there.
      return projects.length
        ? projects.map(p => chip(`${c.name} › ${p.name}`, `Take it out of the project ${p.name} (it stays in ${c.name})`, () => void fileIn({ projectId: p.id }, 'remove')))
        : [chip(c.name, `Take it out of ${c.name}`, () => void fileIn({ companyId: c.id }, 'remove'))];
    }));
  const select = $<HTMLSelectElement>('r-add-to');
  const companyName = (id: string) => work.companies.find(c => c.id === id)?.name ?? '';
  select.replaceChildren(
    h('option', { value: '', textContent: inCompanies.length ? 'Add to…' : 'Add to a company…' }),
    ...work.companies.flatMap(c => [
      open.key && c.repos.includes(open.key) ? null : h('option', { value: `c:${c.id}`, textContent: c.name }),
      ...work.projects.filter(p => p.companyId === c.id && !(open.key && p.repos.includes(open.key)))
        .map(p => h('option', { value: `p:${p.id}`, textContent: `${companyName(p.companyId)} › ${p.name}` })),
    ].filter((o): o is HTMLOptionElement => !!o)),
    h('option', { value: 'new', textContent: 'New company…' }));
  select.value = '';
  select.disabled = !rs.board || !open.key;
}

/** Adds the open repository to a company or a project, or takes it out of one. */
async function fileIn(where: { companyId?: string; projectId?: string }, how: 'add' | 'remove'): Promise<void> {
  const key = rs.open?.key;
  if (!key) return;
  try {
    const to = where.projectId ? apiPath`/api/projects/${where.projectId}/repos` : apiPath`/api/companies/${where.companyId ?? ''}/repos`;
    await api('POST', to, { [how]: [key] });
    rs.boardError = '';
  } catch (e) {
    rs.boardError = (e as Error).message;
  }
  companyKey = '';
  await redraw.board();
}

const newCompany = lazy(() => {
  const name = h('input', { required: true, maxLength: 200, autocomplete: 'off' });
  const dialog = makeDialog({
    id: 'repo-company-dialog', title: 'New company', submit: 'Add',
    onSubmit: async () => {
      const company = await api<Company>('POST', '/api/companies', { name: name.value.trim() });
      await fileIn({ companyId: company.id }, 'add');
    },
  }, field('Name', name));
  return { dialog, name };
});

/** Fetches, pulls or pushes the copy open, and says what came of it under its name. */
async function sync(what: 'fetch' | 'pull' | 'push'): Promise<void> {
  const at = rs.open;
  if (!at || rs.syncing) return;
  rs.syncing = { at, what };
  rs.syncSaid = null;
  renderHead();
  try {
    const answer = await api<RepoAnswer>('POST', apiPath`/api/devices/${at.deviceId}/repo` + `/${what}`, { path: at.path });
    if (rs.open === at) {
      rs.syncSaid = { text: answer.said ?? 'Done.' };
      sameInfo(answer.info);
      // Pulled commits change the history; pushed ones are no longer marked unpushed.
      if (what !== 'fetch') rs.commits = null;
      branchesChanged(at);
    }
  } catch (e) {
    if (rs.open === at) rs.syncSaid = { text: (e as Error).message, error: true };
  }
  rs.syncing = null;
  if (rs.open !== at) return;
  redraw.all();
  redraw.sections();
}

export function wireHead(openBranches: () => void, newSession: () => void): void {
  for (const what of ['fetch', 'pull', 'push'] as const) $(`r-${what}`).addEventListener('click', () => void sync(what));
  $('r-branch').addEventListener('click', openBranches);
  $('r-session').addEventListener('click', newSession);
  const select = $<HTMLSelectElement>('r-add-to');
  select.addEventListener('change', () => {
    const value = select.value;
    if (value.startsWith('p:')) return void fileIn({ projectId: value.slice(2) }, 'add');
    if (value.startsWith('c:')) return void fileIn({ companyId: value.slice(2) }, 'add');
    companyKey = '';
    renderHead();
    if (value !== 'new') return;
    const p = newCompany();
    p.name.value = '';
    p.dialog.open();
  });
}
