// The box under the changes, as in GitHub Desktop: the message (summary and description), the AI
// CLI on the device that can write it, and the button that commits what is chosen. What was left out
// and the message being written are kept per copy (in this tab, across a reload), so nothing left
// out goes into a commit by surprise. An AI's message is only ever put in the boxes, as text.
import type { RepoAnswer } from '../../../../src/shared/protocol/index.ts';
import { $, h } from '../../lib/dom.ts';
import { load, save } from '../../lib/storage.ts';
import type { LinePick } from '../../logic/repodiff.ts';
import { chosenFiles, finding, leftOut } from '../../logic/repodiff.ts';
import { plural } from '../../logic/repoboard.ts';
import { act, branchesChanged, can, copyOf, deviceName, deviceOf, redraw, rs } from './state.ts';
import { forgetDiffs, loadDiff } from './diffview.ts';

const WRITERS: Record<string, string> = { claude: 'Claude', codex: 'Codex' };
let writersKey = '';

interface Choice { summary: string; description: string; out: string[]; some: Record<string, string[]> }
const choices = new Map<string, Choice>();
const choiceKey = (deviceId: string, path: string) => `sm-commit:${deviceId}\n${path}`;

/** Keeps what is chosen and the message for the copy that is open, for when it is opened again. */
export function keepChoice(): void {
  const open = rs.open;
  if (!open) return;
  const choice: Choice = {
    summary: $<HTMLInputElement>('r-summary').value, description: $<HTMLTextAreaElement>('r-description').value,
    out: [...rs.picks].filter(([, pick]) => 'none' in pick).map(([path]) => path),
    some: Object.fromEntries([...rs.picks].filter(([, pick]) => !('none' in pick)).map(([path, pick]) => [path, leftOut(pick)])),
  };
  const key = choiceKey(open.deviceId, open.path);
  choices.set(key, choice);
  try {
    if (choice.summary || choice.description || choice.out.length || Object.keys(choice.some).length) sessionStorage.setItem(key, JSON.stringify(choice));
    else sessionStorage.removeItem(key);
  } catch { /* private browsing, or full */ }
}

/** What was chosen in a copy before: its picks (lines by what they say, found again once read) and its message. */
export function restoreChoice(deviceId: string, path: string): void {
  const key = choiceKey(deviceId, path);
  let kept = choices.get(key);
  if (!kept) {
    try {
      const parsed: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null');
      if (parsed && typeof parsed === 'object') kept = parsed as Choice;
    } catch { /* unreadable */ }
  }
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  rs.picks = new Map<string, LinePick>([
    ...strings(kept?.out).map(file => [file, { none: true }] as [string, LinePick]),
    ...Object.entries(kept?.some && typeof kept.some === 'object' ? kept.some : {}).map(([file, keys]) => [file, { keys: strings(keys) }] as [string, LinePick]),
  ]);
  $<HTMLInputElement>('r-summary').value = typeof kept?.summary === 'string' ? kept.summary : '';
  $<HTMLTextAreaElement>('r-description').value = typeof kept?.description === 'string' ? kept.description : '';
}

export function renderCommit(): void {
  const box = $<HTMLFormElement>('r-commit');
  const changes = rs.status?.changes ?? [];
  box.hidden = !rs.open || !$('rs-changes').classList.contains('open') || !changes.length || !can.commit();
  if (box.hidden) return;
  const device = deviceOf();
  const online = !!device?.connected;
  const waiting = finding(rs.picks);
  const chosen = waiting.length ? 0 : chosenFiles(changes, rs.picks).length;
  const branch = rs.status?.info?.branch;
  const go = $<HTMLButtonElement>('r-commit-go');
  go.textContent = rs.committing ? 'Committing…' : `Commit ${plural(chosen, 'file')}${branch ? ` to ${branch}` : ''}`;
  go.disabled = !online || rs.committing || rs.drafting || !chosen || !$<HTMLInputElement>('r-summary').value.trim();
  go.title = !branch ? 'No branch is checked out here, so the commit is on no branch' : '';
  // The AI CLIs this device has that can write it.
  const writers = (device?.clis ?? []).filter(c => WRITERS[c.provider]).map(c => c.provider);
  const key = JSON.stringify(writers);
  const select = $<HTMLSelectElement>('r-ai');
  if (key !== writersKey) {
    writersKey = key;
    const wanted = load('commit-ai');
    select.replaceChildren(...(writers.length ? writers.map(p => h('option', { value: p, textContent: WRITERS[p]! })) : [h('option', { value: '', textContent: 'No AI CLI on this device' })]));
    if (wanted && writers.includes(wanted as never)) select.value = wanted;
  }
  select.disabled = !writers.length || rs.drafting;
  const draft = $<HTMLButtonElement>('r-draft');
  draft.textContent = rs.drafting ? 'Writing…' : 'Write with AI';
  draft.disabled = !online || rs.drafting || rs.committing || !writers.length || !chosen;
  const said = $('r-commit-note');
  said.textContent = !online ? `${deviceName(rs.open!.deviceId)} is offline.`
    : waiting.length ? `Finding the lines you left out of ${waiting.join(', ')}…`
      : rs.commitSaid?.text ?? (rs.shown?.dirty ? `Your edits to ${rs.shown.path} are not saved, so they are not in it.`
        : rs.status?.info?.email ? `As ${rs.status.info.email}${copyOf()?.ownEmail ? ' (it uses its own email, not its company’s)' : ''}` : '');
  said.classList.toggle('error', online && !!rs.commitSaid?.error);
}

