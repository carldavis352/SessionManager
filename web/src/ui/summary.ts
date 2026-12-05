// The Summary tab: the session's running summary as the manager's AI keeps it (goal, done so far,
// current state, next steps), an Update button, and a box to ask the AI about this session. What the
// AI wrote is shown as text, never as markup.
import type { DashboardMessage, SessionSummary } from '../../../src/shared/protocol/index.ts';
import { $, h, setText } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { app, current } from '../app/state.ts';
import { assistantText, summaryMeta } from '../logic/ask.ts';

type Event = Extract<DashboardMessage, { type: 'summary' }>;

const pane = $('pane-summary');
let forSession: string | null = null;
let summary: SessionSummary | null = null;
let updating = false;
let error = '';
let answer = '';
let asking = false;

const text = h('div', { className: 'summary-text' });
const meta = h('p', { className: 'hint summary-meta' });
const problem = h('p', { className: 'error', hidden: true, attrs: { role: 'alert' } });
const update = h('button', { type: 'button', textContent: 'Update summary', title: 'Fold what was said since into the summary now' });
const question = h('input', { type: 'text', placeholder: 'Ask about this session…', maxLength: 4000, attrs: { 'aria-label': 'Ask about this session' } });
const ask = h('button', { type: 'button', className: 'primary', textContent: 'Ask' });
const reply = h('div', { className: 'summary-answer', hidden: true, attrs: { role: 'status' } });
pane.append(h('div', { className: 'summary-view' },
  h('div', { className: 'summary-head' }, h('h2', { textContent: 'Summary' }), update), meta, text, problem,
  h('h3', { textContent: 'Ask about this session' }), h('div', { className: 'summary-ask' }, question, ask), reply));

function render(): void {
  const a = app.state.assistant;
  const available = !!a?.available;
  const now = Date.now();
  text.textContent = summary ? summary.text : available
    ? (app.state.assistant?.autoSummaries ? 'No summary yet. It is made after enough new messages once the session is quiet, or press Update summary.' : 'No summary yet. Press Update summary, or turn on automatic summaries under Models.')
    : assistantText(a);
  text.classList.toggle('empty', !summary);
  setText(meta, summary ? summaryMeta(summary, now) : available ? `Written by ${assistantText(a)}.` : '');
  setText(problem, error);
  problem.hidden = !error;
  update.disabled = !available || updating;
  update.textContent = updating ? 'Updating…' : 'Update summary';
  ask.disabled = !available || asking;
  question.disabled = !available;
  reply.hidden = !answer;
  reply.textContent = answer;
}

async function fetchSummary(id: string): Promise<void> {
  try {
    const got = await api<{ summary: SessionSummary | null }>('GET', path`/api/sessions/${id}/summary`);
    if (forSession === id) summary = got.summary;
  } catch (e) {
    if (forSession === id) error = (e as Error).message;
  }
  if (forSession === id) render();
}

update.addEventListener('click', async () => {
  const id = forSession;
  if (!id) return;
  updating = true;
  error = '';
  render();
  try {
    const got = await api<{ summary: SessionSummary | null }>('POST', path`/api/sessions/${id}/summary`, {});
    if (forSession === id) summary = got.summary;
  } catch (e) {
    if (forSession === id) error = (e as Error).message;
  }
  if (forSession === id) updating = false;
  render();
});

async function send(): Promise<void> {
  const id = forSession;
  const q = question.value.trim();
  if (!id || !q || asking) return;
  asking = true;
  answer = 'Asking…';
  error = '';
  render();
  try {
    const got = await api<{ answer: string }>('POST', path`/api/sessions/${id}/ask`, { question: q });
    if (forSession === id) answer = got.answer;
  } catch (e) {
    if (forSession === id) { answer = ''; error = (e as Error).message; }
  }
  asking = false;
  render();
}
ask.addEventListener('click', () => void send());
question.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void send(); } });

export const summaryPane = {
  /** Another session is opened: nothing of the last one stays. */
  reset(): void {
    forSession = null;
    summary = null;
    updating = false;
    error = '';
    answer = '';
    asking = false;
    question.value = '';
  },
  /** The tab is shown: the summary of the session open is read (the manager also sends it when a session is opened). */
  shown(): void {
    const id = current()?.id ?? null;
    if (id !== forSession) {
      forSession = id;
      summary = null;
      if (id) void fetchSummary(id);
    }
    render();
  },
  /** The manager says the summary started or finished updating, or failed. */
  message(m: Event): void {
    if (forSession === null) forSession = m.sessionId;
    if (m.sessionId !== forSession) return;
    summary = m.summary;
    updating = !!m.updating;
    error = m.error ?? '';
    render();
  },
  /** The AI behind it changed (the state says which). */
  assistantChanged(): void { if (app.tab === 'summary') render(); },
};
