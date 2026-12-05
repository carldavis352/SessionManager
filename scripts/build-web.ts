// Builds the web app (web/src) into web/dist with esbuild: one script and one stylesheet, minified,
// with source maps, named after a hash of what is in them (so browsers keep them for a year), and
// index.html pointing at them. assets.json lists the hashed files; the manager serves those as
// never changing and everything else as checked each time. The sign-in page's stylesheet is
// style.css (not hashed: the manager's sign-in page names it). The icons are drawn here.
//
//   node scripts/build-web.ts           build once
//   node scripts/build-web.ts --watch   build again on every change (npm run dev:web)
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import * as esbuild from 'esbuild';
import { buildMonaco } from './build-monaco.ts';
import { icons } from './web-icons.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const web = join(root, 'web');
const dist = join(web, 'dist');
const watch = process.argv.includes('--watch');

/** Browsers from about 2023 on: what the page uses (dialog, :has, structuredClone, top-level await is not). */
const TARGET = ['es2022', 'chrome111', 'edge111', 'firefox115', 'safari16.4'];

const appOptions: esbuild.BuildOptions = {
  entryPoints: { app: join(web, 'src', 'main.ts') },
  outdir: dist,
  entryNames: 'assets/[name]-[hash]',
  assetNames: 'assets/[name]-[hash]',
  bundle: true,
  format: 'esm',
  minify: true,
  sourcemap: 'linked',
  legalComments: 'linked',
  target: TARGET,
  metafile: true,
  logLevel: 'warning',
};

const loginOptions: esbuild.BuildOptions = {
  entryPoints: [join(web, 'src', 'styles', 'login.css')],
  outfile: join(dist, 'style.css'),
  bundle: true,
  minify: true,
  target: TARGET,
  logLevel: 'warning',
};

const posix = (path: string) => path.split('\\').join('/');

/** index.html, assets.json, the manifest and the icons, for the files a build made. */
async function finish(metafile: esbuild.Metafile): Promise<void> {
  const outputs = Object.keys(metafile.outputs).map(path => posix(relative(dist, join(root, path))));
  const js = outputs.find(p => /^assets\/app-[\w-]+\.js$/.test(p));
  const css = outputs.find(p => /^assets\/app-[\w-]+\.css$/.test(p));
  if (!js || !css) throw new Error('The build made no script or stylesheet');
  const page = (await readFile(join(web, 'index.html'), 'utf8')).replace('%APP_JS%', `/${js}`).replace('%APP_CSS%', `/${css}`);
  await writeFile(join(dist, 'index.html'), page);
  const hashed = outputs.filter(p => p.startsWith('assets/') && !p.endsWith('.map') && !p.endsWith('.LEGAL.txt'));
  await writeFile(join(dist, 'assets.json'), `${JSON.stringify({ app: { js, css }, hashed }, null, 2)}\n`);
  // Files from earlier builds (watch mode) are of no use to anyone.
  const keep = new Set(outputs);
  for (const name of await readdir(join(dist, 'assets')).catch(() => [] as string[])) {
    if (!keep.has(`assets/${name}`)) await rm(join(dist, 'assets', name), { force: true });
  }
}

async function statics(): Promise<void> {
  for (const [path, data] of Object.entries(icons())) {
    await mkdir(dirname(join(dist, path)), { recursive: true });
    await writeFile(join(dist, path), data);
  }
  await writeFile(join(dist, 'manifest.webmanifest'), await readFile(join(web, 'manifest.webmanifest')));
}

async function sizes(metafile: esbuild.Metafile): Promise<void> {
  for (const path of Object.keys(metafile.outputs).filter(p => /\.(js|css)$/.test(p))) {
    const data = await readFile(join(root, path));
    console.log(`  ${posix(relative(dist, join(root, path))).padEnd(32)} ${(data.length / 1024).toFixed(1).padStart(7)} KB  ${(gzipSync(data).length / 1024).toFixed(1).padStart(6)} KB gzipped`);
  }
}

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await statics();
await esbuild.build(loginOptions);
// The Repos view's editor, loaded only when a file is opened (build-monaco.ts): built once, also when watching.
await buildMonaco(root, dist, TARGET);

if (watch) {
  const finishing: esbuild.Plugin = {
    name: 'finish',
    setup(build) {
      build.onEnd(async result => {
        if (result.errors.length || !result.metafile) return;
        await finish(result.metafile);
        console.log(`Built web/dist at ${new Date().toLocaleTimeString()}`);
      });
    },
  };
  const context = await esbuild.context({ ...appOptions, plugins: [finishing] });
  const login = await esbuild.context(loginOptions);
  await Promise.all([context.watch(), login.watch()]);
  console.log('Watching web/src for changes (Ctrl+C stops).');
} else {
  const result = await esbuild.build(appOptions);
  await finish(result.metafile!);
  console.log('Built web/dist:');
  await sizes(result.metafile!);
}
