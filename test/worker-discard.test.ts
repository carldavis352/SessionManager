import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RepoDiff } from '../src/shared/protocol/index.ts';
import { Repos } from '../src/worker/git/index.ts';
import { git, repo, run, tempDir } from './git-helpers.ts';

const lines = (n: number, change: (i: number) => string = i => `line ${i}`) => Array.from({ length: n }, (_, i) => change(i + 1)).join('\n') + '\n';
const pick = (diff: RepoDiff, keep: (text: string, kind: string) => boolean) => diff.hunks.flatMap(h => h.lines)
  .flatMap((line, i) => line.kind !== ' ' && keep(line.text, line.kind) ? [i] : []);
const skip = { skip: !git };
const app = (base: string) => repo(join(base, 'projects', 'app'));

test('changes are discarded: whole files of every kind, or some lines of one, and nothing else', skip, async () => {
  const base = tempDir('sm-discard-');
  try {
    const dir = app(base);
    const files: Record<string, string> = { 'long.txt': lines(30), 'whole.txt': 'before\n', 'staged.txt': 'before\n', 'gone.txt': 'bye\n', 'old name.txt': 'moved\n', 'kept.txt': 'kept\n', 'both.txt': 'x\n' };
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    run(dir, 'add', '-A');
    run(dir, 'commit', '-q', '-m', 'First');
    writeFileSync(join(dir, 'long.txt'), lines(30, i => (i === 3 ? 'line THREE' : i === 25 ? 'line TWENTY-FIVE' : `line ${i}`)));
    writeFileSync(join(dir, 'whole.txt'), 'after\n');
    writeFileSync(join(dir, 'staged.txt'), 'staged\n');
    run(dir, 'add', 'staged.txt');
    writeFileSync(join(dir, 'staged.txt'), 'staged, then changed again\n');
    rmSync(join(dir, 'gone.txt'));
    run(dir, 'mv', 'old name.txt', 'new name.txt');
    mkdirSync(join(dir, 'fresh'));
    writeFileSync(join(dir, 'fresh', 'new [1].txt'), 'new\n');
    writeFileSync(join(dir, 'added.txt'), 'added\n');
    run(dir, 'add', 'added.txt');
    writeFileSync(join(dir, 'some new.txt'), 'keep\ndrop\nkeep too\n');
    writeFileSync(join(dir, 'kept.txt'), 'kept, and changed\n');
    writeFileSync(join(dir, 'both.txt'), 'y\n');
    run(dir, 'add', 'both.txt');
    const repos = new Repos([base], () => git);

    const long = (await repos.ask(dir, { what: 'diff', file: 'long.txt' })).diff!;
    const answer = await repos.ask(dir, { what: 'discard', files: [{ path: 'long.txt', lines: pick(long, text => /THREE|line 3$/.test(text)), diff: long.id }] });
    assert.deepEqual(answer, { discarded: ['long.txt'] });
    assert.equal(readFileSync(join(dir, 'long.txt'), 'utf8'), lines(30, i => (i === 25 ? 'line TWENTY-FIVE' : `line ${i}`)));
    const fresh = (await repos.ask(dir, { what: 'diff', file: 'some new.txt' })).diff!;
    await repos.ask(dir, { what: 'discard', files: [{ path: 'some new.txt', lines: pick(fresh, text => text === 'drop'), diff: fresh.id }] });
    assert.equal(readFileSync(join(dir, 'some new.txt'), 'utf8'), 'keep\nkeep too\n');
    const both = (await repos.ask(dir, { what: 'diff', file: 'both.txt' })).diff!;
    await repos.ask(dir, { what: 'discard', files: [{ path: 'both.txt', lines: pick(both, () => true), diff: both.id }] });
    assert.equal(readFileSync(join(dir, 'both.txt'), 'utf8'), 'x\n');

    const { discarded } = await repos.ask(dir, {
      what: 'discard',
      files: [...['whole.txt', 'staged.txt', 'gone.txt', 'fresh/new [1].txt', 'added.txt', 'not-changed.txt'].map(path => ({ path })), { path: 'new name.txt', from: 'old name.txt' }],
    });
    assert.deepEqual(discarded!.sort(), ['added.txt', 'fresh/new [1].txt', 'gone.txt', 'new name.txt', 'staged.txt', 'whole.txt']);
    for (const name of ['whole.txt', 'staged.txt', 'gone.txt', 'old name.txt']) assert.equal(readFileSync(join(dir, name), 'utf8'), files[name], name);
    for (const name of ['new name.txt', 'fresh/new [1].txt', 'added.txt']) assert.equal(existsSync(join(dir, name)), false, name);
    assert.deepEqual(run(dir, 'diff', '--name-only').split('\n'), ['kept.txt', 'long.txt']);
    assert.equal(run(dir, 'ls-files', '--others', '--exclude-standard'), 'some new.txt');
    assert.equal(run(dir, 'diff', '--cached', '--name-only'), '');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('discarding is refused for lines chosen from an older version, mid-merge, and outside the repository', skip, async () => {
  const base = tempDir('sm-discard-');
  try {
    const dir = app(base);
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n');
    run(dir, 'add', '-A');
    run(dir, 'commit', '-q', '-m', 'First');
    writeFileSync(join(dir, 'a.txt'), 'one\nTWO\n');
    const repos = new Repos([base], () => git);
    const diff = (await repos.ask(dir, { what: 'diff', file: 'a.txt' })).diff!;
    writeFileSync(join(dir, 'a.txt'), 'ONE\nTWO\n');
    await assert.rejects(repos.ask(dir, { what: 'discard', files: [{ path: 'a.txt', lines: pick(diff, () => true), diff: diff.id }] }), /changed on the device after its lines were chosen/);
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'ONE\nTWO\n');
    writeFileSync(join(dir, 'b.txt'), 'new\n');
    await assert.rejects(repos.ask(dir, { what: 'discard', files: [{ path: 'b.txt' }, { path: 'a.txt', lines: pick(diff, () => true), diff: diff.id }] }), /changed on the device/);
    assert.ok(existsSync(join(dir, 'b.txt')));

    await assert.rejects(repos.ask(dir, { what: 'discard', files: [] }), /at least one file to discard/);
    await assert.rejects(repos.ask(dir, { what: 'discard', files: [{ path: '../elsewhere.txt' }] }), /not a path inside/);
    await assert.rejects(repos.ask(dir, { what: 'discard', files: [{ path: '.git/config' }] }), /not a path inside/);
    mkdirSync(join(dir, 'inner'));
    run(join(dir, 'inner'), 'init', '-q');
    writeFileSync(join(dir, 'inner', 'x.txt'), 'x\n');
    await assert.rejects(repos.ask(dir, { what: 'discard', files: [{ path: 'inner/' }] }), /repository of its own/);
    assert.ok(existsSync(join(dir, 'inner', 'x.txt')));

    writeFileSync(join(dir, '.git', 'MERGE_HEAD'), `${run(dir, 'rev-parse', 'HEAD')}\n`);
    await assert.rejects(repos.ask(dir, { what: 'discard', files: [{ path: 'a.txt' }] }), /A merge is under way/);
    rmSync(join(dir, '.git', 'MERGE_HEAD'));
    await repos.ask(dir, { what: 'discard', files: [{ path: 'a.txt' }, { path: 'b.txt' }] });
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\n');
    assert.equal(existsSync(join(dir, 'b.txt')), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('before the first commit, discarding a file deletes it; with Windows line endings, lines are taken back in them', skip, async () => {
  const base = tempDir('sm-discard-');
  try {
    const dir = app(base);
    writeFileSync(join(dir, 'a.txt'), 'a\n');
    writeFileSync(join(dir, 'b.txt'), 'b\n');
    run(dir, 'add', 'a.txt');
    const repos = new Repos([base], () => git);
    assert.deepEqual((await repos.ask(dir, { what: 'discard', files: [{ path: 'a.txt' }, { path: 'b.txt' }] })).discarded, ['a.txt', 'b.txt']);
    assert.equal(run(dir, 'status', '--porcelain'), '');
    assert.equal(existsSync(join(dir, 'a.txt')), false);

    run(dir, 'config', 'core.autocrlf', 'true');
    writeFileSync(join(dir, 'crlf.txt'), 'one\r\ntwo\r\nthree\r\n');
    run(dir, 'add', 'crlf.txt');
    run(dir, 'commit', '-q', '-m', 'First');
    writeFileSync(join(dir, 'crlf.txt'), 'one\r\nTWO\r\nthree\r\nfour\r\n');
    const diff = (await repos.ask(dir, { what: 'diff', file: 'crlf.txt' })).diff!;
    await repos.ask(dir, { what: 'discard', files: [{ path: 'crlf.txt', lines: pick(diff, text => /two/i.test(text)), diff: diff.id }] });
    assert.equal(readFileSync(join(dir, 'crlf.txt'), 'utf8'), 'one\r\ntwo\r\nthree\r\nfour\r\n');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
