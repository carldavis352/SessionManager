// A session's header: its name, device, CLI and folder, its status, its pin, and what can be done
// with it (a row of buttons; on a phone, its ⋯ menu). Buttons that cut work off ask once more.
// The row stays on one line: where its buttons do not all fit, the ones used least go into a ⋯ at
// its end, one by one, until the rest fit.
import type { SessionInfo } from '../../../src/shared/protocol/index.ts';
import { remoteUrlPattern } from '../../../src/shared/protocol/index.ts';
import { $, h, pinIcon, setClass, setText, show } from '../lib/dom.ts';
import { foldTopbar } from '../logic/fold.ts';
import { api, path } from '../lib/api.ts';
import { copyText } from '../lib/copy.ts';
import { aiNames, modelText, remoteBlocked } from '../logic/models.ts';
import { folderName, isTerminal, sessionName } from '../logic/sessions.ts';
import { adoptSession, app, current, deviceOf, narrow, online, status } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { sureButton } from './dialog.ts';
import type { MenuItem } from './menu.ts';
import { asItem, openMenu } from './menu.ts';
import { openCopyText, openEnd, openRename, openTakeover, takeOver } from '../dialogs/session.ts';
import { openGroups, groupsOf } from '../dialogs/groups.ts';
import { openMove } from '../dialogs/move.ts';
import { openUploadsFolder } from '../dialogs/uploads.ts';
import { openSessionSkills } from '../dialogs/sessionskills.ts';
import { openSessionTools } from '../dialogs/sessiontools.ts';
import { openSessionRole } from '../dialogs/sessionrole.ts';
import { openSessionModel } from '../dialogs/sessionmodel.ts';
import { loadRoles, roleName } from '../app/roles.ts';
import { accessSummary } from '../logic/access.ts';
import { work } from '../app/work.ts';
import { skillName } from './skillpick.ts';
import { showNotice } from './composer.ts';
import { hasDocs } from './docs.ts';

const TOOLS_CLIS = ['claude', 'codex'];

async function act(method: string, url: string, body: unknown = {}): Promise<void> {
  try {
    const answer = await api<SessionInfo | undefined>(method, url, method === 'DELETE' ? undefined : body);
    if (answer && typeof answer === 'object' && 'id' in answer && 'deviceId' in answer) adoptSession(answer);
  } catch (e) {
    showNotice((e as Error).message);
  }
}

const isPinned = (id: string) => (app.state.pinned ?? []).includes(id);
export const placeSession = (id: string, change: Record<string, unknown>) =>
  api('PATCH', path`/api/sessions/${id}`, change).catch(e => showNotice((e as Error).message));

const button = (id: string, text: string, onClick: () => void, title = '', className = '') =>
  h('button', { type: 'button', id, className, textContent: text, title, on: { click: onClick } });

const sel = () => app.selected ?? '';
const takeover = button('s-takeover', 'Take over', () => { const s = current(); if (s) void startTakeover(s); }, '', 'primary');
const resume = button('s-resume', 'Resume', () => void act('POST', path`/api/sessions/${sel()}/resume`));
const stop = sureButton('Stop', 'Confirm stop', () => act('POST', path`/api/sessions/${sel()}/stop`));
stop.id = 's-stop';
const restart = sureButton('Restart', 'Confirm restart', () => act('POST', path`/api/sessions/${sel()}/restart`));
restart.id = 's-restart';
restart.title = 'Stop its CLI and start it again on the same conversation, so it picks up a newer CLI, its settings or MCP servers. What it is doing now is cut off.';
const move = button('s-move', 'Move', () => openMove(), 'Carry its work on in a new session: on another computer, in another folder, or with another CLI (Codex, Grok, …)');
const modelButton = button('s-model', 'Model', () => { const s = current(); if (s) openSessionModel(s); }, 'Choose the model and effort it goes on with');
const tools = button('s-tools', 'Session tools', () => toggleTools());
const remote = button('s-remote', 'Remote Control', () => switchRemote());
const rename = button('s-rename', 'Rename', () => { const s = current(); if (s) openRename(s); }, 'Give it a name of your own (or double-click its name)');
const copyId = button('s-copy-id', 'Copy ID', () => void copyId_());
const groups = button('s-groups', 'Groups', () => { const s = current(); if (s) openGroups(s.id); });
const skills = button('s-skills', 'Skills', () => { const s = current(); if (s) openSessionSkills(s); });
const role = button('s-role', 'Role', () => { const s = current(); if (s) void openSessionRole(s); }, 'Give this session one of your roles: instructions, skills and session tools in one go');
const files = button('s-files', 'Files', () => { const s = current(); if (s) nav.openExplorer(s.deviceId, s.cwd); }, 'Its folder in the Explorer');
const end = button('s-end', 'End', () => { const s = current(); if (s) openEnd(s); });
const remove = sureButton('Remove', 'Confirm remove', () => act('DELETE', path`/api/sessions/${sel()}`), 'subtle');
remove.id = 's-forget';
const overflow = h('button', { type: 'button', id: 's-overflow', className: 'more-button subtle', textContent: '⋯', title: 'More', hidden: true,
  attrs: { 'aria-label': 'More of what can be done with this session' }, on: { click: () => overflowMenu() } });
