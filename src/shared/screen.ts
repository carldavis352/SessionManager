// What a CLI's terminal shows, as plain text, and whether it waits there for a key ("Needs you"):
// the manager holds back what nobody typed while it does, and pages show the question with its
// choices. Kept cheap on purpose: callers scan only quiet sessions, and only a bounded tail of
// their output (SCREEN_TAIL) and the last lines of that.

/** How much of a terminal's latest output is looked at: enough for any screen a CLI asks on. */
export const SCREEN_TAIL = 16 * 1024;

/**
 * What a terminal last showed, as plain text: its last `lines` non-empty lines, from the last
 * `tail` characters written to it. Enough to see what it is waiting on.
 */
export function plainScreen(output: string, lines = 40, tail = SCREEN_TAIL): string {
  let recent = output;
  if (output.length > tail) {
    recent = output.slice(-tail);
    // The cut may land inside an escape sequence: start at the next line or sequence nearby.
    const next = recent.slice(0, 256).search(/[\n\x1b]/);
    if (next > 0) recent = recent.slice(next);
  }
  // What was drawn before the screen was last cleared (or a full-screen CLI took a fresh one) is gone from it.
  const fresh = Math.max(recent.lastIndexOf('\x1b[2J'), recent.lastIndexOf('\x1b[?1049h'));
  return dropErased(recent.slice(Math.max(0, fresh)))
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    // A full-screen CLI moves the cursor instead of printing spaces and line breaks.
    .replace(/\x1b\[[0-9;?]*[ -/]*([@-~])/g, (_, final: string) => ('CG'.includes(final) ? ' ' : 'ABEFHdf'.includes(final) ? '\n' : ''))
    .replace(/\x1b[@-_]/g, '')
    .replace(/\r/g, '\n')
    .split('\n').map(l => l.trimEnd()).filter(l => l.trim())
    .slice(-lines).join('\n');
}

/** Lines erased and the cursor moved up over them, as a CLI redrawing its frame does ("\x1b[2K\x1b[1A" for each, then "\x1b[2K"). */
const ERASED = /(?:\x1b\[2K\x1b\[1A)*\x1b\[2K/g;
/** The most erasures followed in one read: as many as a screen's tail (SCREEN_TAIL) can hold. */
const MAX_ERASES = 4096;

/**
 * Output without what a CLI erased since: a CLI that redraws its frame (Claude Code, and others
 * drawn with Ink) erases the lines of the frame before, from the cursor's line up, and draws the
 * new one there. The question answered goes with them, however little is drawn in its place.
 */
export function dropErased(output: string): string {
  if (!output.includes('\x1b[2K')) return output;
  // One pass over the lines, the last being the one the cursor is on; at most MAX_ERASES are followed.
  const lines: string[] = [''];
  const add = (text: string) => {
    const parts = text.split('\n');
    lines[lines.length - 1] += parts[0]!;
    for (let i = 1; i < parts.length; i++) lines.push(parts[i]!);
  };
  let last = 0;
  let erases = 0;
  for (const m of output.matchAll(ERASED)) {
    if (++erases > MAX_ERASES) break;
    add(output.slice(last, m.index));
    const up = (m[0].length - 4) / 8;
    lines.length = Math.max(0, lines.length - up - 1);
    lines.push('');
    last = m.index + m[0].length;
  }
  add(output.slice(last));
  return lines.join('\n');
}

/**
 * What a CLI's screen asks of the person at it, when it waits for a key rather than a prompt: an
 * approval (a numbered "1. Yes / 2. … / 3. No" choice), a yes or no, or a press of Enter. Typing a
 * prompt there would answer it, so the manager types nothing and the owner is told.
 */
export function waitingForKey(screen: string): string | undefined {
  // Words are looked for across lines: a narrow terminal wraps "Enter to confirm" onto two.
  const words = screen.split('\n').slice(-60).join(' ').replace(/\s+/g, ' ').trim().slice(-2000);
  // Still on show: little has been drawn after it. A question answered since has the work after it.
  const shown = (pattern: RegExp, room: number) => {
    const end = Math.max(-1, ...[...words.matchAll(pattern)].map(m => m.index! + m[0].length));
    return end >= 0 && words.length - end <= room;
  };
  // A choice made with the arrow keys and Enter, numbered ("1. Yes / 2. … / 3. No (esc)") or not
  // ("❯ No, exit / Yes, I trust this folder"). agy ends its menus with "↑/↓ Navigate · enter Confirm"
  // and shows "esc to cancel" beside its model's name all the while it works: that alone is not a
  // question. Codex marks the chosen line of its own menus ("› 1. Trust and continue  2. Back").
  const menu = shown(/(?:^|\s)\W{0,3}1\.\s+Yes\b.{0,300}?\s\W{0,3}2\.\s/gi, 250)
    || shown(/(?:^|\s)[›❯]\s*1\.\s+\S.{0,300}?\s2\.\s+\S+/g, 250)
    || shown(/\b(?:enter (?:to )?(?:confirm|select)|esc to cancel(?![^·]{1,60}·\s*\w+$))\b|\(esc\)/gi, 200)
    || shown(/↑\/↓ navigate\b/gi, 300);
  if (menu) {
    return /\b(trust (this|the files in this) folder|quick safety check|do you trust)\b/i.test(words.slice(-800))
      ? 'the question whether to trust its folder' : 'an approval';
  }
  if (shown(/\[y\/n\]|\(y\/n\)/gi, 200)) return 'a yes or no';
  if (shown(/\b(?:do you want to (?:proceed|make this edit|create|allow|run|overwrite)|would you like to (?:run|make|apply|allow|proceed)|allow (?:this|command|once|always)\b|requires? (?:your )?approval|press enter to (?:confirm|continue))/gi, 250)) {
    return 'an approval';
  }
  return undefined;
}

export interface ScreenChoice {
  n: number;
  label: string;
  /** The CLI marks it as the one chosen now (an arrow before it). */
  chosen: boolean;
}

/**
 * The question at the bottom of a terminal's visible rows (as an xterm buffer gives them): its
 * last lines with something on them, without the frame drawn around it, and the numbered choices
 * among them ("❯ 1. Yes", "2. No"). The choices are buttons of their own, so `lines` is only the
 * question above them.
 */
export function screenQuestion(rows: string[]): { lines: string[]; options: ScreenChoice[] } {
  const lines = rows.map(r => r.replace(/^\s*[│┃║|]\s?|\s*[│┃║|]\s*$/g, '').replace(/\s+$/, ''))
    .filter(r => !/^[\s╭╮╰╯─━═┌┐└┘┏┓┗┛▔▁-]+$/.test(r) || !r.trim());
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  const tail = lines.slice(-16);
  while (tail.length && !tail[0]!.trim()) tail.shift();
  const indent = Math.min(...tail.filter(l => l.trim()).map(l => l.match(/^ */)![0].length));
  const shown = tail.map(l => l.slice(Number.isFinite(indent) ? indent : 0));
  // The last run of choices numbered from 1, and the line the first of them is on.
  let options: ScreenChoice[] = [];
  let from = -1;
  shown.forEach((line, i) => {
    const m = line.match(/^\s*([❯›>▶●*]\s*)?(\d{1,2})[.)]\s+(\S.*?)\s*$/);
    if (!m) return;
    const n = Number(m[2]);
    if (n === 1) { options = []; from = i; }
    if (n === options.length + 1) options.push({ n, label: m[3]!, chosen: !!m[1] });
  });
  const question = options.length > 1 ? shown.slice(0, from) : shown;
  while (question.length && !question.at(-1)!.trim()) question.pop();
  return { lines: question, options: options.length > 1 ? options : [] };
}
