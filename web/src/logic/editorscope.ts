// Where the CSP shims (views/repos/cspstyles.ts, cspattrs.ts) act: only on what the editor (Monaco)
// and the terminal (xterm) make. Everything else in the page keeps the browser's own behaviour, and
// so the page's Content-Security-Policy applies to it unchanged. Pure: the DOM is read by the
// shims, and these decide from what they read.

/**
 * The editor's own containers (its editors, and the menus, hovers and widgets it puts elsewhere)
 * and the terminal's (its element, and the page's place for it).
 */
export const EDITOR_SELECTOR = [
  '.monaco-editor', '.monaco-diff-editor', '.context-view', '.monaco-menu-container', '.monaco-hover', '.overflowingContentWidgets', '[data-editor-host]',
  '.xterm', '[data-terminal-host]',
].join(', ');

/**
 * Markup given to innerHTML or insertAdjacentHTML is parsed apart (its styles put back through
 * CSSOM) only when it has style attributes, and only for an element inside the editor or one not in
 * the page yet (the editor builds its widgets that way before adding them; the page's own code never
 * sets markup). An element in the page elsewhere keeps the browser's behaviour.
 */
export function rewritesMarkup(at: { connected: boolean; inEditor: boolean; styled: boolean; contextual: boolean }): boolean {
  return (at.inEditor || !at.connected) && at.styled && !at.contextual;
}

/**
 * setAttribute('style', …) becomes style.cssText for an element the editor is making (not in the
 * page yet) or one inside it; an element in the page elsewhere keeps the browser's behaviour.
 */
export function rewritesStyleAttribute(at: { connected: boolean; inEditor: boolean }): boolean {
  return !at.connected || at.inEditor;
}

/**
 * Where a <style> element is being added: the document's head, inside the editor (or a shadow
 * root whose host is), or anywhere else.
 */
export type StyleTarget = 'head' | 'editor' | 'other';

/**
 * A <style> is kept out of the document (its rules adopted as a constructed sheet) when it is the
 * editor's: added inside the editor, or added to the head as the editor makes its stylesheets
 * (media "screen", type "text/css"). One with a nonce, or added anywhere else, goes the native way.
 */
export function takesStyleElement(style: { nonce: boolean; target: StyleTarget; media: string; type: string }): boolean {
  if (style.nonce) return false;
  if (style.target === 'editor') return true;
  return style.target === 'head' && style.media === 'screen' && style.type.toLowerCase() === 'text/css';
}
