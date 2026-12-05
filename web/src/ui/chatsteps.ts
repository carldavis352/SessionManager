// The steps an AI took between its words, in the chat: folded into one line each time ("Ran 2
// commands, read app.ts"), which opens to the steps, and each step to what it was given and what
// came back. Pages get only the steps' lines; what a step holds is fetched when it is opened.
import type { StepLine, SubagentInfo } from '../../../src/shared/protocol/index.ts';
import type { SumPiece } from '../logic/chatparts.ts';
import { fileName, foldSummary } from '../logic/chatparts.ts';
import { h } from '../lib/dom.ts';

export type Detail = { loading: true } | { error: string } | { step: { input?: string; output?: string } };

export interface StepsHost {
  openFolds: Set<string>;
  openSteps: Set<string>;
  details: Map<string, Detail>;
  /** Something was opened or closed: draw again. */
  redraw(): void;
  /** Fetches what a step holds. */
  fetchStep(id: string): void;
  /** The sub-agent a step started, when its conversation can be shown. */
  agentFor(stepId: string): SubagentInfo | undefined;
  showAgent(id: string): void;
}

const counts = (added?: number, removed?: number) => [
  added ? h('span', { className: 'added', textContent: ` +${added}` }) : null,
  removed ? h('span', { className: 'removed', textContent: ` −${removed}` }) : null,
];

function piece(p: SumPiece): Node | string {
  if (typeof p === 'string') return p;
  if ('file' in p) return h('span', { className: 'file', textContent: p.file });
  if ('added' in p) return h('span', { className: 'added', textContent: ` +${p.added}` });
  if ('removed' in p) return h('span', { className: 'removed', textContent: ` −${p.removed}` });
  return h('span', { className: 'step-failed', textContent: ` (${p.failed} failed)` });
}

/** A step's own line: what it did. */
function stepLine(s: StepLine): (Node | string | null)[] {
  const title = s.title || s.tool || 'A step';
  switch (s.kind) {
    case 'read': return ['Read ', h('span', { className: 'file', textContent: fileName(title), title })];
    case 'edit': return ['Edited ', h('span', { className: 'file', textContent: fileName(title), title }), ...counts(s.added, s.removed)];
    case 'search': return [`Searched for ${title}`];
    case 'web': return [`Looked up ${title}`];
    default: return [title];
  }
}

/** A change to a file, as lines added and taken out. */
function diff(text: string): HTMLPreElement {
  return h('pre', { className: 'step-diff' }, ...text.split('\n').map(line => h('span', {
    className: line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : '',
    textContent: `${line}\n`,
  })));
}

function stepDetail(s: StepLine, d: Detail | undefined): HTMLElement {
  if (!d || 'loading' in d) return h('div', { className: 'step-detail hint', textContent: 'Loading…' });
  if ('error' in d) return h('div', { className: 'step-detail error', textContent: `Could not load it: ${d.error}` });
  const { input, output } = d.step;
  const shown: HTMLElement[] = [];
  const section = (label: string, text: string) => h('div', { className: 'step-io' }, h('span', { className: 'step-io-label', textContent: label }), h('pre', { textContent: text }));
  if (s.kind === 'edit') {
    const change = !s.failed && output?.startsWith('@@') ? output : input;
    if (change) shown.push(diff(change));
    if (s.failed && output) shown.push(section('Error', output));
  } else {
    // A file read was given its path, which its line already says.
    if (input && s.kind !== 'read') shown.push(section('In', input));
    if (output) shown.push(section(s.failed ? 'Error' : 'Out', output));
  }
  if (!shown.length) shown.push(h('p', { className: 'hint', textContent: s.done ? 'Nothing more to show.' : 'Still running…' }));
  return h('div', { className: 'step-detail' }, ...shown);
}

function stepItem(s: StepLine, host: StepsHost): HTMLLIElement {
  const open = host.openSteps.has(s.id);
  const agent = s.kind === 'agent' ? host.agentFor(s.id) : undefined;
  const row = h('button', {
    type: 'button', className: 'step-line', attrs: { 'aria-expanded': String(open) },
    on: {
      click: () => {
        if (!host.openSteps.delete(s.id)) host.openSteps.add(s.id);
        if (host.openSteps.has(s.id) && !host.details.has(s.id)) host.fetchStep(s.id);
        host.redraw();
      },
    },
  },
  h('span', { className: 'step-text' }, ...stepLine(s)),
  s.failed ? h('span', { className: 'step-failed', textContent: 'failed' }) : null,
  s.done ? null : h('span', { className: 'spinner', title: 'Running' }),
  h('span', { className: 'chev', attrs: { 'aria-hidden': 'true' } }));
  const toAgent = open && agent
    ? h('div', { className: 'step-detail' }, h('button', { type: 'button', className: 'subtle', textContent: 'Show its conversation', on: { click: () => host.showAgent(agent.id) } }))
    : null;
  return h('li', { className: `step${open ? ' open' : ''}` }, row, open ? stepDetail(s, host.details.get(s.id)) : null, toAgent);
}

/** What a fold looks like now: drawn again only when this changes. */
export function foldSignature(group: readonly StepLine[], running: boolean, host: StepsHost): string {
  const first = group[0]?.id ?? '';
  const open = host.openFolds.has(first);
  const parts = group.map(s => {
    const d = open && host.openSteps.has(s.id) ? host.details.get(s.id) : undefined;
    return [s.id, s.title, s.done ? 1 : 0, s.failed ? 1 : 0, s.added, s.removed, open && host.openSteps.has(s.id) ? 1 : 0,
      d ? ('loading' in d ? 'l' : 'error' in d ? 'e' : 'd') : '', open && s.kind === 'agent' && host.agentFor(s.id) ? 'a' : ''].join(',');
  });
  return `${open ? 1 : 0}|${running ? 1 : 0}|${parts.join(';')}`;
}

export function foldItem(group: readonly StepLine[], running: boolean, host: StepsHost): HTMLLIElement {
  const id = group[0]!.id;
  const open = host.openFolds.has(id);
  const line = h('button', {
    type: 'button', className: 'steps-line', attrs: { 'aria-expanded': String(open) },
    on: { click: () => { if (!host.openFolds.delete(id)) host.openFolds.add(id); host.redraw(); } },
  },
  running ? h('span', { className: 'spinner', title: 'Working' }) : null,
  h('span', { className: 'steps-text' }, ...foldSummary(group).map(piece)),
  h('span', { className: 'chev', attrs: { 'aria-hidden': 'true' } }));
  return h('li', { className: `steps${open ? ' open' : ''}` }, line, open ? h('ol', { className: 'step-list' }, ...group.map(s => stepItem(s, host))) : null);
}
