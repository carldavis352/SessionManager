// Small dialogs about the session open: its name, taking over one started outside the app, ending
// a terminal for good, and its text in a box to copy from.
import type { DeviceView, SessionInfo, TmuxSession } from '../../../src/shared/protocol/index.ts';
import { h } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { folderName, isTerminal, sessionName } from '../logic/sessions.ts';
import { adoptSession, app, current, deviceOf } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { hint, lazy, makeDialog } from '../ui/dialog.ts';
import { terminalText } from '../ui/terminal.ts';
import { chat } from '../ui/chat.ts';

// ---- Rename ----

let renaming = '';
const renameParts = lazy(() => {
  const name = h('input', { maxLength: 100, autocomplete: 'off' });
  const about = hint();
  const dialog = makeDialog({
    id: 'rename-dialog', title: 'Name this session', submit: 'Save',
    onSubmit: async () => { await api('PATCH', path`/api/sessions/${renaming}`, { name: name.value.trim() }); },
  }, h('label', {}, 'Name', name), about);
  return { dialog, name, about };
});

export function openRename(s: SessionInfo): void {
  const p = renameParts();
  renaming = s.id;
  const own = s.title || folderName(s.cwd);
  p.name.value = s.name ?? '';
  p.name.placeholder = own;
  p.about.textContent = `Shown in place of "${own}" in the list, here, and to the overseer. Leave it empty to go back to that.`;
  p.dialog.open();
  p.name.select();
}

// ---- Take over ----

/** Reopens a found session in a terminal the app owns. Returns why not, when it could not. */
export async function takeOver(s: SessionInfo, endOriginal: boolean): Promise<string | undefined> {
  try {
    const session = await api<SessionInfo>('POST', path`/api/sessions/${s.id}/takeover`, { endOriginal });
    adoptSession(session);
    nav.openSession(session.id);
    return undefined;
  } catch (e) {
    return (e as Error).message;
  }
}

const takeoverParts = lazy(() => {
  const what = h('p');
  const dialog = makeDialog({
    id: 'takeover-dialog', title: 'Take over this session?', submit: 'Close it there and reopen here',
    onSubmit: async () => {
      const s = current();
      if (!s) return;
      const error = await takeOver(s, true);
      if (error) throw new Error(error);
    },
  }, what);
  return { dialog, what };
});

export function openTakeover(s: SessionInfo): void {
  const p = takeoverParts();
  p.what.textContent = `"${sessionName(s)}" is still open in its own window on ${deviceOf(s)?.name ?? 'its device'}. ` +
    'Taking it over closes it there and reopens the same conversation here, where you can type into it and send it prompts.' +
    (s.external?.busy ? ' It is working right now, so what it is doing will be cut off.' : '');
  p.dialog.open();
}

// ---- End a terminal ----

/** A terminal open in the app, or a tmux session on a device (from the list under it). */
let ending: { sessionId: string } | { deviceId: string; name: string; done: () => void } = { sessionId: '' };
const endParts = lazy(() => {
  const what = h('p');
  const dialog = makeDialog({
    id: 'end-dialog', title: 'End this terminal?', submit: 'End it',
    onSubmit: async () => {
      const e = ending;
      if ('sessionId' in e) await api('POST', path`/api/sessions/${e.sessionId}/end`, {});
      else {
        await api('DELETE', path`/api/devices/${e.deviceId}/terminals/${e.name}`);
        e.done();
      }
    },
  }, what);
  return { dialog, what };
});

/** Ends a tmux session on a device that is not open in the app, asked first. */
export function openEndTmux(device: DeviceView, t: TmuxSession, done: () => void): void {
  const p = endParts();
  ending = { deviceId: device.id, name: t.name, done };
  p.what.textContent = `The tmux session "${t.name}" on ${device.name} is closed there, and whatever is running in it stops.` +
    (t.attached ? ' Someone has it open on the device right now.' : '');
  p.dialog.open();
}

export function openEnd(s: SessionInfo): void {
  const p = endParts();
  ending = { sessionId: s.id };
  const where = deviceOf(s)?.name ?? 'its device';
  p.what.textContent = s.provider === 'tmux'
    ? `The tmux session "${s.providerSessionId}" on ${where} is closed there, whatever is running in it stops, and it is taken off this page. To keep it running and only close it here, use Stop instead.`
    : `This PowerShell on ${where} is closed and taken off this page.`;
  p.dialog.open();
}

// ---- Copy text ----

const copyParts = lazy(() => {
  const about = hint();
  const text = h('textarea', { readOnly: true, rows: 18, wrap: 'off', spellcheck: false, attrs: { 'aria-label': 'The text' } });
  const all = h('button', { type: 'button', className: 'primary', textContent: 'Copy all' });
  const dialog = makeDialog({ id: 'copy-dialog', title: 'Copy from the terminal' }, about, text);
  dialog.form.querySelector('.dialog-actions')!.append(all);
  all.addEventListener('click', () => {
    // Selecting the box itself: nothing outside an open dialog can take the selection.
    text.focus();
    text.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { /* not allowed here */ }
    about.textContent = copied ? 'Copied.' : 'This browser would not copy by itself. The text is selected: copy it from the menu.';
  });
  return { dialog, about, text };
});

/** The text of the tab showing, in an ordinary box where it can be selected the usual way (on a phone too). */
export async function openCopyText(): Promise<void> {
  const s = current();
  if (!s) return;
  const p = copyParts();
  const select = 'Select what you need and copy it, or use Copy all.';
  if (app.tab === 'chat') {
    p.text.value = chat.messages().map(m => `${m.role === 'user' ? 'Prompt' : 'Response'}:\n${m.text}`).join('\n\n');
    p.dialog.heading.textContent = 'Copy from the conversation';
    p.about.textContent = `The latest messages shown here; Copy chat has the whole conversation. ${select}`;
  } else {
    p.text.value = terminalText();
    p.dialog.heading.textContent = 'Copy from the terminal';
    p.about.textContent = (isTerminal(s.provider) ? '' : 'What the terminal is showing; the Chat tab has the whole conversation. ') + select;
  }
  p.dialog.open();
  p.text.scrollTop = p.text.scrollHeight;
  if (app.tab !== 'terminal' || s.provider !== 'tmux') return;
  p.about.textContent = 'Fetching the tmux session\'s history…';
  try {
    const { text } = await api<{ text: string }>('GET', `${path`/api/sessions/${s.id}/text`}?lines=3000`);
    if (!p.dialog.dialog.open) return;
    p.text.value = text;
    p.text.scrollTop = p.text.scrollHeight;
    p.about.textContent = `The tmux session's text, with up to 3,000 lines of its history. ${select}`;
  } catch (e) {
    p.about.textContent = `Only what is on screen is shown: ${(e as Error).message}`;
  }
}
