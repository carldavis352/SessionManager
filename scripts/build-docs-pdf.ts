// Builds the documentation as one PDF (npm run docs:pdf): the overview, user guide, installation
// guides, session tools, Hermes and Telegram, security and (as an appendix) remote access, as one
// styled page with a cover, a table of contents with page numbers, the screenshots embedded, printed
// by a browser to docs/dist/session-manager-guide.pdf (and its HTML beside it).
//
// The browser is Playwright's own where installed, else an installed Edge or Chrome (SM_E2E_CHANNEL
// names one). Page numbers in the contents are read back from a first printing (the browser writes
// where each link goes) and put in for the second.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Marked } from 'marked';
import type { Tokens } from 'marked';
import { chromium } from '@playwright/test';
import type { Browser } from '@playwright/test';
import { pdfStyle } from './docs/pdfstyle.ts';
import { readPageNumbers } from './docs/pdfpages.ts';
import { plainHeading, read, repoUrl, root, slugger, targetOf } from './docs/shared.ts';

interface Part {
  /** The Markdown file. */
  file: string;
  /** Its title in the contents (default: its first heading). */
  title?: string;
  /** Grouped under this heading of the contents. */
  group?: string;
}

const parts: Part[] = [
  { file: 'README.md', title: 'Overview', group: 'Overview' },
  { file: 'docs/user-guide.md', group: 'Using Session Manager' },
  { file: 'docs/board-themes.md', group: 'Using Session Manager' },
  { file: 'docs/install/README.md', title: 'Installing: the steps', group: 'Installing' },
  { file: 'docs/install/tailscale.md', group: 'Installing' },
  { file: 'docs/install/manager.md', group: 'Installing' },
  { file: 'docs/install/worker-windows.md', group: 'Installing' },
  { file: 'docs/install/worker-linux.md', group: 'Installing' },
  { file: 'docs/install/worker-macos.md', group: 'Installing' },
  { file: 'docs/mcp.md', group: 'AI apps and chat' },
  { file: 'docs/hermes-telegram.md', group: 'AI apps and chat' },
  { file: 'SECURITY.md', group: 'Security' },
  { file: 'docs/remote-access.md', title: 'Appendix: remote access (experimental)', group: 'Appendix' },
];

const docId = (file: string) => `doc-${file.replace(/\.md$/, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
const included = new Set(parts.map(p => p.file));
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Where a link goes in the combined page: inside it, or out to the project's page on GitHub. */
function hrefIn(from: string, href: string): string {
  const target = targetOf(from, href);
  if (target.kind === 'external') return href;
  if (target.kind === 'github') return `${repoUrl}/${href.replace(/^(\.\.\/)+/, '')}`;
  if (target.kind === 'anchor') return target.fragment ? `#${docId(from)}--${target.fragment}` : `#${docId(from)}`;
  if (included.has(target.file)) return target.fragment ? `#${docId(target.file)}--${target.fragment}` : `#${docId(target.file)}`;
  return `${repoUrl}/blob/master/${target.file}${target.fragment ? `#${target.fragment}` : ''}`;
}

const image = (from: string, src: string): string => {
  if (/^(https?:|data:)/.test(src)) return src;
  const path = join(root, dirname(from), decodeURI(src));
  return `data:image/png;base64,${readFileSync(path).toString('base64')}`;
};

interface Entry {
  id: string;
  depth: number;
  text: string;
  group?: string;
}

function renderPart(part: Part, entries: Entry[]): string {
  const id = docId(part.file);
  const slug = slugger();
  const marked = new Marked({ gfm: true });
  let first = true;
  marked.use({
    renderer: {
      heading(this: { parser: { parseInline: (t: Tokens.Generic[]) => string } }, { tokens, depth, text }: Tokens.Heading) {
        const anchor = `${id}--${slug(text)}`;
        const inner = this.parser.parseInline(tokens as Tokens.Generic[]);
        if (depth === 1 && first) {
          // The document's own title opens its chapter.
          first = false;
          const title = part.title ?? plainHeading(text);
          entries.push({ id, depth: 1, text: title, ...(part.group ? { group: part.group } : {}) });
          return `<h1 id="${id}" class="chapter"><span class="part">${escapeHtml(part.group ?? '')}</span>${escapeHtml(title)}</h1><span id="${anchor}"></span>`;
        }
        if (depth <= 2) entries.push({ id: anchor, depth: 2, text: plainHeading(text) });
        return `<h${depth} id="${anchor}">${inner}</h${depth}>`;
      },
      link(this: { parser: { parseInline: (t: Tokens.Generic[]) => string } }, { href, title, tokens }: Tokens.Link) {
        return `<a href="${escapeHtml(hrefIn(part.file, href))}"${title ? ` title="${escapeHtml(title)}"` : ''}>${this.parser.parseInline(tokens as Tokens.Generic[])}</a>`;
      },
      image({ href, title, text }: Tokens.Image) {
        return `<img src="${image(part.file, href)}" alt="${escapeHtml(text)}"${title ? ` title="${escapeHtml(title)}"` : ''}>`;
      },
    },
  });
  const html = marked.parse(read(part.file), { async: false });
  // Raw HTML in the Markdown (a row of phone pictures): its pictures and links too.
  return `<section class="doc" id="${id}-body">${html
    .replace(/(<img\b[^>]*\bsrc=")([^"]+)(")/g, (all, a: string, src: string, b: string) => (src.startsWith('data:') ? all : `${a}${image(part.file, src)}${b}`))
    .replace(/(<a\b[^>]*\bhref=")([^"]+)(")/g, (all, a: string, href: string, b: string) => (href.startsWith('#') || /^https?:/.test(href) ? all : `${a}${escapeHtml(hrefIn(part.file, href))}${b}`))}</section>`;
}

