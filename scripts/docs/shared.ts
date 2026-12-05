// What the documentation scripts share: which Markdown files there are, how a heading becomes an
// anchor (as GitHub does it, so links work there and in the PDF), and what a link points at.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Lexer } from 'marked';
import type { Token, Tokens } from 'marked';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const repoUrl = 'https://github.com/carldavis352/SessionManager';

/** Markdown files that are documentation: the top-level ones and everything under docs/ (not its build output). */
export function markdownFiles(): string[] {
  const out = ['README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'AGENTS.md', 'CLAUDE.md'].filter(f => existsSync(join(root, f)));
  const walk = (dir: string) => {
    for (const name of readdirSync(join(root, dir)).sort()) {
      const path = `${dir}/${name}`;
      if (path === 'docs/dist') continue;
      if (statSync(join(root, path)).isDirectory()) walk(path);
      else if (name.endsWith('.md')) out.push(path);
    }
  };
  if (existsSync(join(root, 'docs'))) walk('docs');
  return out;
}

/** A heading's words without Markdown marks: what shows on the page. */
export function plainHeading(raw: string): string {
  return raw.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*_]/g, '').trim();
}

/** GitHub's anchor for a heading, made unique within one document (-1, -2 for repeats). */
export function slugger(): (text: string) => string {
  const seen = new Map<string, number>();
  return text => {
    const base = plainHeading(text).toLowerCase().replace(/&[a-z]+;/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
}

export interface Heading {
  depth: number;
  text: string;
  slug: string;
}

export function headings(markdown: string): Heading[] {
  const slug = slugger();
  const out: Heading[] = [];
  for (const token of Lexer.lex(markdown)) {
    if (token.type === 'heading') out.push({ depth: token.depth, text: plainHeading(token.text), slug: slug(token.text) });
  }
  return out;
}

/** Every link and image in a document, with the line they start on, from its Markdown and its raw HTML. */
export function references(markdown: string): { href: string; kind: 'link' | 'image'; text: string }[] {
  const out: { href: string; kind: 'link' | 'image'; text: string }[] = [];
  const visit = (tokens: Token[]) => {
    for (const t of tokens) {
      if (t.type === 'link' || t.type === 'image') out.push({ href: (t as Tokens.Link | Tokens.Image).href, kind: t.type, text: (t as Tokens.Link).text });
      else if (t.type === 'html' || t.type === 'inlineHtml') {
        for (const m of (t as Tokens.HTML).raw.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)) out.push({ href: m[1]!, kind: 'image', text: 'html image' });
        for (const m of (t as Tokens.HTML).raw.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)) out.push({ href: m[1]!, kind: 'link', text: 'html link' });
      }
      const children = (t as { tokens?: Token[] }).tokens;
      if (children) visit(children);
      const items = (t as Tokens.List).items;
      if (items) for (const item of items) visit(item.tokens);
      const table = t as Tokens.Table;
      if (table.header) {
        for (const cell of table.header) visit(cell.tokens);
        for (const row of table.rows) for (const cell of row) visit(cell.tokens);
      }
    }
  };
  visit(Lexer.lex(markdown));
  return out;
}

export type Target =
  | { kind: 'external' }
  | { kind: 'github' }
  | { kind: 'anchor'; file: string; fragment: string }
  | { kind: 'file'; file: string; fragment?: string };

/**
 * What a link in `from` (a path below the repository) points at. A link that climbs out of the
 * repository ("../../releases") is one of GitHub's own pages, which only exist on GitHub.
 */
export function targetOf(from: string, href: string): Target {
  if (/^(https?:|mailto:|tel:)/i.test(href)) return { kind: 'external' };
  const [pathPart = '', fragment] = href.split('#') as [string, string | undefined];
  if (!pathPart) return { kind: 'anchor', file: from, fragment: fragment ?? '' };
  const full = resolve(root, dirname(from), decodeURI(pathPart));
  const rel = relative(root, full);
  if (rel.startsWith('..')) return { kind: 'github' };
  return { kind: 'file', file: rel.split(sep).join('/'), ...(fragment ? { fragment } : {}) };
}

export const read = (file: string): string => readFileSync(join(root, file), 'utf8');
