// A tiny, safe way to build the page: elements are made with createElement and given text with
// textContent, never HTML. Nothing from the network is ever parsed as markup, so nothing a session,
// a device or an AI says can put script or markup on the page. Links go only to web and mail
// addresses or to places in this app.

export type Child = Node | string | number | null | undefined | false;

/** What an element can be given: its own writable properties (never its HTML), plus a few helpers. */
export type Props<E extends HTMLElement> = Partial<Omit<E, 'innerHTML' | 'outerHTML' | 'style' | 'dataset' | 'children'>> & {
  /** Attributes by name (aria-*, role, for…); false and undefined leave one out. */
  attrs?: Record<string, string | number | boolean | undefined>;
  data?: Record<string, string>;
  on?: { [K in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[K]) => void };
};

const FORBIDDEN = new Set(['innerHTML', 'outerHTML', 'srcdoc', 'insertAdjacentHTML']);

/** An element with its properties and children. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props<HTMLElementTagNameMap[K]> | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props) {
    const { attrs, data, on, ...rest } = props;
    for (const [key, value] of Object.entries(rest)) {
      if (FORBIDDEN.has(key)) throw new Error(`${key} is not allowed`);
      if (key === 'href') setHref(node as unknown as HTMLAnchorElement, String(value));
      else (node as unknown as Record<string, unknown>)[key] = value;
    }
    for (const [name, value] of Object.entries(attrs ?? {})) {
      if (/^on/i.test(name) || name === 'style') throw new Error(`${name} is not allowed`);
      if (value === undefined || value === false) continue;
      node.setAttribute(name, value === true ? '' : String(value));
    }
    for (const [name, value] of Object.entries(data ?? {})) node.dataset[name] = value;
    for (const [type, listener] of Object.entries(on ?? {})) node.addEventListener(type, listener as EventListener);
  }
  append(node, ...children);
  return node;
}

export function append(node: Node, ...children: Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'object' ? child : document.createTextNode(String(child)));
  }
}

/** An address this app opens: web and mail addresses, and paths in this app; anything else is no link at all. */
export function safeUrl(url: string): string | undefined {
  const text = url.trim();
  if (/^\/(?!\/)/.test(text)) return text;
  try {
    const parsed = new URL(text);
    return ['http:', 'https:', 'mailto:'].includes(parsed.protocol) ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

/** Sets a link's address when it is a safe one; a link elsewhere opens in a new tab and tells it nothing. */
export function setHref(a: HTMLAnchorElement, url: string): void {
  const safe = safeUrl(url);
  if (!safe) return a.removeAttribute('href');
  a.href = safe;
  if (!safe.startsWith('/')) {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
}

/** The element with this id; it must be in the page. */
export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`#${id} is missing from the page`);
  return node as T;
}

const SVG = 'http://www.w3.org/2000/svg';

/** A small SVG icon from path data, drawn in the text's colour. */
export function icon(className: string, viewBox: string, paths: { d: string; className?: string }[]): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  for (const p of paths) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', p.d);
    if (p.className) path.setAttribute('class', p.className);
    svg.append(path);
  }
  return svg;
}

/** The pushpin, outlined; filled (by CSS) where it is pinned. */
export const pinIcon = () => icon('pin-icon', '0 0 16 16', [
  { d: 'M9.5 1.5 14.5 6.5 13 8 12 7.5 9.5 10 10 12.5 8.5 14 2 7.5 3.5 6 6 6.5 8.5 4 8 3Z', className: 'head' },
  { d: 'M5.2 10.8 1.5 14.5' },
]);

/** Sets text only when it changed (no layout work for the same words). */
export function setText(node: Node, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

/** Sets a class only when it changed. */
export function setClass(node: Element, name: string): void {
  if (node.className !== name) node.className = name;
}

export function show(node: HTMLElement, shown: boolean): void {
  if (node.hidden === shown) node.hidden = !shown;
}