async function draft(): Promise<void> {
  const at = rs.open;
  const files = chosenFiles(rs.status?.changes ?? [], rs.picks);
  const cli = $<HTMLSelectElement>('r-ai').value;
  if (!at || rs.drafting || !files.length || !WRITERS[cli]) return;
  rs.drafting = true;
  rs.commitSaid = { text: `${WRITERS[cli]} is reading the change on ${deviceName(at.deviceId)}…` };
  renderCommit();
  try {
    const { message } = await act(at, 'draft', { cli, files });
    if (rs.open === at && typeof message === 'string') {
      // Text only: what an AI wrote goes in the boxes, nowhere else.
      const [summary = '', ...rest] = message.split('\n');
      $<HTMLInputElement>('r-summary').value = summary.trim();
      $<HTMLTextAreaElement>('r-description').value = rest.join('\n').trim();
      rs.commitSaid = { text: `Written by ${WRITERS[cli]}. Read it over, and change what you like, before committing.` };
      keepChoice();
    }
  } catch (e) {
    if (rs.open === at) rs.commitSaid = { text: (e as Error).message, error: true };
  }
  rs.drafting = false;
  if (rs.open === at) renderCommit();
}

async function commit(): Promise<void> {
  const at = rs.open;
  const files = chosenFiles(rs.status?.changes ?? [], rs.picks);
  const summary = $<HTMLInputElement>('r-summary').value.trim();
  const description = $<HTMLTextAreaElement>('r-description').value.trim();
  if (!at || rs.committing || rs.drafting || !files.length || !summary || finding(rs.picks).length) return;
  rs.committing = true;
  rs.commitSaid = null;
  renderCommit();
  try {
    const { committed } = await act<RepoAnswer>(at, 'commit', { message: description ? `${summary}\n\n${description}` : summary, files });
    if (rs.open === at) {
      $<HTMLInputElement>('r-summary').value = '';
      $<HTMLTextAreaElement>('r-description').value = '';
      // What was left out stays left out: files not ticked, and lines, found again in what is left.
      forgetDiffs();
      keepChoice();
      rs.commits = null;
      branchesChanged(at);
      rs.commitSaid = { text: `Committed${committed ? ` ${committed.hash.slice(0, 7)}: ${committed.subject}` : ''}.` };
    }
  } catch (e) {
    if (rs.open === at) {
      rs.commitSaid = { text: (e as Error).message, error: true };
      for (const [path, pick] of rs.picks) if (!('none' in pick)) void loadDiff(path, true);
    }
  }
  rs.committing = false;
  if (rs.open !== at) return;
  renderCommit();
  void redraw.status();
  if (rs.shown?.diff) void loadDiff(rs.shown.path, false, true);
  redraw.sections();
}

export function wireCommit(): void {
  const summary = $<HTMLInputElement>('r-summary');
  const description = $<HTMLTextAreaElement>('r-description');
  summary.addEventListener('input', () => {
    if (!rs.committing && !rs.drafting) rs.commitSaid = null;
    keepChoice();
    renderCommit();
  });
  description.addEventListener('input', keepChoice);
  // Enter goes on to the description; Ctrl+Enter commits from either.
  for (const box of [summary, description] as HTMLElement[]) {
    box.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key !== 'Enter') return;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        $<HTMLFormElement>('r-commit').requestSubmit();
      } else if (box === summary) {
        event.preventDefault();
        description.focus();
      }
    });
  }
  $('r-ai').addEventListener('change', () => save('commit-ai', $<HTMLSelectElement>('r-ai').value));
  $('r-draft').addEventListener('click', () => void draft());
  $('r-commit').addEventListener('submit', event => { event.preventDefault(); void commit(); });
}