const actions = [takeover, resume, stop, restart, modelButton, move, remote, tools, skills, role, rename, copyId, groups, files, end, remove];
$('s-actions').replaceChildren(...actions, overflow);
/** Which go into ⋯ first where they do not all fit: lower first (the ones used least). */
const KEEP = new Map<HTMLElement, number>([
  [takeover, 100], [resume, 95], [end, 90], [stop, 90], [restart, 85], [remote, 60], [tools, 55], [skills, 50], [role, 45],
  [modelButton, 40], [move, 35], [rename, 25], [groups, 20], [files, 15], [copyId, 10], [remove, 5],
]);

/** The ID Copy ID gives: the AI's own for the conversation (what --resume takes), or the app's. */
const copiedIdOf = (s: SessionInfo) => (aiNames[s.provider] && s.providerSessionId ? s.providerSessionId : s.id);
async function copyId_(): Promise<void> {
  const s = current();
  if (!s) return;
  copyId.textContent = (await copyText(copiedIdOf(s))) ? 'Copied' : 'Could not copy';
  setTimeout(() => { copyId.textContent = 'Copy ID'; }, 1500);
}

async function startTakeover(s: SessionInfo): Promise<void> {
  // Still open in its own window: closing it there is a deliberate choice, so it is asked first.
  if (s.status === 'running') return openTakeover(s);
  takeover.disabled = true;
  takeover.textContent = 'Reopening…';
  const error = await takeOver(s, false);
  takeover.disabled = false;
  renderSession();
  if (error) showNotice(error);
}

/** Remote Control on or off: it starts again on its conversation with it (or resumes, when stopped). */
function switchRemote(): void {
  const s = current();
  if (!s) return;
  const on = !s.remoteControl;
  const how = s.status === 'running' ? 'restart' : 'resume';
  openMenu(on ? 'Turn Remote Control on?' : 'Turn Remote Control off?', [{
    label: on ? (how === 'restart' ? 'Restart it with Remote Control' : 'Resume it with Remote Control') : (how === 'restart' ? 'Restart it without' : 'Resume it without'),
    hint: on ? 'You can then also follow and answer it at claude.ai/code and in the Claude app, under its name here.' + (how === 'restart' ? ' What it is doing now is cut off.' : '')
      : 'It is no longer shown in the Claude app.' + (how === 'restart' ? ' What it is doing now is cut off.' : ''),
    danger: how === 'restart',
    act: () => void act('POST', path`/api/sessions/${s.id}/${how}`, { remoteControl: on }),
  }]);
}

function toggleTools(): void {
  const s = current();
  if (s) openSessionTools(s);
}

const pin = $<HTMLButtonElement>('s-pin');
pin.append(pinIcon());
pin.addEventListener('click', () => { const s = current(); if (s) void placeSession(s.id, { pinned: !isPinned(s.id) }); });
$('s-title').addEventListener('dblclick', () => { const s = current(); if (s) openRename(s); });
$('back').addEventListener('click', () => nav.closeSession());

