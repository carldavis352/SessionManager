// Ask: a question answered by the manager's AI, about the session open or about everything (every
// device and session). The answer is shown as plain text.
import { api, path } from '../lib/api.ts';
import { h } from '../lib/dom.ts';
import { app, current } from '../app/state.ts';
import { assistantText } from '../logic/ask.ts';
import { sessionName } from '../logic/sessions.ts';
import { check, field, hint, lazy, makeDialog } from '../ui/dialog.ts';

const parts = lazy(() => {
  const question = h('textarea', { rows: 3, maxLength: 4000, placeholder: 'What is running? Is anything waiting on me? What did the build session decide?' });
  const scope = check('Only the session that is open', false);
  const answer = h('div', { className: 'summary-answer ask-answer', hidden: true, attrs: { role: 'status' } });
  const about = hint();
  const dialog = makeDialog({
    id: 'ask-dialog', title: 'Ask about your sessions', submit: 'Ask', cancel: 'Close',
    onSubmit: async () => {
      const q = question.value.trim();
      if (!q) throw new Error('Type a question first');
      const s = scope.box.checked ? current() : undefined;
      answer.hidden = false;
      answer.textContent = 'Asking…';
      try {
        const got = await api<{ answer: string }>('POST', s ? path`/api/sessions/${s.id}/ask` : '/api/ask', { question: q });
        answer.textContent = got.answer;
      } catch (e) {
        answer.hidden = true;
        throw e;
      }
      return false;
    },
  }, about, field('Your question', question), scope.label, answer);
  return { dialog, question, scope, answer, about };
});

/** Opens Ask; with a session open it can be limited to that one. */
export function openAsk(): void {
  const { dialog, question, scope, answer, about } = parts();
  const s = current();
  const available = !!app.state.assistant?.available;
  about.textContent = available
    ? `Answered from each session's summary and latest messages by ${assistantText(app.state.assistant)}. Conversations are sent to it with secrets taken out.`
    : `Not available: ${assistantText(app.state.assistant)}.`;
  scope.label.hidden = !s;
  scope.box.checked = !!s && app.view === 'sessions';
  scope.label.title = s ? `Only ${sessionName(s)}` : '';
  answer.hidden = true;
  if (dialog.submit) dialog.submit.disabled = !available;
  dialog.open();
  question.focus();
}
