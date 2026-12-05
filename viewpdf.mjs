// scratch: node viewpdf.mjs <pdf path with forward slashes> <page> <out name> <w> <h> <zoom>
import { chromium } from '@playwright/test';
const [,, pdf, page = '1', out = 'pdf', w = '900', h = '1200', zoom = 'page-fit'] = process.argv;
const b = await chromium.launch({ channel: 'msedge', args: ['--host-resolver-rules=MAP * ~NOTFOUND'] });
const p = await b.newPage({ viewport: { width: +w, height: +h } });
await p.goto(`file:///${pdf}#page=${page}&zoom=${zoom}&toolbar=0&navpanes=0`);
await p.waitForTimeout(2500);
await p.screenshot({ path: `C:/Users/carld/AppData/Local/Temp/claude/s/987315644169/scratchpad/shots/${out}.png` });
await b.close();