const companyName = (id: string) => work.now.companies.find(c => c.id === id)?.name ?? 'a deleted company';
let rolesAsked = false;

/** Under the name: what its session tools reach and its role, each opening its dialog. */
function renderBadges(s: SessionInfo): void {
  const badges = $('s-badges');
  const items: HTMLElement[] = [];
  // Where it can be followed with Remote Control, as its terminal said (only ever a claude.ai address).
  if (s.remoteControl && s.remoteUrl && remoteUrlPattern.test(s.remoteUrl) && s.status === 'running') {
    items.push(h('a', { className: 'badge', href: s.remoteUrl, target: '_blank', rel: 'noopener noreferrer', textContent: 'Remote Control: open in Claude', title: 'Follow and answer it at claude.ai/code (or in the Claude app)' }));
  } else if (s.remoteControl && s.remoteRefused) {
    items.push(h('span', { className: 'badge', textContent: 'Remote Control: needs a newer Claude Code', title: 'Its Claude Code did not know Remote Control, so it runs without it. Update Claude Code on its computer; it gets it again from its next restart.' }));
  } else if (s.remoteControl) {
    items.push(h('span', { className: 'badge', textContent: 'Remote Control', title: 'It starts with Remote Control: follow it in the Claude app while it runs' }));
  }
  if (s.tools) {
    items.push(h('button', {
      type: 'button', className: 'badge', textContent: `Session tools: ${accessSummary(s.toolAccess, companyName)}`,
      title: 'What its session tools reach. Click to change it, or take them back.', on: { click: () => openSessionTools(s) },
    }));
  }
  if (s.role) {
    // The roles are asked for once, the first time one is shown.
    if (!rolesAsked) { rolesAsked = true; void loadRoles().then(() => renderSession(), () => {}); }
    items.push(h('button', { type: 'button', className: 'badge', textContent: `Role: ${roleName(s.role)}`, title: 'Its role. Click to change it.', on: { click: () => void openSessionRole(s) } }));
  }
  badges.replaceChildren(...items);
  show(badges, items.length > 0);
}