function version(): string {
  try {
    return execFileSync('git', ['describe', '--tags', '--always'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

function contents(entries: Entry[], pages: Map<string, number> | undefined): string {
  const page = (id: string) => `<span class="pg">${pages?.get(id) ?? '000'}</span>`;
  const rows: string[] = [];
  let group = '';
  for (const e of entries) {
    if (e.depth === 1) {
      if (e.group && e.group !== group) {
        group = e.group;
        rows.push(`<li class="toc-group">${escapeHtml(group)}</li>`);
      }
      rows.push(`<li class="toc-1"><a href="#${e.id}"><span class="t">${escapeHtml(e.text)}</span>${page(e.id)}</a></li>`);
    } else {
      rows.push(`<li class="toc-2"><a href="#${e.id}"><span class="t">${escapeHtml(e.text)}</span>${page(e.id)}</a></li>`);
    }
  }
  return `<section class="toc"><h1 class="plain">Contents</h1><ol>${rows.join('')}</ol></section>`;
}

function page(entries: Entry[], body: string, pages: Map<string, number> | undefined): string {
  const hero = `data:image/png;base64,${readFileSync(join(root, 'docs/images/session-needs-you.png')).toString('base64')}`;
  const v = version();
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Session Manager guide</title><style>${pdfStyle}</style></head><body>
<section class="cover">
  <p class="kicker">Documentation</p>
  <h1 class="plain">Session Manager</h1>
  <p class="lead">One dashboard for the AI coding sessions on all your computers</p>
  <p class="sub">User guide, installation, session tools, Hermes and Telegram, security</p>
  <img class="hero" src="${hero}" alt="A session waiting for an answer">
  <p class="meta">${v ? `${escapeHtml(v)} · ` : ''}${new Date().toISOString().slice(0, 10)}<br>Every picture shows invented data: computers called workstation, laptop and pi-kitchen, a company called Acme Co, a user called alex.</p>
</section>
${contents(entries, pages)}
${body}
</body></html>`;
}

async function launch(): Promise<Browser> {
  const wanted = process.env.SM_E2E_CHANNEL;
  if (wanted) return chromium.launch({ channel: wanted });
  try {
    return await chromium.launch();
  } catch {
    for (const channel of ['msedge', 'chrome']) {
      try { return await chromium.launch({ channel }); } catch { /* try the next */ }
    }
    throw new Error('No browser to print with. Run `npx playwright install chromium`, or set SM_E2E_CHANNEL=msedge (or chrome).');
  }
}

const entries: Entry[] = [];
const body = parts.map(p => renderPart(p, entries)).join('\n');
const out = join(root, 'docs', 'dist');
mkdirSync(out, { recursive: true });

const browser = await launch();
try {
  const tab = await browser.newPage();
  const print = async (pages: Map<string, number> | undefined) => {
    const html = page(entries, body, pages);
    writeFileSync(join(out, 'session-manager-guide.html'), html);
    await tab.setContent(html, { waitUntil: 'load' });
    await tab.emulateMedia({ media: 'print' });
    return tab.pdf({ preferCSSPageSize: true, printBackground: true, outline: true, tagged: true });
  };
  // The first printing says where each heading landed; the second has those numbers in the contents.
  const first = await print(undefined);
  const numbers = readPageNumbers(first, entries.map(e => e.id));
  const pdf = await print(numbers);
  const again = readPageNumbers(pdf, entries.map(e => e.id));
  if (numbers.size !== entries.length || [...numbers].some(([id, n]) => again.get(id) !== n)) {
    console.warn('The page numbers in the contents may be off by a page (the contents changed length).');
  }
  writeFileSync(join(out, 'session-manager-guide.pdf'), pdf);
  const count = (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
  console.log(`docs/dist/session-manager-guide.pdf: ${count} pages, ${(pdf.length / 1024 / 1024).toFixed(1)} MB (${parts.length} documents)`);
} finally {
  await browser.close();
}
