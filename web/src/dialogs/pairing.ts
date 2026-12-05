// Access → Computers → Add a computer: makes a pairing code (good once, for 15 minutes) and shows
// it with the exact command that joins a computer on Windows, Linux or macOS. The code is shown
// while the dialog is open and forgotten when it closes; the manager keeps only its hash.
import { joinCommands } from '../../../src/shared/pairing.ts';
import { api } from '../lib/api.ts';
import { copyButton } from '../lib/copy.ts';
import { h } from '../lib/dom.ts';
import { hint } from '../ui/dialog.ts';

interface Made {
  code: string;
  name?: string;
  expiresAt: string;
}

export interface PairingPart {
  element: HTMLElement;
  /** Drops the code shown, from memory and from the page. */
  forget(): void;
}

function copyable(text: string): HTMLElement {
  return h('div', { className: 'ac-copyable' }, h('pre', { className: 'ac-code', textContent: text }), copyButton(() => text, 'Copy', undefined, ''));
}

function shown(made: Made, done: () => void): HTMLElement[] {
  const commands = joinCommands(location.origin, made.code, made.name);
  const until = new Date(made.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const finished = h('button', { type: 'button', textContent: 'Done' });
  finished.addEventListener('click', done);
  return [
    hint(`Good once, until ${until}. Whoever has it can join a computer, so pass it on privately.`, 'hint attention'),
    h('div', { className: 'ac-copyable' }, h('code', { className: 'ac-code', textContent: made.code }), copyButton(() => made.code, 'Copy', undefined, '')),
    h('div', { className: 'ac-setups' },
      h('details', { open: true }, h('summary', { textContent: 'Windows' }),
        hint('Run the Session Manager installer, choose Worker, and enter this address and the code. Or, with it installed, in a terminal:'),
        copyable(location.origin), copyable(commands.windows)),
      h('details', {}, h('summary', { textContent: 'Linux or Raspberry Pi' }),
        hint('In a terminal on that computer (it needs Node.js 24; the script says how to get it). Read the script before running it.'),
        copyable(commands.linux)),
      h('details', {}, h('summary', { textContent: 'macOS' }),
        hint('In Terminal on that Mac (it needs Node.js 24, from Homebrew or nvm).'),
        copyable(commands.macos))),
    h('div', { className: 'ac-actions' }, finished),
  ];
}

/** The "Add a computer" control; `error` shows a problem in the dialog (none: clears it). */
export function pairingPart(error: (message?: string) => void): PairingPart {
  const name = h('input', { maxLength: 40, autocomplete: 'off', placeholder: 'Its name, e.g. pi-kitchen (optional)', attrs: { 'aria-label': 'Its name' } });
  const add = h('button', { type: 'button', textContent: 'Add a computer' });
  const box = h('div', { className: 'ac-made', hidden: true });
  const forget = () => {
    box.replaceChildren();
    box.hidden = true;
  };
  add.addEventListener('click', async () => {
    error();
    try {
      const made = await api<Made>('POST', '/api/access/pairing', name.value.trim() ? { name: name.value.trim() } : {});
      name.value = '';
      box.replaceChildren(...shown(made, forget));
      box.hidden = false;
    } catch (e) {
      error((e as Error).message);
    }
  });
  name.addEventListener('enter', () => add.click());
  return { element: h('div', {}, h('div', { className: 'ac-make' }, name, add), box), forget };
}
