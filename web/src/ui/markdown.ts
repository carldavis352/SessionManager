// Markdown on the page: the parsed objects (logic/markdown.ts) built as elements, every piece of text
// put in as text. Safe by construction: only the tags the parser makes, links only to web and mail
// addresses, opening in a new tab that is told nothing of this page.
import type { MdNode } from '../logic/markdown.ts';
import { parse } from '../logic/markdown.ts';
import { setHref } from '../lib/dom.ts';

function build(node: MdNode): Node {
  if (typeof node === 'string') return document.createTextNode(node);
  const element = document.createElement(node.tag);
  if (node.tag === 'a' && node.href) setHref(element as HTMLAnchorElement, node.href);
  if (node.tag === 'ol' && node.start) (element as HTMLOListElement).start = node.start;
  for (const child of node.children ?? []) element.append(build(child));
  return element;
}

/** Markdown text as elements, ready to put on the page. */
export function markdown(text: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (const node of parse(text)) fragment.append(build(node));
  return fragment;
}
