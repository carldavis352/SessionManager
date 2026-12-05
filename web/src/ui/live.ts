// What is going on now, under the conversation. At work: a line that says so. Waiting for the owner
// to press a key (an approval, a yes or no): the question as its terminal shows it, with its
// choices to tap and the keys a menu needs, so it is answered from Chat (what a phone opens)
// without going to the terminal. The terminal holds the screen whichever tab is showing.
import type { ScreenChoice } from '../../../src/shared/screen.ts';
import { $, h, show } from '../lib/dom.ts';
import type { KeyName } from '../logic/keys.ts';
import { chooseKeys, keyData, yesNoKeys } from '../logic/keys.ts';
import { isTerminal } from '../logic/sessions.ts';
import { app, current, online, status } from '../app/state.ts';
import { send } from '../app/socket.ts';
import { applicationCursor, onDrawn, questionOnScreen } from './terminal.ts';

const box = $('chat-live');
let shownKey = '';

/** Types keys into the session one at a time, a moment apart: a CLI reading several at once can take them as one. */
export function pressKeys(keys: string[]): void {
  const s = current();
  if (!s || s.status !== 'running' || s.external || !online(s)) return;
  keys.forEach((data, i) => setTimeout(() => {
    if (app.selected === s.id) send({ type: 'input', sessionId: s.id, data });
  }, i * 80));
}

const button = (text: string, act: () => void, className = '', label?: string) =>
  h('button', { type: 'button', className, textContent: text, attrs: { 'aria-label': label }, on: { click: act } });

function choiceButtons(options: ScreenChoice[]): HTMLButtonElement[] {
  return options.map(o => button(`${o.n}. ${o.label}`, () => pressKeys(chooseKeys(o, options, applicationCursor())), o.chosen ? 'chosen' : ''));
}

/** Draws it again where what it shows changed. `toTerminal` goes to the Terminal tab. */
export function renderLive(toTerminal: () => void): void {
  const s = current();
  const [cls] = s ? status(s) : [];
  if (!s || s.external || isTerminal(s.provider) || (cls !== 'asking' && cls !== 'working') || app.tab !== 'chat') {
    if (shownKey) { show(box, false); box.replaceChildren(); shownKey = ''; }
    return;
  }
  const question = cls === 'asking' ? questionOnScreen() : null;
  const key = JSON.stringify([s.id, cls, s.asking, question]);
  if (key === shownKey) return;
  shownKey = key;
  const pane = $('pane-chat');
  const atBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 60;
  show(box, true);
  if (!question) {
    box.replaceChildren(h('div', { className: 'live-working' }, h('span', { className: 'spinner' }), h('span', { textContent: 'Working…' })));
  } else {
    const yesNo = s.asking === 'a yes or no' && !question.options.length;
    const choices = yesNo ? [button('Yes', () => pressKeys(yesNoKeys(true))), button('No', () => pressKeys(yesNoKeys(false)))] : choiceButtons(question.options);
    const keys = ([['up', '↑', 'Up'], ['down', '↓', 'Down'], ['enter', 'Enter', 'Enter'], ['esc', 'Esc', 'Esc']] as [KeyName, string, string][])
      .map(([k, text, label]) => button(text, () => pressKeys([keyData(k, applicationCursor())]), 'subtle', label));
    box.replaceChildren(h('div', { className: 'live-asking' },
      h('p', { className: 'live-head', textContent: `Waiting for you: ${s.asking}` }),
      question.lines.some(l => l.trim()) ? h('pre', { className: 'live-screen', textContent: question.lines.join('\n') }) : null,
      choices.length ? h('div', { className: 'live-choices' }, ...choices) : null,
      h('div', { className: 'live-keys' }, ...keys, button('Terminal', toTerminal, 'subtle'))));
  }
  if (atBottom) pane.scrollTop = pane.scrollHeight;
}

/** Read again once output is drawn while it asks (the question changes as the arrows move). */
export function watchLive(toTerminal: () => void): void {
  let soon = 0;
  onDrawn(() => {
    if (soon || !current()?.asking || app.tab !== 'chat') return;
    soon = requestAnimationFrame(() => { soon = 0; renderLive(toTerminal); });
  });
}

export const forgetLive = (): void => { shownKey = ''; };
