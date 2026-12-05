// The list beside the file: its sections (Changes, Branches, Compare, History, Files), each folding
// away as in VS Code, or (the button beside Go to file) as tabs, one at a time with all the height;
// the layout, the sections open and the tab chosen are remembered in this browser. Each is drawn
// again only when what it shows changed, so the others keep where they are scrolled to. And reading
// what the open ones show.
import { $ } from '../../lib/dom.ts';
import { loadJson, saveJson } from '../../lib/storage.ts';
import { ask, can, copyOf, deviceOf, redraw, rs, sameInfo } from './state.ts';
import type { Section } from './layout.ts';
import { SECTIONS, TITLES } from './layout.ts';
import { sectionOpen } from '../../logic/repoboard.ts';
import { changesView } from './changes.ts';
import { branchesView, loadBranches } from './branches.ts';
import { compareView, startComparing } from './compare.ts';
import { historyView, loadCommits } from './history.ts';
import { filesView, loadDir } from './files.ts';
import { loadDiff } from './diffview.ts';
import { keepChoice } from './commit.ts';
import { untrusted } from './trust.ts';

const FOLDED: Section[] = ['compare'];
const sections = new Set<Section>(loadJson<Section[]>('repo-sections', SECTIONS.filter(s => !FOLDED.includes(s)), v => Array.isArray(v)).filter(s => SECTIONS.includes(s)));
const navKeys: Partial<Record<Section, string>> = {};
let navHidden = loadJson<boolean>('repo-nav-hidden', false, v => typeof v === 'boolean');

let layout = loadJson<'sections' | 'tabs'>('repo-layout', 'sections', v => v === 'sections' || v === 'tabs');
let tab = loadJson<Section>('repo-tab', 'changes', v => SECTIONS.includes(v as Section));

export const sectionShown = (name: Section): boolean => sectionOpen(layout, sections, tab, name);

function setSection(name: Section, isOpen: boolean): void {
  if (layout === 'tabs') {
    if (!isOpen) return;
    tab = name;
    saveJson('repo-tab', tab);
  } else {
    if (isOpen) sections.add(name);
    else sections.delete(name);
    saveJson('repo-sections', SECTIONS.filter(s => sections.has(s)));
  }
  renderNav();
  redraw.commit();
  loadSections();
}

/** Brings a section into view, opening it if it was folded away. */
export function showSection(name: Section): void {
  if (!sectionShown(name)) setSection(name, true);
}

function renderLayout(): void {
  const tabs = layout === 'tabs';
  const nav = $('rs-changes').parentElement!;
  nav.classList.toggle('tabs', tabs);
  $('r-tabs').hidden = !tabs;
  const button = $('r-layout');
  button.title = tabs ? 'Show them as sections, any of them open at once' : 'Show them as tabs, one at a time with all of the height';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-pressed', String(tabs));
}

/** What the open sections show, read when first shown; the changes always, for the commit box and the counts. */
export function loadSections(): void {
  // Nothing is asked of a repository not trusted yet: every request for it is refused.
  if (!rs.open || untrusted()) return;
  void loadStatus();
  const branchesWanted = sectionShown('branches') || sectionShown('compare');
  if (branchesWanted && (rs.branchList?.at !== rs.open || rs.branchList.stale)) void loadBranches();
  else if (sectionShown('compare')) startComparing();
  if (sectionShown('history') && !rs.commits) void loadCommits();
  if (sectionShown('files') && !rs.tree.has('')) void loadDir('');
}

export async function loadStatus(): Promise<void> {
  const at = rs.open;
  if (!at || rs.statusBusy || untrusted()) return;
  rs.statusBusy = true;
  try {
    const answer = await ask(at, 'status');
    if (rs.open === at) {
      rs.status = answer;
      rs.statusError = '';
      sameInfo(answer.info);
      // What was chosen in files that are no longer changed (committed, or put back) is forgotten.
      const changed = new Set((answer.changes ?? []).map(c => c.path));
      for (const map of [rs.picks, rs.diffs] as Map<string, unknown>[]) for (const path of [...map.keys()]) if (!changed.has(path)) map.delete(path);
      keepChoice();
      // Lines left out before are found in each file as it is now.
      for (const [path, pick] of rs.picks) {
        const read = rs.diffs.get(path);
        if ('keys' in pick && !(read && 'loading' in read) && !(rs.shown?.diff && rs.shown.path === path)) void loadDiff(path, true);
      }
      // The change on show follows the file as sessions change it.
      if (rs.shown?.diff) void loadDiff(rs.shown.path, true, true);
    }
  } catch (e) {
    if (rs.open === at) rs.statusError = (e as Error).message;
  }
  rs.statusBusy = false;
  if (rs.open === at) redraw.all();
  else void loadStatus(); // another repository was opened while this one was being asked
}

