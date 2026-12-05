// The Chat tab: a session's conversation as its CLI keeps it. The owner's prompts stand apart on
// the right; the AI's words read as Markdown, with code blocks that copy on their own; the steps
// it took between them fold into a line. Each message and fold keeps its element: new messages are
// appended, a fold is drawn again only when it changed, and nothing is drawn while Chat is out of
// sight (it catches up when shown).
import type { ChatMessage, StepLine } from '../../../src/shared/protocol/index.ts';
import type { MessagePart } from '../logic/chatparts.ts';
import { isCode, messageParts, placeSteps } from '../logic/chatparts.ts';
import { $, h, setText, show } from '../lib/dom.ts';
import { arrange } from '../lib/keyed.ts';
import { copyButton } from '../lib/copy.ts';
import { api, path } from '../lib/api.ts';
import { load, save } from '../lib/storage.ts';
import { app, current } from '../app/state.ts';
import { markdown } from './markdown.ts';
import type { Detail, StepsHost } from './chatsteps.ts';
import { foldItem, foldSignature } from './chatsteps.ts';
import { agents } from './agents.ts';
import { openFork } from './fork.ts';

const list = $<HTMLOListElement>('chat');
const pane = $('pane-chat');

let messages: ChatMessage[] = [];
let steps = new Map<string, StepLine>();
const parts = new WeakMap<ChatMessage, MessagePart[]>();
const nodes = new Map<string, { node: HTMLElement; sig: string }>();
let dirty = false;
let codeOnly = load('chat-code-only') === '1';
const noHover = matchMedia('(hover: none)');
let tapped = '';

const partsOf = (m: ChatMessage) => {
  let p = parts.get(m);
  if (!p) parts.set(m, (p = messageParts(m.text)));
  return p;
};

/** A message longer than this shows its start, with Show all: drawing megabytes of text would stall the tab. */
const MESSAGE_SHOWN = 20_000;
const shortParts = new WeakMap<ChatMessage, MessagePart[]>();
/** Long messages shown whole, by key. */
const expanded = new Set<string>();
const cut = (m: ChatMessage, key: string) => m.text.length > MESSAGE_SHOWN && !expanded.has(key);
function shownParts(m: ChatMessage, key: string): MessagePart[] {
  if (!cut(m, key)) return partsOf(m);
  let p = shortParts.get(m);
  if (!p) shortParts.set(m, (p = messageParts(m.text.slice(0, MESSAGE_SHOWN))));
  return p;
}
/** What a message's element shows, for drawing it again only when that changes. */
const messageSig = (m: ChatMessage, key: string, more = '') => `${m.text.length}:${m.timestamp ?? ''}:${cut(m, key) ? 1 : 0}:${more}`;

const host: StepsHost = {
  openFolds: new Set(), openSteps: new Set(), details: new Map<string, Detail>(),
  redraw: () => soon(),
  fetchStep: id => void fetchStep(id),
  agentFor: id => agents.forStep(id),
  showAgent: id => agents.show(id),
};

async function fetchStep(id: string): Promise<void> {
  const s = current();
  if (!s) return;
  host.details.set(id, { loading: true });
  try {
    const step = await api<{ input?: string; output?: string }>('GET', path`/api/sessions/${s.id}/steps/${id}`);
    if (current()?.id === s.id) host.details.set(id, { step });
  } catch (e) {
    if (current()?.id === s.id) host.details.set(id, { error: (e as Error).message });
  }
  soon();
}

const when = (iso?: string) => (iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleString() : '');

function codeBlock(part: { code: string; lang: string }): HTMLElement {
  return h('div', { className: 'code-block' },
    h('div', { className: 'code-head' }, h('span', { textContent: part.lang || 'code' }), copyButton(() => part.code, 'Copy', 'Copy this code')),
    h('pre', {}, h('code', { textContent: part.code })));
}

/** A message, built once. */
export function messageItem(m: ChatMessage, only: boolean, key: string, canFork: boolean): HTMLLIElement {
  const words: HTMLElement[] = shownParts(m, key).filter(p => !only || isCode(p)).map(p => isCode(p) ? codeBlock(p)
    : m.role === 'user' ? h('div', { className: 'words', textContent: p.text }) : h('div', { className: 'md' }, markdown(p.text)));
  if (cut(m, key)) {
    words.push(h('button', {
      type: 'button', className: 'subtle show-all', textContent: `Show all (${m.text.length.toLocaleString()} characters)`,
      on: { click: () => { expanded.add(key); soon(); } },
    }));
  }
  const actions = h('div', { className: 'msg-actions' },
    m.timestamp ? h('span', { className: 'msg-time', textContent: when(m.timestamp) }) : null,
    copyButton(() => m.text, 'Copy', 'Copy this message'),
    canFork && m.role === 'assistant' && m.seq ? h('button', {
      type: 'button', className: 'subtle', textContent: 'Fork from here', title: 'A new session that carries on this conversation from this reply',
      on: { click: () => openFork(m) },
    }) : null);
  const body = m.role === 'user' ? [h('div', { className: 'bubble' }, ...words)] : words;
  const item = h('li', { className: m.role, title: when(m.timestamp) }, ...body, actions);
  // On a touch screen a message's buttons show once it is tapped, so a conversation reads without them.
  item.addEventListener('click', event => {
    if (!noHover.matches || (event.target as HTMLElement).closest('a, button, input, select, textarea, pre') || getSelection()?.toString()) return;
    const open = tapped !== key;
    for (const other of list.querySelectorAll(':scope > li.tapped')) other.classList.remove('tapped');
    tapped = open ? key : '';
    item.classList.toggle('tapped', open);
  });
  return item;
}

