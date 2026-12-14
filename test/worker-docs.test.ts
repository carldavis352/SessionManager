// Documents a session writes for the owner: listed and read only from inside its own folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { carryDocs, docsFolder, docsNote, docsPath, listDocs, readDoc, removeDocs } from '../src/worker/files/docs.ts';

const ID = '0a1b2c3d-1111-4222-8333-444455556666';

test('a session\'s documents are listed newest first, without hidden ones, and read only from inside its folder', async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-docs-')));
  const root = join(base, 'docs');
  try {
    const folder = await docsFolder(root, ID);
    writeFileSync(join(folder, 'older.md'), '# Old');
    utimesSync(join(folder, 'older.md'), new Date('2026-10-01T00:00:00Z'), new Date('2026-10-01T00:00:00Z'));
    mkdirSync(join(folder, 'parts'));
    writeFileSync(join(folder, 'parts', 'raw.json'), '{"a":1}');
    writeFileSync(join(folder, '.hidden'), 'x');
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
    writeFileSync(join(folder, 'chart.png'), png);
    writeFileSync(join(folder, 'bom.md'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# With a mark')]));
    writeFileSync(join(base, 'secret.txt'), 'not a document');
    const listed = await listDocs(root, ID);
    assert.deepEqual(listed.map(d => d.path).sort(), ['bom.md', 'chart.png', 'older.md', 'parts/raw.json']);
    assert.deepEqual(listed.at(-1), { path: 'older.md', size: 5, at: '2026-10-01T00:00:00.000Z' });
    assert.deepEqual(await readDoc(root, ID, 'older.md'), { path: 'older.md', size: 5, text: '# Old' });
    assert.equal((await readDoc(root, ID, 'parts/raw.json')).text, '{"a":1}');
    assert.equal((await readDoc(root, ID, 'bom.md')).text, '# With a mark');
    assert.deepEqual(await readDoc(root, ID, 'chart.png'), { path: 'chart.png', size: png.length, data: png.toString('base64') });
    assert.deepEqual(await readDoc(root, ID, 'gone.md'), { path: 'gone.md', size: 0, missing: true });
    for (const bad of ['../secret.txt', join(base, 'secret.txt'), 'parts/../../secret.txt', '', 5, '\\\\server\\share\\x', '//server/share/x']) {
      await assert.rejects(readDoc(root, ID, bad), /Which document/, String(bad));
    }
    await assert.rejects(readDoc(root, ID, 'parts'), /not a document/);
    // A link that leads out of the folder is not followed.
    symlinkSync(base, join(folder, 'out'), 'junction');
    await assert.rejects(readDoc(root, ID, 'out/secret.txt'), /Which document/);
    // What it is told: its folder, in words cmd.exe passes through as they are.
    assert.ok(docsNote(folder).includes(folder));
    assert.match(docsNote(folder), /not a scratchpad/);
    assert.doesNotMatch(docsNote('X'), /["&|<>^%!`]/);
    // Removed with the session, and nothing else.
    await removeDocs(root, '..');
    assert.ok(existsSync(join(base, 'secret.txt')));
    await removeDocs(root, ID);
    assert.equal(existsSync(folder), false);
    assert.ok(existsSync(join(base, 'secret.txt')));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('only an ID this app gives names a documents folder, so no ID reaches a folder elsewhere', async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-docs-ids-')));
  const root = join(base, 'data', 'docs');
  try {
    // Something private beside the documents root, as a home folder's .ssh would be.
    mkdirSync(join(base, '.ssh'), { recursive: true });
    writeFileSync(join(base, '.ssh', 'id_ed25519'), 'invented key');
    mkdirSync(root, { recursive: true });
    for (const id of ['../../.ssh', '..', '.', 's-1', 'ext-claude-x', `${ID}/..`, '']) {
      assert.throws(() => docsPath(root, id), /not a session with documents/, id);
      await assert.rejects(docsFolder(root, id), /not a session with documents/, id);
      assert.deepEqual(await listDocs(root, id), [], id);
      assert.deepEqual(await readDoc(root, id, 'id_ed25519'), { path: 'id_ed25519', size: 0, missing: true }, id);
    }
    // A session folder swapped for a link that leads out of the root is not read either.
    symlinkSync(join(base, '.ssh'), join(root, ID), 'junction');
    assert.deepEqual(await readDoc(root, ID, 'id_ed25519'), { path: 'id_ed25519', size: 0, missing: true });
    assert.deepEqual(await listDocs(root, ID), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a folder that is not there has no documents', async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-docs-none-')));
  try {
    assert.deepEqual(await listDocs(join(base, 'missing'), ID), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a moved session\'s documents are written into the new folder, only as plain names inside it', async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-docs-carry-')));
  try {
    const folder = await docsFolder(join(base, 'docs'), ID);
    writeFileSync(join(folder, 'kept.md'), 'mine');
    const written = await carryDocs(folder, [
      { path: 'plan.md', text: '# Plan' },
      { path: 'parts/chart.png', data: Buffer.from([1, 2, 3]).toString('base64') },
      { path: 'kept.md', text: 'not over it' },
      { path: '../outside.md', text: 'x' },
      { path: '.hidden', text: 'x' },
      { path: 'a/../../b.md', text: 'x' },
      { path: join(base, 'abs.md'), text: 'x' },
      { path: 'C:/abs.md', text: 'x' },
      { path: 'one/two/three/four.md', text: 'too deep' },
      { path: 'empty.md' },
    ]);
    assert.deepEqual(written, ['plan.md', 'parts/chart.png']);
    assert.equal(readFileSync(join(folder, 'plan.md'), 'utf8'), '# Plan');
    assert.deepEqual([...readFileSync(join(folder, 'parts', 'chart.png'))], [1, 2, 3]);
    assert.equal(readFileSync(join(folder, 'kept.md'), 'utf8'), 'mine');
    assert.equal(existsSync(join(base, 'docs', 'outside.md')), false);
    assert.equal(existsSync(join(base, 'b.md')), false);
    assert.equal(existsSync(join(base, 'abs.md')), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
