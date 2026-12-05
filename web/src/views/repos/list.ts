// The list of repositories on the left: every copy on every connected device, by company and
// project (or by device, or by repository), filtered and sorted as chosen, each with its branch and
// how much is uncommitted or unpushed.
import type { RepoCopy, RepoGroup, Work } from '../../../../src/shared/protocol/index.ts';
import { api } from '../../lib/api.ts';
import { $, h } from '../../lib/dom.ts';
import { load, save, storedSet } from '../../lib/storage.ts';
import type { RepoSort } from '../../logic/repoboard.ts';
import { companiesNow, copyMatches, copyWeight, eachRepo, filterWords, plural, sortGroups, untrustedText } from '../../logic/repoboard.ts';
import { ago } from '../../logic/sessions.ts';
import { app } from '../../app/state.ts';
import { allGroups, deviceName, keyAt, leads, mark, place, redraw, rs } from './state.ts';

const folded = storedSet('repos-folded');
let listKey = '';
/** Opens a copy (index.ts). */
export const listHooks = { openCopy: (_group: RepoGroup, _copy: RepoCopy): void => {} };

const filing = () => rs.work ?? { companies: [], projects: [] };
const sortBy = () => $<HTMLSelectElement>('r-sort').value as RepoSort;

export async function loadBoard(fresh = false): Promise<void> {
  if (rs.boardBusy) return;
  rs.boardBusy = true;
  renderList();
  try {
    const [board, work] = await Promise.all([api<typeof rs.board>('GET', `/api/repos${fresh ? '?fresh=1' : ''}`), api<Work>('GET', '/api/work').catch(() => rs.work)]);
    rs.board = board;
    rs.work = work;
    rs.boardError = '';
    // A copy opened by its address is known by its place only, until the list says which repository it is.
    if (rs.open && !rs.open.key) rs.open.key = keyAt(rs.open.deviceId, rs.open.path);
  } catch (e) {
    rs.boardError = (e as Error).message;
  }
  rs.boardAt = Date.now();
  rs.boardBusy = false;
  redraw.all();
}

function toggle(name: string): void {
  folded.toggle(name);
  renderList();
}

function foldHead(name: string, label: string, count: number, withWork: number, isFolded: boolean): HTMLElement {
  const head = h('div', { className: 'company-head', tabIndex: 0, title: isFolded ? 'Show its repositories' : 'Hide its repositories', attrs: { role: 'button', 'aria-expanded': String(!isFolded) } },
    h('span', { className: 'fold', textContent: isFolded ? '▸' : '▾' }),
    h('span', { textContent: label }),
    h('span', { className: 'device-count', textContent: plural(count, 'repo') + (withWork ? ` · ${withWork} with changes` : '') }));
  head.addEventListener('click', () => toggle(name));
  head.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(name); } });
  return head;
}

/** label: what to call the row; the device it is on unless the rows are already under their device. */
function copyRow(group: RepoGroup, copy: RepoCopy, label?: string, title?: string): HTMLAnchorElement {
  const connected = app.state.devices.find(d => d.id === copy.deviceId)?.connected;
  const row = h('a', { className: 'copy', title: title ?? copy.path },
    h('span', { className: `dot ${connected ? 'on' : 'off'}` }),
    h('span', { className: 'copy-device', textContent: label ?? deviceName(copy.deviceId) }),
    h('span', { className: 'branch', textContent: copy.error || copy.untrusted ? '' : copy.branch ?? 'no branch' }),
    h('span', { className: 'marks' },
      copy.untrusted ? mark('bad', 'not trusted', untrustedText(copy.untrusted.keys)) : null,
      copy.error ? mark('bad', 'unreadable', copy.error) : null,
      copy.changed ? mark('changed', `${copy.changed} changed`, 'Files with uncommitted changes') : null,
      copy.ahead ? mark('ahead', `↑${copy.ahead}`, 'Commits here that are not pushed yet') : null,
      copy.behind ? mark('', `↓${copy.behind}`, 'Commits on the remote branch that are not here, as of the last fetch on that device') : null,
      sortBy() === 'recent' && copy.lastCommit ? mark('', ago(copy.lastCommit.at, Date.now()), `Last commit: ${copy.lastCommit.subject}`) : null));
  row.setAttribute('aria-current', String(!!rs.open && rs.open.deviceId === copy.deviceId && rs.open.path === copy.path));
  return leads(row, place(copy), () => listHooks.openCopy(group, copy));
}

type Wanted = (company: { name: string }, group: RepoGroup, copy: RepoCopy) => boolean;

function byCompany(list: HTMLElement, wanted: Wanted, mayFold: boolean): boolean {
  let any = false;
  const sort = sortBy();
  for (const company of companiesNow(allGroups(), filing())) {
    const groups = sortGroups(company.repos.map(group => ({ group, copies: group.copies.filter(c => wanted(company, group, c)) })).filter(g => g.copies.length), sort, deviceName);
    if (!groups.length) continue;
    any = true;
    const isFolded = folded.has(company.name) && mayFold;
    const withWork = groups.reduce((n, g) => n + g.copies.filter(c => c.changed > 0).length, 0);
    const section = h('section', { className: 'company' }, foldHead(company.name, company.name, groups.length, withWork, isFolded));
    if (!isFolded) {
      const node = ({ group, copies }: { group: RepoGroup; copies: RepoCopy[] }) => h('div', { className: 'repo-group' },
        h('div', { className: 'repo-name', textContent: group.name, title: group.key }), ...copies.map(copy => copyRow(group, copy)));
      // The company's projects first, each with its repositories, then the ones in no project.
      const projects = filing().projects.filter(p => p.companyId === company.id && groups.some(g => p.repos.includes(g.group.key)));
      for (const project of projects) {
        section.append(h('div', { className: 'project-name', textContent: project.name, title: project.description ?? '' }),
          ...groups.filter(g => project.repos.includes(g.group.key)).map(node));
      }
      const loose = groups.filter(g => !projects.some(p => p.repos.includes(g.group.key)));
      if (projects.length && loose.length) section.append(h('div', { className: 'project-name', textContent: 'In no project' }));
      section.append(...loose.map(node));
    }
    list.append(section);
  }
  return any;
}