const atBottom = (room = 40) => pane.scrollHeight - pane.scrollTop - pane.clientHeight < room;

function keep(key: string, sig: string, make: () => HTMLElement): HTMLElement {
  const had = nodes.get(key);
  if (had && had.sig === sig) return had.node;
  const node = make();
  nodes.set(key, { node, sig });
  return node;
}

/** The items the session's own conversation shows now, each kept or made. */
function conversationItems(): HTMLElement[] {
  const blocks = messages.reduce((n, m) => n + partsOf(m).filter(isCode).length, 0);
  const only = codeOnly && blocks > 0;
  show($('chat-code-label'), blocks > 0);
  setText($('chat-code-count'), `(${blocks})`);
  list.classList.toggle('code-only', only);
  const s = current();
  const canFork = !!s && !s.external;
  const folds = only ? new Map<number, StepLine[]>() : placeSteps(messages, steps.values());
  const lastFold = Math.max(-1, ...folds.keys());
  const out: HTMLElement[] = [];
  const fold = (i: number) => {
    const group = folds.get(i);
    if (!group) return;
    const running = s?.status === 'running' && i === lastFold && i === messages.length - 1 && group.some(x => !x.done);
    out.push(keep(`f:${group[0]!.id}`, foldSignature(group, running, host), () => foldItem(group, running, host)));
  };
  fold(-1);
  messages.forEach((m, i) => {
    if (!only || partsOf(m).some(isCode)) {
      const key = `${only ? 'c' : 'm'}:${m.seq ?? `i${i}`}`;
      out.push(keep(key, messageSig(m, key, canFork ? 'f' : ''), () => messageItem(m, only, key, canFork)));
    }
    fold(i);
  });
  return out;
}

function render(): void {
  dirty = false;
  if (pane.hidden || app.tab !== 'chat') return void (dirty = true);
  const bottom = atBottom();
  const agentItems = agents.items({
    message: (m, key) => keep(key, messageSig(m, key), () => messageItem(m, false, key, false)),
    fold: (group, running) => keep(`af:${group[0]!.id}`, foldSignature(group, running, host), () => foldItem(group, running, host)),
  });
  show($('chat-bar'), messages.length > 0 || steps.size > 0 || agents.any());
  let items = agentItems ?? conversationItems();
  if (!items.length) items = [keep('empty', '', () => h('li', { className: 'chat-empty', textContent: 'No conversation yet.' }))];
  arrange(list, items);
  // Elements no longer shown are let go (a fold drawn again, a list replaced).
  const shown = new Set<Node>(items);
  for (const [key, kept] of nodes) if (!shown.has(kept.node)) nodes.delete(key);
  if (bottom) pane.scrollTop = pane.scrollHeight;
}

let frame = 0;
export function soon(): void {
  dirty = true;
  frame ||= requestAnimationFrame(() => { frame = 0; render(); });
}

agents.setRedraw(() => {
  for (const [id, step] of agents.details()) if (!host.details.has(id)) host.details.set(id, { step });
  soon();
});

$<HTMLInputElement>('chat-code-only').checked = codeOnly;
$<HTMLInputElement>('chat-code-only').addEventListener('change', event => {
  codeOnly = (event.target as HTMLInputElement).checked;
  save('chat-code-only', codeOnly ? '1' : '0');
  soon();
});

// Scrolled up from the latest: a button back down to it.
pane.addEventListener('scroll', () => show($('chat-latest'), !atBottom(pane.clientHeight * 0.6)), { passive: true });
$('chat-latest').addEventListener('click', () => pane.scrollTo({ top: pane.scrollHeight, behavior: 'smooth' }));

export const chat = {
  messages: (): readonly ChatMessage[] => messages,
  /** A session's messages: all of them (replace), or more. */
  take(list: ChatMessage[], replace?: boolean): void {
    messages = replace ? list : messages.concat(list);
    soon();
  },
  /** Its steps' lines: all of them (replace), or new and changed ones. */
  takeSteps(lines: StepLine[], replace?: boolean): void {
    if (replace) steps = new Map();
    for (const line of lines) {
      const had = steps.get(line.id);
      // What was fetched while it ran is out of date once its result is in.
      if (had && (had.done !== line.done || had.failed !== line.failed || had.detail !== line.detail)) {
        host.details.delete(line.id);
        if (host.openSteps.has(line.id)) void fetchStep(line.id);
      }
      steps.set(line.id, line);
    }
    soon();
  },
  /** Another session: nothing of the last one stays. */
  reset(): void {
    messages = [];
    steps = new Map();
    host.openFolds.clear();
    host.openSteps.clear();
    host.details.clear();
    nodes.clear();
    expanded.clear();
    tapped = '';
    list.replaceChildren();
    agents.reset();
    soon();
  },
  /** Chat came into sight: drawn if anything came meanwhile, and at its latest. */
  shown(): void {
    agents.shown();
    if (dirty) render();
    pane.scrollTop = pane.scrollHeight;
    show($('chat-latest'), false);
  },
  redraw: soon,
};
