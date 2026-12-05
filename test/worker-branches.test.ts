import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Repos } from '../src/worker/git/index.ts';
import { parseNumstat } from '../src/worker/git/parse.ts';
import { explainSwitch } from '../src/worker/git/switch.ts';
import { commitFile as commit, git, identity, run, tempDir } from './git-helpers.ts';

const skip = { skip: !git };

/** A copy in the approved folder on main, with a branch "feature" that changed a.txt, and a remote that has both and one more. */
function setup() {
  const base = tempDir('sm-branch-');
  const remote = join(base, 'remote.git');
  run(base, 'init', '-q', '--bare', '-b', 'main', remote);
  const root = join(base, 'projects');
  mkdirSync(root);
  run(root, 'clone', '-q', remote, 'app');
  const app = join(root, 'app');
  identity(app);
  run(app, 'checkout', '-q', '-b', 'main');
  commit(app, 'a.txt', 'one\n', 'First');
  commit(app, 'b.txt', 'b\n', 'Second');
  run(app, 'push', '-q', '-u', 'origin', 'main');
  run(app, 'checkout', '-q', '-b', 'feature');
  commit(app, 'a.txt', 'one, on feature\n', 'On feature');
  run(app, 'push', '-q', '-u', 'origin', 'feature');
  run(app, 'push', '-q', 'origin', 'feature:refs/heads/elsewhere/fix');
  run(app, 'checkout', '-q', 'main');
  run(app, 'remote', 'set-head', 'origin', 'main');
  run(app, 'fetch', '-q');
  return { base, app, repos: new Repos([root], () => git) };
}

