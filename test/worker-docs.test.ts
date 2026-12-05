// Documents a session writes for the owner: listed and read only from inside its own folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { docsFolder, docsNote, listDocs, readDoc, removeDocs } from '../src/worker/files/docs.ts';

test('a session\'s documents are listed newest first, without hidden ones, and read only from inside its folder', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'sm-docs-')));
  try {
    const folder = await docsFolder(join(base, 'docs'), 's-1');
    writeFileSync(join(folder, 'older.md'), '# Old');
    utimesSync(join(folder, 'older.md'), new Date('2026-10-01T00:00:00Z'), new Date('2026-10-01T00:00:00Z'));
    mkdirSync(join(folder, 'parts'));
    writeFileSync(join(folder, 'parts', 'raw.json'), '{"a":1}');
    writeFileSync(join(folder, '.hidden'), 'x');
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
    writeFileSync(join(folder, 'chart.png'), png);
    writeFileSync(join(folder, 'bom.md'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# With a mark')]));
    writeFileSync(join(base, 'secret.txt'), 'not a document');
    const listed = await listDocs(folder);
    assert.deepEqual(listed.map(d => d.path).sort(), ['bom.md', 'chart.png', 'older.md', 'parts/raw.json']);
    assert.deepEqual(listed.at(-1), { path: 'older.md', size: 5, at: '2026-10-01T00:00:00.000Z' });
    assert.deepEqual(await readDoc(folder, 'older.md'), { path: 'older.md', size: 5, text: '# Old' });
    assert.equal((await readDoc(folder, 'parts/raw.json')).text, '{"a":1}');
    assert.equal((await readDoc(folder, 'bom.md')).text, '# With a mark');
    assert.deepEqual(await readDoc(folder, 'chart.png'), { path: 'chart.png', size: png.length, data: png.toString('base64') });
    assert.deepEqual(await readDoc(folder, 'gone.md'), { path: 'gone.md', size: 0, missing: true });
    for (const bad of ['../secret.txt', join(base, 'secret.txt'), 'parts/../../secret.txt', '', 5]) {
      await assert.rejects(readDoc(folder, bad), /Which document/, String(bad));
    }
    await assert.rejects(readDoc(folder, 'parts'), /not a document/);
    // A link that leads out of the folder is not followed.
    symlinkSync(base, join(folder, 'out'), 'junction');
    await assert.rejects(readDoc(folder, 'out/secret.txt'), /Which document/);
    // What it is told: its folder, in words cmd.exe passes through as they are.
    assert.ok(docsNote(folder).includes(folder));
    assert.doesNotMatch(docsNote('X'), /["&|<>^%!`]/);
    // Removed with the session, and nothing else.
    await removeDocs(join(base, 'docs'), '..');
    assert.ok(existsSync(join(base, 'secret.txt')));
    await removeDocs(join(base, 'docs'), 's-1');
    assert.equal(existsSync(folder), false);
    assert.ok(existsSync(join(base, 'secret.txt')));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a folder that is not there has no documents', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'sm-docs-none-')));
  try {
    assert.deepEqual(await listDocs(join(base, 'missing')), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
