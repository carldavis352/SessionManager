// Files open in a page are said to have changed the moment they do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileFollower } from '../src/worker/files/follow.ts';
import { SLACK, until } from './helpers.ts';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));


function folder() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'sm-follow-')));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'main.ts'), 'one\n');
  writeFileSync(join(dir, 'src', 'other.ts'), 'other\n');
  return dir;
}

/** Changes this close together are told as one; long enough that a busy machine delivers a file's events inside it. */
const SETTLE = 100;

test('a followed file is said to have changed the moment it does, and only that file', async () => {
  const dir = folder();
  const told: string[] = [];
  const follower = new FileFollower((path, file) => told.push(`${path}|${file}`), { settleMs: SETTLE, keepMs: 60_000 });
  try {
    const main = join(dir, 'src', 'main.ts');
    follower.follow('/repo', 'src/main.ts', main);
    follower.follow('/repo', 'src/main.ts', main); // asked for again: still one watch
    assert.equal(follower.size, 1);
    await sleep(100); // nothing has happened yet
    assert.deepEqual(told, []);

    // A file beside it is someone else's business.
    writeFileSync(join(dir, 'src', 'other.ts'), 'other, changed\n');
    await sleep(200);
    assert.deepEqual(told, []);

    // Written in several steps, as programs do: told once.
    writeFileSync(main, 'two\n');
    writeFileSync(main, 'two\nthree\n');
    await until(() => told.length === 1);
    await sleep(SETTLE * 2.5); // long enough for a second telling, if there were to be one
    assert.deepEqual(told, ['/repo|src/main.ts']);

    // Saved by writing a new file and renaming it over the old one: still followed, then and afterwards.
    writeFileSync(join(dir, 'src', 'main.ts.tmp'), 'four\n');
    renameSync(join(dir, 'src', 'main.ts.tmp'), main);
    await until(() => told.length === 2);
    await sleep(SETTLE * 2.5);
    writeFileSync(main, 'five\n');
    await until(() => told.length === 3);

    // Deleted: that is a change too (the page then finds it gone).
    await sleep(SETTLE * 2.5);
    rmSync(main);
    await until(() => told.length === 4);
  } finally {
    follower.close();
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(follower.size, 0);
});

test('a file is followed only for a while after it was last asked for, and only so many at once', async () => {
  const dir = folder();
  const told: string[] = [];
  // Far longer than a busy machine stalls a timer, so the watch cannot lapse while the test is only slow.
  const KEEP = 1_000 * SLACK;
  const follower = new FileFollower((_path, file) => told.push(file), { settleMs: 20, keepMs: KEEP, max: 2 });
  try {
    const main = join(dir, 'src', 'main.ts');
    follower.follow('/repo', 'src/main.ts', main);
    // Asked for again before the time is up, as an open page does: followed on.
    await sleep(KEEP / 2);
    follower.follow('/repo', 'src/main.ts', main);
    await sleep(KEEP * 0.6); // past when the first asking lapsed, well before the second
    assert.equal(follower.size, 1);
    writeFileSync(main, 'still followed\n');
    await until(() => told.length === 1);
    // The page went away: nothing asks, and the watch lapses by itself.
    await until(() => follower.size === 0);
    writeFileSync(main, 'nobody is looking\n');
    await sleep(200);
    assert.deepEqual(told, ['src/main.ts']);

    // No room for a third: the one asked for longest ago makes way.
    follower.follow('/repo', 'src/main.ts', main);
    follower.follow('/repo', 'src/other.ts', join(dir, 'src', 'other.ts'));
    follower.follow('/repo', 'src/main.ts', main);
    writeFileSync(join(dir, 'third.ts'), 'x\n');
    follower.follow('/repo', 'third.ts', join(dir, 'third.ts'));
    assert.equal(follower.size, 2);
    await sleep(60);
    writeFileSync(join(dir, 'src', 'other.ts'), 'no longer followed\n');
    writeFileSync(join(dir, 'third.ts'), 'followed\n');
    await until(() => told.includes('third.ts'));
    await sleep(100);
    assert.equal(told.includes('src/other.ts'), false);

    // A folder that is not there cannot be watched; nothing is thrown, the page's own look remains.
    follower.follow('/repo', 'gone/x.ts', join(dir, 'gone', 'x.ts'));
  } finally {
    follower.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
