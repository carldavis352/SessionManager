// The prompt box under a session: Send (or Ctrl+Enter), pictures and files to attach, the prompts
// queued or held for it with Cancel, and a line that says what will happen. On a phone the box
// grows with what is typed, to a third of the screen.
import type { SessionInfo } from '../../../src/shared/protocol/index.ts';
import { $, h, setText, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { isTerminal } from '../logic/sessions.ts';
import { app, current, deviceOf, narrow, online, touch } from '../app/state.ts';
import { addAttachments, attachments, clearAttachments, renderAttachments } from './attachments.ts';
import { openUploadsFolder } from '../dialogs/uploads.ts';

const box = $<HTMLTextAreaElement>('prompt');
const form = $<HTMLFormElement>('composer');
const attach = $<HTMLButtonElement>('attach');
const hintLine = $('composer-hint');

/** What a held prompt waits for when the manager has not seen the session's screen since it reconnected. */
const SCREEN_UNKNOWN = 'its screen to be shown';

let notice = { text: '', until: 0 };
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
/** The session a prompt was held back from once, because its terminal asked something. */
let sendAnyway: string | null = null;

/** A short message under the box, for a few seconds. */
export function showNotice(text: string): void {
  notice = { text, until: Date.now() + 5_000 };
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice = { text: '', until: 0 }; renderComposer(); }, 5_000);
  renderComposer();
}

const canAttach = () => !attach.hidden && !attach.disabled;

export function growPrompt(): void {
  if (!narrow.matches) { box.style.removeProperty('height'); return; }
  box.style.height = 'auto';
  if (box.value) box.style.height = `${Math.min(box.scrollHeight + 2, Math.round(window.innerHeight / 3))}px`;
}

let queuedKey = '';
function renderQueued(s: SessionInfo): void {
  const mine = app.state.queued.filter(q => q.sessionId === s.id);
  const key = JSON.stringify(mine.map(q => [q.id, q.text, q.waitsFor, q.from]));
  if (key === queuedKey) return;
  queuedKey = key;
  $('queued').replaceChildren(...mine.map(q => {
    const from = q.from ? ` (from ${q.from})` : '';
    // Held for an answer on its screen, or (after a reconnect) for its screen to be shown at all.
    const label = !q.waitsFor ? `Queued${from}: ` : q.waitsFor === SCREEN_UNKNOWN ? `Waiting for its screen to be shown${from}: `
      : `Held until you answer ${q.waitsFor}${from}: `;
    return h('li', {}, h('span', { textContent: label + q.text, title: q.text }),
      h('button', { type: 'button', className: 'subtle', textContent: 'Cancel', on: { click: () => void api('DELETE', path`/api/queue/${q.id}`).catch(e => showNotice((e as Error).message)) } }));
  }));
}

/** The box, its buttons and what is said under it, for the session open. */
export function renderComposer(): void {
  const s = current();
  if (!s) return;
  const device = deviceOf(s);
  const up = online(s);
  const viewOnly = !!s.external;
  const terminal = isTerminal(s.provider);
  show(form, !viewOnly);
  show($('queued'), !viewOnly);
  renderQueued(s);
  const pictures = !viewOnly && !terminal && !!device?.uploads;
  const files = pictures && !!device?.attachFiles;
  box.placeholder = touch.matches ? (terminal ? 'Run a command' : 'Send a prompt')
    : terminal ? 'Run a command (Ctrl+Enter)' : pictures ? `Send a prompt (Ctrl+Enter). Paste or drop ${files ? 'a picture or file' : 'a picture'} here to attach it.` : 'Send a prompt (Ctrl+Enter)';
  show(attach, !viewOnly && !terminal);
  attach.disabled = !pictures;
  setText($('attach-label'), files ? 'Attach' : 'Add picture');
  $<HTMLInputElement>('attach-file').accept = files ? '' : 'image/*';
  const savedIn = s.uploadsTo ?? device?.uploadsTo ?? device?.uploadFolder ?? 'its uploads folder';
  attach.title = !pictures ? `The app on ${device?.name ?? 'that device'} needs an update before it can take pictures.`
    : `Add ${files ? 'a picture or file' : 'a picture'} for the AI to look at. Saved on ${device?.name} in ${savedIn}.`;
  const routine = files ? `Pictures and files you attach are saved in ${savedIn}.` : pictures ? 'Paste or drop a picture on the box, or press Add picture.' : '';
  const text = Date.now() < notice.until ? notice.text
    : s.external?.background ? `A background run another program started on ${device?.name ?? 'this device'}: it can be read, not typed into.`
    : viewOnly ? `Started outside the app on ${device?.name ?? 'this device'}: you can read it but not type into it. ${s.status === 'running' ? 'Take over closes it there and reopens it here.' : 'Resume here reopens it in the app.'}`
    : !up ? 'Device is offline. Prompts are queued and sent when it reconnects.'
    : s.movedTo && s.status !== 'running' ? 'This work was moved to another device. Sending a prompt picks it up here again.'
    : s.provider === 'tmux' && s.status !== 'running' ? 'Closed here only: the tmux session is still on the device, and Resume opens it again.'
    : terminal && s.status !== 'running' ? 'This terminal has ended. Resume starts a fresh one.'
    : s.status !== 'running' ? 'Sending will resume this session first.'
    : routine;
  hintLine.replaceChildren(text);
  hintLine.classList.toggle('routine', text === routine);
  // Where they are saved can be changed, for this session or its device, where its app takes that.
  if (text === routine && files && device?.uploadFolders) {
    hintLine.append(' ', h('button', { type: 'button', className: 'subtle inline-button', textContent: 'Change', on: { click: openUploadsFolder } }));
  }
  renderAttachments();
}

