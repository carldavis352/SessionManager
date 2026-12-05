// A menu of what can be done, in place of a row of buttons: from the bottom of the screen on a
// phone, in the middle elsewhere. Built each time it opens.
import { $, h } from '../lib/dom.ts';

export interface MenuItem {
  label: string;
  act: () => void;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
}

let wired = false;

function wire(sheet: HTMLDialogElement): void {
  if (wired) return;
  wired = true;
  $('menu-cancel').addEventListener('click', () => sheet.close());
  // A tap beside it closes it.
  sheet.addEventListener('click', event => {
    const box = sheet.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) sheet.close();
  });
}

export function openMenu(title: string, items: (MenuItem | null | undefined | false)[]): void {
  const sheet = $<HTMLDialogElement>('menu-sheet');
  wire(sheet);
  $('menu-title').textContent = title;
  $('menu-items').replaceChildren(...items.filter((i): i is MenuItem => !!i).map(item => h('button', {
    type: 'button', className: `menu-item${item.danger ? ' danger' : ''}`, disabled: !!item.disabled,
    on: { click: event => { event.stopPropagation(); sheet.close(); item.act(); } },
  }, h('span', { className: 'menu-label', textContent: item.label }), item.hint ? h('span', { className: 'menu-hint', textContent: item.hint }) : null)));
  if (!sheet.open) sheet.showModal();
}

/** A button of the page as a menu item, as it is now: there and usable, or not at all. */
export function asItem(button: HTMLButtonElement | null | undefined, extra: Partial<MenuItem> = {}): MenuItem | null {
  if (!button || button.hidden || button.disabled) return null;
  return { label: button.textContent?.trim() ?? '', act: () => button.click(), ...extra };
}