function renderNavToggle(): void {
  $('repos').classList.toggle('nav-hidden', navHidden);
  const button = $('r-nav-toggle');
  button.setAttribute('aria-expanded', String(!navHidden));
  button.title = navHidden ? 'Show the list beside the file' : 'Hide the list beside the file, for a wider editor';
  button.setAttribute('aria-label', button.title);
}

export function renderNav(): void {
  if (!rs.open || untrusted()) return;
  $('r-find').hidden = !deviceOf()?.findFiles;
  const branchesWanted = sectionShown('branches') || sectionShown('compare');
  if (branchesWanted && can.switch() && (rs.branchList?.at !== rs.open || rs.branchList.stale)) void loadBranches();
  else if (sectionShown('compare')) startComparing();
  const device = deviceOf();
  const chosen = [...rs.picks].map(([path, pick]) => [path, 'none' in pick ? 0 : 'keys' in pick ? pick.keys : [...pick.off]]);
  const branchList = rs.branchList?.at === rs.open ? rs.branchList : null;
  const views: Record<Section, [unknown[], () => Node[]]> = {
    changes: [[rs.status, rs.statusError, chosen, can.commit(), can.discard(), rs.discarding, rs.discardSaid, device?.connected, can.switch(), device?.discardLeft, !!rs.switching], changesView],
    branches: [[branchList, rs.status?.info?.branch, !!device, device?.connected, can.switch(), !!rs.switching], branchesView],
    compare: [[branchList, rs.comparing, rs.compareRead, [...rs.compareLists], rs.commitOpen, !!device, device?.connected, can.compare()], compareView],
    history: [[rs.commits, rs.moreCommits, rs.logBusy, rs.logError, rs.commitOpen], historyView],
    files: [[[...rs.tree], [...rs.expanded], device?.createFiles, device?.connected], filesView],
  };
  const info = rs.status?.info ?? copyOf();
  const counts: Record<Section, string> = {
    changes: rs.status?.changes?.length ? `${rs.status.changes.length}${rs.status.truncated ? '+' : ''}` : '',
    branches: info?.branch ?? '',
    history: rs.status?.info?.ahead ? `↑${rs.status.info.ahead}` : '',
    compare: '',
    files: '',
  };
  $('rs-changes').parentElement!.classList.toggle('alone', layout === 'tabs' || sections.size === 1);
  for (const button of $('r-tabs').querySelectorAll<HTMLButtonElement>('button')) {
    const name = button.dataset.section as Section;
    button.setAttribute('aria-selected', String(name === tab));
    button.querySelector('.rsec-count')!.textContent = counts[name];
    button.title = TITLES[name];
  }
  for (const name of SECTIONS) {
    const section = $(`rs-${name}`);
    const isOpen = sectionShown(name);
    section.classList.toggle('open', isOpen);
    const head = section.querySelector<HTMLElement>('.rsec-head')!;
    head.setAttribute('aria-expanded', String(isOpen));
    head.querySelector('.fold')!.textContent = isOpen ? '▾' : '▸';
    head.querySelector('.rsec-count')!.textContent = counts[name];
    head.title = isOpen ? 'Fold it away' : 'Open it';
    if (!isOpen) continue;
    const [state, view] = views[name];
    const key = JSON.stringify([rs.open, rs.shown?.id, ...state]);
    if (key === navKeys[name]) continue;
    navKeys[name] = key;
    const body = section.querySelector<HTMLElement>('.rsec-body')!;
    const scrolled = body.scrollTop;
    body.replaceChildren(...view());
    body.scrollTop = scrolled;
  }
  // A box that was just clicked is drawn anew: the keyboard stays on it.
  if (rs.focusPick !== null) {
    [...$('rs-changes').querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(box => box.dataset.path === rs.focusPick)?.focus();
    rs.focusPick = null;
  }
}

/** Every section drawn again from scratch (another copy was opened). */
export function forgetNav(): void {
  for (const name of SECTIONS) delete navKeys[name];
}

export function wireNav(): void {
  for (const name of SECTIONS) $(`rs-${name}`).querySelector('.rsec-head')!.addEventListener('click', () => setSection(name, !sections.has(name)));
  for (const button of $('r-tabs').querySelectorAll<HTMLButtonElement>('button')) button.addEventListener('click', () => setSection(button.dataset.section as Section, true));
  $('r-layout').addEventListener('click', () => {
    layout = layout === 'tabs' ? 'sections' : 'tabs';
    saveJson('repo-layout', layout);
    renderLayout();
    forgetNav();
    renderNav();
    redraw.commit();
    loadSections();
  });
  renderLayout();
  $('r-nav-toggle').addEventListener('click', () => {
    navHidden = !navHidden;
    saveJson('repo-nav-hidden', navHidden);
    renderNavToggle();
  });
  renderNavToggle();
}
