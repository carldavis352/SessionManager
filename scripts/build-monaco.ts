// Builds the editor of the Repos view (Monaco) from its ES modules into web/dist/monaco, for the
// page to load only when a file is opened: the editor (monaco.js and monaco.css, with its icon
// font) and its workers (editor, TypeScript, JSON, CSS, HTML), each loaded from this site, so the
// page's Content-Security-Policy needs no blob: or eval. Monaco carries a copy of DOMPurify (for
// Markdown in hovers); it is built with the DOMPurify this project installs instead, so the version
// package.json pins (and npm audit checks) is the one the page runs.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import * as esbuild from 'esbuild';

const WORKERS: Record<string, string> = {
  'editor.worker': 'vs/editor/editor.worker.js',
  'ts.worker': 'vs/language/typescript/ts.worker.js',
  'json.worker': 'vs/language/json/json.worker.js',
  'css.worker': 'vs/language/css/css.worker.js',
  'html.worker': 'vs/language/html/html.worker.js',
};

/** Builds the editor into `dist/monaco`; `root` is the project's folder. */
export async function buildMonaco(root: string, dist: string, target: string[]): Promise<esbuild.Metafile> {
  const esm = join(root, 'node_modules', 'monaco-editor', 'esm');
  const purify = join(root, 'node_modules', 'dompurify', 'dist', 'purify.es.mjs');
  const ownPurify: esbuild.Plugin = {
    name: 'dompurify',
    setup(build) {
      build.onResolve({ filter: /[\\/]dompurify[\\/]dompurify\.js$/ }, () => ({ path: purify }));
    },
  };
  const result = await esbuild.build({
    entryPoints: {
      monaco: join(esm, 'vs', 'editor', 'editor.main.js'),
      ...Object.fromEntries(Object.entries(WORKERS).map(([name, path]) => [name, join(esm, ...path.split('/'))])),
    },
    outdir: join(dist, 'monaco'),
    bundle: true,
    format: 'esm',
    splitting: true,
    minify: true,
    target,
    metafile: true,
    loader: { '.ttf': 'file' },
    plugins: [ownPurify],
    logLevel: 'warning',
    legalComments: 'linked',
  });
  const purified = Object.keys(result.metafile.inputs).filter(input => /purify|dompurify/i.test(input));
  if (purified.some(input => !input.replaceAll('\\', '/').endsWith('node_modules/dompurify/dist/purify.es.mjs'))) {
    throw new Error(`The editor was built with a DOMPurify other than the installed one: ${purified.join(', ')}`);
  }
  // The page loads monaco.css only: the stylesheets of chunks loaded later must add nothing to it.
  const rules = (css: string) => new Set(css.replace(/\/\*[^]*?\*\//g, '').split('}').map(rule => rule.trim()).filter(Boolean));
  const main = rules(await readFile(join(dist, 'monaco', 'monaco.css'), 'utf8'));
  for (const css of (await readdir(join(dist, 'monaco'))).filter(name => name.endsWith('.css') && name !== 'monaco.css')) {
    const missing = [...rules(await readFile(join(dist, 'monaco', css), 'utf8'))].filter(rule => !main.has(rule));
    if (missing.length) throw new Error(`${css} has styles monaco.css lacks (${missing.length}); the page would not load them`);
  }
  return result.metafile;
}
