// New session: a device, a CLI (or a terminal where the device allows one), a folder inside its
// approved folders (with more folders it works in too, where its app can), the model and effort,
// a name and the first prompt. Opened from the top bar, or set to a device and CLI ("+ Terminal").
import type { ProviderName, SessionInfo, TmuxSession } from '../../../src/shared/protocol/index.ts';
import { h, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { aiNames, offered } from '../logic/models.ts';
import { isTerminal, terminalNames } from '../logic/sessions.ts';
import { adoptSession, app, current, deviceById } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { field, hint, lazy, makeDialog } from '../ui/dialog.ts';
import type { ModelPick } from '../ui/modelpick.ts';
import { fillChoice, modelRow } from '../ui/modelpick.ts';
import { proposedSize } from '../ui/terminal.ts';
import { allowBrowse, browseButton } from './folders.ts';

let choice: ModelPick | null = null;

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
  const rows = {
    terminal: field('tmux session to open', tmux), terminalName: field('Name for the new one (optional)', tmuxName),
    cwd: h('label', {}, 'Folder', h('span', { className: 'with-button' }, cwd, browse), roots),
    dirs: h('div', { className: 'extra-dirs-row' }, h('span', { className: 'field-name', textContent: 'More folders (optional)' }), dirs, addDir),
    name: field('Name (optional)', name),
  };
  const dialog = makeDialog({ id: 'new-dialog', title: 'New session', submit: 'Start', onSubmit: () => start() },
    field('Device', device), field('CLI', cli), models.row, modelHint, rows.terminal, rows.terminalName, rows.cwd, rootsHint,
    rows.dirs, rows.name, h('label', {}, promptLabel, prompt));
  device.addEventListener('change', () => { cwd.value = ''; dirs.replaceChildren(); fillDevice(); });
  cli.addEventListener('change', () => void fillCli());
  tmux.addEventListener('change', () => show(rows.terminalName, !tmux.value));
  addDir.addEventListener('click', () => addDirRow(''));
  return { dialog, device, cli, models, modelHint, tmux, tmuxName, cwd, roots, browse, rootsHint, dirs, addDir, name, prompt, promptLabel, rows };
});

function addDirRow(value: string): void {
  const p = parts();
  const input = h('input', { value, placeholder: 'Another folder on the same device', autocomplete: 'off', spellcheck: false, attrs: { list: 'n-roots', 'aria-label': 'Another folder' } });
  const browse = browseButton(input, () => p.device.value);
  allowBrowse(browse, p.device.value);
  const row = h('li', { className: 'with-button' }, input, browse,
    h('button', { type: 'button', className: 'subtle', textContent: '×', title: 'Leave this folder out', attrs: { 'aria-label': 'Leave this folder out' }, on: { click: () => row.remove() } }));
  p.dirs.append(row);
  input.focus();
}

function fillDevice(): void {
  const p = parts();
  const device = deviceById(p.device.value);
  allowBrowse(p.browse, p.device.value);
  p.cli.replaceChildren(...(device?.clis ?? []).map(c => h('option', { value: c.provider, textContent: terminalNames[c.provider] ?? aiNames[c.provider] ?? c.provider })));
  p.roots.replaceChildren(...(device?.roots ?? []).map(r => h('option', { value: r })));
  p.rootsHint.textContent = device ? `Approved folders: ${device.roots.join(', ')}` : '';
  if (device && !p.cwd.value) p.cwd.value = device.roots[0] ?? '';
  void fillCli();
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
  for (const row of [p.rows.cwd, p.rootsHint, p.rows.name]) show(row, !terminal);
  show(p.rows.dirs, !terminal && !!device?.addDirs);
  p.cwd.required = !terminal;
  p.promptLabel.textContent = terminal ? 'First command (optional)' : 'First prompt (optional)';
  choice = null;
  const ai = !!aiNames[provider];
  show(p.models.row, ai);
  show(p.modelHint, false);
  if (ai) {
    const offer = offered(device ? [device] : [], provider);
    choice = fillChoice(p.models.models, p.models.efforts, offer, app.state.models?.[provider] ?? {});
    if (!offer.can) {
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

async function start(): Promise<void> {
  const p = parts();
  const provider = p.cli.value as ProviderName;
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
    ...(!terminal && choice ? choice.get() : {}),
    ...proposedSize(),
  });
  adoptSession(session);
  nav.openSession(session.id);
}

/** The dialog, set to a device and CLI when given (a device's "+ Terminal"). */
export function openNewSession(deviceId?: string, provider?: ProviderName, cwd?: string): void {
  const p = parts();
  const devices = app.state.devices.filter(d => d.connected);
  p.device.replaceChildren(...devices.map(d => h('option', { value: d.id, textContent: d.name })));
  const here = current()?.deviceId;
  if (deviceId && devices.some(d => d.id === deviceId)) p.device.value = deviceId;
  else if (here && devices.some(d => d.id === here)) p.device.value = here;
  p.cwd.value = cwd ?? '';
  p.dirs.replaceChildren();
  p.name.value = '';
  p.prompt.value = '';
  if (p.dialog.submit) p.dialog.submit.disabled = !devices.length;
  fillDevice();
  if (provider && [...p.cli.options].some(o => o.value === provider)) {
    p.cli.value = provider;
    void fillCli();
  }
  p.dialog.open();
  if (!devices.length) p.dialog.error('No devices are connected. Start a worker on a device first.');
}
