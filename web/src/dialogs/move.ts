// Move or switch: a new session that continues this one from its conversation, on another device or
// this one, with the same CLI or another (Claude to Codex or Grok), in the same folder there (or one
// chosen), with the documents it wrote; this one stopped once the new one has started.
import type { SessionInfo } from '../../../src/shared/protocol/index.ts';
import { h, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { aiNames } from '../logic/models.ts';
import { folderName, isTerminal, sessionName } from '../logic/sessions.ts';
import { adoptSession, app, deviceById, deviceOf, sessionById } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { check, field, hint, lazy, makeDialog } from '../ui/dialog.ts';
import { proposedSize } from '../ui/terminal.ts';
import { allowBrowse, browseButton } from './folders.ts';

/** The session being moved: the one open, or one from a task's list. */
let moving: string | null = null;
const moved = () => sessionById(moving);

const parts = lazy(() => {
  const what = hint();
  const device = h('select', { required: true });
  const cli = h('select', { required: true });
  const cwd = h('input', { placeholder: 'Leave empty for the same folder there', autocomplete: 'off', spellcheck: false, attrs: { list: 'm-roots' } });
  const roots = h('datalist', { id: 'm-roots' });
  const browse = browseButton(cwd, () => device.value);
  const rootsHint = hint();
  const note = h('textarea', { rows: 3 });
  const stop = check('', true);
  const dialog = makeDialog({
    id: 'move-dialog', title: 'Move or switch CLI', submit: 'Move',
    onSubmit: async () => {
      const s = moved();
      if (!s) return;
      const { session } = await api<{ session: SessionInfo }>('POST', path`/api/sessions/${s.id}/move`, {
        deviceId: device.value, provider: cli.value, cwd: cwd.value.trim() || undefined, note: note.value.trim() || undefined,
        stopOriginal: !s.external && stop.box.checked, ...proposedSize(),
      });
      adoptSession(session);
      nav.openSession(session.id);
    },
  }, what, field('Device', device), field('CLI', cli), h('label', {}, 'Folder', h('span', { className: 'with-button' }, cwd, browse), roots), rootsHint,
  field('Note for the new session (optional)', note), stop.label);
  device.addEventListener('change', () => { cwd.value = ''; fillDevice(); });
  return { dialog, what, device, cli, cwd, roots, browse, rootsHint, note, stop };
});

function fillDevice(): void {
  const p = parts();
  const s = moved();
  const device = deviceById(p.device.value);
  allowBrowse(p.browse, p.device.value);
  p.cli.replaceChildren(...(device?.clis ?? []).filter(c => !isTerminal(c.provider))
    .map(c => h('option', { value: c.provider, textContent: aiNames[c.provider] ?? c.provider })));
  if (s && device?.clis.some(c => c.provider === s.provider)) p.cli.value = s.provider;
  p.roots.replaceChildren(...(device?.roots ?? []).map(r => h('option', { value: r })));
  p.rootsHint.textContent = device ? `Approved folders: ${device.roots.join(', ')}` : '';
}

/** Moves the session open, or the one given (from a task). */
export function openMove(id: string | null = app.selected): void {
  moving = id;
  const s = moved();
  if (!s) return;
  const p = parts();
  const from = deviceOf(s)?.name ?? 'its device';
  // Other devices first: staying on the same one is for another folder or CLI.
  const devices = app.state.devices.filter(d => d.connected).sort((a, b) => Number(a.id === s.deviceId) - Number(b.id === s.deviceId));
  p.device.replaceChildren(...devices.map(d => h('option', { value: d.id, textContent: d.id === s.deviceId ? `${d.name} (where it is now)` : d.name })));
  p.what.textContent = `Starts a new session that continues "${sessionName(s)}" from its last messages, on another device or this one, with the same CLI or another (choose Codex or Grok under CLI). The conversation itself stays on ${from}.` +
    (s.docs?.length ? ` Its documents (${s.docs.length}) are copied to the new session.` : '') +
    (s.dirs?.length ? ` The other folders it works in (${s.dirs.map(folderName).join(', ')}) go along where the device has them.` : '');
  p.cwd.value = '';
  p.note.value = '';
  show(p.stop.label, !s.external);
  p.stop.box.checked = true;
  p.stop.label.lastChild!.textContent = ` Stop it on ${from}`;
  if (p.dialog.submit) p.dialog.submit.disabled = !devices.length;
  fillDevice();
  p.dialog.open();
}