async function submit(): Promise<void> {
  const s = current();
  if (!s) return;
  const items = attachments();
  if (items.some(a => a.state === 'uploading')) return showNotice('A picture or file is still uploading.');
  const ready = items.filter(a => a.state === 'ready');
  const typed = box.value;
  if (!typed.trim() && !ready.length) return;
  // Those in the input line go with these words; the others follow as the paths they were saved under.
  const kind = ready.every(a => a.kind === 'picture') ? 'picture' : 'file';
  const words = typed.trim() || (ready.length === 1 ? `Look at this ${kind}.` : `Look at these ${kind}s.`);
  const held = ready.filter(a => !a.placed);
  const text = !ready.length ? typed : held.length ? [words, '', ...held.map(a => a.path)].join('\n') : words;
  // Its terminal asks something: typed now, the words and their Enter would answer it. Said first; sent the second time.
  if (s.asking && !isTerminal(s.provider) && sendAnyway !== s.id) {
    sendAnyway = s.id;
    return showNotice(`It is waiting for ${s.asking}. Answer that first (its choices are at the end of Chat), or press Send again to type this into it anyway.`);
  }
  sendAnyway = null;
  const send = $<HTMLButtonElement>('send');
  send.disabled = true;
  showNotice('Sending…');
  try {
    const result = await api<{ delivered: boolean; waitsFor?: string }>('POST', path`/api/sessions/${s.id}/prompt`, { text });
    box.value = '';
    growPrompt();
    clearAttachments();
    showNotice(result.delivered ? 'Sent.' : result.waitsFor === SCREEN_UNKNOWN ? 'Held until its screen is shown here (it goes then).'
      : result.waitsFor ? `Held until you answer ${result.waitsFor}.` : 'Queued until the device reconnects.');
  } catch (e) {
    showNotice((e as Error).message);
  } finally {
    send.disabled = false;
  }
}

form.addEventListener('submit', event => { event.preventDefault(); void submit(); });
box.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); form.requestSubmit(); }
});
box.addEventListener('input', growPrompt);
attach.addEventListener('click', () => $('attach-file').click());
$<HTMLInputElement>('attach-file').addEventListener('change', event => {
  const input = event.target as HTMLInputElement;
  addAttachments([...(input.files ?? [])]);
  input.value = '';
});
box.addEventListener('paste', event => {
  const pasted = [...(event.clipboardData?.files ?? [])];
  if (!pasted.length || !canAttach()) return;
  event.preventDefault();
  addAttachments(pasted);
});
form.addEventListener('dragover', event => {
  if (!canAttach() || ![...(event.dataTransfer?.types ?? [])].includes('Files')) return;
  event.preventDefault();
  form.classList.add('dropping');
});
form.addEventListener('dragleave', () => form.classList.remove('dropping'));
form.addEventListener('drop', event => {
  form.classList.remove('dropping');
  if (!canAttach() || !event.dataTransfer?.files.length) return;
  event.preventDefault();
  addAttachments([...event.dataTransfer.files]);
});
// A picture or file pasted while the terminal has the focus goes with the next prompt too.
$('terminal').addEventListener('paste', event => {
  const pasted = [...(event.clipboardData?.files ?? [])];
  if (!pasted.length) return;
  event.preventDefault();
  event.stopPropagation();
  if (!canAttach()) return showNotice('A picture or file can only be added to an AI session, on a device whose app is up to date.');
  if (addAttachments(pasted)) showNotice('Added below. Type what to ask about it and press Send.');
}, true);
// Dropped on the terminal, as on the box: uploaded and put in its input line.
const termPane = $('pane-terminal');
termPane.addEventListener('dragover', event => {
  if (!canAttach() || ![...(event.dataTransfer?.types ?? [])].includes('Files')) return;
  event.preventDefault();
  termPane.classList.add('dropping');
});
termPane.addEventListener('dragleave', event => { if (!termPane.contains(event.relatedTarget as Node | null)) termPane.classList.remove('dropping'); });
termPane.addEventListener('drop', event => {
  termPane.classList.remove('dropping');
  if (!canAttach() || !event.dataTransfer?.files.length) return;
  event.preventDefault();
  if (addAttachments([...event.dataTransfer.files])) showNotice('Added below. Type what to ask about it and press Send.');
});

/** A path put in the box (from the Explorer), to go with the next prompt. */
export function addToPrompt(text: string): void {
  box.value = `${box.value.trimEnd()}${box.value.trim() ? '\n' : ''}${text}`;
  growPrompt();
}

/** Another session opened. */
export function resetComposer(): void {
  sendAnyway = null;
  notice = { text: '', until: 0 };
  queuedKey = '';
  clearAttachments();
}
