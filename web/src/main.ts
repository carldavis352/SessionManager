// The dashboard page: puts the parts together, follows the address, and on each change of the
// state redraws only the parts that show what changed.
import './app/cspshim.ts';
import '@xterm/xterm/css/xterm.css';
import './styles/index.css';
import { $, show } from './lib/dom.ts';
import { load, save, storedSet } from './lib/storage.ts';
import { isKeyName, keyData } from './logic/keys.ts';
import { isTerminal, nextStatusChange, pageTitle } from './logic/sessions.ts';
import type { SeenRecord } from './logic/unread.ts';
import { markSeen, readRecord } from './logic/unread.ts';
import type { Tab, View } from './app/state.ts';
import { app, current, narrow, needingYou, onChange, pageChanged } from './app/state.ts';
import { startSocket, subscribe } from './app/socket.ts';
import { nav } from './app/nav.ts';
import { arrived, parsePlace, sessionsAddress, updateAddress } from './app/router.ts';
import { fitKeyboard } from './app/keyboard.ts';
import { applicationCursor, fitSoon, onTyped, onWindows, resetTerminal, scrollPage, scrollToBottom, typeKeys, writeOutput, writeSnapshot } from './ui/terminal.ts';
import { chat } from './ui/chat.ts';
import { summaryPane } from './ui/summary.ts';
import { docsPane, hasDocs, renderDocs } from './ui/docs.ts';
import './ui/chatbar.ts';
import { forgetLive, renderLive, watchLive } from './ui/live.ts';
import { addToPrompt, renderComposer, resetComposer, showNotice } from './ui/composer.ts';
import { renderMic, resetVoice, voiceChanged } from './ui/voice.ts';
import { typedInTerminal } from './ui/attachments.ts';
import { renderSession, sessionTitle } from './ui/session.ts';
import { renderSessionExtras, resetSessionExtras } from './ui/runs.ts';
import { initSidebar, renderList, showNeedsYou } from './ui/sidebar.ts';
import { moreMenu, renderTopbar } from './ui/topbar.ts';
import { renderPendingBar } from './ui/pending.ts';
import { openNewSession } from './dialogs/newsession.ts';
import { openOverseer } from './dialogs/overseer.ts';
import { openSkills } from './dialogs/skills.ts';
import { openRoles } from './dialogs/roles.ts';
import { openAccess } from './dialogs/access.ts';
import { openAsk } from './dialogs/ask.ts';
import { openModels } from './dialogs/models.ts';
import { openClis } from './dialogs/clis.ts';
import { artifactsView } from './views/artifacts.ts';
import { explorerView } from './views/explorer.ts';
import { reposView } from './views/repos/index.ts';
import { sessionFilesChanged } from './ui/filespanel.ts';
import { workView } from './views/work/index.ts';
import { api, path } from './lib/api.ts';

// ---- Replies seen in this browser ----

let seen: SeenRecord = readRecord(load('seen'), new Date().toISOString());
save('seen', JSON.stringify(seen));
function noteSeen(): void {
  const s = current();
  if (!s) return;
  const next = markSeen(seen, s, app.state.sessions.map(x => x.id));
  if (next === seen) return;
  seen = next;
  save('seen', JSON.stringify(seen));
}

// ---- The session open, and its tab ----

/** The tab a session opens on: the terminal, except on a phone, where an AI session opens on its conversation. */
function tabFor(id: string | null): Tab {
  const s = app.state.sessions.find(x => x.id === id);
  if (s?.external) return 'chat';
  if (!narrow.matches || (s && isTerminal(s.provider))) return 'terminal';
  return load('phone-tab') === 'terminal' ? 'terminal' : 'chat';
}

function showTab(tab: Tab): void {
  app.tab = tab;
  for (const t of ['terminal', 'chat', 'summary', 'docs'] as const) {
    $(`tab-${t}`).setAttribute('aria-selected', String(t === tab));
    show($(`pane-${t}`), t === tab);
  }
  show($('keys'), tab === 'terminal' && !current()?.external);
  show($('copy-open'), tab === 'terminal' || tab === 'chat');
  if (tab === 'docs') docsPane.shown();
  else docsPane.hidden();
  if (tab === 'terminal') fitSoon();
  else if (tab === 'chat') chat.shown();
  else if (tab === 'summary') summaryPane.shown();
  renderLive(toTerminal);
}

function toTerminal(): void {
  showTab('terminal');
  address(true);
}

let wanted: { id: string; tab?: Tab } | null = null;

