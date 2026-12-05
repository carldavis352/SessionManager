// The chat's Markdown reader: what it makes of AI text, and that nothing in the text can become
// markup, a script or a link anywhere but a web or mail address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MdElement, MdNode } from '../web/src/logic/markdown.ts';
import { inline, parse } from '../web/src/logic/markdown.ts';

const TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'br', 'pre', 'code', 'blockquote', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'strong', 'em', 'del', 'a']);

function* elements(nodes: readonly MdNode[]): Generator<MdElement> {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    yield n;
    yield* elements(n.children ?? []);
  }
}

const text = (nodes: readonly MdNode[]): string => nodes.map(n => (typeof n === 'string' ? n : text(n.children ?? []))).join('');

/** Only known tags, only safe links, and every piece of text still there as text. */
function assertSafe(source: string): MdElement[] {
  const blocks = parse(source);
  for (const e of elements(blocks)) {
    assert.ok(TAGS.has(e.tag), `unexpected tag ${e.tag}`);
    assert.deepEqual(Object.keys(e).filter(k => !['tag', 'children', 'href', 'start'].includes(k)), []);
    if (e.href !== undefined) assert.match(e.href, /^(https?:\/\/|mailto:)/i);
    if (e.tag === 'a') assert.ok(e.href);
  }
  return blocks;
}

test('headings, lists, code, tables, quotes and inline marks', () => {
  const blocks = assertSafe('# Title\n\nSome **bold**, _em_, ~~gone~~ and `code`.\n\n- one\n- two\n  - inner\n\n3. three\n4. four\n\n```ts\nconst a = 1;\n```\n\n> quoted\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---');
  assert.deepEqual(blocks.map(b => b.tag), ['h1', 'p', 'ul', 'ol', 'pre', 'blockquote', 'table', 'hr']);
  assert.equal(blocks[3]!.start, 3);
  assert.equal(text(blocks[4]!.children!), 'const a = 1;');
  const para = blocks[1]!.children!;
  assert.deepEqual(para.filter(n => typeof n !== 'string').map(n => (n as MdElement).tag), ['strong', 'em', 'del', 'code']);
  const nested = blocks[2]!.children![1] as MdElement;
  assert.ok([...elements(nested.children!)].some(e => e.tag === 'ul'), 'a list inside an item');
});

test('a paragraph keeps its line breaks; task boxes are shown as ticks', () => {
  const [p] = assertSafe('first line\nsecond line');
  assert.deepEqual(p!.children!.map(n => (typeof n === 'string' ? n : n.tag)), ['first line', 'br', 'second line']);
  const [list] = assertSafe('- [x] done\n- [ ] to do');
  assert.equal(text(list!.children!), '☑ done☐ to do');
});

test('raw HTML stays text: no element is made from it', () => {
  const source = '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\nHi <b onclick="x()">there</b>';
  const blocks = assertSafe(source);
  assert.ok(blocks.every(b => b.tag === 'p'));
  assert.equal(text(blocks), '<script>alert(1)</script><img src=x onerror=alert(1)>Hi <b onclick="x()">there</b>');
});

test('links go only to web and mail addresses', () => {
  const evil = ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:x', '//evil.example/x', '/local/path', 'file:///etc/passwd'];
  for (const href of evil) {
    const nodes = inline(`[click](${href})`);
    assert.ok(nodes.every(n => typeof n === 'string'), `${href} must not become a link`);
  }
  const [a] = inline('[docs](https://example.com/a?b=1)') as MdElement[];
  assert.equal(a!.tag, 'a');
  assert.equal(a!.href, 'https://example.com/a?b=1');
  const [mail] = inline('[me](mailto:someone@example.com)') as MdElement[];
  assert.equal(mail!.href, 'mailto:someone@example.com');
});

test('bare web addresses become links, without the punctuation after them', () => {
  const nodes = inline('See https://example.com/page. Then (https://example.com/x), done');
  const links = nodes.filter((n): n is MdElement => typeof n !== 'string');
  assert.deepEqual(links.map(l => l.href), ['https://example.com/page', 'https://example.com/x']);
  // A quote or bracket after an address is not part of it, so it cannot reach an attribute.
  const [quoted] = inline('https://example.com/a"onmouseover="x').filter((n): n is MdElement => typeof n !== 'string');
  assert.equal(quoted!.href, 'https://example.com/a');
});

test('code keeps everything in it as text', () => {
  const blocks = assertSafe('`<b>[x](javascript:1)</b>`\n\n```\n<script>\n[a](https://example.com)\n```');
  assert.equal(text(blocks), '<b>[x](javascript:1)</b><script>\n[a](https://example.com)');
  assert.ok(![...elements(blocks)].some(e => e.tag === 'a'));
});

test('deeply nested quotes and lists end rather than recurse for ever', () => {
  assertSafe('>'.repeat(2000) + ' deep');
  assertSafe(Array.from({ length: 300 }, (_, i) => `${'  '.repeat(i)}- level ${i}`).join('\n'));
});
