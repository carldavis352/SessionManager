// The folder picker and the Explorer list only what is inside the approved folders (and the
// uploads folder), never anything inside .git.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browse } from '../src/worker/files/browse.ts';
import { listFolders } from '../src/worker/files/folders.ts';

/** An approved folder with a few projects in it, next to a folder that is not approved. */
function tree() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-folders-')));
  const root = join(base, 'projects');
  for (const dir of ['acme-site/tools/report-builder', 'acme-site/src', 'rocket-sim/tools',
    'rocket-sim/node_modules/tools', 'rocket-sim/.git/hooks', 'zeta', 'Alpha']) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  writeFileSync(join(root, 'notes.txt'), 'a file, not a folder');
  mkdirSync(join(base, 'private', 'secrets'), { recursive: true });
  return { base, root, outside: join(base, 'private') };
}
const names = (l: { folders: { name: string }[] }) => l.folders.map(f => f.name);

test('the picker lists the approved folders, then what is inside them', async () => {
  const { base, root } = tree();
  try {
    // An approved folder that does not exist is left out rather than failing the list.
    assert.deepEqual(await listFolders([root, join(base, 'missing')]), { folders: [{ path: root, name: root }] });
    const top = await listFolders([root], root);
    assert.equal(top.path, root);
    assert.equal(top.parent, undefined);
    assert.deepEqual(names(top), ['acme-site', 'Alpha', 'rocket-sim', 'zeta']);
    assert.equal(top.folders[0]!.path, join(root, 'acme-site'));
    // Hidden folders and dependencies are not places to start a session.
    const project = await listFolders([root], join(root, 'rocket-sim'));
    assert.deepEqual(names(project), ['tools']);
    assert.equal(project.parent, root);
    assert.deepEqual(await listFolders([root], root, undefined, { listed: 2 }).then(l => [names(l), l.truncated]), [['acme-site', 'Alpha'], true]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('nothing outside the approved folders is listed, however it is reached, nor inside .git', async () => {
  const { base, root, outside } = tree();
  try {
    await assert.rejects(listFolders([root], outside), /not in an approved area/);
    await assert.rejects(listFolders([root], join(root, '..', 'private')), /not in an approved area/);
    await assert.rejects(listFolders([root], join(root, 'nope')), /Folder does not exist/);
    await assert.rejects(listFolders([root], join(root, 'rocket-sim', '.git', 'hooks')), /inside \.git/);
    // A link out of the approved folder is not followed; a link within it is an ordinary folder.
    symlinkSync(outside, join(root, 'escape'), 'junction');
    symlinkSync(join(root, 'zeta'), join(root, 'shortcut'), 'junction');
    symlinkSync(join(root, 'rocket-sim', '.git'), join(root, 'git-link'), 'junction');
    assert.deepEqual(names(await listFolders([root], root)), ['acme-site', 'Alpha', 'rocket-sim', 'shortcut', 'zeta']);
    await assert.rejects(listFolders([root], join(root, 'escape')), /not in an approved area/);
    await assert.rejects(listFolders([root], join(root, 'git-link')), /inside \.git/);
    assert.deepEqual(names(await listFolders([root], undefined, 'secrets')), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('search finds folders by the words in their name and path', async () => {
  const { base, root } = tree();
  try {
    const find = async (query: string, limits = {}) => names(await listFolders([root], undefined, query, limits));
    assert.deepEqual(await find('tools'), [join('acme-site', 'tools'), join('rocket-sim', 'tools')]);
    // Every word must be in the path and one in the folder's own name: the project, not everything under it.
    assert.deepEqual(await find('acme'), ['acme-site']);
    assert.deepEqual(await find('acme tools'), [join('acme-site', 'tools')]);
    assert.deepEqual(await find('BUILDER'), [join('acme-site', 'tools', 'report-builder')]);
    assert.deepEqual(await find('hooks'), []);
    assert.deepEqual(await find('nothing-like-this'), []);
    assert.deepEqual(await find('tools', { depth: 1 }), []);
    const limited = await listFolders([root], undefined, 'tools', { found: 1 });
    assert.deepEqual([names(limited), limited.truncated], [[join('acme-site', 'tools')], true]);
    // Searching inside one project stays inside it.
    assert.deepEqual(names(await listFolders([root], join(root, 'rocket-sim'), 'tools')), ['tools']);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('the Explorer lists the places, then folders and files in them, and finds files by name', async () => {
  const { base, root, outside } = tree();
  const uploads = join(base, 'Downloads');
  mkdirSync(uploads);
  writeFileSync(join(uploads, '20261016-150504-red.png'), 'png');
  writeFileSync(join(root, 'rocket-sim', 'tools', 'thrust.ts'), 'export const thrust = 1;\n');
  writeFileSync(join(root, 'rocket-sim', 'node_modules', 'tools', 'thrust.ts'), 'not looked into');
  writeFileSync(join(root, 'rocket-sim', '.git', 'hooks', 'thrust-hook'), 'not looked into either');
  writeFileSync(join(root, '.env'), 'hidden');
  try {
    // The approved folders and the uploads folder, marked so; one that is not there is left out.
    assert.deepEqual(await browse([root, join(base, 'missing')], uploads), {
      entries: [{ path: root, name: root, folder: true }, { path: uploads, name: uploads, folder: true, uploads: true }],
    });
    // Folders first, then files, with their size; hidden ones only when asked for.
    const top = await browse([root], uploads, root);
    assert.deepEqual(top.entries.map(e => [e.name, !!e.folder, e.size]), [
      ['acme-site', true, undefined], ['Alpha', true, undefined], ['rocket-sim', true, undefined], ['zeta', true, undefined], ['notes.txt', false, 20],
    ]);
    assert.ok(top.entries.every(e => e.modified));
    assert.equal(top.parent, undefined);
    assert.ok((await browse([root], uploads, root, undefined, true)).entries.some(e => e.name === '.env'));
    const project = await browse([root], uploads, join(root, 'rocket-sim'));
    assert.deepEqual([project.entries.map(e => e.name), project.parent], [['node_modules', 'tools'], root]);
    assert.deepEqual((await browse([root], uploads, uploads)).entries.map(e => e.path), [join(uploads, '20261016-150504-red.png')]);

    // Found by name, files too, nearest first; dependencies and .git are not looked into.
    const found = await browse([root], uploads, undefined, 'thrust', true);
    assert.deepEqual(found.entries.map(e => [e.name, !!e.folder]), [[join('rocket-sim', 'tools', 'thrust.ts'), false]]);
    assert.deepEqual((await browse([root], uploads, undefined, 'red png')).entries.map(e => e.path), [join(uploads, '20261016-150504-red.png')]);
    assert.deepEqual((await browse([root], uploads, join(root, 'acme-site'), 'tools')).entries.map(e => e.name), ['tools']);

    // .git is listed among hidden things, but never opened.
    assert.ok((await browse([root], uploads, join(root, 'rocket-sim'), undefined, true)).entries.some(e => e.name === '.git'));
    await assert.rejects(browse([root], uploads, join(root, 'rocket-sim', '.git'), undefined, true), /inside \.git/);

    // Nothing outside the places.
    await assert.rejects(browse([root], uploads, outside), /not in an approved area/);
    await assert.rejects(browse([root], uploads, join(root, 'notes.txt')), /Not a folder/);
    await assert.rejects(browse([root], uploads, join(root, 'nope')), /does not exist/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
