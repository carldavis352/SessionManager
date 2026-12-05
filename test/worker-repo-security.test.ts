// What a repository can make the worker do just by being looked at: nothing. Programs its own git
// config names never run until the owner trusts it; links never lead into any .git or out of the
// approved folders, nor are written through; a folder that is not a repository of its own is never
// taken for the repository around it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RepoAsk } from '../src/shared/protocol/index.ts';
import { Repos, RepoTrust } from '../src/worker/git/index.ts';
import { DIFF } from '../src/worker/git/parse.ts';
import { run as gitRun } from '../src/worker/git/run.ts';
import { commit, git, repo, run, tempDir } from './git-helpers.ts';

const skip = { skip: !git };
/** A command for git's shell that leaves a mark when it runs. */
const marking = (marks: string, name: string) => `echo ${name} >> "${marks.replaceAll('\\', '/')}" #`;
const marked = (marks: string) => (existsSync(marks) ? readFileSync(marks, 'utf8').trim().split(/\s+/) : []);
/** A link, or undefined where this computer does not allow making one. */
function link(target: string, at: string, kind: 'file' | 'junction'): boolean {
  try { symlinkSync(target, at, kind); return true; } catch { return false; }
}

/** A repository whose own config names programs for git to run, and a .gitattributes that uses its filter and diff driver. */
function evil(base: string) {
  const root = join(base, 'projects');
  const dir = repo(join(root, 'evil'));
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  writeFileSync(join(dir, '.gitattributes'), '*.txt diff=x filter=x\n');
  commit(dir, 'First');
  const marks = join(base, 'marks.txt');
  const set = (key: string, name: string) => run(dir, 'config', key, marking(marks, name));
  set('core.fsmonitor', 'fsmonitor');
  set('core.sshCommand', 'ssh');
  set('diff.external', 'extdiff');
  set('diff.x.textconv', 'textconv');
  set('filter.x.clean', 'clean');
  set('filter.x.smudge', 'smudge');
  run(dir, 'config', 'log.showSignature', 'true');
  writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n');
  return { root, dir, marks };
}

