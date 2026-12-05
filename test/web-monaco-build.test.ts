// The Repos view's editor is built from Monaco's ES modules with the DOMPurify this project pins,
// not the copy Monaco carries, and its workers are files of this site (no blob: needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMonaco } from '../scripts/build-monaco.ts';
import { tempDir } from './git-helpers.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

test('the editor is built with the installed DOMPurify, and its workers are its own files', async () => {
  const dist = tempDir('sm-monaco-');
  try {
    const meta = await buildMonaco(root, dist, ['es2022']);
    const purify = Object.keys(meta.inputs).filter(input => /purify/i.test(input));
    assert.deepEqual(purify.map(p => p.replaceAll('\\', '/').replace(/^.*node_modules\//, '')), ['dompurify/dist/purify.es.mjs']);
    const pinned = JSON.parse(readFileSync(join(root, 'node_modules', 'dompurify', 'package.json'), 'utf8')).version as string;
    const legal = Object.keys(meta.outputs).filter(o => o.endsWith('.LEGAL.txt')).map(o => readFileSync(isAbsolute(o) ? o : join(root, o), 'utf8')).join('\n');
    assert.match(legal, new RegExp(`DOMPurify ${pinned.replaceAll('.', '\\.')}`));
    assert.doesNotMatch(legal, /DOMPurify 3\.4\./);
    for (const file of ['monaco.js', 'monaco.css', 'editor.worker.js', 'ts.worker.js', 'json.worker.js', 'css.worker.js', 'html.worker.js']) {
      assert.ok(existsSync(join(dist, 'monaco', file)), file);
    }
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});
