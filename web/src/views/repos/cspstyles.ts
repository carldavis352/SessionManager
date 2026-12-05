// The page's Content-Security-Policy allows stylesheets from the manager only (style-src 'self'):
// a <style> element with text in it is refused, and the browser says so in the console. The
// editor (Monaco) makes such elements as it runs, for its themes and decorations. This puts them
// where the policy allows them: each <style> the page would add (without a nonce) is kept out of
// the document, in a holder of its own that no browser applies or checks, and its text goes into
// a constructed stylesheet adopted by the document (or the shadow root it was meant for), which
// the policy does not cover. Its `sheet` is that constructed sheet, so rules inserted one by one
// land there too. Removing the element takes its sheet away again. Only the editor's own <style>
// elements are taken (logic/editorscope.ts); every other one goes the browser's way, checked by the
// policy as before. Style attributes and markup (cspattrs.ts) are rewritten only once the editor
// or the terminal's DOM drawing needs it, not from the page's first load.

import { EDITOR_SELECTOR, takesStyleElement } from '../../logic/editorscope.ts';
import type { StyleTarget } from '../../logic/editorscope.ts';

interface Mirror { sheet: CSSStyleSheet; root: Document | ShadowRoot; fromText: boolean }

const mirrors = new WeakMap<HTMLStyleElement, Mirror>();
let installed = false;

const supported = () => typeof CSSStyleSheet !== 'undefined' && 'replaceSync' in CSSStyleSheet.prototype && 'adoptedStyleSheets' in Document.prototype;

/**
 * The document or shadow root an element added to `parent` would belong to. One the editor or the
 * terminal is still building (not in the page yet) goes into this document when it is put there.
 */
function rootOf(parent: Node): Document | ShadowRoot | undefined {
  const root = parent.getRootNode();
  if (root instanceof Document || root instanceof ShadowRoot) return root;
  return parent instanceof Element && parent.closest(EDITOR_SELECTOR) ? document : undefined;
}

function adopt(root: Document | ShadowRoot, sheet: CSSStyleSheet): void {
  if (!root.adoptedStyleSheets.includes(sheet)) root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
}

function drop(style: HTMLStyleElement): void {
  const mirror = mirrors.get(style);
  if (!mirror) return;
  mirror.root.adoptedStyleSheets = mirror.root.adoptedStyleSheets.filter(s => s !== mirror.sheet);
  mirrors.delete(style);
}

function sync(style: HTMLStyleElement): void {
  const mirror = mirrors.get(style);
  if (!mirror) return;
  const text = style.textContent ?? '';
  // Rules inserted one by one stay, unless the element's text is what it is made of.
  if (!text && !mirror.fromText) return;
  mirror.fromText = true;
  try { mirror.sheet.replaceSync(text); } catch { /* not CSS: as a browser ignores it */ }
}

/** Where a <style> added to `parent` would go: this document's head, inside the editor (or a shadow root it hosts), or elsewhere. */
function targetOf(parent: Node): StyleTarget {
  const root = rootOf(parent);
  if (parent === document.head) return 'head';
  const host = root instanceof ShadowRoot ? root.host : parent instanceof Element ? parent : parent.parentElement;
  return host?.closest(EDITOR_SELECTOR) ? 'editor' : 'other';
}

/** Whether a node about to be added to `parent` is the editor's <style>, to keep out of the document. */
function takes(node: unknown, parent: Node): node is HTMLStyleElement {
  if (!(node instanceof HTMLStyleElement) || !rootOf(parent)) return false;
  return takesStyleElement({ nonce: !!node.nonce, target: targetOf(parent), media: node.media, type: node.type });
}

/** Puts a <style> in its holder, with its constructed sheet adopted where it was meant to go. */
function hold(style: HTMLStyleElement, parent: Node, holder: HTMLElement, observer: MutationObserver): HTMLStyleElement {
  const root = rootOf(parent)!;
  let mirror = mirrors.get(style);
  if (mirror && mirror.root !== root) { drop(style); mirror = undefined; }
  if (!mirror) {
    mirror = { sheet: new CSSStyleSheet(), root, fromText: false };
    mirrors.set(style, mirror);
  }
  adopt(root, mirror.sheet);
  holder.appendChild(style);
  observer.observe(style, { childList: true, characterData: true, subtree: true });
  sync(style);
  return style;
}

export function installStyleShim(): void {
  if (installed || !supported()) return;
  installed = true;
  // Not in the document: nothing in it is applied, or checked against the policy.
  const holder = document.createElement('div');
  const observer = new MutationObserver(records => {
    for (const record of records) {
      const target = record.target instanceof HTMLStyleElement ? record.target : record.target.parentElement;
      if (target instanceof HTMLStyleElement) sync(target);
    }
  });
  // Taken out of its holder: its sheet goes too.
  new MutationObserver(records => {
    for (const record of records) for (const node of record.removedNodes) if (node instanceof HTMLStyleElement && node.parentNode !== holder) drop(node);
  }).observe(holder, { childList: true });

  const sheet = Object.getOwnPropertyDescriptor(HTMLStyleElement.prototype, 'sheet');
  if (sheet?.get) {
    const native = sheet.get;
    Object.defineProperty(HTMLStyleElement.prototype, 'sheet', {
      configurable: true,
      get(this: HTMLStyleElement) { return mirrors.get(this)?.sheet ?? native.call(this); },
    });
  }

  const nodeProto = Node.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  const appendChild = nodeProto.appendChild!;
  const insertBefore = nodeProto.insertBefore!;
  const removeChild = nodeProto.removeChild!;
  nodeProto.appendChild = function (this: Node, child: unknown) {
    return takes(child, this) ? hold(child, this, holder, observer) : appendChild.call(this, child);
  };
  nodeProto.insertBefore = function (this: Node, child: unknown, before: unknown) {
    return takes(child, this) ? hold(child, this, holder, observer) : insertBefore.call(this, child, before);
  };
  // Taken out of where it was meant to be (it is really in its holder).
  nodeProto.removeChild = function (this: Node, child: unknown) {
    if (child instanceof HTMLStyleElement && mirrors.has(child) && child.parentNode === holder && this !== holder) {
      drop(child);
      return removeChild.call(holder, child);
    }
    return removeChild.call(this, child);
  };
  for (const proto of [Element.prototype, DocumentFragment.prototype, Document.prototype] as unknown as Record<string, (...args: unknown[]) => void>[]) {
    for (const name of ['append', 'prepend'] as const) {
      const original = proto[name];
      if (!original) continue;
      proto[name] = function (this: ParentNode & Node, ...nodes: unknown[]) {
        const rest = nodes.filter(n => !(takes(n, this) && hold(n, this, holder, observer)));
        if (rest.length || !nodes.length) original.apply(this, rest);
      };
    }
  }
  const remove = Element.prototype.remove;
  Element.prototype.remove = function (this: Element) {
    if (this instanceof HTMLStyleElement) drop(this);
    remove.call(this);
  };
}
