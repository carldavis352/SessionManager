// Fork from here: a new session that carries on a conversation from one of its replies, in the same
// folder. Claude makes an exact copy where its device's app can; the others are given the
// conversation up to there in their first prompt.
import type { ChatMessage, SessionInfo } from '../../../src/shared/protocol/index.ts';
import { h } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { aiNames } from '../logic/models.ts';
import { adoptSession, current, deviceOf } from '../app/state.ts';
import { nav } from '../app/nav.ts';
import { field, hint, lazy, makeDialog } from './dialog.ts';

let forking: { sessionId: string; seq: number } | null = null;

const parts = lazy(() => {
  const quote = h('blockquote', { className: 'fork-quote' });
  const what = hint();
  const where = hint();
  const prompt = h('textarea', { rows: 4, placeholder: 'Leave empty to give it a prompt yourself once it is open' });
  const dialog = makeDialog({
    id: 'fork-dialog', title: 'Fork from here', submit: 'Fork',
    onSubmit: async () => {
      if (!forking) return;
      const { session } = await api<{ session: SessionInfo }>('POST', path`/api/sessions/${forking.sessionId}/fork`,
        { at: forking.seq, prompt: prompt.value.trim() || undefined });
      forking = null;
      adoptSession(session);
      nav.openSession(session.id);
    },
  }, quote, what, where, field('What should the new session do? (optional)', prompt));
  return { dialog, quote, what, where, prompt };
});

export function openFork(m: ChatMessage): void {
  const s = current();
  if (!s || !m.seq) return;
  const p = parts();
  forking = { sessionId: s.id, seq: m.seq };
  const device = deviceOf(s);
  const cli = aiNames[s.provider] ?? s.provider;
  p.what.textContent = s.provider === 'claude' && device?.forks
    ? 'A new Claude session with this conversation up to and including this reply, tools and all. Claude makes the copy itself, as a fork at its command line does: it takes a moment.'
    : s.provider === 'claude'
      ? `A new Claude session given this conversation up to here in its first prompt. The app on ${device?.name ?? 'its device'} needs an update for Claude to make an exact copy.`
      : `A new ${cli} session given this conversation up to here in its first prompt: ${cli} cannot carry on from part of a conversation.`;
  p.where.textContent = `It starts in the same folder (${s.cwd}), with the files as they are now. This session carries on as it is.`;
  p.quote.textContent = m.text.length > 400 ? `${m.text.slice(0, 400)}…` : m.text;
  p.prompt.value = '';
  p.dialog.open();
  p.prompt.focus();
}