/** The header and buttons for the session open, as it is now. */
export function renderSession(): void {
  const s = current();
  if (!s) return;
  const device = deviceOf(s);
  const up = online(s);
  const [cls, label] = status(s);
  setText($('s-title'), sessionName(s));
  $('s-title').title = s.name ? `Your name for it; its own title is "${s.title || folderName(s.cwd)}". Double-click to rename it.` : 'Double-click to give it a name of your own';
  const origin = s.external?.background ? 'background run started by another program' : s.external ? 'started outside the app'
    : s.startedBy && s.startedBy !== 'dashboard' ? `started by ${s.startedBy}` : '';
  const movedTo = s.movedTo ? `moved to ${app.state.devices.find(d => d.id === s.movedTo!.deviceId)?.name ?? 'another device'}` : '';
  const chosen = aiNames[s.provider] ? modelText(s, s.external ? undefined : device?.clis.find(c => c.provider === s.provider)) : '';
  setText($('s-sub'), [device?.name ?? 'Unknown device', chosen ? `${s.provider} (${chosen})` : s.provider, s.cwd,
    s.dirs?.length ? `also ${s.dirs.map(folderName).join(', ')}` : '', origin, movedTo].filter(Boolean).join(' · '));
  $('s-sub').title = s.dirs?.length ? [s.cwd, ...s.dirs].join('\n') : '';
  setClass($('s-status'), `pill ${cls}`);
  setText($('s-status'), label);
  const viewOnly = !!s.external;
  const terminal = isTerminal(s.provider);
  const background = !!s.external?.background;
  show(takeover, viewOnly && !background);
  if (viewOnly && takeover.textContent !== 'Reopening…') {
    takeover.textContent = s.status === 'running' ? 'Take over' : 'Resume here';
    takeover.disabled = !up || !s.providerSessionId;
  }
  show(resume, !viewOnly);
  resume.disabled = !up || s.status === 'running';
  show(stop, !viewOnly);
  stop.disabled = !up || s.status !== 'running';
  show(restart, !viewOnly && !terminal);
  restart.disabled = !up || s.status !== 'running';
  show(modelButton, !viewOnly && !terminal);
  modelButton.disabled = !up || !device?.switchModel;
  modelButton.title = device?.switchModel ? 'Choose the model and effort it goes on with' : `The app on ${device?.name ?? 'its computer'} needs an update to change a session's model.`;
  show(move, !background && !terminal);
  move.disabled = !app.state.devices.some(d => d.connected);
  show(end, terminal);
  end.disabled = !up;
  show(remove, !viewOnly);
  remove.disabled = s.status === 'running';
  const remoteWhy = s.provider === 'claude' ? remoteBlocked(device) : 'Only Claude sessions have Remote Control.';
  show(remote, !viewOnly && s.provider === 'claude');
  remote.setAttribute('aria-pressed', String(!!s.remoteControl));
  setText(remote, s.remoteControl ? 'Remote Control: on' : 'Remote Control');
  remote.disabled = !up || (!s.remoteControl && !!remoteWhy);
  remote.title = s.remoteControl ? 'It can be followed and answered in the Claude app too. Click to turn that off (it starts again).'
    : remoteWhy ?? 'Start it again with Remote Control, to follow and answer it at claude.ai/code and in the Claude app too.';
  // No session has the session tools unless the owner gives it them here (Claude and Codex).
  show(tools, !viewOnly && !terminal && (!!s.tools || TOOLS_CLIS.includes(s.provider)));
  tools.setAttribute('aria-pressed', String(!!s.tools));
  setText(tools, s.tools ? 'Session tools: on' : 'Session tools');
  tools.disabled = !s.tools && !device?.sessionTools;
  tools.title = s.tools ? 'It has the session tools; what they reach is under its name. Click to change what they reach, or take them back.'
    : !device?.sessionTools ? `The app on ${device?.name ?? 'its computer'} cannot give sessions the tools (it needs an update, or has them switched off).`
      : 'Give it the session tools, so it can start, prompt and stop sessions and keep tasks. Off until you give them.';
  renderBadges(s);
  const pinned = isPinned(s.id);
  pin.setAttribute('aria-pressed', String(pinned));
  pin.title = pinned ? 'Pinned at the top of the list. Click to unpin it.' : 'Pin it at the top of the list';
  pin.setAttribute('aria-label', pinned ? 'Unpin' : 'Pin');
  // Skills are given to an AI session the app runs, in a prompt of their own.
  show(skills, !viewOnly && !terminal);
  show(role, !viewOnly && !terminal);
  setText(role, s.role ? 'Role: ' + roleName(s.role) : 'Role');
  setText(skills, s.skills?.length ? `Skills (${s.skills.length})` : 'Skills');
  skills.title = s.skills?.length ? `It has: ${s.skills.map(skillName).join(', ')}. Give it more, or take some away.` : 'Give this session skills';
  const inGroups = groupsOf(s.id).length;
  setText(groups, inGroups ? `Groups (${inGroups})` : 'Groups');
  copyId.title = copiedIdOf(s) === s.id ? `Copy its ID, ${s.id}` : `Copy its ${aiNames[s.provider] ?? s.provider} ID, ${copiedIdOf(s)} (what its resume takes). Its ID in this app: ${s.id}`;
  // A terminal is only its command line; a found session has no terminal to type into.
  show($('tab-chat'), !terminal);
  show($('tab-summary'), !terminal);
  show($('tab-docs'), hasDocs(s));
  setText($('tab-docs'), s.docs?.length ? `Docs (${s.docs.length})` : 'Docs');
  show($('tab-terminal'), !viewOnly);
  show($('keys'), !viewOnly && app.tab === 'terminal');
  fitActions();
}

