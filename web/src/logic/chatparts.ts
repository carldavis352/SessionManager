// The chat view's pieces, worked out without the page: a message cut into its words and its code
// blocks, where each step goes among the messages, and the line that sums up a fold of steps
// ("Ran 2 commands, read app.ts, edited 3 files +40 −2"). Pure.
import type { ChatMessage, StepLine } from '../../../src/shared/protocol/index.ts';

export type MessagePart = { text: string } | { code: string; lang: string };

/** The text without the line breaks at its start and end (no regex: one could take the square of a long run). */
function trimNewlines(text: string): string {
  let from = 0;
  let to = text.length;
  while (from < to && text[from] === '\n') from++;
  while (to > from && text[to - 1] === '\n') to--;
  return text.slice(from, to);
}

/** Whether a line closes a fence: up to three spaces, at least as many of its marks, then only spaces. */
function closes(line: string, fence: string): boolean {
  let i = 0;
  while (i < 3 && line[i] === ' ') i++;
  let n = 0;
  while (line[i + n] === fence[0]) n++;
  return n >= fence.length && !line.slice(i + n).trim();
}

/** A line of a fenced block, without as many leading spaces as its fence had. */
function unindent(line: string, spaces: number): string {
  let i = 0;
  while (i < spaces && line[i] === ' ') i++;
  return line.slice(i);
}

/**
 * A message cut into its words and the fenced code blocks in it, the way Markdown writes them: a
 * line of three or more ``` or ~~~ (with the language after it), the code, and the same again.
 * One left open runs to the end of the message.
 */
export function messageParts(text: string): MessagePart[] {
  const out: MessagePart[] = [];
  const lines = text.split('\n');
  let words: string[] = [];
  const flush = () => {
    const kept = trimNewlines(words.join('\n'));
    if (kept.trim()) out.push({ text: kept });
    words = [];
  };
  for (let i = 0; i < lines.length; i++) {
    // An opening fence: its info (the language first) may not hold a backtick after backticks.
    const open = lines[i]!.match(/^( {0,3})(`{3,}|~{3,})(.*)$/);
    if (!open || (open[2]![0] === '`' && open[3]!.includes('`'))) { words.push(lines[i]!); continue; }
    const [, indent = '', fence = '```'] = open;
    const lang = open[3]!.trim().split(/\s/, 1)[0]!.slice(0, 40);
    const code: string[] = [];
    let j = i + 1;
    for (; j < lines.length && !closes(lines[j]!, fence); j++) code.push(indent ? unindent(lines[j]!, indent.length) : lines[j]!);
    flush();
    out.push({ code: code.join('\n'), lang });
    i = j;
  }
  flush();
  return out;
}

export const isCode = (p: MessagePart): p is { code: string; lang: string } => 'code' in p;

/**
 * Which message each step goes after: the last message numbered at or before the one it came
 * after (-1: before them all). Messages are in order of their numbers.
 */
export function placeSteps(messages: readonly ChatMessage[], steps: Iterable<StepLine>): Map<number, StepLine[]> {
  const folds = new Map<number, StepLine[]>();
  for (const s of steps) {
    let lo = 0;
    let hi = messages.length - 1;
    let at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((messages[mid]!.seq ?? Infinity) <= s.afterSeq) { at = mid; lo = mid + 1; } else hi = mid - 1;
    }
    const fold = folds.get(at);
    if (fold) fold.push(s);
    else folds.set(at, [s]);
  }
  return folds;
}

export const fileName = (path: string | undefined): string => String(path || '').split(/[\\/]/).filter(Boolean).pop() || String(path || '');

/** A piece of a fold's line: words, a file's name, or lines added and taken out. */
export type SumPiece = string | { file: string } | { added: number } | { removed: number } | { failed: number };

/** A fold's line, as Claude Code puts it: "Ran 2 commands, read app.ts, edited 3 files +40 −2 (1 failed)". */
export function foldSummary(group: readonly StepLine[]): SumPiece[] {
  const of = (kind: string) => group.filter(s => (s.kind || 'other') === kind);
  const many = (n: number, one: string, more: string) => (n === 1 ? one : `${n} ${more}`);
  const said: SumPiece[][] = [];
  const commands = of('command');
  if (commands.length) said.push([`ran ${many(commands.length, 'a command', 'commands')}`]);
  const reads = of('read');
  if (reads.length) said.push(reads.length === 1 ? ['read ', { file: fileName(reads[0]!.title) }] : [`read ${reads.length} files`]);
  const edits = of('edit');
  if (edits.length) {
    const files = [...new Set(edits.map(s => s.title))];
    const added = edits.reduce((n, s) => n + (s.added || 0), 0);
    const removed = edits.reduce((n, s) => n + (s.removed || 0), 0);
    said.push([...(files.length === 1 ? ['edited ', { file: fileName(files[0]) }] : [`edited ${files.length} files`]),
      ...(added ? [{ added }] : []), ...(removed ? [{ removed }] : [])]);
  }
  const searches = of('search');
  if (searches.length) said.push([searches.length === 1 ? `searched for ${searches[0]!.title ?? ''}` : `ran ${searches.length} searches`]);
  const web = of('web');
  if (web.length) said.push([web.length === 1 ? `looked up ${web[0]!.title ?? ''}` : `looked up ${web.length} pages`]);
  const agents = of('agent');
  if (agents.length) said.push([`ran ${many(agents.length, 'an agent', 'agents')}`]);
  const other = of('other');
  if (other.length) said.push([other.length === 1 ? `used ${other[0]!.title || other[0]!.tool || 'a tool'}` : `used ${other.length} tools`]);
  const pieces = said.flatMap((part, i) => (i ? [', ', ...part] : part));
  if (typeof pieces[0] === 'string') pieces[0] = pieces[0].charAt(0).toUpperCase() + pieces[0].slice(1);
  const failed = group.filter(s => s.failed).length;
  if (failed) pieces.push({ failed });
  return pieces;
}

/** A conversation as Markdown, for copying what is shown (a sub-agent's). */
export function chatMarkdown(title: string, messages: readonly ChatMessage[]): string {
  return [`# ${title}`, ...messages.filter(m => m.text.trim())
    .map(m => `## ${m.role === 'user' ? 'Prompt' : 'Agent'}${m.timestamp ? ` · ${m.timestamp}` : ''}\n\n${m.text.trim()}`)].join('\n\n---\n\n');
}