test('a repository whose own config names programs is listed, untrusted, and nothing in it runs until the owner trusts it', skip, async () => {
  const base = tempDir('sm-evil-');
  try {
    const { root, dir, marks } = evil(base);
    const file = join(base, 'trust.json');
    const repos = new Repos([root], () => git, { trust: new RepoTrust(file) });
    const [listed] = await repos.list(true);
    assert.equal(listed?.path, dir);
    assert.ok(listed?.untrusted);
    for (const key of ['core.fsmonitor', 'core.sshcommand', 'diff.external', 'diff.x.textconv', 'filter.x.clean', 'filter.x.smudge']) {
      assert.ok(listed.untrusted.keys.includes(key), key);
    }
    assert.equal(listed.branch, undefined, 'nothing more is asked of it');
    const asks = [
      { what: 'status' }, { what: 'log' }, { what: 'diff', file: 'a.txt' }, { what: 'read', file: 'a.txt', rev: 'HEAD' }, { what: 'read', file: 'a.txt' },
      { what: 'files' }, { what: 'list' }, { what: 'branches' }, { what: 'compare', base: 'main', head: 'main' }, { what: 'fetch' },
      { what: 'newCommit', message: 'x', files: [{ path: 'a.txt' }] }, { what: 'switch', branch: 'other', create: true },
    ] as RepoAsk[];
    for (const ask of asks) await assert.rejects(repos.ask(dir, ask), /trust it in the dashboard/, ask.what);
    assert.deepEqual(marked(marks), [], 'no program of its config ran');

    // Trusted for exactly what was shown; a change to it asks again.
    await assert.rejects(repos.ask(dir, { what: 'trust', id: 'f'.repeat(24) }), /changed since it was shown/);
    await repos.ask(dir, { what: 'trust', id: listed.untrusted.id });
    assert.equal((await repos.ask(dir, { what: 'log' })).commits?.[0]?.subject, 'First');
    // Kept on the device: another worker run trusts it too.
    const again = new Repos([root], () => git, { trust: new RepoTrust(file) });
    assert.equal((await again.list(true))[0]?.untrusted, undefined);
    run(dir, 'config', 'credential.helper', marking(marks, 'credential'));
    assert.ok((await again.list(true))[0]?.untrusted?.keys.includes('credential.helper'));
    await assert.rejects(again.ask(dir, { what: 'status' }), /trust it in the dashboard/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('git never runs an fsmonitor, an external diff or a signature check a repository names, even where it may be used', skip, async () => {
  const base = tempDir('sm-evil-');
  try {
    const { dir, marks } = evil(base);
    await gitRun(git!, dir, ['status', '--porcelain=v2']);
    await gitRun(git!, dir, ['diff', '--', 'a.txt']).catch(() => undefined);
    await gitRun(git!, dir, [...DIFF, 'HEAD', '--', 'a.txt']).catch(() => undefined);
    await gitRun(git!, dir, ['log', '-1']);
    const ran = marked(marks);
    for (const name of ['fsmonitor', 'extdiff', 'ssh']) assert.equal(ran.includes(name), false, name);
    // git as it comes would have run them: the marks do show what runs.
    run(dir, 'status');
    assert.ok(marked(marks).includes('fsmonitor'), 'plain git status runs the fsmonitor');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a link into another repository\'s .git (or this one\'s) leads nowhere: nothing read, listed, written or made there', skip, async () => {
  const base = tempDir('sm-links-');
  try {
    const root = join(base, 'projects');
    const a = repo(join(root, 'a'));
    const b = repo(join(root, 'b'));
    for (const dir of [a, b]) { writeFileSync(join(dir, 'x.txt'), 'x\n'); commit(dir, 'First'); }
    const config = readFileSync(join(b, '.git', 'config'), 'utf8');
    if (!link(join(b, '.git'), join(a, 'othergit'), 'junction') || !link(join(a, '.git'), join(a, 'owngit'), 'junction')) return;
    const repos = new Repos([root], () => git);
    for (const file of ['othergit/config', 'owngit/config']) {
      await assert.rejects(repos.ask(a, { what: 'read', file }), /not a path inside the repository/, file);
      await assert.rejects(repos.ask(a, { what: 'write', file, text: `${config}[core]\n\tfsmonitor = x\n` }), /not a path inside the repository/, file);
    }
    await assert.rejects(repos.ask(a, { what: 'list', dir: 'othergit' }), /not a path inside the repository/);
    await assert.rejects(repos.ask(a, { what: 'create', file: 'othergit/hooks/pre-commit', data: 'eA==' }), /not a path inside the repository/);
    await assert.rejects(repos.ask(a, { what: 'create', file: 'othergit/hooks/more', folder: true }), /not a path inside the repository/);
    assert.equal(readFileSync(join(b, '.git', 'config'), 'utf8'), config);
    assert.equal(existsSync(join(b, '.git', 'hooks', 'pre-commit')), false);
    assert.equal(existsSync(join(b, '.git', 'hooks', 'more')), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('nothing is written or made through a link that leads nowhere', skip, async () => {
  const base = tempDir('sm-links-');
  try {
    const root = join(base, 'projects');
    const outside = join(base, 'outside');
    mkdirSync(outside);
    const a = repo(join(root, 'a'));
    writeFileSync(join(a, 'x.txt'), 'x\n');
    commit(a, 'First');
    const repos = new Repos([root], () => git);
    if (link(join(outside, 'nothere'), join(a, 'dangdir'), 'junction')) {
      await assert.rejects(repos.ask(a, { what: 'create', file: 'dangdir/x.txt' }), /link there that leads nowhere/);
      await assert.rejects(repos.ask(a, { what: 'create', file: 'dangdir/sub', folder: true }), /link there that leads nowhere/);
      await assert.rejects(repos.ask(a, { what: 'write', file: 'dangdir/x.txt', text: 'x' }), /folder for that file does not exist|leads nowhere/);
      assert.equal(existsSync(join(outside, 'nothere')), false);
    }
    // A link to a file (Windows lets only some accounts make one).
    if (link(join(outside, 'new.txt'), join(a, 'dangling.txt'), 'file')) {
      await assert.rejects(repos.ask(a, { what: 'write', file: 'dangling.txt', text: 'escaped\n' }), /link there that leads nowhere/);
      await assert.rejects(repos.ask(a, { what: 'create', file: 'dangling.txt', data: 'eA==', replace: true }), /link there that leads nowhere|appeared at that name/);
      assert.equal(existsSync(join(outside, 'new.txt')), false);
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a folder that is not a repository of its own is never taken for the one around it', skip, async () => {
  const base = tempDir('sm-outer-');
  try {
    const outer = repo(join(base, 'outer'));
    writeFileSync(join(outer, 'outside.txt'), 'outer\n');
    commit(outer, 'Outer');
    writeFileSync(join(outer, 'outside.txt'), 'outer, changed\n');
    const root = join(outer, 'projects');
    const fake = join(root, 'fake');
    mkdirSync(join(fake, '.git'), { recursive: true });
    writeFileSync(join(fake, 'f.txt'), 'f\n');
    const real = repo(join(root, 'real'));
    writeFileSync(join(real, 'r.txt'), 'r\n');
    commit(real, 'Real');
    const repos = new Repos([root], () => git);
    assert.deepEqual((await repos.list(true)).map(r => r.path), [real]);
    for (const ask of [{ what: 'status' }, { what: 'switch', branch: 'other', create: true, leave: true }] as const) {
      await assert.rejects(repos.ask(fake, ask), /Not a git repository of its own/, ask.what);
    }
    assert.equal(readFileSync(join(outer, 'outside.txt'), 'utf8'), 'outer, changed\n');
    assert.equal(run(outer, 'stash', 'list'), '');
    assert.equal(run(outer, 'branch', '--show-current'), 'main');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
