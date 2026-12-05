// Reads from a PDF the browser printed which page each named place landed on. The browser writes a
// named destination for every place a link inside the document goes to ("/Dests"), each pointing at
// a page object, and the page objects are listed in order in the page tree.

/** The text of an object, `n 0 obj … endobj`. */
function objectOf(pdf: string, n: number): string | undefined {
  const m = new RegExp(`(?:^|[\\r\\n])${n} 0 obj\\s*([\\s\\S]*?)endobj`).exec(pdf);
  return m?.[1];
}

/** The page objects in reading order, following the page tree. */
function pageObjects(pdf: string): number[] {
  const rootRef = /\/Pages (\d+) 0 R/.exec(pdf)?.[1];
  if (!rootRef) return [];
  const out: number[] = [];
  const walk = (n: number, depth: number) => {
    const body = objectOf(pdf, n);
    if (!body || depth > 8) return;
    if (/\/Type\s*\/Pages\b/.test(body)) {
      const kids = /\/Kids\s*\[([^\]]*)\]/.exec(body)?.[1] ?? '';
      for (const m of kids.matchAll(/(\d+) 0 R/g)) walk(Number(m[1]), depth + 1);
    } else out.push(n);
  };
  walk(Number(rootRef), 0);
  return out;
}

/** The page number (from 1) of each id that has a destination in the PDF. */
export function readPageNumbers(pdfBytes: Buffer, ids: string[]): Map<string, number> {
  const pdf = pdfBytes.toString('latin1');
  const pages = pageObjects(pdf);
  const index = new Map(pages.map((n, i) => [n, i + 1]));
  const dests = /\/Dests (\d+) 0 R/.exec(pdf)?.[1];
  const found = new Map<string, number>();
  const body = dests ? objectOf(pdf, Number(dests)) : undefined;
  if (!body) return found;
  const wanted = new Set(ids);
  for (const m of body.matchAll(/\/([^\s/[\]<>()]+)\s*\[\s*(\d+) 0 R/g)) {
    const name = m[1]!.replace(/#([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    const page = index.get(Number(m[2]));
    if (wanted.has(name) && page) found.set(name, page);
  }
  return found;
}
