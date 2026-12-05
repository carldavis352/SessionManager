// A phone's keyboard takes half the screen. Chrome on Android makes the page as tall as what it
// leaves (interactive-widget=resizes-content); Safari on an iPhone slides the page up under it
// instead. So on a touch screen the page is made as tall as the visual viewport and kept where
// that is, and while the keyboard is up, what is neither typed into nor read goes (the stylesheet
// hides it under html.keyboard). The terminal refits to the rest; the chat stays at its latest.
import { $ } from '../lib/dom.ts';
import { touch } from './state.ts';

let roomy = { width: 0, height: 0 }; // the visual viewport without the keyboard, at this width

function typingInto(el: Element | null): boolean {
  if (!el) return false;
  if ((el as HTMLElement).isContentEditable || el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|file|range|color)$/i.test((el as HTMLInputElement).type);
}

function fit(): void {
  const vv = window.visualViewport;
  const root = document.documentElement;
  if (!vv || !touch.matches) {
    root.classList.remove('keyboard', 'typing-prompt');
    root.style.removeProperty('--app-height');
    root.style.removeProperty('--app-top');
    return;
  }
  // Zoomed in with two fingers: what is in view is not what the page has room for.
  if (Math.abs((vv.scale || 1) - 1) > 0.01) return;
  if (Math.abs(vv.width - roomy.width) > 1) roomy = { width: vv.width, height: 0 };
  roomy.height = Math.max(roomy.height, vv.height);
  const focused = document.activeElement;
  const keyboard = typingInto(focused) && roomy.height - vv.height > 120;
  const chat = $('pane-chat');
  const atBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 40;
  root.classList.toggle('keyboard', keyboard);
  root.classList.toggle('typing-prompt', keyboard && focused?.id === 'prompt');
  root.style.setProperty('--app-height', `${Math.round(vv.height)}px`);
  root.style.setProperty('--app-top', `${Math.round(vv.offsetTop)}px`);
  if (atBottom) requestAnimationFrame(() => { chat.scrollTop = chat.scrollHeight; });
}

export function fitKeyboard(): void {
  window.visualViewport?.addEventListener('resize', fit);
  window.visualViewport?.addEventListener('scroll', fit);
  // Focus moves before the keyboard comes or goes; the resize that follows settles it.
  document.addEventListener('focusin', fit);
  document.addEventListener('focusout', () => setTimeout(fit, 0));
  touch.addEventListener('change', fit);
  fit();
}
