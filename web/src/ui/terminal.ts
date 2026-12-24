// The session's terminal: xterm with its WebGL renderer (the DOM one where WebGL is missing or its
// context is lost). Output is collected and written once per animation frame, however many frames
// the manager sends in it. The terminal is fitted to its pane as the window changes, but the
// session is told its new size only once the resizing has settled, and only when it changed:
// every resize makes a full-screen CLI redraw.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import type { ScreenChoice } from '../../../src/shared/screen.ts';
import { screenQuestion } from '../../../src/shared/screen.ts';
import { $ } from '../lib/dom.ts';
import { app, current, deviceOf, narrow, online } from '../app/state.ts';
import { send } from '../app/socket.ts';
import { copyText } from '../lib/copy.ts';
import { nav } from '../app/nav.ts';
import { touchScroll } from './termtouch.ts';
import { installAttrShim } from '../views/repos/cspattrs.ts';
import { isQueryReply } from '../../../src/shared/termqueries.ts';
import { cleanPaste } from '../logic/keys.ts';

const RESIZE_SETTLE_MS = 200;

const container = $('terminal');
const term = new Terminal({
  // Smaller on a phone, where a CLI's layout needs every column it can get.
  fontSize: narrow.matches ? 11 : 13,
  fontFamily: '"Cascadia Mono", Consolas, Menlo, "DejaVu Sans Mono", monospace',
  cursorBlink: true,
  scrollback: 5000,
  allowProposedApi: false,
  theme: { background: getComputedStyle(document.documentElement).getPropertyValue('--term-bg').trim() || '#16181d' },
});
const fit = new FitAddon();
term.loadAddon(fit);
term.open(container);

let renderer: 'webgl' | 'dom' = 'dom';
function useWebgl(): void {
  try {
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => {
      // The GPU took it back (a driver reset, too many contexts): the DOM renderer carries on.
      webgl.dispose();
      renderer = 'dom';
      installAttrShim();
    });
    term.loadAddon(webgl);
    renderer = 'webgl';
  } catch {
    renderer = 'dom';
    installAttrShim();
  }
}
useWebgl();

// ---- Output, a frame at a time ----

let queued: string[] = [];
let frame = 0;
const drawnListeners: (() => void)[] = [];

function flush(): void {
  frame = 0;
  if (!queued.length) return;
  const data = queued.length === 1 ? queued[0]! : queued.join('');
  queued = [];
  term.write(data, () => { for (const listener of drawnListeners) listener(); });
}

export function writeOutput(data: string): void {
  queued.push(data);
  frame ||= requestAnimationFrame(flush);
}

/** A screen drawn from scratch: at the size it was drawn for, then fitted to this window. */
export function writeSnapshot(data: string, cols?: number, rows?: number): void {
  cancelAnimationFrame(frame);
  frame = 0;
  queued = [];
  term.reset();
  if (cols && rows && cols > 1 && rows > 1) term.resize(cols, rows);
  // The manager does not know the size (it restarted): it is told again, though this page's is the same.
  else sentSize = '';
  // What the terminal says while drawing it again (answers to old queries) is not typed anywhere.
  replaying++;
  term.write(data, () => {
    replaying = Math.max(0, replaying - 1);
    requestAnimationFrame(fitNow);
    for (const listener of drawnListeners) listener();
  });
}

/** Called after output has been drawn (to read a question off the screen). */
export const onDrawn = (listener: () => void): void => { drawnListeners.push(listener); };

/** Another session: nothing of the last one stays. A terminal on Windows redraws its whole screen when resized. */
export function resetTerminal(windows: boolean): void {
  cancelAnimationFrame(frame);
  frame = 0;
  queued = [];
  term.reset();
  term.options.windowsPty = windows ? { backend: 'conpty', buildNumber: 22621 } : {};
  sentSize = '';
}

// ---- Typing ----

const canType = () => {
  const s = current();
  return !!s && s.status === 'running' && !s.external && online(s);
};

export function typeKeys(data: string): void {
  const s = current();
  if (s && canType()) send({ type: 'input', sessionId: s.id, data });
}

/** Snapshots being drawn: anything the terminal types meanwhile answers what was asked long ago. */
let replaying = 0;
/** The owner is at this terminal: the page in sight, the window focused, the terminal with the keyboard. */
const atTerminal = () => document.visibilityState === 'visible' && document.hasFocus() && container.contains(document.activeElement);

const typedListeners: ((data: string) => void)[] = [];
term.onData(data => {
  if (replaying > 0) return;
  // Answers to a CLI's live queries come only from the page the owner is at: every other page
  // showing the session would answer too, into it.
  if (isQueryReply(data) && !atTerminal()) return;
  typeKeys(data);
  for (const l of typedListeners) l(data);
});
/** Called with what is typed into the terminal (Enter sends what was put in the CLI's input line). */
export const onTyped = (listener: (data: string) => void): void => { typedListeners.push(listener); };

