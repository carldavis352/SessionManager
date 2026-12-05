// Dialogs, built when first opened: a heading, what goes in it, a line for what went wrong, and its
// buttons (Cancel, and the one that does it). Enter in a text box presses that one rather than
// Cancel. Also the button that asks once more before it acts.
import type { Child } from '../lib/dom.ts';
import { h } from '../lib/dom.ts';

export interface DialogOptions {
  id: string;
  title: string;
  className?: string;
  /** The button that does it; none for a dialog that only shows something. */
  submit?: string;
  /** The button that closes it. */
  cancel?: string;
  /** Called on submit; the dialog closes unless it returns false or throws (the error is shown). */
  onSubmit?: () => Promise<boolean | void> | boolean | void;
}

export interface Dialog {
  dialog: HTMLDialogElement;
  form: HTMLFormElement;
  heading: HTMLHeadingElement;
  /** Where the dialog's own content goes. */
  body: HTMLElement;
  /** Buttons put before Cancel. */
  extra: HTMLElement;
  submit?: HTMLButtonElement;
  error(message?: string): void;
  open(): void;
  close(): void;
}

export function makeDialog(o: DialogOptions, ...content: Child[]): Dialog {
  const errorLine = h('p', { className: 'error', hidden: true, attrs: { role: 'alert' } });
  const heading = h('h2', { textContent: o.title });
  const body = h('div', { className: 'dialog-body' }, ...content);
  const extra = h('span', { className: 'dialog-extra' });
  const submit = o.submit ? h('button', { type: 'submit', value: 'go', className: 'primary', textContent: o.submit }) : undefined;
  const cancel = h('button', { type: 'submit', value: 'cancel', formNoValidate: true, textContent: o.cancel ?? (o.submit ? 'Cancel' : 'Close') });
  const form = h('form', { method: 'dialog' }, heading, body, errorLine, h('div', { className: 'dialog-actions' }, extra, cancel, submit));
  const dialog = h('dialog', { id: o.id, className: o.className ?? '' }, form);
  const error = (message?: string) => {
    errorLine.textContent = message ?? '';
    errorLine.hidden = !message;
  };
  form.addEventListener('submit', async event => {
    if ((event.submitter as HTMLButtonElement | null)?.value !== 'go' || !o.onSubmit) return;
    event.preventDefault();
    if (submit) submit.disabled = true;
    error();
    try {
      if ((await o.onSubmit()) !== false) dialog.close();
    } catch (e) {
      error((e as Error).message);
    } finally {
      if (submit) submit.disabled = false;
    }
  });
  // Enter in a one-line box does what the dialog is for (the form's own Enter would press Cancel, its first button).
  form.addEventListener('keydown', event => {
    const target = event.target as HTMLElement;
    if (event.key !== 'Enter' || target.tagName !== 'INPUT' || (target as HTMLInputElement).type === 'checkbox') return;
    event.preventDefault();
    if (submit && !target.dataset.enter) form.requestSubmit(submit);
    else target.dispatchEvent(new CustomEvent('enter'));
  });
  document.body.append(dialog);
  return {
    dialog, form, heading, body, extra, submit, error,
    open: () => { error(); if (!dialog.open) dialog.showModal(); },
    close: () => dialog.close(),
  };
}

/** Made the first time it is asked for. */
export function lazy<T>(make: () => T): () => T {
  let made: T | undefined;
  return () => (made ??= make());
}

/**
 * A button that asks once more before it acts: the first press changes its words, the second (within
 * a few seconds) does it.
 */
export function sureButton(label: string, sure: string, act: () => unknown, className = ''): HTMLButtonElement {
  const button = h('button', { type: 'button', className, textContent: label });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reset = () => {
    clearTimeout(timer);
    button.dataset.sure = '';
    button.textContent = label;
    button.classList.remove('danger');
  };
  button.addEventListener('click', async () => {
    if (button.dataset.sure !== '1') {
      button.dataset.sure = '1';
      button.textContent = sure;
      button.classList.add('danger');
      timer = setTimeout(reset, 3000);
      return;
    }
    reset();
    button.disabled = true;
    try { await act(); } finally { button.disabled = false; }
  });
  return button;
}

/** A labelled field: the words, then the box. */
export const field = (label: string, control: HTMLElement, className = ''): HTMLLabelElement => h('label', { className }, label, control);

/** A check box with its words. */
export function check(label: string, checked = false): { label: HTMLLabelElement; box: HTMLInputElement } {
  const box = h('input', { type: 'checkbox', checked });
  return { label: h('label', { className: 'check' }, box, ` ${label}`), box };
}

export const hint = (text = '', className = 'hint'): HTMLParagraphElement => h('p', { className, textContent: text });
