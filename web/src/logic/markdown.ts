// Markdown as AIs write it, read into plain objects: headings, lists, bold, code, tables, quotes and
// links. Nothing here is HTML: the page builds elements from these objects and puts every piece of
// text in as text, so nothing in a message can put markup or scripts on the page. Raw HTML in the
// text stays text. Links go only to web and mail addresses. Pure, so the tests check it.

export type MdTag = 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'hr' | 'br' | 'pre' | 'code' | 'blockquote' | 'ul' | 'ol' | 'li'
  | 'table' | 'thead' | 'tbody' | 'tr' | 'th' | 'td' | 'strong' | 'em' | 'del' | 'a';

export interface MdElement {
  tag: MdTag;
  children?: MdNode[];
  /** For a link: a web or mail address, never anything else. */
  href?: string;
  /** For a numbered list that does not start at 1. */
  start?: number;
}

export type MdNode = string | MdElement;

export const SAFE_LINK = /^(https?:\/\/|mailto:)/i;

// Code spans, links, bold, strikethrough, italic and bare web addresses, in that order of precedence.
const INLINE = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__|~~(?=\S)([\s\S]*?\S)~~|(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])|(?<![\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\w])|(https?:\/\/[^\s<>()"'`]*[^\s<>().,;:!?'"`])/g;

/** A line of text as inline nodes. */
export function inline(text: string): MdNode[] {
  const out: MdNode[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index;
    if (at > last) out.push(text.slice(last, at));
    if (m[1]) out.push({ tag: 'code', children: [m[2]!] });
    else if (m[3] !== undefined) out.push(SAFE_LINK.test(m[4]!) ? { tag: 'a', href: m[4]!, children: inline(m[3]) } : m[0]);
    else if (m[5] !== undefined || m[6] !== undefined) out.push({ tag: 'strong', children: inline((m[5] ?? m[6])!) });
    else if (m[7] !== undefined) out.push({ tag: 'del', children: inline(m[7]) });
    else if (m[8] !== undefined || m[9] !== undefined) out.push({ tag: 'em', children: inline((m[8] ?? m[9])!) });
    else out.push({ tag: 'a', href: m[10]!, children: [m[10]!] });
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const indentOf = (line: string) => line.match(/^\s*/)![0].length;

function startsBlock(lines: string[], i: number): boolean {
  const line = lines[i]!;
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line)
    || (line.includes('|') && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]!));
}

const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());

/** Markdown text as block nodes. `depth` keeps quotes and lists inside each other from going on for ever. */
export function parse(text: string, depth = 0): MdElement[] {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks: MdElement[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    let m: RegExpMatchArray | null;
    if (!line.trim()) { i++; continue; }
    if ((m = line.match(FENCE))) {
      const fence = m[1]!;
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith(fence); i++) body.push(lines[i]!);
      i++;
      blocks.push({ tag: 'pre', children: [{ tag: 'code', children: [body.join('\n')] }] });
    } else if ((m = line.match(HEADING))) {
      blocks.push({ tag: `h${m[1]!.length}` as MdTag, children: inline(m[2]!) });
      i++;
    } else if (RULE.test(line)) {
      blocks.push({ tag: 'hr' });
      i++;
    } else if (line.includes('|') && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]!)) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i]!.trim() && lines[i]!.includes('|'); i++) rows.push(cells(lines[i]!));
      blocks.push({ tag: 'table', children: [
        { tag: 'thead', children: [{ tag: 'tr', children: head.map(c => ({ tag: 'th', children: inline(c) })) }] },
        { tag: 'tbody', children: rows.map(r => ({ tag: 'tr', children: r.map(c => ({ tag: 'td', children: inline(c) })) })) },
      ] });
    } else if (QUOTE.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]!); i++) body.push(lines[i]!.replace(/^ {0,3}> ?/, ''));
      blocks.push({ tag: 'blockquote', children: depth < 16 ? parse(body.join('\n'), depth + 1) : [body.join('\n')] });
    } else if ((m = line.match(ITEM))) {
      // Items at this level; what is indented under one (more text, a list inside it) belongs to it.
      const ordered = /\d/.test(m[2]!);
      const indent = m[1]!.length;
      const items: string[][] = [];
      while (i < lines.length) {
        const l = lines[i]!;
        const im = l.match(ITEM);
        if (im && im[1]!.length <= indent && /\d/.test(im[2]!) === ordered) {
          items.push([im[3]!]);
          i++;
        } else if (items.length && l.trim() && indentOf(l) > indent) {
          items.at(-1)!.push(l.slice(Math.min(indentOf(l), indent + 2)));
          i++;
        } else if (items.length && !l.trim() && i + 1 < lines.length && lines[i + 1]!.trim() && indentOf(lines[i + 1]!) > indent) {
          items.at(-1)!.push('');
          i++;
        } else break;
      }
      const start = parseInt(m[2]!, 10);
      blocks.push({
        tag: ordered ? 'ol' : 'ul', ...(ordered && start !== 1 ? { start } : {}),
        children: items.map(item => {
          // A task list's box, ticked or not.
          const box = item[0]!.match(/^\[([ xX])\]\s+/);
          if (box) item[0] = `${box[1] === ' ' ? '☐' : '☑'} ${item[0]!.slice(box[0].length)}`;
          return { tag: 'li', children: item.length === 1 || depth >= 16 ? inline(item.join(' ')) : parse(item.join('\n'), depth + 1) };
        }),
      });
    } else {
      // A paragraph keeps its line breaks, as messages are often written line by line.
      const para: string[] = [];
      do para.push(lines[i++]!.trim()); while (i < lines.length && lines[i]!.trim() && !startsBlock(lines, i));
      blocks.push({ tag: 'p', children: para.flatMap((l, n) => (n ? [{ tag: 'br' } as MdElement, ...inline(l)] : inline(l))) });
    }
  }
  return blocks;
}
