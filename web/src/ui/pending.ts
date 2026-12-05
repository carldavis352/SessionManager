// Computers waiting to join: one that connected with the shared enrollment token gets nothing to do
// until the owner approves it (it is then sent a token of its own) or turns it away. Each is shown
// as it describes itself, which is not trusted yet: the address it came from is the manager's own
// observation. Under Access → Computers, and in a bar under the top bar while any wait.
import type { PendingDevice } from '../../../src/shared/protocol/index.ts';
import { $, append, h, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { ago } from '../logic/sessions.ts';
import { app } from '../app/state.ts';
import { sureButton } from './dialog.ts';

/** What is known of it, in a line. */
export function pendingText(d: PendingDevice, now = Date.now()): string {
  return [d.hostname && d.hostname !== d.name ? d.hostname : '', d.platform, d.address ? `from ${d.address}` : '', `waiting since ${ago(d.since, now)}`,
    d.known ? 'it says it joined before (its token was lost or taken back)' : ''].filter(Boolean).join(' · ');
}

/** Approve and Turn away buttons; `done` is told what happened, or why it did not. */
export function pendingButtons(d: PendingDevice, done: (error?: string) => void): HTMLElement[] {
  const decide = async (how: 'approve' | 'reject') => {
    try {
      await api('POST', path`/api/access/computers/${d.id}/${how}`, {});
      done();
    } catch (e) {
      done((e as Error).message);
    }
  };
  const approve = h('button', { type: 'button', className: 'primary', textContent: 'Approve', title: `Let ${d.name} join: it gets a token of its own` });
  approve.addEventListener('click', async () => { approve.disabled = true; await decide('approve'); approve.disabled = false; });
  return [approve, sureButton('Turn away', 'Turn it away?', () => decide('reject'))];
}

export function pendingRow(d: PendingDevice, done: (error?: string) => void): HTMLLIElement {
  return h('li', { className: 'ac-row pending' },
    h('div', { className: 'ac-what' }, h('span', { className: 'ac-name', textContent: `${d.name} wants to join` }), h('span', { className: 'hint', textContent: pendingText(d) })),
    ...pendingButtons(d, done));
}

let shownKey = '';

/** The bar under the top bar: the first computer waiting, with its buttons, and how many more. */
export function renderPendingBar(openAccess: () => void): void {
  const bar = $('pending-bar');
  const pending = app.state.pendingDevices ?? [];
  const key = JSON.stringify(pending.map(d => [d.id, d.name, d.since, d.address]));
  show(bar, pending.length > 0);
  if (key === shownKey) return;
  shownKey = key;
  const first = pending[0];
  if (!first) return bar.replaceChildren();
  const said = h('span', { className: 'pending-said', attrs: { role: 'status' } });
  bar.replaceChildren();
  append(bar,
    h('span', { className: 'pending-what' }, h('strong', { textContent: `A computer wants to join: ${first.name}` }), ` · ${pendingText(first)}`),
    ...pendingButtons(first, error => { said.textContent = error ?? ''; }),
    pending.length > 1 ? h('button', { type: 'button', className: 'subtle', textContent: `${pending.length - 1} more…`, on: { click: openAccess } }) : null,
    said);
}
