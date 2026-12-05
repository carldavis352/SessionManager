// A session's header: its name, device, CLI and folder, its status, its pin, and what can be done
// with it (a row of buttons; on a phone, its ⋯ menu). Buttons that cut work off ask once more.
import type { SessionInfo } from '../../../src/shared/protocol/index.ts';
import { $, h, pinIcon, setClass, setText, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { copyText } from '../lib/copy.ts';
import { aiNames, modelText } from '../logic/models.ts';
import { folderName, isTerminal, sessionName } from '../logic/sessions.ts';
import { adoptSession, app, current, deviceOf, online, status } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { sureButton } from './dialog.ts';
import type { MenuItem } from './menu.ts';
import { asItem, openMenu } from './menu.ts';
import { openCopyText, openEnd, openRename, openTakeover, takeOver } from '../dialogs/session.ts';
import { openGroups, groupsOf } from '../dialogs/groups.ts';
import { openMove } from '../dialogs/move.ts';
import { openUploadsFolder } from '../dialogs/uploads.ts';
import { openSessionSkills } from '../dialogs/sessionskills.ts';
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
const move = button('s-move', 'Move', () => openMove());
const tools = button('s-tools', 'Session tools', () => toggleTools());
const rename = button('s-rename', 'Rename', () => { const s = current(); if (s) openRename(s); }, 'Give it a name of your own (or double-click its name)');
const copyId = button('s-copy-id', 'Copy ID', () => void copyId_());
const groups = button('s-groups', 'Groups', () => { const s = current(); if (s) openGroups(s.id); });
const skills = button('s-skills', 'Skills', () => { const s = current(); if (s) openSessionSkills(s); });
const files = button('s-files', 'Files', () => { const s = current(); if (s) nav.openExplorer(s.deviceId, s.cwd); }, 'Its folder in the Explorer');
const end = button('s-end', 'End', () => { const s = current(); if (s) openEnd(s); });
const remove = sureButton('Remove', 'Confirm remove', () => act('DELETE', path`/api/sessions/${sel()}`), 'subtle');
remove.id = 's-forget';
$('s-actions').replaceChildren(takeover, resume, stop, restart, move, tools, skills, rename, copyId, groups, files, end, remove);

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

async function setTools(s: SessionInfo, on: boolean, restartIt: boolean): Promise<void> {
  tools.disabled = true;
  try {
    adoptSession({ ...(await api<SessionInfo>('PUT', path`/api/sessions/${s.id}/tools`, { on, restart: restartIt })), ...(on ? { tools: true } : {}) });
    showNotice(on ? (restartIt ? 'Given: it was started again with the session tools.' : 'Given: it gets the session tools when it is next restarted or resumed.')
      : 'Taken back: its token for the session tools no longer works.');
  } catch (e) {
    showNotice((e as Error).message);
  } finally {
    tools.disabled = false;
  }
}

function toggleTools(): void {
  const s = current();
  if (!s) return;
  if (s.tools) return void setTools(s, false, false);
  const what = 'It can then start, prompt and stop sessions on all your computers, and add and change tasks, without asking you each time.';
  openMenu('Give it the session tools?', s.status === 'running' ? [
    { label: 'Give them and restart it', hint: `${what} Its CLI starts again on the same conversation; what it is doing now is cut off.`, act: () => void setTools(s, true, true) },
    { label: 'Give them from its next start', hint: 'It keeps running as it is, and gets them when it is next restarted or resumed.', act: () => void setTools(s, true, false) },
  ] : [{ label: 'Give them', hint: `${what} It gets them when you resume it.`, act: () => void setTools(s, true, false) }]);
}

const pin = $<HTMLButtonElement>('s-pin');
pin.append(pinIcon());
pin.addEventListener('click', () => { const s = current(); if (s) void placeSession(s.id, { pinned: !isPinned(s.id) }); });
$('s-title').addEventListener('dblclick', () => { const s = current(); if (s) openRename(s); });
$('back').addEventListener('click', () => nav.closeSession());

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
  show(move, !background && !terminal);
  move.disabled = !app.state.devices.some(d => d.connected);
  show(end, terminal);
  end.disabled = !up;
  show(remove, !viewOnly);
  remove.disabled = s.status === 'running';
  // No session has the session tools unless the owner gives it them here (Claude and Codex).
  show(tools, !viewOnly && !terminal && (!!s.tools || TOOLS_CLIS.includes(s.provider)));
  tools.setAttribute('aria-pressed', String(!!s.tools));
  setText(tools, s.tools ? 'Session tools: on' : 'Session tools');
  tools.disabled = !s.tools && !device?.sessionTools;
  tools.title = s.tools ? 'It can start, prompt and stop sessions on all your computers and keep tasks. Click to take them back.'
    : !device?.sessionTools ? `The app on ${device?.name ?? 'its computer'} cannot give sessions the tools (it needs an update, or has them switched off).`
      : 'Give it the session tools, so it can start, prompt and stop sessions and keep tasks. Off until you give them.';
  const pinned = isPinned(s.id);
  pin.setAttribute('aria-pressed', String(pinned));
  pin.title = pinned ? 'Pinned at the top of the list. Click to unpin it.' : 'Pin it at the top of the list';
  pin.setAttribute('aria-label', pinned ? 'Unpin' : 'Pin');
  // Skills are given to an AI session the app runs, in a prompt of their own.
  show(skills, !viewOnly && !terminal);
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
}

/** The session's buttons in one menu (a phone's ⋯). */
function sessionMenu(): void {
  const s = current();
  if (!s) return;
  const chat = app.tab === 'chat' && !$('chat-bar').hidden;
  const items: (MenuItem | null)[] = [...$('s-actions').children].map(b => {
    const button = b as HTMLButtonElement;
    if (button === remove) return asItem(button, { danger: true, label: 'Remove…', act: () => openMenu('Remove this session?', [{ label: 'Remove it', danger: true, act: () => void act('DELETE', path`/api/sessions/${s.id}`) }]) });
    if (button === stop) return asItem(button, { label: 'Stop…', act: () => openMenu('Stop it?', [{ label: 'Stop it', hint: 'Whatever it is doing is cut off.', danger: true, act: () => void act('POST', path`/api/sessions/${s.id}/stop`) }]) });
    if (button === restart) return asItem(button, { label: 'Restart…', act: () => openMenu('Restart it?', [{ label: 'Restart it', hint: restart.title, danger: true, act: () => void act('POST', path`/api/sessions/${s.id}/restart`) }]) });
    if (button === tools) return asItem(button, { label: s.tools ? 'Take back the session tools' : 'Give it the session tools…' });
    return asItem(button);
  });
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