function byRepo(list: HTMLElement, wanted: Wanted): boolean {
  const groups = sortGroups(eachRepo(companiesNow(allGroups(), filing()))
    .map(({ company, group }) => ({ company, group, copies: group.copies.filter(c => wanted(company, group, c)) })).filter(g => g.copies.length), sortBy(), deviceName);
  list.append(...groups.map(({ company, group, copies }) => h('div', { className: 'repo-group' },
    h('div', { className: 'repo-name', title: group.key }, group.name, h('span', { className: 'repo-company', textContent: company.name })),
    ...copies.map(copy => copyRow(group, copy)))));
  return groups.length > 0;
}

function byDevice(list: HTMLElement, wanted: Wanted, mayFold: boolean): boolean {
  const rows = new Map<string, { company: { name: string }; group: RepoGroup; copy: RepoCopy }[]>();
  for (const { company, group } of eachRepo(companiesNow(allGroups(), filing()))) {
    for (const copy of group.copies) if (wanted(company, group, copy)) rows.set(copy.deviceId, [...(rows.get(copy.deviceId) ?? []), { company, group, copy }]);
  }
  const sort = sortBy();
  for (const device of [...app.state.devices].sort((a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name))) {
    const mine = (rows.get(device.id) ?? []).sort((a, b) => copyWeight(b.copy, sort) - copyWeight(a.copy, sort) || a.group.name.localeCompare(b.group.name));
    if (!mine.length) continue;
    const name = `device:${device.id}`;
    const isFolded = folded.has(name) && mayFold;
    list.append(h('section', { className: 'company' }, foldHead(name, device.name, mine.length, mine.filter(r => r.copy.changed > 0).length, isFolded),
      ...(isFolded ? [] : mine.map(({ company, group, copy }) => copyRow(group, copy, group.name, `${company.name} · ${copy.path}`)))));
  }
  return rows.size > 0;
}

export function renderList(): void {
  const words = filterWords($<HTMLInputElement>('r-filter').value);
  const onlyWork = $<HTMLInputElement>('r-changed').checked;
  const by = $<HTMLSelectElement>('r-by').value;
  const devices = app.state.devices;
  const key = JSON.stringify([rs.board, rs.boardBusy, rs.boardError, words, onlyWork, by, sortBy(), rs.open, [...folded.values()],
    devices.map(d => [d.id, d.name, d.connected]), rs.work?.companies, rs.work?.projects.map(p => [p.id, p.companyId, p.name, p.repos])]);
  if (key === listKey) return;
  listKey = key;
  const refresh = $<HTMLButtonElement>('r-refresh');
  refresh.disabled = rs.boardBusy;
  refresh.textContent = rs.boardBusy ? 'Asking…' : 'Refresh';
  $('r-error').hidden = !rs.boardError;
  $('r-error').textContent = rs.boardError;
  const list = $('r-list');
  list.replaceChildren();
  if (!rs.board) {
    if (rs.boardBusy) list.append(h('p', { className: 'no-sessions', textContent: 'Asking each device for its repositories…' }));
    $('r-notes').replaceChildren();
    return;
  }
  const wanted: Wanted = (company, group, copy) => copyMatches(words, onlyWork, `${group.name} ${company.name} ${deviceName(copy.deviceId)} ${copy.branch ?? ''}`, copy);
  // A filter is a search: what it finds is shown, folded or not.
  const mayFold = !words.length && !onlyWork;
  const any = by === 'device' ? byDevice(list, wanted, mayFold) : by === 'repo' ? byRepo(list, wanted) : byCompany(list, wanted, mayFold);
  if (!any) list.append(h('p', { className: 'no-sessions', textContent: words.length || onlyWork ? 'Nothing matches.' : 'No repositories were found in the approved folders.' }));
  const offline = devices.filter(d => !d.connected).map(d => d.name);
  $('r-notes').replaceChildren(
    ...rs.board.devices.filter(d => d.error).map(d => h('li', { textContent: `${deviceName(d.deviceId)}: ${d.error}` })),
    ...(offline.length ? [h('li', { textContent: `Offline, so not shown: ${offline.join(', ')}.` })] : []));
}

/** The list's own controls: filter, only with work, grouping and order (the last two remembered). */
export function wireList(): void {
  $('r-refresh').addEventListener('click', () => void loadBoard(true));
  $('r-filter').addEventListener('input', renderList);
  $('r-changed').addEventListener('change', renderList);
  for (const [id, stored, fallback] of [['r-by', 'repos-by', 'company'], ['r-sort', 'repos-sort', 'name']] as const) {
    const select = $<HTMLSelectElement>(id);
    const saved = load(stored);
    select.value = [...select.options].some(o => o.value === saved) ? saved! : fallback;
    select.addEventListener('change', () => { save(stored, select.value); renderList(); });
  }
}