/** One of the session's buttons as a menu item: those that cut work off ask in the menu first. */
function itemFor(button: HTMLButtonElement, s: SessionInfo): MenuItem | null {
  if (button === remove) return asItem(button, { danger: true, label: 'Remove…', act: () => openMenu('Remove this session?', [{ label: 'Remove it', danger: true, act: () => void act('DELETE', path`/api/sessions/${s.id}`) }]) });
  if (button === stop) return asItem(button, { label: 'Stop…', act: () => openMenu('Stop it?', [{ label: 'Stop it', hint: 'Whatever it is doing is cut off.', danger: true, act: () => void act('POST', path`/api/sessions/${s.id}/stop`) }]) });
  if (button === restart) return asItem(button, { label: 'Restart…', act: () => openMenu('Restart it?', [{ label: 'Restart it', hint: restart.title, danger: true, act: () => void act('POST', path`/api/sessions/${s.id}/restart`) }]) });
  if (button === tools) return asItem(button, { label: s.tools ? 'Session tools…' : 'Give it the session tools…' });
  return asItem(button);
}

/** The buttons that did not fit on the row, in its ⋯. */
function overflowMenu(): void {
  const s = current();
  if (!s) return;
  openMenu(sessionName(s), actions.filter(b => b.classList.contains('folded')).map(b => itemFor(b, s)));
}

const row = $('s-actions');
let fitKey = '';

/**
 * The row on one line: measured with every button it shows, then the ones used least folded into
 * ⋯ until the rest fit. Done again only when the room or what the buttons say changes.
 */
function fitActions(): void {
  const width = row.clientWidth;
  const shown = actions.filter(b => !b.hidden);
  const key = [narrow.matches, width, ...shown.map(b => `${b.id}:${b.textContent}`)].join('|');
  if (key === fitKey) return;
  fitKey = key;
  for (const b of actions) b.classList.remove('folded');
  // On a phone the whole row is in the session's own ⋯; nothing to fit while it is not shown.
  if (narrow.matches || !width) return show(overflow, false);
  const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
  show(overflow, true);
  const more = overflow.getBoundingClientRect().width + gap;
  show(overflow, false);
  const { folded } = foldTopbar({
    available: width, fixed: 0, brand: 0, more,
    buttons: shown.map(b => ({ id: b.id, width: b.getBoundingClientRect().width + gap, order: KEEP.get(b) ?? 0 })),
  });
  for (const b of actions) if (folded.includes(b.id)) b.classList.add('folded');
  show(overflow, folded.length > 0);
  overflow.title = folded.length ? `More: ${actions.filter(b => folded.includes(b.id)).map(b => b.textContent).join(', ')}` : 'More';
}
new ResizeObserver(() => fitActions()).observe(row);
// A button that says something else (Confirm stop, Copied, Skills (2)) is measured again.
new MutationObserver(() => requestAnimationFrame(fitActions)).observe(row, { subtree: true, characterData: true, childList: true });
narrow.addEventListener('change', () => fitActions());

/** The session's buttons in one menu (a phone's ⋯). */
function sessionMenu(): void {
  const s = current();
  if (!s) return;
  const chat = app.tab === 'chat' && !$('chat-bar').hidden;
  const items: (MenuItem | null)[] = actions.map(b => itemFor(b, s));
  openMenu(sessionName(s), [
    ...items,
    { label: isPinned(s.id) ? 'Unpin' : 'Pin to the top of the list', act: () => pin.click() },
    { label: 'Copy text', act: openCopyText },
    chat ? asItem($<HTMLButtonElement>('chat-copy')) : null,
    chat ? asItem($<HTMLButtonElement>('chat-download'), { label: 'Download chat' }) : null,
    chat && !$('chat-code-label').hidden ? { label: $<HTMLInputElement>('chat-code-only').checked ? 'Show all of the conversation' : 'Only code blocks', act: () => $('chat-code-only').click() } : null,
    asItem($<HTMLButtonElement>('files-toggle'), { label: $('files-toggle').getAttribute('aria-pressed') === 'true' ? 'Hide the files changed' : 'Files changed where it works' }),
    !s.external && !isTerminal(s.provider) && deviceOf(s)?.uploadFolders ? { label: 'Where pictures and files go…', act: openUploadsFolder } : null,
  ]);
}
$('s-more').addEventListener('click', sessionMenu);
$('copy-open').addEventListener('click', openCopyText);

export const sessionTitle = (): string => {
  const s = current();
  return s ? `${sessionName(s)} on ${deviceOf(s)?.name ?? 'its device'}` : '';
};
