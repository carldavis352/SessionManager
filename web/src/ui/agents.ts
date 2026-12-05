// The sub-agents a Claude or Grok session ran, each with a conversation of its own: "Showing"
// switches to one, read on the session's device when chosen (steps and all), and again every few
// seconds while it runs and Chat is in sight. The list is read when Chat is shown.
import type { ChatMessage, StepLine, SubagentInfo } from '../../../src/shared/protocol/index.ts';
import { $, h, show } from '../lib/dom.ts';
import { api, path } from '../lib/api.ts';
import { app, current, deviceOf } from '../app/state.ts';

const POLL_MS = 5_000;

let list: SubagentInfo[] = [];
let shown = '';
let view: { id: string; messages?: ChatMessage[]; cut?: boolean; loading?: boolean; error?: string } | null = null;
let redraw: () => void = () => {};
let ticks = 0;

const canHave = () => {
  const s = current();
  return !!s && (s.provider === 'claude' || s.provider === 'grok') && !!s.transcriptPath && !!deviceOf(s)?.subagents;
};
const nameOf = (a: SubagentInfo) => a.description || a.type || `Agent ${a.id.slice(0, 8)}`;
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : '');

function renderPicker(): void {
  show($('chat-agent-label'), list.length > 0 || !!shown);
  $('chat-agent').replaceChildren(h('option', { value: '', textContent: 'The session\'s own conversation' }),
    ...list.map(a => h('option', {
      value: a.id, textContent: `${a.running ? '● ' : ''}${nameOf(a)}${a.type && a.description ? ` (${a.type})` : ''}`,
      title: [a.type, a.model, a.running ? 'running' : a.status ?? 'finished'].filter(Boolean).join(' · '),
    })));
  $<HTMLSelectElement>('chat-agent').value = shown;
}

async function loadList(): Promise<void> {
  const s = current();
  if (!canHave() || !s) {
    list = [];
    return renderPicker();
  }
  try {
    const { agents } = await api<{ agents: SubagentInfo[] }>('GET', path`/api/sessions/${s.id}/agents`);
    if (current()?.id !== s.id) return;
    const wasRunning = list.find(a => a.id === shown)?.running;
    list = agents;
    if (shown && wasRunning && !list.find(a => a.id === shown)?.running) void loadOne(shown);
  } catch {
    if (current()?.id !== s.id) return;
  }
  renderPicker();
  redraw();
}

async function loadOne(id: string): Promise<void> {
  const s = current();
  if (!s) return;
  if (view?.id !== id) view = { id, loading: true };
  redraw();
  try {
    const answer = await api<{ messages: ChatMessage[]; cut: boolean }>('GET', path`/api/sessions/${s.id}/agents/${id}`);
    if (current()?.id !== s.id || shown !== id) return;
    view = { id, messages: answer.messages, cut: answer.cut };
  } catch (e) {
    if (current()?.id === s.id && shown === id) view = { id, error: (e as Error).message };
  }
  redraw();
}

function showAgent(id: string): void {
  shown = id;
  view = null;
  renderPicker();
  if (id) void loadOne(id);
  redraw();
  const pane = $('pane-chat');
  pane.scrollTop = id ? 0 : pane.scrollHeight;
}

$('chat-agent').addEventListener('change', event => showAgent((event.target as HTMLSelectElement).value));

setInterval(() => {
  if ($('pane-chat').hidden || document.hidden || !canHave() || app.tab !== 'chat') return;
  ticks++;
  if (shown && list.find(a => a.id === shown)?.running) void loadOne(shown);
  if (current()?.status === 'running' && ticks % 3 === 0) void loadList();
}, POLL_MS);

export interface Builders {
  message(m: ChatMessage, key: string): HTMLElement;
  fold(group: StepLine[], running: boolean): HTMLElement;
}

export const agents = {
  any: (): boolean => list.length > 0 || !!shown,
  forStep: (stepId: string): SubagentInfo | undefined => (shown ? undefined : list.find(a => a.toolUseId === stepId)),
  show: showAgent,
  shownId: (): string => shown,
  /** The agent's conversation as it is shown, or undefined while the session's own is. */
  messages: (): ChatMessage[] | undefined => (shown ? view?.messages : undefined),
  title: (): string => {
    const a = list.find(x => x.id === shown);
    return a ? nameOf(a) : 'Sub-agent';
  },
  /** The items to show in place of the session's conversation, when an agent is chosen. */
  items(build: Builders): HTMLElement[] | undefined {
    const note = $('chat-agent-note');
    show($('chat-download'), !shown);
    if (!shown) {
      show(note, false);
      return undefined;
    }
    show($('chat-code-label'), false);
    $('chat').classList.remove('code-only');
    const a = list.find(x => x.id === shown);
    show(note, true);
    note.replaceChildren(
      h('span', { className: 'what', textContent: a ? nameOf(a) : 'A sub-agent' }),
      h('span', { className: 'hint', textContent: [a?.type, a?.model, a ? (a.running ? 'running' : a.status ?? 'finished') : '',
        a?.startedAt ? `started ${when(a.startedAt)}` : '', view?.cut ? 'its latest messages only' : ''].filter(Boolean).join(' · ') }),
      h('button', { type: 'button', className: 'subtle', textContent: 'Back to the session', on: { click: () => showAgent('') } }));
    if (!view || view.loading) return [h('li', { className: 'chat-empty', textContent: 'Reading its conversation on the device…' })];
    if (view.error) return [h('li', { className: 'chat-empty error', textContent: `Could not read it: ${view.error}` })];
    const items: HTMLElement[] = [];
    let group: StepLine[] = [];
    const flush = (last: boolean) => {
      if (group.length) items.push(build.fold(group, last && !!a?.running && group.some(x => !x.done)));
      group = [];
    };
    view.messages!.forEach((m, i) => {
      if (m.text.trim()) { flush(false); items.push(build.message(m, `a:${shown}:${i}`)); }
      for (const step of m.steps ?? []) group.push({ ...step, afterSeq: i, detail: !!(step.input || step.output) });
    });
    flush(true);
    return items.length ? items : [h('li', { className: 'chat-empty', textContent: 'Nothing in it yet.' })];
  },
  /** Step details come with an agent's conversation: what each was given and what came back. */
  details(): Map<string, { input?: string; output?: string }> {
    const out = new Map<string, { input?: string; output?: string }>();
    for (const m of view?.messages ?? []) for (const s of m.steps ?? []) out.set(s.id, { input: s.input, output: s.output });
    return out;
  },
  setRedraw(fn: () => void): void { redraw = fn; },
  reset(): void {
    list = [];
    shown = '';
    view = null;
    renderPicker();
    if (app.tab === 'chat') void loadList();
  },
  shown(): void { void loadList(); },
};
