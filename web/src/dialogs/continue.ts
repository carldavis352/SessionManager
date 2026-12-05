// More on a task in a session that worked on it (more work, or a review of what it did), and the
// instructions every session for a task is given (with the report form, which stays as it is).
import type { BoardTask, SessionInfo } from '../../../src/shared/protocol/index.ts';
import { h, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { sessionName } from '../logic/sessions.ts';
import { adoptSession, deviceById, sessionById, status } from '../app/state.ts';
import { field, hint, lazy, makeDialog } from '../ui/dialog.ts';

/** A new session, to review with another AI, in place of one that worked on it. */
const NEW_SESSION = 'new';

/** Its sessions that can be asked for more: the app's own, and not moved on elsewhere. */
export const continuable = (task: BoardTask): SessionInfo[] =>
  task.sessionIds.map(id => sessionById(id)).filter((s): s is SessionInfo => !!s && !s.movedTo && !s.external);

let task: BoardTask | null = null;
let reviewElsewhere: (task: BoardTask) => void = () => {};
let told: (text: string) => void = () => {};

const parts = lazy(() => {
  const session = h('select');
  const work = h('input', { type: 'radio', name: 'ct-kind', value: 'work', checked: true });
  const review = h('input', { type: 'radio', name: 'ct-kind', value: 'review' });
  const label = h('span');
  const prompt = h('textarea', { rows: 4 });
  const promptRow = h('label', {}, label, prompt);
  const about = hint();
  const dialog = makeDialog({ id: 'continue-dialog', title: '', submit: 'Send', onSubmit: () => send() },
    field('Session', session),
    h('div', { className: 'radio-row', attrs: { role: 'radiogroup', 'aria-label': 'What it should do' } },
      h('label', { className: 'check' }, work, ' More work'), h('label', { className: 'check' }, review, ' Review the work')),
    promptRow, about);
  for (const input of [work, review, session]) input.addEventListener('change', fill);
  return { dialog, session, work, review, label, prompt, promptRow, about };
});

function fill(): void {
  const p = parts();
  const review = p.review.checked;
  // A new session is for a review only: more work goes on where the work was done.
  const fresh = p.session.querySelector<HTMLOptionElement>(`option[value="${NEW_SESSION}"]`);
  if (fresh) fresh.hidden = !review;
  if (!review && p.session.value === NEW_SESSION) p.session.value = task ? continuable(task)[0]?.id ?? '' : '';
  const elsewhere = review && p.session.value === NEW_SESSION;
  show(p.promptRow, !elsewhere);
  p.label.textContent = review ? 'Anything to look at in particular? (optional)' : 'What should it do next?';
  p.prompt.required = !review;
  p.about.textContent = elsewhere
    ? 'Opens New session for a review, with another AI than the one that did the work. It changes nothing; its findings are written on the task.'
    : review
      ? 'It looks over the work it did against what the task asks, and changes nothing. Its review is written on the task; the task stays where it is.'
      : 'It carries on in the same conversation. Your notes for its sessions and the report form go with it; its report is written on the task and moves it, as before. A task in review or done is in progress again meanwhile.';
  if (p.dialog.submit) p.dialog.submit.textContent = elsewhere ? 'Open New session' : 'Send';
}

async function send(): Promise<void> {
  const p = parts();
  if (!task) return;
  if (p.session.value === NEW_SESSION) return reviewElsewhere(task);
  const answer = await api<{ delivered: boolean; session: SessionInfo }>('POST', path`/api/tasks/${task.id}/continue`, {
    sessionId: p.session.value, prompt: p.prompt.value.trim() || undefined, review: p.review.checked,
  });
  adoptSession(answer.session);
  if (!answer.delivered) told('Its device is offline (or it waits for a key): it is told as soon as it can be.');
}

/**
 * Opens the dialog on one of the task's sessions. `elsewhere` opens New session for a review with
 * another AI; `notice` says what came of it in the task's dialog.
 */
export function openContinue(t: BoardTask, sessionId: string | undefined, review: boolean, elsewhere: (task: BoardTask) => void, notice: (text: string) => void): void {
  const p = parts();
  task = t;
  reviewElsewhere = elsewhere;
  told = notice;
  p.dialog.heading.textContent = `Task #${t.id}: more in its session`;
  p.session.replaceChildren(...continuable(t).map(s => h('option', {
    value: s.id, textContent: `${s.provider} on ${deviceById(s.deviceId)?.name ?? 'a device'}: ${sessionName(s)} (${status(s)[1].toLowerCase()})`,
  })), h('option', { value: NEW_SESSION, textContent: 'A new session, to review with another AI' }));
  p.session.value = sessionId ?? continuable(t).at(-1)?.id ?? NEW_SESSION;
  p.work.checked = !review;
  p.review.checked = review;
  p.prompt.value = '';
  fill();
  p.dialog.open();
  p.prompt.focus();
}

// ---- What every session for a task is told ----

let defaults = '';
const instructionParts = lazy(() => {
  const text = h('textarea', { rows: 12 });
  const form = h('pre', { className: 'report-form' });
  const reset = h('button', { type: 'button', className: 'subtle', textContent: 'Use the app\'s own', on: { click: () => { text.value = defaults; } } });
  const dialog = makeDialog({
    id: 'instructions-dialog', title: 'Task instructions', className: 'wide-dialog', submit: 'Save',
    onSubmit: async () => { await api('PUT', '/api/task-instructions', { text: text.value }); },
  }, hint('Every session started for a task gets these in its first prompt: how to work on it, and when to ask you. Then the report form below, which stays as it is: the manager reads it, writes the report on the task and moves the task along.'),
  text, h('span', { className: 'field-name', textContent: 'Then the report form' }), form);
  dialog.extra.append(reset);
  return { dialog, text, form };
});

export async function openInstructions(error: (message: string) => void): Promise<void> {
  try {
    const now = await api<{ text: string; defaultText: string; reportForm: string }>('GET', '/api/task-instructions');
    const p = instructionParts();
    defaults = now.defaultText;
    p.text.value = now.text;
    p.form.textContent = now.reportForm;
    p.dialog.open();
  } catch (e) {
    error((e as Error).message);
  }
}
