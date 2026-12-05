import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Repos } from '../src/worker/git/index.ts';
import { commit, git, repo, tempDir } from './git-helpers.ts';

/** An approved folder with one repository, and a repository outside it. */
function tree() {
  const base = tempDir();
  const root = join(base, 'projects');
  const api = repo(join(root, 'acme', 'api'));
  mkdirSync(join(api, 'src'));
  writeFileSync(join(api, 'README.md'), 'one\n');
  writeFileSync(join(api, 'src', 'main.ts'), 'export const a = 1;\n');
  writeFileSync(join(api, 'old.txt'), 'goes away\n');
  commit(api, 'First commit');
  mkdirSync(join(root, 'plain', 'docs'), { recursive: true });
  const outside = repo(join(base, 'private', 'secrets'));
  writeFileSync(join(outside, 'key.txt'), 'not for the page\n');
  commit(outside, 'Secret');
  return { base, root, api, outside, repos: new Repos([root], () => git) };
}

const skip = { skip: !git };

test('a file is read and saved, and a save does not write over a change it has not seen', skip, async () => {
  const { base, api, repos } = tree();
  try {
    const opened = (await repos.ask(api, { what: 'read', file: 'README.md' })).file!;
    assert.equal(opened.text, 'one\n');
    const saved = (await repos.ask(api, { what: 'write', file: 'README.md', text: 'one\r\ntwo\r\n', version: opened.version })).file!;
    assert.equal(saved.conflict, undefined);
    assert.equal(readFileSync(join(api, 'README.md'), 'utf8'), 'one\r\ntwo\r\n');
    assert.equal((await repos.ask(api, { what: 'read', file: 'README.md' })).file!.version, saved.version);

    writeFileSync(join(api, 'README.md'), 'changed on the device\n');
    const refused = (await repos.ask(api, { what: 'write', file: 'README.md', text: 'mine\n', version: saved.version })).file!;
    assert.equal(refused.conflict, true);
    assert.equal(readFileSync(join(api, 'README.md'), 'utf8'), 'changed on the device\n');
    await repos.ask(api, { what: 'write', file: 'README.md', text: 'mine\n' });
    assert.equal(readFileSync(join(api, 'README.md'), 'utf8'), 'mine\n');

    await repos.ask(api, { what: 'write', file: 'src/new.ts', text: 'export {};\n' });
    assert.equal(readFileSync(join(api, 'src', 'new.ts'), 'utf8'), 'export {};\n');
    await assert.rejects(repos.ask(api, { what: 'write', file: 'nowhere/new.ts', text: 'x' }), /folder for that file does not exist/);
    rmSync(join(api, 'old.txt'));
    assert.deepEqual((await repos.ask(api, { what: 'write', file: 'old.txt', text: 'x', version: 'abc' })).file, { path: 'old.txt', conflict: true, missing: true });
    assert.deepEqual((await repos.ask(api, { what: 'read', file: 'old.txt' })).file, { path: 'old.txt', missing: true });

    // A byte-order mark is not shown, and is still there after a save.
    writeFileSync(join(api, 'bom.txt'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('with a mark\n')]));
    const marked = (await repos.ask(api, { what: 'read', file: 'bom.txt' })).file!;
    assert.equal(marked.text, 'with a mark\n');
    await repos.ask(api, { what: 'write', file: 'bom.txt', text: 'still marked\n', version: marked.version });
    assert.deepEqual([...readFileSync(join(api, 'bom.txt')).subarray(0, 4)], [0xef, 0xbb, 0xbf, 's'.charCodeAt(0)]);

    writeFileSync(join(api, 'image.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 1]));
    assert.deepEqual((await repos.ask(api, { what: 'read', file: 'image.bin' })).file, { path: 'image.bin', binary: true });
    writeFileSync(join(api, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    assert.deepEqual((await repos.ask(api, { what: 'read', file: 'latin1.txt' })).file, { path: 'latin1.txt', binary: true });
    writeFileSync(join(api, 'huge.txt'), 'x'.repeat(10 * 1024 * 1024 + 1));
    assert.deepEqual((await repos.ask(api, { what: 'read', file: 'huge.txt' })).file, { path: 'huge.txt', tooBig: true, limit: 10 * 1024 * 1024 });
    await assert.rejects(repos.ask(api, { what: 'write', file: 'big.txt', text: 'x'.repeat(10 * 1024 * 1024 + 1) }), /larger than 10 MB/);
    await assert.rejects(repos.ask(api, { what: 'read', file: 'src' }), /is a folder/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a file open in a page is followed where it really is', skip, async () => {
  const base = tempDir();
  try {
    const api = repo(join(base, 'api'));
    writeFileSync(join(api, 'a.txt'), 'a\n');
    commit(api, 'One');
    const followed: string[][] = [];
    const repos = new Repos([base], () => git, { follow: (path, file, real) => followed.push([path, file, real]) });
    await repos.ask(api, { what: 'read', file: 'a.txt' });
    assert.deepEqual(followed, []);
    await repos.ask(api, { what: 'read', file: 'a.txt', watch: true });
    writeFileSync(join(api, 'a.txt'), 'b\n');
    await repos.ask(api, { what: 'diff', file: 'a.txt', watch: true });
    assert.deepEqual(followed, [[api, 'a.txt', join(api, 'a.txt')], [api, 'a.txt', join(api, 'a.txt')]]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('new files and folders are made, with the folders on the way, and uploads keep their bytes', skip, async () => {
  const { base, api, repos } = tree();
  try {
    assert.deepEqual((await repos.ask(api, { what: 'create', file: 'docs/guides/setup', folder: true })).file, { path: 'docs/guides/setup' });
    assert.ok(existsSync(join(api, 'docs', 'guides', 'setup')));
    await assert.rejects(repos.ask(api, { what: 'create', file: 'docs/guides', folder: true }), /already a folder named docs\/guides/);
    await assert.rejects(repos.ask(api, { what: 'create', file: 'README.md', folder: true }), /already a file named README.md/);

    const made = (await repos.ask(api, { what: 'create', file: 'notes/today.md' })).file!;
    assert.equal(readFileSync(join(api, 'notes', 'today.md'), 'utf8'), '');
    assert.equal((await repos.ask(api, { what: 'read', file: 'notes/today.md' })).file!.version, made.version);
    assert.ok((await repos.ask(api, { what: 'status' })).changes!.some(c => c.path === 'notes/today.md' && c.kind === 'untracked'));

    const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0xff, 1, 2]);
    await repos.ask(api, { what: 'create', file: 'assets/logo.png', data: picture.toString('base64') });
    assert.deepEqual(readFileSync(join(api, 'assets', 'logo.png')), picture);
    assert.deepEqual((await repos.ask(api, { what: 'create', file: 'README.md', data: Buffer.from('new').toString('base64') })).file, { path: 'README.md', exists: true });
    assert.equal(readFileSync(join(api, 'README.md'), 'utf8'), 'one\n');
    await repos.ask(api, { what: 'create', file: 'README.md', data: Buffer.from('new\n').toString('base64'), replace: true });
    assert.equal(readFileSync(join(api, 'README.md'), 'utf8'), 'new\n');
    await assert.rejects(repos.ask(api, { what: 'create', file: 'src', data: '', replace: true }), /already a folder named src/);
    await assert.rejects(repos.ask(api, { what: 'create', file: 'README.md/inside.txt' }), /README.md is a file, not a folder/);
    await assert.rejects(repos.ask(api, { what: 'create', file: 'x.txt', data: 'not base64!' }), /not readable/);
    await assert.rejects(repos.ask(api, { what: 'create', file: 'big.bin', data: Buffer.alloc(20 * 1024 * 1024 + 3).toString('base64') }), /larger than/);
    assert.equal(existsSync(join(api, 'big.bin')), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('nothing outside the approved folders or inside .git is read or written', skip, async () => {
  const { base, root, api, outside, repos } = tree();
  try {
    await assert.rejects(repos.ask(outside, { what: 'status' }), /not in an approved area/);
    await assert.rejects(repos.ask(join(root, 'plain'), { what: 'status' }), /Not a git repository/);
    await assert.rejects(repos.ask(join(root, 'missing'), { what: 'status' }), /does not exist/);
    await assert.rejects(repos.ask(join(api, '.git'), { what: 'status' }), /inside \.git|Not a git repository/);
    await assert.rejects(repos.ask('\\\\server\\share\\repo', { what: 'status' }), /must be on this device|does not exist/);
    for (const file of ['../solo/notes.md', '../../private/secrets/key.txt', '.git/config', '.GIT/config', '.git./config', 'git~1/config',
      'src/../../solo/notes.md', '/etc/passwd', 'src//main.ts', 'src\\main.ts', '', 'a\0b']) {
      await assert.rejects(repos.ask(api, { what: 'read', file }), /not a path inside the repository/, file);
      await assert.rejects(repos.ask(api, { what: 'write', file, text: 'x' }), /not a path inside the repository/, file);
      await assert.rejects(repos.ask(api, { what: 'create', file, data: 'eA==' }), /not a path inside the repository/, file);
      await assert.rejects(repos.ask(api, { what: 'create', file, folder: true }), /not a path inside the repository/, file);
    }
    for (const file of ['.git/hooks/pre-commit', 'src/.git/x', 'new/.git', 'new/../../escape']) {
      await assert.rejects(repos.ask(api, { what: 'create', file, data: 'eA==' }), /not a path inside the repository/, file);
    }
    assert.equal(existsSync(join(api, '.git', 'hooks', 'pre-commit')), false);
    assert.equal(existsSync(join(api, 'new')), false);
    assert.equal(readFileSync(join(outside, 'key.txt'), 'utf8'), 'not for the page\n');

    // A link inside the repository that leads out of the approved folders is not followed.
    let linked = true;
    try { symlinkSync(outside, join(api, 'way-out'), 'junction'); } catch { linked = false; }
    if (linked) {
      await assert.rejects(repos.ask(api, { what: 'read', file: 'way-out/key.txt' }), /outside the approved folders/);
      await assert.rejects(repos.ask(api, { what: 'write', file: 'way-out/key.txt', text: 'x' }), /outside the approved folders/);
      await assert.rejects(repos.ask(api, { what: 'write', file: 'way-out/new.txt', text: 'x' }), /outside the approved folders/);
      await assert.rejects(repos.ask(api, { what: 'list', dir: 'way-out' }), /outside the approved folders/);
      await assert.rejects(repos.ask(api, { what: 'create', file: 'way-out/new.txt' }), /outside the approved folders/);
      await assert.rejects(repos.ask(api, { what: 'create', file: 'way-out/key.txt', data: 'eA==', replace: true }), /outside the approved folders/);
      await assert.rejects(repos.ask(api, { what: 'create', file: 'way-out/deeper/new.txt', data: 'eA==' }), /outside the approved folders/);
      await assert.rejects(repos.ask(api, { what: 'create', file: 'way-out/made', folder: true }), /outside the approved folders/);
      await assert.rejects(repos.ask(join(api, 'way-out'), { what: 'status' }), /not in an approved area/);
      assert.equal(existsSync(join(outside, 'new.txt')), false);
      assert.equal(existsSync(join(outside, 'deeper')), false);
      assert.equal(existsSync(join(outside, 'made')), false);
      assert.equal(readFileSync(join(outside, 'key.txt'), 'utf8'), 'not for the page\n');
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
