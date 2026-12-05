import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Repos } from '../src/worker/git/index.ts';
import { parseConfig, parseNameStatus, parseStatus } from '../src/worker/git/parse.ts';
import { cleanRemote, withoutSignIn } from '../src/worker/git/run.ts';
import { commit, git, repo, run, signedInRemote, tempDir } from './git-helpers.ts';

/** An approved folder with a repository in a company folder, one directly inside, and one outside the approved area. */
function tree() {
  const base = tempDir();
  const root = join(base, 'projects');
  const api = repo(join(root, 'acme', 'api'));
  mkdirSync(join(api, 'src'));
  writeFileSync(join(api, 'README.md'), 'one\n');
  writeFileSync(join(api, 'src', 'main.ts'), 'export const a = 1;\n');
  writeFileSync(join(api, 'old.txt'), 'goes away\n');
  writeFileSync(join(api, 'moves.txt'), 'the same text in a file that is renamed later\n');
  writeFileSync(join(api, '.gitignore'), 'dist/\n');
  const first = commit(api, 'First commit');
  const remote = signedInRemote();
  run(api, 'remote', 'add', 'origin', remote.url);
  const solo = repo(join(root, 'solo'));
  writeFileSync(join(solo, 'notes.md'), 'notes\n');
  commit(solo, 'Notes');
  mkdirSync(join(root, 'plain', 'docs'), { recursive: true });
  const outside = repo(join(base, 'private', 'secrets'));
  writeFileSync(join(outside, 'key.txt'), 'not for the page\n');
  commit(outside, 'Secret');
  return { base, root, api, solo, outside, first, secret: remote.secret, repos: new Repos([root], () => git) };
}

const skip = { skip: !git };

test('git status output is read into branch and changes', () => {
  const status = parseStatus([
    '# branch.oid 1234', '# branch.head feat/x', '# branch.upstream origin/feat/x', '# branch.ab +2 -1',
    '1 .M N... 100644 100644 100644 aaa bbb src/with space.ts',
    '1 A. N... 000000 100644 100644 000 bbb new.ts',
    '1 .D N... 100644 100644 000000 aaa aaa gone.ts',
    '2 R. N... 100644 100644 100644 aaa aaa R100 to.ts', 'from.ts',
    'u UU N... 100644 100644 100644 100644 a b c both.ts',
    '? untracked file.txt', '',
  ].join('\0'));
  assert.deepEqual(status, {
    branch: 'feat/x', upstream: 'origin/feat/x', ahead: 2, behind: 1,
    changes: [
      { path: 'src/with space.ts', kind: 'modified' }, { path: 'new.ts', kind: 'added' }, { path: 'gone.ts', kind: 'deleted' },
      { path: 'to.ts', kind: 'renamed', from: 'from.ts' }, { path: 'both.ts', kind: 'conflict' }, { path: 'untracked file.txt', kind: 'untracked' },
    ],
  });
  assert.equal(parseStatus('# branch.oid (initial)\0# branch.head (detached)\0').branch, undefined);
  assert.deepEqual(parseNameStatus('M\0a.ts\0R090\0old.ts\0new.ts\0A\0b c.ts\0D\0d.ts\0'), [
    { path: 'a.ts', kind: 'modified' }, { path: 'new.ts', kind: 'renamed', from: 'old.ts' }, { path: 'b c.ts', kind: 'added' }, { path: 'd.ts', kind: 'deleted' },
  ]);
});

test('a remote is reported without the sign-in details in it, and git\'s errors lose them too', () => {
  const { url, secret } = signedInRemote();
  assert.equal(cleanRemote(`${url}\n`), 'https://github.com/acme-co/api.git');
  assert.equal(cleanRemote('https://github.com/o/r.git'), 'https://github.com/o/r.git');
  assert.equal(cleanRemote('git@github.com:o/r.git'), 'git@github.com:o/r.git');
  assert.equal(cleanRemote(`ssh://git:${secret}@example.com/o/r.git`), 'ssh://git@example.com/o/r.git');
  const said = withoutSignIn(`unable to access '${url}/': The requested URL returned error: 403`);
  assert.equal(said.includes(secret), false);
  assert.match(said, /https:\/\/github\.com\/acme-co\/api\.git/);
});

test('the origin and the email commits are made with are read from git config, the repository\'s own last', () => {
  assert.deepEqual(parseConfig('user.email me@example.com\nremote.origin.url git@github.com:o/r.git\nuser.email dev@acme.example\n'),
    { email: 'dev@acme.example', remote: 'git@github.com:o/r.git' });
  assert.deepEqual(parseConfig(''), {});
});

