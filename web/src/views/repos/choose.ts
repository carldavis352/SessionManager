// A question with a few answers, for the Repos view: discard unsaved edits, write over a file that
// changed on the device, throw changes away. Resolves to the value of the button pressed, or
// "cancel" (Esc, or Cancel).
import { h } from '../../lib/dom.ts';
import { lazy } from '../../ui/dialog.ts';

export interface Answer { value: string; label: string; className?: string }

const parts = lazy(() => {
  const heading = h('h2');
  const text = h('p', { className: 'choose-text' });
  const buttons = h('div', { className: 'dialog-actions' });
  const form = h('form', { method: 'dialog' }, heading, text, buttons);
  const dialog = h('dialog', { id: 'repo-choose-dialog', className: 'choose-dialog' }, form);
  document.body.append(dialog);
  return { dialog, heading, text, buttons };
});

export function choose(title: string, text: string, answers: Answer[]): Promise<string> {
  const p = parts();
  p.heading.textContent = title;
  p.text.textContent = text;
  p.buttons.replaceChildren(h('button', { type: 'submit', value: 'cancel', textContent: 'Cancel' }),
    ...answers.map(a => h('button', { type: 'submit', value: a.value, textContent: a.label, className: a.className ?? '' })));
  return new Promise(resolve => {
    p.dialog.returnValue = 'cancel';
    p.dialog.addEventListener('close', () => resolve(p.dialog.returnValue || 'cancel'), { once: true });
    p.dialog.showModal();
    // The last answer is the one meant; Enter takes it, not Cancel.
    (p.buttons.lastElementChild as HTMLButtonElement | null)?.focus();
  });
}