function openSession(id: string, step = true, tab?: Tab): void {
  if (app.view !== 'sessions') showView('sessions', false);
  if (!app.loaded) { wanted = { id, tab }; return; }
  if (!app.state.sessions.some(s => s.id === id)) return;
  if (id !== app.selected) {
    app.selected = id;
    resetTerminal(onWindows());
    chat.reset();
    summaryPane.reset();
    docsPane.reset();
    resetSessionExtras();
    resetComposer();
    resetVoice();
    forgetLive();
    subscribe(id);
  }
  showTab(tab ?? tabFor(id));
  $('layout').classList.add('viewing');
  pageChanged('selected');
  address(step);
}

function closeSession(step = true): void {
  if (!app.selected) return;
  app.selected = null;
  resetVoice();
  subscribe(null);
  $('layout').classList.remove('viewing');
  pageChanged('selected');
  address(step);
}

// ---- Views ----

const VIEWS: Record<View, string> = { sessions: 'layout', repos: 'repos', work: 'work', artifacts: 'artifacts', explorer: 'explorer' };
const sideHidden = storedSet('side-hidden');

function showView(view: View, step = true, params = new URLSearchParams()): void {
  const was = app.view;
  app.view = view;
  for (const [v, id] of Object.entries(VIEWS) as [View, string][]) {
    show($(id), v === view);
    if (v === view) $(`view-${v}`).setAttribute('aria-current', 'page');
    else $(`view-${v}`).removeAttribute('aria-current');
  }
  if (was === 'artifacts' && view !== 'artifacts') artifactsView.hide();
  if (was === 'explorer' && view !== 'explorer') explorerView.hide();
  if (was === 'repos' && view !== 'repos') reposView.hide();
  if (was === 'work' && view !== 'work') workView.hide();
  if (view === 'artifacts') artifactsView.show(params);
  if (view === 'explorer') explorerView.show(params);
  if (view === 'repos') reposView.show(params, address);
  if (view === 'work') workView.show(params);
  if (view === 'sessions') fitSoon();
  renderSide();
  save('view', view);
  address(step);
}

function renderSide(): void {
  $('layout').classList.toggle('side-hidden', sideHidden.has(app.view));
  const hidden = sideHidden.has(app.view);
  const button = $('side-toggle');
  button.setAttribute('aria-expanded', String(!hidden));
  button.title = hidden ? 'Show the list on the left' : 'Hide the list on the left, for more room';
  button.setAttribute('aria-label', button.title);
  fitSoon();
}

// ---- Address and title ----

function currentAddress(): string {
  if (app.view === 'artifacts') return artifactsView.address();
  if (app.view === 'explorer') return explorerView.address();
  if (app.view === 'repos') return reposView.address();
  if (app.view === 'work') return workView.address();
  return sessionsAddress(tabFor(app.selected));
}

function currentTitle(): string {
  const what = app.view === 'artifacts' ? artifactsView.title() : app.view === 'explorer' ? explorerView.title()
    : app.view === 'repos' ? reposView.title() : app.view === 'work' ? workView.title() : sessionTitle();
  return pageTitle(needingYou().length, what);
}

const address = (step = false) => updateAddress(currentAddress, currentTitle, step);

function goTo(first = false): void {
  arrived();
  const place = parsePlace(location.pathname, location.search);
  if (first && location.pathname === '/') {
    const last = load('view');
    if (last === 'artifacts' || last === 'explorer' || last === 'repos' || last === 'work') return showView(last, false);
  }
  // Back or Forward within Repos: to the copy and file the address names (or the list).
  if (place.view === 'repos' && app.view === 'repos' && !first) return void reposView.goTo(place.params);
  if (place.view !== 'sessions') return showView(place.view, false, place.params);
  showView('sessions', false);
  if (place.session) openSession(place.session, false, place.tab);
  else closeSession(false);
  if (place.dialog === 'access') openAccess();
  if (place.dialog === 'clis') openClis();
}

// ---- Redrawing on change ----

onChange(changed => {
  const s = current();
  if (app.selected && !s && app.loaded) closeSession(false);
  if (wanted && app.loaded) {
    const w = wanted;
    wanted = null;
    openSession(w.id, false, w.tab);
  }
  renderTopbar();
  renderPendingBar(openAccess);
  const parts = changed.parts;
  const listChanged = changed.all || changed.sessions.size > 0 || changed.removed.size > 0
    || ['devices', 'groups', 'pinned', 'queued', 'selected', 'storage', 'clock'].some(p => parts.has(p));
  if (listChanged) renderList();
  if (changed.all || parts.has('devices')) reposView.devicesChanged();
  if (changed.all || parts.has('selected') || (s && changed.sessions.has(s.id))) sessionFilesChanged();
  show($('session'), !!s);
  show($('empty'), !s);
  if (s && (changed.all || changed.sessions.has(s.id) || ['devices', 'groups', 'pinned', 'queued', 'selected', 'models', 'clock', 'origins', 'artifacts', 'overseer'].some(p => parts.has(p)))) {
    noteSeen();
    renderSession();
    renderComposer();
    renderMic();
    renderLive(toTerminal);
    voiceChanged();
    if (isTerminal(s.provider) && app.tab !== 'terminal') showTab('terminal');
    if (s.external && app.tab === 'terminal') showTab('chat');
    if (app.tab === 'docs' && !hasDocs(s)) showTab(tabFor(s.id));
    renderDocs();
    renderSessionExtras(s);
  }
  address();
  watchClock();
});

