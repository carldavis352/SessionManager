import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Repos } from '../src/worker/git/index.ts';
import { explainSync } from '../src/worker/git/sync.ts';
import { commitFile as commit, git, identity, run, tempDir } from './git-helpers.ts';

const skip = { skip: !git };

/** A remote (a bare repository), a copy in the approved folder, and another computer's copy elsewhere. */
function setup() {
  const base = tempDir('sm-sync-');
  const remote = join(base, 'remote.git');
  run(base, 'init', '-q', '--bare', '-b', 'main', remote);
  const root = join(base, 'projects');
  mkdirSync(root);
  run(root, 'clone', '-q', remote, 'app');
  const app = join(root, 'app');
  identity(app);
  run(app, 'checkout', '-q', '-b', 'main');
  return { base, remote, app, repos: new Repos([root], () => git) };
}
function otherComputer(base: string, remote: string): string {
  const other = join(base, 'other');
  run(base, 'clone', '-q', '-b', 'main', remote, other);
  identity(other);
  return other;
}

test('a branch is published, then pushed, fetched and pulled', skip, async () => {
  const { base, remote, app, repos } = setup();
  try {
    commit(app, 'a.txt', 'one\n', 'First');
    // Cloned from an empty remote, main follows origin/main already, which is not there yet: the push makes it.
    const published = await repos.ask(app, { what: 'push' });
    assert.equal(published.said, 'Published main to origin/main.');
    assert.equal(published.info?.upstream, 'origin/main');
    assert.equal(run(remote, 'log', '--format=%s', 'main'), 'First');
    // A branch that follows nothing is published to origin, and follows it from then on.
    run(app, 'checkout', '-q', '-b', 'feature');
    commit(app, 'f.txt', 'f\n', 'On a branch');
    const branch = await repos.ask(app, { what: 'push' });
    assert.match(branch.said!, /^Published feature to origin; it follows origin\/feature/);
    assert.deepEqual([branch.info?.upstream, branch.info?.ahead], ['origin/feature', 0]);
    run(app, 'checkout', '-q', 'main');

    commit(app, 'a.txt', 'one\ntwo\n', 'Second');
    commit(app, 'b.txt', 'b\n', 'Third');
    const pushed = await repos.ask(app, { what: 'push' });
    assert.equal(pushed.said, 'Pushed 2 commits to origin/main.');
    assert.equal(pushed.info?.ahead, 0);
    assert.match((await repos.ask(app, { what: 'push' })).said!, /^Nothing to push/);

    // Another computer pushes; here a fetch sees it and a pull brings it.
    const other = otherComputer(base, remote);
    commit(other, 'c.txt', 'from elsewhere\n', 'Fourth, from another computer');
    run(other, 'push', '-q');
    const fetched = await repos.ask(app, { what: 'fetch' });
    assert.equal(fetched.said, 'Fetched: origin/main has 1 commit this copy does not have yet. Pull to bring it here.');
    assert.equal(fetched.info?.behind, 1);
    const pulled = await repos.ask(app, { what: 'pull' });
    assert.equal(pulled.said, 'Pulled 1 commit from origin/main.');
    assert.equal(readFileSync(join(app, 'c.txt'), 'utf8'), 'from elsewhere\n');
    assert.deepEqual([pulled.info?.ahead, pulled.info?.behind], [0, 0]);
    assert.equal((await repos.ask(app, { what: 'pull' })).said, 'Already up to date with origin/main.');
    assert.equal((await repos.ask(app, { what: 'fetch' })).said, 'Fetched: nothing new on origin/main.');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('nothing is forced, merged or overwritten: each refusal says what to do', skip, async () => {
  const { base, remote, app, repos } = setup();
  try {
    commit(app, 'a.txt', 'one\n', 'First');
    await repos.ask(app, { what: 'push' });
    const other = otherComputer(base, remote);
    commit(other, 'a.txt', 'one\nfrom elsewhere\n', 'From another computer');
    run(other, 'push', '-q');

    // Uncommitted changes the pull would overwrite.
    writeFileSync(join(app, 'a.txt'), 'one\nmine, not committed\n');
    await assert.rejects(repos.ask(app, { what: 'pull' }), /would overwrite uncommitted changes to a\.txt/);
    assert.equal(readFileSync(join(app, 'a.txt'), 'utf8'), 'one\nmine, not committed\n');

    // Both sides have new commits: the push is refused, and so is a pull that would need a merge.
    commit(app, 'mine.txt', 'mine\n', 'Mine');
    await assert.rejects(repos.ask(app, { what: 'push' }), /The remote has commits this copy does not have\. Pull first/);
    await assert.rejects(repos.ask(app, { what: 'pull' }), /needs a merge or a rebase/);
    assert.equal(run(app, 'log', '-1', '--format=%s'), 'Mine');
    assert.equal(run(remote, 'log', '-1', '--format=%s', 'main'), 'From another computer');

    // No remote at all.
    const alone = join(app, '..', 'alone');
    mkdirSync(alone);
    run(alone, 'init', '-q', '-b', 'main');
    identity(alone);
    commit(alone, 'x.txt', 'x\n', 'Only here');
    for (const what of ['fetch', 'pull', 'push'] as const) await assert.rejects(repos.ask(alone, { what }), /has no remote/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a failed sign-in or an unreachable remote is said plainly', () => {
  assert.match(explainSync('push', "fatal: could not read Username for 'https://github.com': terminal prompts disabled"), /could not sign in to the remote\. Set up its sign-in there/);
  assert.match(explainSync('fetch', 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.'), /could not sign in/);
  assert.match(explainSync('fetch', "fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com"), /could not be reached/);
  assert.match(explainSync('push', 'git took too long'), /did not finish within 2 minutes/);
});

test('a remote that cannot be reached fails at once, and what git said keeps no sign-in details', skip, async () => {
  const base = tempDir('sm-sync-');
  try {
    const root = join(base, 'projects');
    const app = join(root, 'app');
    mkdirSync(app, { recursive: true });
    run(app, 'init', '-q', '-b', 'main');
    identity(app);
    commit(app, 'a.txt', 'a\n', 'First');
    // Nothing listens there (this computer only, never the network).
    const secret = ['ghp', 'placeholder', 'only'].join('_');
    run(app, 'remote', 'add', 'origin', `https://someone:${secret}@127.0.0.1:9/acme-co/app.git`);
    const error = await new Repos([root], () => git).ask(app, { what: 'fetch' }).then(() => undefined, (e: Error) => e);
    assert.match(error?.message ?? '', /could not be reached|could not sign in/);
    assert.equal(error?.message.includes(secret), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
