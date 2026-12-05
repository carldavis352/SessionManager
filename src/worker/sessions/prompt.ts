// Typing a prompt into a CLI's terminal and pressing Enter at the right moment. Nothing here holds
// up other sessions: it waits on timers, and the terminal's own input is never queued behind it.
import type { PromptSource } from '../../shared/protocol/index.ts';
import { isTerminal } from '../../shared/protocol/index.ts';
import { plainScreen, waitingForKey } from '../../shared/screen.ts';
import type { Live } from './live.ts';
import type { PtyProcess } from './pty.ts';

export interface PromptTiming {
  /** A CLI counts as ready for typed input after this much output silence. */
  readyQuietMs: number;
  /** How long a CLI is given per character typed before the Enter (Windows passes typing on slowly). */
  typedMsPerChar: number;
  /** How long after Enter it is pressed again if nothing reached the conversation (0: never). */
  enterAgainMs: number;
}

/** The timing from a session manager's options, with each platform's defaults. */
export const promptTiming = (o: Partial<PromptTiming>): PromptTiming => ({
  readyQuietMs: o.readyQuietMs ?? 1_200,
  typedMsPerChar: o.typedMsPerChar ?? (process.platform === 'win32' ? 1.2 : 0),
  enterAgainMs: o.enterAgainMs ?? (process.platform === 'win32' ? 5_000 : 0),
});

/** Whether the screen waits for a key (an approval, a yes or no): typed there, a prompt's Enter would answer it. */
export const asksForKey = (live: Live): boolean => !!waitingForKey(plainScreen(live.out.recent(65_536), 60));

/** Resolves once the session has written something and been quiet after it, or has ended. */
export function quietAgain(live: Live, quietMs: number): Promise<void> {
  const since = Date.now();
  return new Promise(resolve => {
    const timer = setInterval(() => {
      if (live.pty && !(live.outputAt > since && Date.now() - live.outputAt >= quietMs)) return;
      clearInterval(timer);
      resolve();
    }, Math.min(500, quietMs));
  });
}

/**
 * Resolves once a prompt of `length` characters typed at `typedAt` has had time to go in (150 ms at
 * the least) and the session has shown something since and been quiet a while; at the latest a
 * while after that, longer for a longer prompt.
 */
function echoed(live: Live, typedAt: number, length: number, timing: PromptTiming): Promise<void> {
  const settle = Math.min(800, timing.readyQuietMs);
  const soonest = typedAt + Math.max(150, length * timing.typedMsPerChar);
  const latest = soonest + 2 * timing.readyQuietMs + Math.ceil(length / 2);
  return new Promise(resolve => {
    const timer = setInterval(() => {
      const now = Date.now();
      if (live.pty && now < latest && !(now >= soonest && live.outputAt > typedAt && now - live.outputAt >= settle)) return;
      clearInterval(timer);
      resolve();
    }, 25);
  });
}

/** What the screen asking for a key makes of a prompt: it is refused, as its Enter would answer that. */
export const WAITS_FOR_KEY = 'The session waits for a key (an approval or a question): answer it in its terminal first.';

/**
 * A prompt as it may be typed: text only. Line breaks become \n; every other control character
 * (Enter's \r, ESC and so every escape sequence, including the one that ends a bracketed paste,
 * and C1 controls) is taken out, so a prompt can never act as keys. Keys go only through input.
 */
export function promptText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

/**
 * Refuses a prompt from a tool that starts with "!": Claude Code and Codex run that as a shell
 * command. The owner may type one in the dashboard.
 */
export function checkPromptSource(text: string, source: PromptSource): void {
  if (source !== 'owner' && /^\s*!/.test(text)) throw new Error('A prompt from a tool may not start with "!", which the CLI would run as a shell command.');
}

/**
 * Types `text` (promptText) and presses Enter once the CLI has settled. While its screen asks for a
 * key (an approval, whether to trust its folder) a prompt is refused, as typed there its Enter would
 * answer that; `whenFree` (the first prompt of a start) waits for it to be answered instead.
 */
export async function typePrompt(live: Live, raw: string, timing: PromptTiming, whenFree = false): Promise<void> {
  const text = promptText(raw);
  // A CLI started again has a new readiness to wait for.
  for (let ready = live.ready; ; ready = live.ready) {
    await ready;
    if (live.ready !== ready) continue;
    if (!live.pty || !asksForKey(live)) break;
    if (!whenFree) throw new Error(WAITS_FOR_KEY);
    await quietAgain(live, timing.readyQuietMs);
  }
  const pty = live.pty;
  if (!pty) throw new Error('Session is not running');
  // An AI CLI gets every prompt as a bracketed paste, so nothing in it is read as a key and a
  // multi-line one is not sent line by line. A shell reads lines: Windows PowerShell does not
  // understand paste, and there each line is meant to be entered; tmux gets paste for several lines.
  if (live.info.provider === 'powershell') pty.write(text.replace(/\n/g, '\r'));
  else if (isTerminal(live.info.provider)) pty.write(text.includes('\n') ? `\x1b[200~${text}\x1b[201~` : text);
  else pty.write(text.length > 1 ? `\x1b[200~${text}\x1b[201~` : text);
  // A CLI still taking in a prompt takes an Enter into it as a new line, so it is pressed once the CLI
  // has had time for its length, shown something since and been quiet a while. A shell reads lines.
  if (isTerminal(live.info.provider)) await new Promise(resolve => setTimeout(resolve, 150));
  else await echoed(live, Date.now(), text.length, timing);
  if (live.pty !== pty) throw new Error('Session is not running');
  pty.write('\r');
  if (!isTerminal(live.info.provider)) enterAgainIfNotTaken(live, pty, timing.enterAgainMs);
}

/**
 * On Windows an Enter can still be taken into the prompt as a new line. If a while later nothing
 * has reached the conversation and the screen asks for no key, Enter is pressed once more; in an
 * empty input box it does nothing.
 */
function enterAgainIfNotTaken(live: Live, pty: PtyProcess, after: number): void {
  if (!after) return;
  const transcript = live.info.transcriptPath;
  const seq = live.log.seq;
  const timer = setTimeout(() => {
    if (live.pty !== pty || live.info.transcriptPath !== transcript || live.log.seq !== seq) return;
    if (asksForKey(live)) return;
    pty.write('\r');
  }, after);
  timer.unref?.();
}