test('branches are listed: those here, then the remote\'s that have none here', skip, async () => {
  const { base, app, repos } = setup();
  try {
    const { branches = [] } = await repos.ask(app, { what: 'branches' });
    const byName = new Map(branches.map(b => [b.name, b]));
    assert.deepEqual([...byName.keys()].sort(), ['feature', 'main', 'origin/elsewhere/fix']);
    assert.equal(byName.get('main')?.current, true);
    assert.equal(byName.get('main')?.upstream, 'origin/main');
    assert.equal(byName.get('feature')?.current, undefined);
    assert.equal(byName.get('feature')?.subject, 'On feature');
    assert.match(byName.get('feature')?.at ?? '', /^\d{4}-\d\d-\d\dT/);
    // origin/main and origin/feature have branches here; origin/HEAD only points at one.
    assert.deepEqual(byName.get('origin/elsewhere/fix'), { ...byName.get('origin/elsewhere/fix'), remote: 'origin', local: 'elsewhere/fix' });
    // The branches here come first.
    assert.deepEqual(branches.map(b => !!b.remote), [false, false, true]);
    // origin/HEAD names main, which main here follows.
    assert.equal((await repos.ask(app, { what: 'branches' })).defaultBranch, 'main');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('uncommitted changes come along to another branch, unless that would overwrite them', skip, async () => {
  const { base, app, repos } = setup();
  try {
    writeFileSync(join(app, 'b.txt'), 'b, changed\n');
    writeFileSync(join(app, 'new.txt'), 'new\n');
    const switched = await repos.ask(app, { what: 'switch', branch: 'feature' });
    assert.equal(switched.said, 'Switched to feature. Your uncommitted changes (2 files) came with it.');
    assert.equal(switched.info?.branch, 'feature');
    assert.equal(switched.info?.changed, 2);
    assert.equal(readFileSync(join(app, 'a.txt'), 'utf8'), 'one, on feature\n');
    assert.equal(readFileSync(join(app, 'b.txt'), 'utf8'), 'b, changed\n');
    assert.equal((await repos.ask(app, { what: 'switch', branch: 'feature' })).said, 'feature is checked out already.');

    // A change to a file main has differently: git will not overwrite it, and nothing moves.
    writeFileSync(join(app, 'a.txt'), 'one, on feature, changed\n');
    await assert.rejects(repos.ask(app, { what: 'switch', branch: 'main' }), /^Error: Bringing the uncommitted changes along would overwrite what main has in the same files \(a\.txt\)\. Leave them on this branch instead/);
    assert.equal(run(app, 'branch', '--show-current'), 'feature');
    assert.equal(readFileSync(join(app, 'a.txt'), 'utf8'), 'one, on feature, changed\n');
    assert.equal(run(app, 'stash', 'list'), '');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('changes left on a branch are set aside, and come back when it is switched to again', skip, async () => {
  const { base, app, repos } = setup();
  try {
    writeFileSync(join(app, 'a.txt'), 'one, changed on main\n');
    writeFileSync(join(app, 'b.txt'), 'b, staged on main\n');
    run(app, 'add', 'b.txt');
    writeFileSync(join(app, 'new on main.txt'), 'new\n');
    const left = await repos.ask(app, { what: 'switch', branch: 'feature', leave: true });
    assert.equal(left.said, 'Switched to feature. Your changes (3 files) are left on main, and come back when you switch to it again.');
    assert.equal(left.info?.changed, 0);
    assert.equal(readFileSync(join(app, 'a.txt'), 'utf8'), 'one, on feature\n');
    assert.equal(existsSync(join(app, 'new on main.txt')), false);
    assert.match(run(app, 'stash', 'list'), /On main: Left on main from the dashboard/);
    // Not left on feature: nothing to bring back here.
    assert.equal((await repos.ask(app, { what: 'status' })).left, undefined);
    await assert.rejects(repos.ask(app, { what: 'restore' }), /No changes are left on feature/);

    const back = await repos.ask(app, { what: 'switch', branch: 'main' });
    assert.equal(back.said, 'Switched to main. The changes left on main before are back.');
    assert.equal(back.info?.changed, 3);
    assert.equal(readFileSync(join(app, 'a.txt'), 'utf8'), 'one, changed on main\n');
    assert.equal(readFileSync(join(app, 'new on main.txt'), 'utf8'), 'new\n');
    // What was staged is staged again.
    assert.equal(run(app, 'diff', '--cached', '--name-only'), 'b.txt');
    assert.equal(run(app, 'stash', 'list'), '');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('changes left behind wait while others are uncommitted, and are brought back only without conflicts', skip, async () => {
  const { base, app, repos } = setup();
  try {
    writeFileSync(join(app, 'b.txt'), 'b, left on main\n');
    await repos.ask(app, { what: 'switch', branch: 'feature', leave: true });
    // Changes on feature brought to main: what was left there waits.
    writeFileSync(join(app, 'c.txt'), 'c, made on feature\n');
    const busy = await repos.ask(app, { what: 'switch', branch: 'main' });
    assert.match(busy.said!, /came with it\. Changes left on main before are still set aside: bring them back once/);
    const status = await repos.ask(app, { what: 'status' });
    assert.equal(status.left?.branch, 'main');
    assert.equal(status.left?.files, 1);
    assert.match(status.left?.at ?? '', /^\d{4}-/);
    await assert.rejects(repos.ask(app, { what: 'restore' }), /There are uncommitted changes here now/);
    // Twice on the same branch is refused while the first are set aside.
    await assert.rejects(repos.ask(app, { what: 'switch', branch: 'feature', leave: true }), /Changes were left on main before and are still set aside/);
    assert.equal(run(app, 'branch', '--show-current'), 'main');

    // main moves on in a way that conflicts with what was left: refused, and still set aside.
    rmSync(join(app, 'c.txt'));
    commit(app, 'b.txt', 'b, committed differently\n', 'Conflicting');
    await assert.rejects(repos.ask(app, { what: 'restore' }), /the branch has new commits since, which they would conflict with/);
    assert.equal(run(app, 'status', '--porcelain'), '');
    assert.match(run(app, 'stash', 'list'), /Left on main from the dashboard/);

    // Moved on without a conflict: brought back over the new commit.
    run(app, 'reset', '-q', '--hard', 'HEAD~1');
    commit(app, 'd.txt', 'd\n', 'Unrelated');
    const restored = await repos.ask(app, { what: 'restore' });
    assert.equal(restored.said, 'The changes left on main are back.');
    assert.equal(readFileSync(join(app, 'b.txt'), 'utf8'), 'b, left on main\n');
    assert.equal(run(app, 'stash', 'list'), '');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('changes left on a branch can be thrown away instead, only the lot that was shown', skip, async () => {
  const { base, app, repos } = setup();
  try {
    writeFileSync(join(app, 'b.txt'), 'b, left on main\n');
    writeFileSync(join(app, 'new.txt'), 'new\n');
    await repos.ask(app, { what: 'switch', branch: 'feature', leave: true });
    // Someone else's stash is never touched.
    writeFileSync(join(app, 'a.txt'), 'their own\n');
    run(app, 'stash', 'push', '-q', '-m', 'mine, by hand');
    await assert.rejects(repos.ask(app, { what: 'dropLeft', id: 'f'.repeat(40) }), /No changes are left on feature/);
    writeFileSync(join(app, 'c.txt'), 'brought along\n');
    await repos.ask(app, { what: 'switch', branch: 'main' });
    const { left } = await repos.ask(app, { what: 'status' });
    assert.equal(left?.files, 2);
    assert.match(left?.id ?? '', /^[0-9a-f]{40}$/);

    await assert.rejects(repos.ask(app, { what: 'dropLeft', id: 'f'.repeat(40) }), /not the ones shown any more, so nothing was discarded/);
    const dropped = await repos.ask(app, { what: 'dropLeft', id: left!.id });
    assert.equal(dropped.said, 'Discarded the changes left on main (2 files).');
    assert.equal((await repos.ask(app, { what: 'status' })).left, undefined);
    assert.match(run(app, 'stash', 'list'), /^stash@\{0\}: On feature: mine, by hand$/);
    // What is uncommitted here stays as it was.
    assert.equal(readFileSync(join(app, 'c.txt'), 'utf8'), 'brought along\n');
    assert.equal(readFileSync(join(app, 'b.txt'), 'utf8'), 'b\n');
    await assert.rejects(repos.ask(app, { what: 'dropLeft', id: left!.id }), /No changes are left on main any more/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a branch is made from the remote\'s, or new from here, and bad names are refused', skip, async () => {
  const { base, app, repos } = setup();
  try {
    const tracked = await repos.ask(app, { what: 'switch', branch: 'elsewhere/fix', track: 'origin/elsewhere/fix' });
    assert.equal(tracked.said, 'Made the branch elsewhere/fix from origin/elsewhere/fix and switched to it; it follows origin/elsewhere/fix.');
    assert.deepEqual([tracked.info?.branch, tracked.info?.upstream, tracked.info?.ahead], ['elsewhere/fix', 'origin/elsewhere/fix', 0]);
    await assert.rejects(repos.ask(app, { what: 'switch', branch: 'elsewhere/fix', track: 'origin/elsewhere/fix' }), /There is a branch called elsewhere\/fix here already/);
    await assert.rejects(repos.ask(app, { what: 'switch', branch: 'x', track: 'origin/nothing' }), /origin\/nothing is not a branch on a remote here/);

    writeFileSync(join(app, 'wip.txt'), 'work in progress\n');
    const made = await repos.ask(app, { what: 'switch', branch: 'try/idea', create: true, leave: true });
    assert.equal(made.said, 'Made the branch try/idea from elsewhere/fix and switched to it. Your changes (1 file) are left on elsewhere/fix, and come back when you switch to it again.');
    assert.equal(made.info?.upstream, undefined);
    assert.equal(run(app, 'rev-parse', 'HEAD'), run(app, 'rev-parse', 'elsewhere/fix'));

    for (const bad of ['has space', '-x', 'a..b', 'end.lock', 'x@{1}', '']) {
      await assert.rejects(repos.ask(app, { what: 'switch', branch: bad, create: true }), /cannot be a branch name|Which branch/, bad);
    }
    await assert.rejects(repos.ask(app, { what: 'switch', branch: 'main', create: true }), /There is a branch called main here already/);
    await assert.rejects(repos.ask(app, { what: 'switch', branch: 'nope' }), /There is no branch called nope here/);
    assert.equal(run(app, 'branch', '--show-current'), 'try/idea');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('when the switch fails after the changes were set aside, they are put back', skip, async () => {
  const { base, app, repos } = setup();
  try {
    // feature is checked out in a second folder, so it cannot be checked out here too.
    run(app, 'worktree', 'add', '-q', join(base, 'second'), 'feature');
    writeFileSync(join(app, 'b.txt'), 'b, changed\n');
    writeFileSync(join(app, 'new.txt'), 'new\n');
    await assert.rejects(repos.ask(app, { what: 'switch', branch: 'feature', leave: true }), /feature is checked out in another folder/);
    assert.equal(run(app, 'branch', '--show-current'), 'main');
    assert.equal(readFileSync(join(app, 'b.txt'), 'utf8'), 'b, changed\n');
    assert.equal(readFileSync(join(app, 'new.txt'), 'utf8'), 'new\n');
    assert.equal(run(app, 'stash', 'list'), '');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('what git says about a failed switch is put in words that say what to do', () => {
  assert.match(explainSwitch('main', 'Your local changes to the following files would be overwritten by checkout:\n\ta.txt\n\tb.txt\nPlease commit your changes or stash them before you switch branches.\nAborting'),
    /^Bringing the uncommitted changes along would overwrite what main has in the same files \(a\.txt, b\.txt\)/);
  assert.match(explainSwitch('main', 'The following untracked working tree files would be overwritten by checkout:\n\tnew.txt\nPlease move or remove them before you switch branches.\nAborting'),
    /^main has files of the same names as new files here \(new\.txt\)/);
  assert.equal(explainSwitch('x', 'something else'), 'something else');
});

test('two branches are compared as a pull request shows it: since they split', skip, async () => {
  const { base, app, repos } = setup();
  try {
    // main moves on after feature split from it; feature gets two more commits, one with a rename.
    commit(app, 'c.txt', 'only on main\n', 'On main after the split');
    run(app, 'checkout', '-q', 'feature');
    commit(app, 'a.txt', 'one, on feature\ntwo\nthree\n', 'More on feature');
    run(app, 'mv', 'b.txt', 'renamed.txt');
    writeFileSync(join(app, 'picture.bin'), Buffer.from([0, 1, 2, 0, 255]));
    run(app, 'add', '-A');
    run(app, 'commit', '-q', '-m', 'Rename b, add a picture');
    run(app, 'checkout', '-q', 'main');
    const split = run(app, 'merge-base', 'main', 'feature');

    const { compare } = await repos.ask(app, { what: 'compare', base: 'main', head: 'feature' });
    assert.ok(compare);
    assert.equal(compare.mergeBase, split);
    assert.equal(compare.baseTip, run(app, 'rev-parse', 'main'));
    assert.equal(compare.headTip, run(app, 'rev-parse', 'feature'));
    assert.deepEqual([compare.ahead, compare.behind], [3, 1]);
    assert.deepEqual(compare.commits.map(c => c.subject), ['Rename b, add a picture', 'More on feature', 'On feature']);
    assert.deepEqual(compare.behindCommits.map(c => c.subject), ['On main after the split']);
    // c.txt is main's, so it is not among feature's changes.
    const files = new Map(compare.files.map(f => [f.path, f]));
    assert.deepEqual([...files.keys()].sort(), ['a.txt', 'picture.bin', 'renamed.txt']);
    assert.deepEqual(files.get('a.txt'), { path: 'a.txt', kind: 'modified', added: 3, removed: 1 });
    assert.deepEqual(files.get('renamed.txt'), { path: 'renamed.txt', kind: 'renamed', from: 'b.txt', added: 0, removed: 0 });
    assert.deepEqual(files.get('picture.bin'), { path: 'picture.bin', kind: 'added', binary: true });

    // The other way round, and against the remote's copy, which has only the first of feature's commits.
    const back = (await repos.ask(app, { what: 'compare', base: 'feature', head: 'main' })).compare!;
    assert.deepEqual([back.ahead, back.behind, back.files.map(f => f.path)], [1, 3, ['c.txt']]);
    const pushed = (await repos.ask(app, { what: 'compare', base: 'origin/feature', head: 'feature' })).compare!;
    assert.deepEqual([pushed.ahead, pushed.behind], [2, 0]);
    // The same branch: nothing to show.
    const same = (await repos.ask(app, { what: 'compare', base: 'main', head: 'main' })).compare!;
    assert.deepEqual([same.ahead, same.behind, same.files, same.commits], [0, 0, [], []]);

    // The two sides of a file are read at the commits the comparison names.
    assert.equal((await repos.ask(app, { what: 'read', file: 'a.txt', rev: compare.mergeBase! })).file?.text, 'one\n');
    assert.equal((await repos.ask(app, { what: 'read', file: 'a.txt', rev: compare.headTip })).file?.text, 'one, on feature\ntwo\nthree\n');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('branches with no history in common are compared as they are; names that are not branches are refused', skip, async () => {
  const { base, app, repos } = setup();
  try {
    run(app, 'checkout', '-q', '--orphan', 'pages');
    run(app, 'rm', '-q', '-rf', '.');
    commit(app, 'index.html', '<p>hi</p>\n', 'Pages');
    run(app, 'checkout', '-q', 'main');
    const { compare } = await repos.ask(app, { what: 'compare', base: 'main', head: 'pages' });
    assert.equal(compare?.mergeBase, undefined);
    assert.deepEqual([compare?.ahead, compare?.behind], [1, 2]);
    assert.deepEqual(compare?.files.map(f => `${f.kind} ${f.path}`).sort(), ['added index.html', 'deleted a.txt', 'deleted b.txt']);

    for (const bad of ['--output=x', 'main..feature', 'main~1', 'HEAD@{1}', 'a b', '']) {
      await assert.rejects(repos.ask(app, { what: 'compare', base: bad, head: 'main' }), /is not a branch name|Which branch/, bad);
    }
    await assert.rejects(repos.ask(app, { what: 'compare', base: 'main', head: 'nope' }), /There is no branch called nope here/);
    // A commit's hash is not a branch.
    await assert.rejects(repos.ask(app, { what: 'compare', base: run(app, 'rev-parse', 'main'), head: 'main' }), /There is no branch called/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('numstat is read with renames and files that are not text', () => {
  const counts = parseNumstat('3\t1\ta.txt\x000\t0\t\x00b.txt\x00renamed.txt\x00-\t-\tpicture.bin\x00');
  assert.deepEqual([...counts], [
    ['a.txt', { added: 3, removed: 1 }],
    ['renamed.txt', { added: 0, removed: 0 }],
    ['picture.bin', { binary: true }],
  ]);
});
