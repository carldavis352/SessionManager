// New session: a device, a CLI (or a terminal where the device allows one), a folder inside its
// approved folders (with more folders it works in too, where its app can), the model and effort,
// skills, a name, Remote Control (Claude) and the first prompt. Opened from the top bar, set to a device and CLI ("+ Terminal"),
// or for tasks: with the task as the prompt, in its repositories, and with the choice of giving it to
// the overseer instead (the computer, CLI, model and effort are then wishes, or its own choice).
import type { ProviderName, Role, SessionInfo, TmuxSession } from '../../../src/shared/protocol/index.ts';
import { h, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { aiNames, offered, remoteBlocked } from '../logic/models.ts';
import { isTerminal, terminalNames } from '../logic/sessions.ts';
import type { RunRepo } from '../logic/work.ts';
import { foldersOn } from '../logic/work.ts';
import { adoptSession, app, current, deviceById } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { check, field, hint, lazy, makeDialog } from '../ui/dialog.ts';
import type { ModelPick } from '../ui/modelpick.ts';
import { fillChoice, modelRow } from '../ui/modelpick.ts';
import { skillPicker } from '../ui/skillpick.ts';
import { loadRoles } from '../app/roles.ts';
import { accessSummary, sentence } from '../logic/access.ts';
import { work } from '../app/work.ts';
import { proposedSize } from '../ui/terminal.ts';
import { allowBrowse, browseButton } from './folders.ts';

/** What a session is started for when it is for tasks. */
export interface SessionTask {
  ids: number[];
  /** A review of the work done on the one task, rather than the work. */
  review?: boolean;
  /** What is said about it above the prompt. */
  note: string;
  prompt: string;
  skills: string[];
  keepGoing: boolean;
  /** The repositories it works in, with their copies on the devices. */
  repos: RunRepo[];
  deviceId?: string;
  provider?: ProviderName;
  cwd?: string;
}

/** "Let the overseer choose", in the model and effort lists. */
const DECIDE = '*';

let choice: ModelPick | null = null;
let task: SessionTask | null = null;
let toOverseer = false;

const parts = lazy(() => {
  const device = h('select', { required: true });
  const cli = h('select', { required: true });
  const models = modelRow();
  const modelHint = hint();
  const tmux = h('select');
  const tmuxName = h('input', { pattern: '[A-Za-z0-9_\\-]{1,40}', maxLength: 40, placeholder: 'Letters, digits, - and _', autocomplete: 'off' });
  const cwd = h('input', { required: true, placeholder: 'Inside an approved folder', autocomplete: 'off', spellcheck: false, attrs: { list: 'n-roots' } });
  const roots = h('datalist', { id: 'n-roots' });
  const browse = browseButton(cwd, () => device.value);
  const rootsHint = hint();
  const dirs = h('ul', { className: 'extra-dirs' });
  const addDir = h('button', { type: 'button', className: 'subtle', textContent: '+ Another folder', title: 'More folders on the same device it works in too (another repository of the project)' });
  const name = h('input', { maxLength: 100, autocomplete: 'off', placeholder: 'Otherwise it is named after its first prompt' });
  const promptLabel = h('span', { textContent: 'First prompt (optional)' });
  const prompt = h('textarea', { rows: 4 });
  const skills = skillPicker(undefined, { cli: () => (toOverseer ? undefined : cli.value || undefined) });
  const role = h('select', { attrs: { 'aria-label': 'Role' } });
  const roleHint = hint();
  const keep = check('Keep it working until it is finished (told to carry on when it stops before its report)');
  const remote = check('Remote Control: also follow and answer it at claude.ai/code and in the Claude app');
  const me = h('input', { type: 'radio', name: 'n-who', value: 'me', checked: true });
  const overseer = h('input', { type: 'radio', name: 'n-who', value: 'overseer' });
  const taskNote = hint();
  const whoHint = hint();
  const reposHint = hint();
  const rows = {
    who: h('div', { className: 'radio-row', attrs: { role: 'radiogroup', 'aria-label': 'Who runs it' } },
      h('label', { className: 'check' }, me, ' Start it here'), h('label', { className: 'check' }, overseer, ' Give to overseer')),
    terminal: field('tmux session to open', tmux), terminalName: field('Name for the new one (optional)', tmuxName),
    cwd: h('label', {}, 'Folder', h('span', { className: 'with-button' }, cwd, browse), roots),
    dirs: h('div', { className: 'extra-dirs-row' }, h('span', { className: 'field-name', textContent: 'More folders (optional)' }), dirs, addDir),
    name: field('Name (optional)', name),
    skills: h('div', { className: 'skills-row' }, h('span', { className: 'field-name', textContent: 'Skills' }), skills.element),
    role: field('Role (optional)', role),
  };
  const dialog = makeDialog({ id: 'new-dialog', title: 'New session', submit: 'Start', onSubmit: () => start() },
    taskNote, rows.who, whoHint, field('Device', device), field('CLI', cli), models.row, modelHint, rows.terminal, rows.terminalName, rows.cwd, rootsHint,
    rows.dirs, reposHint, rows.name, rows.skills, rows.role, roleHint, remote.label, keep.label, h('label', {}, promptLabel, prompt));
  device.addEventListener('change', () => { cwd.value = ''; dirs.replaceChildren(); fillDevice(); });
  cli.addEventListener('change', () => void fillCli());
  tmux.addEventListener('change', () => show(rows.terminalName, !tmux.value));
  role.addEventListener('change', () => showRole());
  addDir.addEventListener('click', () => addDirRow(''));
  for (const radio of [me, overseer]) radio.addEventListener('change', () => setWho(overseer.checked));
  return { dialog, device, cli, models, modelHint, tmux, tmuxName, cwd, roots, browse, rootsHint, dirs, addDir, name, prompt, promptLabel, skills, role, roleHint, keep, remote, me, overseer, taskNote, whoHint, reposHint, rows };
});

function addDirRow(value: string, focus = true): void {
  const p = parts();
  const input = h('input', { value, placeholder: 'Another folder on the same device', autocomplete: 'off', spellcheck: false, attrs: { list: 'n-roots', 'aria-label': 'Another folder' } });
  const browse = browseButton(input, () => p.device.value);
  allowBrowse(browse, p.device.value);
  const row = h('li', { className: 'with-button' }, input, browse,
    h('button', { type: 'button', className: 'subtle', textContent: '×', title: 'Leave this folder out', attrs: { 'aria-label': 'Leave this folder out' }, on: { click: () => row.remove() } }));
  p.dirs.append(row);
  if (focus) input.focus();
}

const connected = () => app.state.devices.filter(d => d.connected);

function fillDevice(): void {
  const p = parts();
  const device = deviceById(p.device.value);
  allowBrowse(p.browse, p.device.value);
  const keepCli = p.cli.value || task?.provider || '';
  if (toOverseer) {
    // Wishes: any AI CLI on that computer (or any connected one), or the overseer's own choice.
    const has = new Set((device ? [device] : connected()).flatMap(d => d.clis.map(c => c.provider)));
    p.cli.replaceChildren(h('option', { value: '', textContent: 'Let the overseer choose' }),
      ...(Object.keys(aiNames) as ProviderName[]).filter(c => has.has(c)).map(c => h('option', { value: c, textContent: aiNames[c]! })));
  } else {
    p.cli.replaceChildren(...(device?.clis ?? []).filter(c => !task || aiNames[c.provider])
      .map(c => h('option', { value: c.provider, textContent: terminalNames[c.provider] ?? aiNames[c.provider] ?? c.provider })));
  }
  if ([...p.cli.options].some(o => o.value === keepCli)) p.cli.value = keepCli;
  p.roots.replaceChildren(...(device?.roots ?? []).map(r => h('option', { value: r })));
  p.rootsHint.textContent = device && !toOverseer ? `Approved folders: ${device.roots.join(', ')}` : '';
  // For tasks: their repositories on this device, the first where it starts and the others opened too.
  p.reposHint.textContent = '';
  if (task?.repos.length && device && !toOverseer && !p.cwd.value) {
    const here = foldersOn(device.id, task.repos);
    p.cwd.value = here.cwd ?? task.cwd ?? '';
    p.dirs.replaceChildren();
    for (const d of device.addDirs ? here.dirs : []) addDirRow(d, false);
    p.reposHint.textContent = [here.cwd ? `In ${task.repos.length - here.missing.length} of its repositories here.` : '',
      here.missing.length ? `${device.name} does not have ${here.missing.join(', ')}.` : '',
      here.dirs.length && !device.addDirs ? `The app on ${device.name} opens one folder only until it is updated: the session works in the first.` : ''].filter(Boolean).join(' ');
  }
  if (device && !p.cwd.value) p.cwd.value = task?.cwd ?? device.roots[0] ?? '';
  void fillCli();
}

let roles: Role[] = [];

/** What the role chosen gives, said under the choice. */
function showRole(): void {
  const p = parts();
  const role = roles.find(r => r.id === p.role.value);
  const companyName = (id: string) => work.now.companies.find(c => c.id === id)?.name ?? 'a deleted company';
  show(p.roleHint, !!role && !p.rows.role.hidden);
  p.roleHint.textContent = role ? [sentence(role.description), role.instructions ? 'Its instructions go first in the first prompt.' : '',
    role.skills.length ? `It gives ${role.skills.length} skill${role.skills.length === 1 ? '' : 's'}.` : '',
    role.tools ? `Session tools: ${accessSummary(role.tools, companyName)}.` : ''].filter(Boolean).join(' ') : '';
}

/** The roles, asked for each time the dialog opens; the choice kept where the role is still there. */
async function fillRoles(): Promise<void> {
  const p = parts();
  const was = p.role.value;
  try { roles = await loadRoles(true); } catch { roles = []; }
  p.role.replaceChildren(h('option', { value: '', textContent: 'No role' }), ...roles.map(r => h('option', { value: r.id, textContent: r.name, title: r.description })));
  p.role.value = roles.some(r => r.id === was) ? was : '';
  showRole();
}

/** A terminal asks which tmux session to open instead of a folder, and takes a first command instead of a prompt. */
async function fillCli(): Promise<void> {
  const p = parts();
  const provider = p.cli.value as ProviderName;
  const device = deviceById(p.device.value);
  const terminal = isTerminal(provider);
  const tmux = provider === 'tmux';
  show(p.rows.terminal, tmux);
  show(p.rows.terminalName, tmux);
  for (const row of [p.rows.cwd, p.rootsHint, p.rows.name]) show(row, !terminal && !toOverseer);
  show(p.rows.dirs, !terminal && !toOverseer && !!device?.addDirs);
  show(p.rows.skills, !terminal);
  show(p.rows.role, !terminal && !toOverseer);
  showRole();
  p.skills.render();
  p.cwd.required = !terminal && !toOverseer;
  p.device.required = p.cli.required = !toOverseer;
  p.promptLabel.textContent = terminal ? 'First command (optional)' : toOverseer ? 'The task, as the overseer gets it (you can add to it)' : 'First prompt (optional)';
  fillRemote(provider, device);
  choice = null;
  const ai = !!aiNames[provider];
  show(p.models.row, ai);
  show(p.modelHint, false);
  if (ai) {
    const offer = offered(device ? [device] : connected(), provider);
    choice = fillChoice(p.models.models, p.models.efforts, offer, app.state.models?.[provider] ?? {});
    if (toOverseer) {
      const decide = (list: HTMLSelectElement) => {
        list.append(h('option', { value: DECIDE, textContent: 'Let the overseer choose' }));
        list.disabled = false;
      };
      decide(p.models.models);
      decide(p.models.efforts);
      // The efforts are filled again for each model: the overseer's choice stays offered.
      const refill = p.models.models.onchange;
      p.models.models.onchange = event => { refill?.call(p.models.models, event); decide(p.models.efforts); };
    } else if (!offer.can) {
      p.modelHint.textContent = `The app on ${device?.name ?? 'that computer'} needs an update before a model can be chosen; it starts as ${aiNames[provider]} is set there.`;
      show(p.modelHint, true);
    }
  }
  if (!tmux) return;
  const deviceId = p.device.value;
  p.tmux.replaceChildren(h('option', { value: '', textContent: 'A new one' }));
  p.tmuxName.value = '';
  try {
    const existing = await api<TmuxSession[]>('GET', path`/api/devices/${deviceId}/terminals`);
    if (p.device.value !== deviceId || p.cli.value !== 'tmux') return;
    p.tmux.append(...existing.map(t => h('option', {
      value: t.name, disabled: !!t.open,
      textContent: `${t.name} · ${t.windows} window${t.windows === 1 ? '' : 's'}${t.open ? ' · already open in the app' : t.attached ? ' · open on the device too' : ''}`,
    })));
  } catch (e) {
    p.dialog.error((e as Error).message);
  }
}

/**
 * Remote Control, for Claude where its computer can: ticked as the owner chose for that computer. For
 * the overseer, a wish for a Claude session it starts (on that computer, or any that can).
 */
function fillRemote(provider: ProviderName, device: ReturnType<typeof deviceById>): void {
  const p = parts();
  const claude = provider === 'claude' || (toOverseer && !provider);
  const can = claude && (device ? !remoteBlocked(device) : toOverseer && connected().some(d => !remoteBlocked(d)));
  show(p.remote.label, can);
  p.remote.box.checked = can && !!device?.remoteByDefault;
}

/** Who runs the tasks: the owner, from here, or the overseer, which starts the session and follows it up. */
function setWho(overseer: boolean): void {
  const p = parts();
  toOverseer = overseer && !!task && !!app.state.overseer;
  if (p.dialog.submit) {
    p.dialog.submit.textContent = toOverseer ? 'Give to overseer' : 'Start';
    p.dialog.submit.disabled = !toOverseer && !connected().length;
  }
  show(p.whoHint, toOverseer);
  p.whoHint.textContent = task?.review
    ? 'The overseer starts the review (on the computer and with the AI you pick, or its own choice: another AI than the one that did the work), and tells you what it found.'
    : 'The overseer starts the session, follows it up until it reports, answers what it can, and moves the work to another computer if that one goes down. Pick a computer, AI, model and effort, or let it choose.';
  const devices = connected();
  const was = p.device.value;
  p.device.replaceChildren(...(toOverseer ? [h('option', { value: '', textContent: 'Let the overseer choose' })] : []),
    ...devices.map(d => h('option', { value: d.id, textContent: d.name })));
  p.device.value = toOverseer ? '' : devices.some(d => d.id === was) ? was : task?.deviceId ?? devices[0]?.id ?? '';
  p.cwd.value = '';
  fillDevice();
}

async function start(): Promise<void> {
  const p = parts();
  const provider = p.cli.value as ProviderName;
  if (toOverseer && task) {
    // A model and effort other than the ones under Models are wishes; either can be left to the overseer.
    const chosen = choice?.get() ?? {};
    const usual = app.state.models?.[provider] ?? {};
    const own = (v: string | undefined) => (v === DECIDE ? '' : v ?? '');
    const wish = own(chosen.model) !== (usual.model ?? '') || own(chosen.effort) !== (usual.effort ?? '')
      ? { model: own(chosen.model) || undefined, effort: own(chosen.effort) || undefined } : {};
    const { session } = await api<{ session: SessionInfo }>('POST', '/api/tasks/overseer', {
      taskIds: task.ids, deviceId: p.device.value || undefined, provider: provider || undefined, ...(provider ? wish : {}),
      pickModel: chosen.model === DECIDE || undefined, pickEffort: chosen.effort === DECIDE || undefined,
      prompt: p.prompt.value.trim() || undefined, review: task.review || undefined, skills: p.skills.get(),
      keepGoing: task.review ? undefined : p.keep.box.checked,
      remoteControl: p.remote.label.hidden ? undefined : p.remote.box.checked,
    });
    adoptSession(session);
    nav.openSession(session.id);
    return;
  }
  const terminal = isTerminal(provider);
  const dirs = [...p.dirs.querySelectorAll('input')].map(i => i.value.trim()).filter(Boolean);
  const session = await api<SessionInfo>('POST', '/api/sessions', {
    deviceId: p.device.value,
    provider,
    cwd: terminal ? undefined : p.cwd.value.trim(),
    dirs: terminal || !dirs.length ? undefined : dirs,
    terminal: provider === 'tmux' ? p.tmux.value || p.tmuxName.value.trim() || undefined : undefined,
    prompt: p.prompt.value.trim() || undefined,
    name: terminal ? undefined : p.name.value.trim() || undefined,
    // Exactly the skills chosen here (a task's are filled in to start with).
    skills: terminal ? undefined : p.skills.get(),
    roleId: terminal || toOverseer || !p.role.value ? undefined : p.role.value,
    taskIds: terminal ? undefined : task?.ids,
    review: !terminal && task?.review ? true : undefined,
    keepGoing: !terminal && task && !task.review ? p.keep.box.checked : undefined,
    remoteControl: terminal || p.remote.label.hidden ? undefined : p.remote.box.checked,
    ...(!terminal && choice ? choice.get() : {}),
    ...proposedSize(),
  });
  adoptSession(session);
  nav.openSession(session.id);
}

/** The dialog, set to a device and CLI when given (a device's "+ Terminal"), or for tasks. */
export function openNewSession(deviceId?: string, provider?: ProviderName, cwd?: string, forTasks?: SessionTask): void {
  const p = parts();
  task = forTasks ?? null;
  toOverseer = false;
  const devices = connected();
  p.device.replaceChildren(...devices.map(d => h('option', { value: d.id, textContent: d.name })));
  const here = current()?.deviceId;
  const wanted = deviceId ?? task?.deviceId;
  if (wanted && devices.some(d => d.id === wanted)) p.device.value = wanted;
  else if (here && devices.some(d => d.id === here)) p.device.value = here;
  p.cwd.value = cwd ?? '';
  p.dirs.replaceChildren();
  p.name.value = '';
  p.prompt.value = task?.prompt ?? '';
  p.dialog.heading.textContent = task ? (task.review ? 'Review a task' : task.ids.length > 1 ? 'Run tasks' : 'Run a task') : 'New session';
  p.taskNote.textContent = task?.note ?? '';
  show(p.taskNote, !!task);
  p.me.checked = true;
  show(p.rows.who, !!task && !!app.state.overseer);
  show(p.whoHint, false);
  if (p.dialog.submit) {
    p.dialog.submit.textContent = 'Start';
    p.dialog.submit.disabled = !devices.length;
  }
  p.skills.set(task?.skills ?? []);
  p.role.value = '';
  void fillRoles();
  show(p.keep.label, !!task && !task.review);
  p.keep.box.checked = !!task?.keepGoing;
  fillDevice();
  const cliWanted = provider ?? task?.provider;
  if (cliWanted && [...p.cli.options].some(o => o.value === cliWanted)) {
    p.cli.value = cliWanted;
    void fillCli();
  }
  p.dialog.open();
  if (!devices.length) p.dialog.error(task && app.state.overseer ? 'No devices are connected: give it to the overseer, or start a worker on a device first.'
    : 'No devices are connected. Start a worker on a device first.');
}
