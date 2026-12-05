// Typing a prompt into a CLI's terminal and pressing Enter at the right moment. Nothing here holds
// up other sessions: it waits on timers, and the terminal's own input is never queued behind it.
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

/**
 * Types `text` and presses Enter once the CLI has settled. `whenFree`: wait while its screen asks
 * for a key first (whether to trust its folder, say), as typed there its Enter would answer that.
 */
export async function typePrompt(live: Live, text: string, timing: PromptTiming, whenFree = false): Promise<void> {
  // A CLI started again has a new readiness to wait for.
  for (let ready = live.ready; ; ready = live.ready) {
    await ready;
    if (live.ready !== ready) continue;
    if (!whenFree || !live.pty || !asksForKey(live)) break;
    await quietAgain(live, timing.readyQuietMs);
  }
  const pty = live.pty;
  if (!pty) throw new Error('Session is not running');
  // Bracketed paste keeps a multi-line prompt from being sent line by line and gets a long one taken
  // in at once. Windows PowerShell does not understand it, and there each line is meant to be entered.
  if (live.info.provider === 'powershell') pty.write(text.replace(/\r?\n/g, '\r'));
  else pty.write(text.includes('\n') || text.length > 200 ? `\x1b[200~${text}\x1b[201~` : text);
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
