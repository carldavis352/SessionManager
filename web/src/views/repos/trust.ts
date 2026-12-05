// A repository whose own git config names programs git would run (filters, an ssh command,
// hooks…): nothing is done in it until the owner trusts it. Its detail panes stay closed; in their
// place, what its config sets and a button to trust it.
import { $, h } from '../../lib/dom.ts';
import { untrustedText } from '../../logic/repoboard.ts';
import { act, copyOf, deviceName, deviceOf, redraw, rs } from './state.ts';

let trusting = false;
let said: { text: string; error?: boolean } | null = null;

/** What the list says makes the open copy untrusted, if anything. */
export const untrusted = (): { id: string; keys: string[] } | undefined => copyOf()?.untrusted ?? rs.status?.info?.untrusted;

async function trust(): Promise<void> {
  const at = rs.open;
  const what = untrusted();
  if (!at || !what || trusting) return;
  trusting = true;
  said = null;
  renderTrust();
  try {
    const answer = await act(at, 'trust', { id: what.id });
    said = { text: answer.said ?? 'Trusted.' };
  } catch (e) {
    said = { text: (e as Error).message, error: true };
  }
  trusting = false;
  if (rs.open !== at) return;
  await redraw.board(true);
  if (!untrusted()) {
    rs.syncSaid = said;
    said = null;
    rs.statusError = '';
    redraw.sections();
  }
  redraw.all();
}

/** Shows the warning in place of the detail panes while the open copy is untrusted. Returns whether it is. */
export function renderTrust(): boolean {
  const what = rs.open ? untrusted() : undefined;
  $('r-trust').hidden = !what;
  $('r-body').hidden = !!what;
  $('r-branch').hidden = !!what;
  if (what) $('r-sync').hidden = true;
  if (!what) { said = null; return false; }
  const button = h('button', { type: 'button', className: 'danger', textContent: trusting ? 'Trusting…' : 'Trust this repository', disabled: trusting || !deviceOf()?.connected,
    title: 'Let git on the device run what its config names, from the dashboard and its sessions\' requests from here on' });
  button.addEventListener('click', () => void trust());
  $('r-trust').replaceChildren(
    h('h2', { textContent: 'This repository is not trusted yet' }),
    h('p', { textContent: untrustedText(what.keys) }),
    h('ul', { className: 'trust-keys' }, ...what.keys.map(key => h('li', {}, h('code', { textContent: key })))),
    h('p', { className: 'hint', textContent: `Trust it only if you know where it came from: on ${deviceName(rs.open!.deviceId)}, git would run what these settings name whenever it works in it.` }),
    button,
    h('p', { className: said?.error ? 'error' : 'hint', textContent: said?.text ?? '', attrs: { role: 'status' } }));
  return true;
}
