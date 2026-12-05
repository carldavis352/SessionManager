// Where the pictures and files attached for a session are saved on its device: a folder for that
// session, else one for every session on the device, else where its app keeps them.
import type { SessionInfo } from '../../../src/shared/protocol/index.ts';
import { h } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { adoptSession, current, deviceOf, pageChanged } from '../app/state.ts';
import { hint, lazy, makeDialog } from '../ui/dialog.ts';

const parts = lazy(() => {
  const session = h('input', { autocomplete: 'off', spellcheck: false, maxLength: 1000 });
  const device = h('input', { autocomplete: 'off', spellcheck: false, maxLength: 1000 });
  const sessionHint = hint();
  const deviceHint = hint();
  const deviceLabel = h('span');
  const dialog = makeDialog({
    id: 'uploads-folder-dialog', title: 'Where pictures and files go', submit: 'Save', className: 'pick-dialog',
    onSubmit: async () => {
      const s = current();
      const d = deviceOf(s);
      if (!s || !d) return;
      // The device's first, so the session's can fall back to it.
      if (device.value.trim() !== (d.uploadsTo ?? '')) {
        const { folder } = await api<{ folder: string | null }>('PUT', path`/api/devices/${d.id}/uploads`, { folder: device.value });
        d.uploadsTo = folder ?? undefined;
        pageChanged('devices');
      }
      if (session.value.trim() !== (s.uploadsTo ?? '')) {
        adoptSession(await api<SessionInfo>('PUT', path`/api/sessions/${s.id}/uploads`, { folder: session.value }));
      }
    },
  }, h('label', {}, 'For this session', session), sessionHint, h('label', {}, deviceLabel, device), deviceHint);
  return { dialog, session, device, sessionHint, deviceHint, deviceLabel };
});

export function openUploadsFolder(): void {
  const s = current();
  const d = deviceOf(s);
  if (!s || !d) return;
  const p = parts();
  const own = d.uploadFolder ?? 'Downloads';
  p.session.value = s.uploadsTo ?? '';
  p.session.placeholder = d.uploadsTo ?? own;
  p.sessionHint.textContent = `Left empty, it uses the folder for every session on ${d.name}, below.`;
  p.deviceLabel.textContent = `For every session on ${d.name}`;
  p.device.value = d.uploadsTo ?? '';
  p.device.placeholder = own;
  p.deviceHint.textContent = `Left empty: ${own}, as the app there is set up. A whole path, or one from the home folder (~/pictures). ` +
    'A folder that is not there yet is made when the first file goes to it. Nothing in it is ever deleted.';
  p.dialog.open();
}
