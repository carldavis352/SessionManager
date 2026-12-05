// A task's session's summary, under its line in the task: what that session has done as the
// manager's AI summed it up (the same summary as the session's own tab), read when first shown,
// with Update summary. Shown as text, never as markup.
import type { SessionSummary } from '../../../src/shared/protocol/index.ts';
import { api, path } from '../lib/api.ts';
import { h } from '../lib/dom.ts';
import { summaryMeta } from '../logic/ask.ts';
import { app } from '../app/state.ts';

interface Shown { summary: SessionSummary | null; loading: boolean; error: string }

/** The sessions whose summary is shown, by id. */
const shown = new Map<string, Shown>();
let redraw: () => void = () => {};

export function onSummaries(listener: () => void): void {
  redraw = listener;
}

/** None shown (another task opened). */
export const forgetSummaries = (): void => shown.clear();

async function load(id: string, update: boolean): Promise<void> {
  const was = shown.get(id);
  shown.set(id, { summary: was?.summary ?? null, loading: true, error: '' });
  redraw();
  try {
    const { summary } = await api<{ summary: SessionSummary | null }>(update ? 'POST' : 'GET', path`/api/sessions/${id}/summary`, update ? {} : undefined);
    if (shown.has(id)) shown.set(id, { summary, loading: false, error: '' });
  } catch (e) {
    if (shown.has(id)) shown.set(id, { summary: was?.summary ?? null, loading: false, error: (e as Error).message });
  }
  redraw();
}

/** Summary (or Hide summary) beside a session in the task. */
export function summaryButton(id: string): HTMLButtonElement {
  return h('button', {
    type: 'button', className: 'subtle', textContent: shown.has(id) ? 'Hide summary' : 'Summary',
    title: 'What this session has done, as the manager\'s AI summed it up',
    on: { click: () => { if (shown.delete(id)) redraw(); else void load(id, false); } },
  });
}

/** The summary under the session's line, when shown. */
export function summaryBlock(id: string): HTMLElement | null {
  const s = shown.get(id);
  if (!s) return null;
  const available = !!app.state.assistant?.available;
  return h('div', { className: 'task-summary' },
    s.error ? h('p', { className: 'error', textContent: s.error })
      : s.summary ? h('div', { className: 'summary-text', textContent: s.summary.text })
        : h('p', { className: 'hint', textContent: s.loading ? 'Reading…' : 'No summary yet: one is written as the conversation grows, or press Update summary.' }),
    h('p', { className: 'hint' }, s.summary ? `${summaryMeta(s.summary, Date.now())} ` : '',
      h('button', {
        type: 'button', className: 'subtle inline-button', textContent: s.loading ? 'Updating…' : 'Update summary', disabled: s.loading || !available,
        title: available ? 'Fold what was said since into the summary now' : 'The manager has no AI to write summaries with',
        on: { click: () => void load(id, true) },
      })));
}
