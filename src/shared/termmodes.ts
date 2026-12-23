// Terminal modes: a CLI switches its terminal into a mode once (its own screen, mouse reports,
// bracketed paste, application cursor keys) and expects it to stay that way. Live, it does. A page
// that opens the session later is sent only the latest output (a bounded tail), which no longer has
// those switches in it: it would draw a full-screen CLI on the wrong screen, and its mouse wheel and
// swipes would never reach the CLI. So whoever keeps a session's output follows the modes as they
// change and puts the ones that are on in front of a snapshot.
// Every pattern is bounded: output from a session is never trusted to be well-formed.

/** DEC private modes followed: those a page must have to draw and use a CLI's screen. */
const FOLLOWED = new Set([
  1, // application cursor keys
  25, // cursor shown (on by default)
  47, 1047, 1049, // the alternate screen
  1000, 1002, 1003, // mouse reports: clicks, drags, every move
  1004, // focus in and out
  1005, 1006, 1015, 1016, // how mouse reports are written
  2004, // bracketed paste
]);
const ALT_SCREEN = [1049, 1047, 47];
const ON_BY_DEFAULT = new Set([25]);

/** DECSET / DECRST (one or several modes), RIS, DECSTR, and the keypad modes. */
const SWITCHES = /\x1b\[\?([\d;]{1,48})([hl])|\x1bc|\x1b\[!p|\x1b([=>])/g;
/** Kept from one piece of output to the next: a switch can be cut in two. */
const CARRY = 64;

export class TermModes {
  /** Modes that differ from a fresh terminal: on (true) or off (false). */
  private modes = new Map<number, boolean>();
  private keypad = false;
  private carry = '';

  /** Follows the modes in a piece of output, in order. */
  feed(data: string): void {
    if (!data) return;
    const text = this.carry + data;
    this.carry = text.length > CARRY ? text.slice(-CARRY) : text;
    if (!text.includes('\x1b')) return;
    for (const m of text.matchAll(SWITCHES)) {
      if (m[1] !== undefined) {
        const on = m[2] === 'h';
        for (const part of m[1].split(';')) {
          const mode = Number(part);
          if (!FOLLOWED.has(mode)) continue;
          if (on === ON_BY_DEFAULT.has(mode)) this.modes.delete(mode);
          else this.modes.set(mode, on);
        }
      } else if (m[3] !== undefined) {
        this.keypad = m[3] === '=';
      } else {
        this.reset();
      }
    }
  }

  /** As a fresh terminal (the CLI was started again, or reset its terminal). */
  reset(): void {
    this.modes.clear();
    this.keypad = false;
  }

  /** Whether the CLI is drawing on its own (alternate) screen. */
  get altScreen(): boolean {
    return ALT_SCREEN.some(mode => this.modes.get(mode) === true);
  }

  /**
   * What puts a fresh terminal in the same modes: the alternate screen first (what follows is
   * drawn on it), then the rest. Empty for a CLI that changed nothing.
   */
  prefix(): string {
    const parts: string[] = [];
    const alt = ALT_SCREEN.find(mode => this.modes.get(mode) === true);
    if (alt !== undefined) parts.push(`\x1b[?${alt}h`);
    for (const [mode, on] of this.modes) {
      if (ALT_SCREEN.includes(mode)) continue;
      parts.push(`\x1b[?${mode}${on ? 'h' : 'l'}`);
    }
    if (this.keypad) parts.push('\x1b=');
    return parts.join('');
  }
}
