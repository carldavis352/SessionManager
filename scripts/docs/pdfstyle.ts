// The look of the PDF: a clean light page for reading and printing, with the dark screenshots as
// framed pictures on it. Page numbers and the running title come from @page margin boxes.
export const pdfStyle = `
@page { size: A4; margin: 20mm 18mm 22mm 18mm;
  @top-right { content: "Session Manager guide"; font: 8.5pt "Segoe UI", system-ui, sans-serif; color: #8a919a; }
  @bottom-center { content: counter(page); font: 9pt "Segoe UI", system-ui, sans-serif; color: #57606a; } }
@page :first { margin: 0; @top-right { content: none; } @bottom-center { content: none; } }
:root { --ink: #1f2328; --soft: #57606a; --line: #d0d7de; --accent: #0b57d0; --code: #f3f4f6; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; font: 10.2pt/1.5 "Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif; color: var(--ink); }
a { color: var(--accent); text-decoration: none; }
code, pre, kbd { font-family: "Cascadia Mono", Consolas, "DejaVu Sans Mono", Menlo, monospace; }

.cover { height: 100vh; padding: 38mm 24mm 20mm; background: #14161a; color: #e8eaed; break-after: page; display: flex; flex-direction: column; }
.cover .kicker { margin: 0 0 6mm; letter-spacing: .18em; text-transform: uppercase; font-size: 10pt; color: #8fb4ff; }
.cover h1 { margin: 0; font-size: 44pt; line-height: 1.05; letter-spacing: -.01em; color: #fff; break-before: auto; }
.cover .lead { margin: 6mm 0 0; font-size: 16pt; color: #d6d9de; max-width: 150mm; }
.cover .sub { margin: 4mm 0 0; font-size: 11pt; color: #9aa1ab; }
.cover .hero { margin: 14mm 0 0; width: 100%; border-radius: 8px; border: 1px solid #343a44; }
.cover .meta { margin: auto 0 0; font-size: 9pt; color: #8a919a; }

h1.plain, h1.chapter { font-size: 24pt; line-height: 1.15; margin: 0 0 8mm; padding-bottom: 3mm; border-bottom: 2px solid var(--ink); }
h1.chapter { break-before: page; }
h1.chapter .part { display: block; font-size: 9pt; letter-spacing: .14em; text-transform: uppercase; color: var(--soft); margin-bottom: 2mm; font-weight: 600; }
h2 { font-size: 16pt; margin: 9mm 0 3mm; padding-bottom: 1.5mm; border-bottom: 1px solid var(--line); break-after: avoid; }
h3 { font-size: 12.5pt; margin: 6mm 0 2mm; break-after: avoid; }
h4 { font-size: 11pt; margin: 5mm 0 1.5mm; break-after: avoid; }
p { margin: 0 0 3mm; orphans: 3; widows: 3; }
ul, ol { margin: 0 0 3mm; padding-left: 7mm; }
li { margin: 0 0 1mm; }
li > p { margin-bottom: 1.5mm; }
blockquote { margin: 0 0 3mm; padding: 1mm 4mm; border-left: 3px solid var(--line); color: var(--soft); }
blockquote p:last-child { margin-bottom: 0; }
hr { border: 0; border-top: 1px solid var(--line); margin: 6mm 0; }
:not(pre) > code { background: var(--code); border: 1px solid #e3e6ea; border-radius: 3px; padding: 0 3px; font-size: 9pt; overflow-wrap: anywhere; }
pre { background: var(--code); border: 1px solid var(--line); border-radius: 5px; padding: 3mm 4mm; margin: 0 0 4mm; font-size: 8.4pt; line-height: 1.4; white-space: pre-wrap; overflow-wrap: anywhere; break-inside: avoid; }
pre code { font-size: inherit; background: none; border: 0; padding: 0; }
table { border-collapse: collapse; width: 100%; margin: 0 0 4mm; font-size: 9.2pt; break-inside: auto; }
th, td { border: 1px solid var(--line); padding: 1.6mm 2.4mm; vertical-align: top; text-align: left; }
th { background: #eef1f4; }
tr { break-inside: avoid; }
td code { font-size: 8.4pt; }

img { max-width: 100%; max-height: 105mm; height: auto; border: 1px solid #343a44; border-radius: 6px; display: block; margin: 2mm auto 4mm; break-inside: avoid; }
p > img:only-child { margin-left: auto; margin-right: auto; }
p:has(> img + img) { display: flex; gap: 4mm; justify-content: center; align-items: flex-start; break-inside: avoid; }
p:has(> img + img) img { margin: 0; max-height: 120mm; }
em:has(+ br), p > em:only-child { color: var(--soft); }

.toc ol { list-style: none; margin: 0; padding: 0; }
.toc li { margin: 0; }
.toc .toc-group { margin: 5mm 0 1.5mm; font-size: 9pt; letter-spacing: .12em; text-transform: uppercase; color: var(--soft); font-weight: 600; }
.toc a { display: flex; align-items: baseline; gap: 2mm; color: var(--ink); }
.toc a .t { flex: none; max-width: 85%; }
.toc a::after { content: ""; flex: 1; order: 1; border-bottom: 1px dotted #aab1b8; transform: translateY(-1px); }
.toc a .pg { order: 2; flex: none; min-width: 8mm; text-align: right; font-variant-numeric: tabular-nums; color: var(--soft); }
.toc .toc-1 { margin-top: 1.2mm; font-weight: 600; font-size: 10.4pt; }
.toc .toc-2 { padding-left: 6mm; font-size: 9.2pt; line-height: 1.38; color: var(--ink); }
.toc { break-after: page; }
.doc a[href^="http"]:not([href*="github.com"])::after { content: ""; }
`;
