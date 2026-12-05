// Sessions run only in approved folders, judged by real paths, and never inside .git.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvedFolder, insideGit, realRoots } from '../src/worker/files/roots.ts';

function tree() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-roots-')));
  const root = join(base, 'projects');
  mkdirSync(join(root, 'example-project', '.git', 'hooks'), { recursive: true });
  mkdirSync(join(root, 'example-project', 'src'), { recursive: true });
  mkdirSync(join(base, 'outside'), { recursive: true });
  writeFileSync(join(root, 'notes.txt'), 'a file');
  return { base, root };
}

test('a folder inside an approved one is given as its real path', async () => {
  const { base, root } = tree();
  try {
    assert.equal(await approvedFolder([root], root), root);
    assert.equal(await approvedFolder([root], join(root, 'example-project', 'src')), join(root, 'example-project', 'src'));
    assert.equal(await approvedFolder([join(base, 'missing'), root], join(root, 'example-project')), join(root, 'example-project'));
    assert.deepEqual(await realRoots([root, root, join(base, 'missing')]), [root]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('missing folders, files, folders elsewhere and .git are refused', async () => {
  const { base, root } = tree();
  try {
    await assert.rejects(approvedFolder([root], join(root, 'nope')), /Folder does not exist/);
    await assert.rejects(approvedFolder([root], join(root, 'notes.txt')), /Folder does not exist/);
    await assert.rejects(approvedFolder([root], join(base, 'outside')), /not in an approved area/);
    await assert.rejects(approvedFolder([root], join(root, '..', 'outside')), /not in an approved area/);
    await assert.rejects(approvedFolder([root], join(root, 'example-project', '.git')), /inside \.git/);
    await assert.rejects(approvedFolder([root], join(root, 'example-project', '.git', 'hooks')), /inside \.git/);
    assert.equal(insideGit(root, join(root, 'a', '.git', 'b')), true);
    assert.equal(insideGit(root, join(root, 'a', '.github')), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a link is judged by where it leads', async () => {
  const { base, root } = tree();
  try {
    symlinkSync(join(base, 'outside'), join(root, 'escape'), 'junction');
    symlinkSync(join(root, 'example-project', '.git'), join(root, 'git-link'), 'junction');
    symlinkSync(join(root, 'example-project'), join(base, 'outside', 'way-in'), 'junction');
    await assert.rejects(approvedFolder([root], join(root, 'escape')), /not in an approved area/);
    await assert.rejects(approvedFolder([root], join(root, 'git-link')), /inside \.git/);
    // A link from elsewhere into an approved folder leads to an approved folder.
    assert.equal(await approvedFolder([root], join(base, 'outside', 'way-in')), join(root, 'example-project'));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
