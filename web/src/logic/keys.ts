// Keys typed into a session from buttons: the ones a phone's keyboard lacks, and the answers to a
// question its terminal asks. A numbered choice is made as a person would: with the arrow keys
// from the one marked now, then Enter; by its number where none is marked.
import type { ScreenChoice } from '../../../src/shared/screen.ts';

export type KeyName = 'up' | 'down' | 'left' | 'right' | 'enter' | 'esc' | 'tab' | 'shift-tab' | 'ctrl-c';

const PLAIN: Partial<Record<KeyName, string>> = { enter: '\r', esc: '\x1b', tab: '\t', 'shift-tab': '\x1b[Z', 'ctrl-c': '\x03' };
const ARROWS: Partial<Record<KeyName, string>> = { up: 'A', down: 'B', right: 'C', left: 'D' };

/** What a key sends, as a keyboard would: full-screen programs can switch the arrows to their "application" form. */
export function keyData(key: KeyName, applicationCursor: boolean): string {
  const arrow = ARROWS[key];
  if (arrow) return (applicationCursor ? '\x1bO' : '\x1b[') + arrow;
  return PLAIN[key] ?? '';
}

export const isKeyName = (value: string | undefined): value is KeyName =>
  value !== undefined && (value in PLAIN || value in ARROWS);

/** The keys that pick `option` among `options`, each to be typed a moment apart. */
export function chooseKeys(option: ScreenChoice, options: readonly ScreenChoice[], applicationCursor: boolean): string[] {
  const from = options.findIndex(o => o.chosen);
  const to = options.findIndex(o => o.n === option.n);
  if (to < 0) return [];
  if (from < 0) return [String(option.n)];
  const arrow = keyData(to > from ? 'down' : 'up', applicationCursor);
  return [...Array<string>(Math.abs(to - from)).fill(arrow), '\r'];
}

/** A yes or no question with no choices shown: the letter, then Enter. */
export const yesNoKeys = (yes: boolean): string[] => [yes ? 'y' : 'n', '\r'];

/**
 * Text pasted into the terminal, without control characters (C0 and C1, Escape among them) but
 * tabs and line breaks: pasted text cannot end a bracketed paste early or press keys.
 */
export const cleanPaste = (text: string): string => text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '');