test('the email commits are made with is read, set in the repository, and put back as it was', skip, async () => {
  const { base, api, solo, repos } = tree();
  const saved = [process.env.GIT_CONFIG_GLOBAL, process.env.GIT_CONFIG_NOSYSTEM];
  writeFileSync(join(base, 'global.gitconfig'), '[user]\n\temail = me@example.com\n');
  process.env.GIT_CONFIG_GLOBAL = join(base, 'global.gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  const own = (path: string) => { try { return run(path, 'config', '--local', '--get', 'user.email'); } catch { return undefined; } };
  try {
    run(solo, 'config', '--unset', 'user.email');
    const listed = await repos.list(true);
    assert.deepEqual(listed.map(r => r.email), ['test@example.com', 'me@example.com']);
    assert.equal(listed[0]!.remote, 'https://github.com/acme-co/api.git');
    assert.deepEqual(await repos.ask(solo, { what: 'commitEmail', email: 'me@example.com' }), { email: 'me@example.com' });
    assert.equal(own(solo), undefined);
    assert.deepEqual(await repos.ask(api, { what: 'commitEmail', email: 'dev@acme.example' }), { email: 'dev@acme.example', emailSet: true, emailBefore: 'test@example.com' });
    assert.deepEqual(await repos.ask(solo, { what: 'commitEmail', email: 'dev@acme.example' }), { email: 'dev@acme.example', emailSet: true });
    writeFileSync(join(api, 'x.txt'), 'x\n');
    commit(api, 'As the company');
    assert.equal(run(api, 'log', '-1', '--format=%ae'), 'dev@acme.example');
    for (const email of ['dev@acme', 'a@b.com\n[core]', 'a b@c.com', '', '-c@x.com']) {
      await assert.rejects(repos.ask(api, { what: 'commitEmail', email }), /not an email address/, JSON.stringify(email));
    }
    assert.equal(own(api), 'dev@acme.example');
    assert.deepEqual(await repos.ask(api, { what: 'commitEmail', email: null, was: 'dev@acme.example', back: 'test@example.com' }), { email: 'test@example.com' });
    assert.deepEqual(await repos.ask(solo, { what: 'commitEmail', email: null, was: 'dev@acme.example' }), { email: 'me@example.com' });
    assert.equal(own(solo), undefined);
    run(api, 'config', 'user.email', 'mine@example.com');
    assert.deepEqual(await repos.ask(api, { what: 'commitEmail', email: null, was: 'test@example.com' }), { email: 'mine@example.com' });
    // An own email as people write them is given back; one that could not be is never written over.
    run(api, 'config', 'user.email', "o'brien@localhost");
    assert.deepEqual(await repos.ask(api, { what: 'commitEmail', email: 'dev@acme.example' }), { email: 'dev@acme.example', emailSet: true, emailBefore: "o'brien@localhost" });
    assert.deepEqual(await repos.ask(api, { what: 'commitEmail', email: null, was: 'dev@acme.example', back: "o'brien@localhost" }), { email: "o'brien@localhost" });
    run(api, 'config', 'user.email', '-odd <value>');
    await assert.rejects(repos.ask(api, { what: 'commitEmail', email: 'dev@acme.example' }), /could be put back later/);
    assert.equal(own(api), '-odd <value>');
  } finally {
    for (const [key, value] of [['GIT_CONFIG_GLOBAL', saved[0]], ['GIT_CONFIG_NOSYSTEM', saved[1]]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(base, { recursive: true, force: true });
  }
});

test('repositories in the approved folders are listed with their branch and uncommitted work, and kept a moment', skip, async () => {
  const { base, api, solo, secret, repos } = tree();
  try {
    writeFileSync(join(api, 'README.md'), 'one\ntwo\n');
    writeFileSync(join(api, 'new file.txt'), 'new\n');
    const list = await repos.list();
    assert.deepEqual(list.map(r => r.path), [api, solo]);
    const [first, second] = list;
    assert.deepEqual([first!.name, first!.group, first!.branch, first!.changed], ['api', 'acme', 'main', 2]);
    assert.equal(first!.remote, 'https://github.com/acme-co/api.git');
    assert.equal(first!.lastCommit?.subject, 'First commit');
    assert.deepEqual([second!.name, second!.group, second!.remote, second!.changed], ['solo', undefined, undefined, 0]);
    assert.equal(JSON.stringify(list).includes(secret), false);
    // Asked again at once: the same answer, not another look; fresh looks again.
    writeFileSync(join(api, 'another.txt'), 'x\n');
    assert.equal(await repos.list(), await repos.list());
    assert.equal((await repos.list())[0]!.changed, 2);
    assert.equal((await repos.list(true))[0]!.changed, 3);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a repository shows its changes, history and what each commit changed', skip, async () => {
  const { base, api, first, repos } = tree();
  try {
    writeFileSync(join(api, 'src', 'main.ts'), 'export const a = 2;\n');
    run(api, 'mv', 'moves.txt', 'moved.txt');
    rmSync(join(api, 'old.txt'));
    const second = commit(api, 'Second commit\n\nWith a longer explanation.');
    writeFileSync(join(api, 'README.md'), 'one\ntwo\n');
    mkdirSync(join(api, 'docs'));
    writeFileSync(join(api, 'docs', 'a.md'), 'a\n');
    writeFileSync(join(api, 'docs', 'b.md'), 'b\n');

    const status = await repos.ask(api, { what: 'status' });
    assert.equal(status.info?.branch, 'main');
    assert.equal(status.info?.changed, 3);
    assert.deepEqual(status.changes, [
      { path: 'README.md', kind: 'modified' }, { path: 'docs/a.md', kind: 'untracked' }, { path: 'docs/b.md', kind: 'untracked' },
    ]);

    const log = await repos.ask(api, { what: 'log' });
    assert.deepEqual(log.commits?.map(c => [c.hash, c.subject]), [[second, 'Second commit'], [first, 'First commit']]);
    assert.deepEqual(log.commits?.[0]?.refs, ['main']);
    assert.equal(log.truncated, undefined);
    const page = await repos.ask(api, { what: 'log', limit: 1 });
    assert.deepEqual([page.commits?.length, page.truncated], [1, true]);
    assert.deepEqual((await repos.ask(api, { what: 'log', limit: 1, skip: 1 })).commits?.map(c => c.hash), [first]);

    const changed = await repos.ask(api, { what: 'commit', hash: second });
    assert.equal(changed.message, 'Second commit\n\nWith a longer explanation.');
    assert.deepEqual(changed.changes?.sort((a, b) => a.path.localeCompare(b.path)), [
      { path: 'moved.txt', kind: 'renamed', from: 'moves.txt' }, { path: 'old.txt', kind: 'deleted' }, { path: 'src/main.ts', kind: 'modified' },
    ]);
    assert.deepEqual((await repos.ask(api, { what: 'commit', hash: first })).changes?.every(c => c.kind === 'added'), true);

    assert.equal((await repos.ask(api, { what: 'read', file: 'src/main.ts', rev: second })).file?.text, 'export const a = 2;\n');
    assert.equal((await repos.ask(api, { what: 'read', file: 'src/main.ts', rev: `${second}^` })).file?.text, 'export const a = 1;\n');
    assert.equal((await repos.ask(api, { what: 'read', file: 'README.md', rev: 'HEAD' })).file?.text, 'one\n');
    assert.deepEqual((await repos.ask(api, { what: 'read', file: 'moved.txt', rev: `${second}^` })).file, { path: 'moved.txt', missing: true });
    assert.deepEqual((await repos.ask(api, { what: 'read', file: 'README.md', rev: `${first}^` })).file, { path: 'README.md', missing: true });
    for (const rev of ['--output=x', 'main', 'HEAD~1', `${second}..HEAD`]) {
      await assert.rejects(repos.ask(api, { what: 'read', file: 'README.md', rev }), /not a commit/, rev);
    }
    await assert.rejects(repos.ask(api, { what: 'commit', hash: 'HEAD; rm -rf' }), /not a commit/);
    await assert.rejects(repos.ask(api, { what: 'commit', hash: '--all' }), /not a commit/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a repository with no commits yet has an empty history', skip, async () => {
  const base = tempDir();
  try {
    const fresh = repo(join(base, 'fresh'));
    writeFileSync(join(fresh, 'a.txt'), 'a\n');
    const repos = new Repos([base], () => git);
    assert.deepEqual((await repos.ask(fresh, { what: 'log' })).commits, []);
    const [info] = await repos.list();
    assert.deepEqual([info!.name, info!.branch, info!.changed, info!.lastCommit, info!.error], ['fresh', 'main', 1, undefined, undefined]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('without git a device has no repositories, and says so', async () => {
  const repos = new Repos([tempDir()], () => undefined);
  await assert.rejects(repos.list(), /git is not installed/);
  await assert.rejects(repos.ask('/anywhere', { what: 'status' }), /git is not installed/);
});

test('folders are listed for the file tree, without .git and with ignored entries marked', skip, async () => {
  const { base, api, repos } = tree();
  try {
    mkdirSync(join(api, 'dist'));
    writeFileSync(join(api, 'dist', 'out.js'), 'built\n');
    assert.deepEqual((await repos.ask(api, { what: 'list' })).entries, [
      { name: 'dist', folder: true, ignored: true }, { name: 'src', folder: true },
      { name: '.gitignore' }, { name: 'moves.txt' }, { name: 'old.txt' }, { name: 'README.md' },
    ]);
    assert.deepEqual((await repos.ask(api, { what: 'list', dir: 'src' })).entries, [{ name: 'main.ts' }]);
    await assert.rejects(repos.ask(api, { what: 'list', dir: '.git' }), /not a path inside/);
    await assert.rejects(repos.ask(api, { what: 'list', dir: '..' }), /not a path inside/);
    await assert.rejects(repos.ask(api, { what: 'list', dir: 'nowhere' }), /does not exist/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('every file is listed for finding one by name: committed and new, not what git ignores', skip, async () => {
  const { base, api, repos } = tree();
  try {
    mkdirSync(join(api, 'dist'));
    writeFileSync(join(api, 'dist', 'out.js'), 'built\n');
    mkdirSync(join(api, 'docs', 'deep'), { recursive: true });
    writeFileSync(join(api, 'docs', 'deep', 'new [1].md'), 'new\n');
    rmSync(join(api, 'old.txt'));
    const { paths, truncated } = await repos.ask(api, { what: 'files' });
    assert.deepEqual(paths?.sort(), ['.gitignore', 'README.md', 'docs/deep/new [1].md', 'moves.txt', 'old.txt', 'src/main.ts']);
    assert.equal(truncated, undefined);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
