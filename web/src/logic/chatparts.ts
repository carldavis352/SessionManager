// The chat view's pieces, worked out without the page: a message cut into its words and its code
// blocks, where each step goes among the messages, and the line that sums up a fold of steps
// ("Ran 2 commands, read app.ts, edited 3 files +40 −2"). Pure.
import type { ChatMessage, StepLine } from '../../../src/shared/protocol/index.ts';

export type MessagePart = { text: string } | { code: string; lang: string };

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
    const kept = words.join('\n').replace(/^\n+|\n+$/g, '');
    if (kept.trim()) out.push({ text: kept });
    words = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i]!.match(/^( {0,3})(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/);
    if (!open) { words.push(lines[i]!); continue; }
    const [, indent = '', fence = '```', lang = ''] = open;
    const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
    const strip = new RegExp(`^ {0,${indent.length}}`);
    const code: string[] = [];
    let j = i + 1;
    for (; j < lines.length && !close.test(lines[j]!); j++) code.push(indent ? lines[j]!.replace(strip, '') : lines[j]!);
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