// Ctrl+C copies when text is selected and interrupts otherwise, as desktop terminals do; Ctrl+Shift+C
// always copies. Ctrl+V is left to the browser, whose paste the terminal then types in.
term.attachCustomKeyEventHandler(event => {
  if (event.type !== 'keydown' || !event.ctrlKey || event.altKey) return true;
  const key = event.key.toLowerCase();
  if (key === 'v') return false;
  if (key !== 'c') return true;
  if (!term.hasSelection()) {
    if (event.shiftKey) event.preventDefault();
    return !event.shiftKey;
  }
  void copyText(term.getSelection()).then(done => nav.notice(done ? 'Copied.' : 'This browser would not copy. Use Copy text instead.'));
  term.clearSelection();
  event.preventDefault();
  return false;
});

export const applicationCursor = (): boolean => term.modes.applicationCursorKeysMode;

// Pasted text goes in as text: control characters (an Escape, or the end of a bracketed paste
// that would let the rest run as keys) are taken out first. Pictures and files go to the prompt box.
container.addEventListener('paste', event => {
  if (event.clipboardData?.files.length) return;
  const text = event.clipboardData?.getData('text/plain') ?? '';
  event.preventDefault();
  event.stopPropagation();
  if (text) term.paste(cleanPaste(text));
}, true);

// ---- Size ----

let sentSize = '';
let resizeTimer: ReturnType<typeof setTimeout> | undefined;
let fitFrame = 0;

const shown = () => app.selected !== null && app.tab === 'terminal' && !$('session').hidden && container.clientWidth > 0;

/** Fits the terminal to its pane now; tells the session once the size has settled. */
function fitNow(): void {
  fitFrame = 0;
  if (!shown()) return;
  try { fit.fit(); } catch { return; }
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const s = current();
    const size = `${s?.id}:${term.cols}x${term.rows}`;
    if (!s || s.status !== 'running' || s.external || size === sentSize) return;
    sentSize = size;
    send({ type: 'resize', sessionId: s.id, cols: term.cols, rows: term.rows });
  }, RESIZE_SETTLE_MS);
}

export function fitSoon(): void {
  fitFrame ||= requestAnimationFrame(fitNow);
}
new ResizeObserver(fitSoon).observe($('pane-terminal'));

/** The size a new session's terminal should start with, to fit this window. */
export function proposedSize(): { cols?: number; rows?: number } {
  const dims = fit.proposeDimensions();
  return dims && dims.cols > 1 && dims.rows > 1 ? { cols: dims.cols, rows: dims.rows } : {};
}

// ---- Reading it ----

/** Everything the terminal holds, as plain lines; wrapped lines are joined back together. */
export function terminalText(): string {
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buffer.length; i++) {
    const line = buffer.getLine(i);
    if (!line) continue;
    const text = line.translateToString(true);
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  return lines.join('\n');
}

/** The question at the bottom of the visible screen and its numbered choices. */
export function questionOnScreen(): { lines: string[]; options: ScreenChoice[] } {
  const buffer = term.buffer.active;
  const rows: string[] = [];
  for (let i = 0; i < term.rows; i++) rows.push(buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? '');
  return screenQuestion(rows);
}

// ---- Scrolling ----

/** A CLI that draws its own full screen keeps the history itself and expects wheel steps instead. */
const cliScrolls = () => term.modes.mouseTrackingMode !== 'none' || term.buffer.active.type !== 'normal';

/** Scrolls by whole lines (negative: earlier): the terminal's own history, or wheel steps for the CLI. */
export function scrollTerminal(lines: number): void {
  if (!cliScrolls()) return term.scrollLines(lines);
  const screen = container.querySelector('.xterm-screen');
  if (!screen) return;
  const box = screen.getBoundingClientRect();
  for (let i = 0; i < Math.abs(lines); i++) {
    screen.dispatchEvent(new WheelEvent('wheel', {
      deltaY: Math.sign(lines), deltaMode: WheelEvent.DOM_DELTA_LINE,
      clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true, cancelable: true,
    }));
  }
}

/** A page up or down: most of a screen; half of one where the CLI scrolls (how far a step goes is up to it). */
export function scrollPage(direction: number): void {
  const lines = cliScrolls() ? Math.round(term.rows / 2) : term.rows - 2;
  scrollTerminal(direction * Math.max(lines, 1));
}

export const scrollToBottom = (): void => term.scrollToBottom();
export const focusTerminal = (): void => term.focus();
export const rendererName = (): string => renderer;

touchScroll($('pane-terminal'), scrollTerminal, () => (container.querySelector('.xterm-screen')?.clientHeight ?? 0) / Math.max(term.rows, 1));

/** Whether the session open is on Windows (its terminal redraws when resized). */
export const onWindows = (): boolean => deviceOf(current())?.platform === 'win32';