// ---- Time passing ----
// Nothing redraws on a timer of its own. A session turns from Working to Idle a while after its
// output stops: the page looks again at that moment. Times ("5m ago") move on every half minute;
// what is drawn by key changes only where its words did.

let clockTimer: ReturnType<typeof setTimeout> | undefined;
let clockAt = 0;
function watchClock(): void {
  const now = Date.now();
  const next = Math.min(nextStatusChange(app.state.sessions, now) ?? Infinity, now + 30_000);
  if (clockTimer && clockAt <= next) return;
  clearTimeout(clockTimer);
  clockAt = next;
  clockTimer = setTimeout(() => {
    clockTimer = undefined;
    if (document.visibilityState === 'visible') pageChanged('clock');
    else document.addEventListener('visibilitychange', () => pageChanged('clock'), { once: true });
  }, next - now + 50);
}

// ---- The rest of the page's controls ----

for (const tab of ['terminal', 'chat', 'summary', 'docs'] as const) {
  $(`tab-${tab}`).addEventListener('click', () => {
    showTab(tab);
    address(true);
    const s = current();
    if (narrow.matches && s && !isTerminal(s.provider) && !s.external && (tab === 'terminal' || tab === 'chat')) save('phone-tab', tab);
  });
}

$('keys').addEventListener('click', event => {
  const button = (event.target as HTMLElement).closest('button');
  if (!button) return;
  if (button.dataset.scroll) return scrollPage(Number(button.dataset.scroll));
  const key = button.dataset.key;
  if (!isKeyName(key)) return;
  typeKeys(keyData(key, applicationCursor()));
  scrollToBottom();
});

for (const view of Object.keys(VIEWS) as View[]) {
  $(`view-${view}`).addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    showView(view);
  });
}

$('side-toggle').addEventListener('click', () => { sideHidden.toggle(app.view); renderSide(); });
$('needs-chip').addEventListener('click', event => {
  event.preventDefault();
  const asking = needingYou();
  if (asking.length === 1) return openSession(asking[0]!.id);
  closeSession();
  showView('sessions');
  showNeedsYou();
});
$('more-open').addEventListener('click', () => moreMenu(view => showView(view as View)));
$('new-session').addEventListener('click', () => openNewSession());
$('overseer-open').addEventListener('click', openOverseer);
$('skills-open').addEventListener('click', () => void openSkills());
$('roles-open').addEventListener('click', () => void openRoles());
$('ask-open').addEventListener('click', openAsk);
$('models-open').addEventListener('click', openModels);
$('clis-open').addEventListener('click', openClis);
$('access-open').addEventListener('click', openAccess);

Object.assign(nav, {
  openSession: (id: string) => openSession(id),
  closeSession: () => closeSession(),
  openRepos: (params: URLSearchParams) => showView('repos', true, params),
  openExplorer: (deviceId: string, at?: string) => showView('explorer', true, new URLSearchParams({ device: deviceId, ...(at ? { path: at } : {}) })),
  addressChanged: (step = false) => address(step),
  go: (href: string) => { history.pushState(null, '', href); goTo(); },
  notice: (text: string) => showNotice(text),
  putInPrompt: async (file: string) => {
    const s = current();
    if (!s) return undefined;
    const { placed, why } = await api<{ placed: boolean; why?: string }>('POST', path`/api/sessions/${s.id}/input-line`, { paths: [file] });
    if (placed) return 'Put in its input line: say what to do with it there, or from the prompt box.';
    addToPrompt(file);
    return `Put in the prompt box (${(why ?? '').replace(/^It /, 'it ')}); it goes with the next Send.`;
  },
});

onTyped(typedInTerminal);
watchLive(toTerminal);
initSidebar(() => seen);
fitKeyboard();
window.addEventListener('popstate', () => goTo());
startSocket({
  output: (_id, data) => writeOutput(data),
  snapshot: m => writeSnapshot(m.data, m.cols, m.rows),
  messages: m => { chat.take(m.messages, m.replace); voiceChanged(); },
  steps: m => chat.takeSteps(m.steps, m.replace),
  summary: m => summaryPane.message(m),
  repos: m => reposView.message(m),
});
goTo(true);
renderTopbar();

