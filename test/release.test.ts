// Versioned releases: semantic-release's configuration (tags and a GitHub release, no commit to
// master), the release workflow's permissions and pinned actions, a release version stamped into
// package.json, and the one place the version is read. Nothing here reaches the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCommitMessage } from '../scripts/check-commit-msg.ts';
import { cleanVersion, stampVersion } from '../scripts/stamp-version.ts';
import { joinCommands, releaseTag } from '../src/shared/pairing.ts';
import { APP_ROOT, readAppVersion } from '../src/shared/version.ts';

const REPO = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, REPO), 'utf8');
const rc = JSON.parse(read('.releaserc.json'));
const pkg = JSON.parse(read('package.json'));

const plugins = (rc.plugins as (string | [string, Record<string, any>])[]).map(p => (typeof p === 'string' ? [p, {}] : p) as [string, Record<string, any>]);
const plugin = (name: string) => plugins.find(([n]) => n === name)?.[1];

test('.releaserc.json releases from master as v1.2.3 tags, with a GitHub release and nothing else published', () => {
  assert.deepEqual(rc.branches, ['master']);
  assert.equal(rc.tagFormat, 'v${version}');
  assert.deepEqual(plugins.map(([n]) => n), [
    '@semantic-release/commit-analyzer',
    '@semantic-release/release-notes-generator',
    '@semantic-release/github',
  ]);
  assert.equal(plugin('@semantic-release/commit-analyzer')!.preset, 'conventionalcommits');
  assert.equal(plugin('@semantic-release/release-notes-generator')!.preset, 'conventionalcommits');
  // No plugin that commits or pushes to a branch (the master ruleset needs reviewed pull requests) or publishes to npm.
  for (const [name] of plugins) assert.ok(!/\/(git|npm|changelog)$/.test(name), `${name} would commit to master or publish`);
});

test('feat is a minor release, fix and perf a patch, a breaking change a major one', () => {
  const rules = plugin('@semantic-release/commit-analyzer')!.releaseRules as { type?: string; breaking?: boolean; release: string }[];
  const release = (type: string) => rules.find(r => r.type === type)?.release;
  assert.equal(release('feat'), 'minor');
  assert.equal(release('fix'), 'patch');
  assert.equal(release('perf'), 'patch');
  assert.equal(rules.find(r => r.breaking)?.release, 'major');
  for (const type of ['docs', 'test', 'chore', 'ci', 'build', 'style', 'refactor']) assert.equal(release(type), undefined, `${type} makes no release`);
});

test('the release attaches the installer, source tarball, documentation PDF and SHA256SUMS', () => {
  const assets = plugin('@semantic-release/github')!.assets as { path: string; label: string }[];
  const paths = assets.map(a => a.path);
  assert.ok(paths.some(p => p.endsWith('session-manager-setup-*.exe')));
  assert.ok(paths.some(p => p.endsWith('.tar.gz')));
  assert.ok(paths.some(p => p.endsWith('.pdf')));
  assert.ok(paths.some(p => p.endsWith('/SHA256SUMS')));
  assert.ok(paths.every(p => p.startsWith('release-assets/')), 'the workflow downloads them to release-assets');
  assert.match(assets.find(a => a.path.endsWith('.exe'))!.label, /unsigned/i);
});

test('the release tooling is fetched at pinned versions by the workflow, never a dependency', () => {
  const workflow = read('.github/workflows/release.yml');
  for (const name of ['semantic-release', '@semantic-release/commit-analyzer', '@semantic-release/release-notes-generator', '@semantic-release/github', 'conventional-changelog-conventionalcommits']) {
    const pins = [...workflow.matchAll(new RegExp(`-p ${name.replace(/[/@]/g, m => `\\${m}`)}@(\\S+)`, 'g'))].map(m => m[1]);
    assert.ok(pins.length >= 2 && pins.every(v => /^\d+\.\d+\.\d+$/.test(v!)), `${name} is pinned to one version in both runs`);
    assert.equal(pkg.dependencies?.[name], undefined, `${name} is not shipped`);
    assert.equal(pkg.devDependencies?.[name], undefined, `${name} stays out of the audit`);
  }
  assert.equal(pkg.version, '0.0.0-development', 'the version of a release is its tag; the repository stays a development build');
});

test('a release commit or a release note title passes the commit message check', () => {
  assert.deepEqual(checkCommitMessage('chore(release): v1.0.0 [skip ci]\n\n## 1.0.0 (2026-12-05)\n\n### Features\n\n* something'), []);
  assert.deepEqual(checkCommitMessage('chore(release): v2.3.4-beta.1 [skip ci]'), []);
  assert.equal(checkCommitMessage('release v1.0.0').length, 1);
});

test('the release workflow: minimal permissions, attestation only in the build job, every action pinned', () => {
  const text = read('.github/workflows/release.yml');
  assert.match(text, /^on:\n {2}push:\n {4}branches: \[master\]\n {2}workflow_dispatch:/m);
  assert.match(text, /^concurrency:\n {2}group: release\n {2}cancel-in-progress: false/m);
  assert.match(text, /^permissions:\n {2}contents: read\n/m, 'read-only unless a job asks for more');
  const jobs = text.split(/^ {2}(?=(?:test|version|build|release):\n)/m).slice(1);
  const job = (name: string) => jobs.find(j => j.startsWith(`${name}:`)) ?? '';
  assert.equal(jobs.length, 4);
  for (const name of ['test', 'version', 'build', 'release']) assert.ok(job(name), `${name} job`);
  assert.match(job('build'), /id-token: write/);
  assert.match(job('build'), /attestations: write/);
  assert.match(job('build'), /runs-on: windows-latest/);
  for (const name of ['test', 'version', 'release']) assert.ok(!/id-token|attestations/.test(job(name)), `${name} has no attestation permissions`);
  assert.match(job('release'), /contents: write/);
  assert.match(job('release'), /issues: write/);
  assert.match(job('release'), /pull-requests: write/);
  assert.match(job('build'), /needs\.version\.outputs\.released == 'true'/);
  for (const file of ['release.yml', 'installer.yml']) {
    for (const [, action] of read(`.github/workflows/${file}`).matchAll(/uses:\s*(\S+)/g)) {
      if (action!.startsWith('./')) continue;
      assert.match(action!, /@[0-9a-f]{40}$/, `${file}: ${action} is pinned by its commit`);
    }
  }
  assert.match(read('.github/actions/build-installer/action.yml'), /INNO_SHA256: [0-9a-f]{64}/);
});

test('stamp-version writes a release version into package.json and its lock file, and refuses a name that is no version', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-stamp-'));
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: 'x', version: '0.0.0-development', scripts: {} }, null, 2)}\n`);
  writeFileSync(join(dir, 'package-lock.json'), `${JSON.stringify({ name: 'x', version: '0.0.0-development', lockfileVersion: 3, packages: { '': { name: 'x', version: '0.0.0-development' }, 'node_modules/y': { version: '9.9.9' } } }, null, 2)}\n`);
  assert.equal(stampVersion(dir, 'v1.2.3'), '1.2.3');
  assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version, '1.2.3');
  const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
  assert.equal(lock.version, '1.2.3');
  assert.equal(lock.packages[''].version, '1.2.3');
  assert.equal(lock.packages['node_modules/y'].version, '9.9.9', 'other packages are left alone');
  assert.equal(readAppVersion(dir), '1.2.3');
  assert.equal(cleanVersion('2.0.0-beta.1'), '2.0.0-beta.1');
  for (const bad of ['', 'latest', 'v1.2', '../1.2.3', '1.2.3; rm -rf /']) assert.throws(() => cleanVersion(bad), /not a version/, bad);
  assert.throws(() => stampVersion(join(dir, 'nowhere'), 'v1.0.0'), /cannot be read/);

  // As the command (deploy/install.sh runs it so).
  const scripts = join(dir, 'scripts');
  mkdirSync(scripts);
  cpSync(new URL('scripts/stamp-version.ts', REPO), join(scripts, 'stamp-version.ts'));
  const run = (tag: string) => spawnSync(process.execPath, [join(scripts, 'stamp-version.ts'), tag, dir], { encoding: 'utf8' });
  assert.equal(run('v3.0.0').status, 0);
  assert.equal(readAppVersion(dir), '3.0.0');
  assert.equal(run('main').status, 1);
  assert.equal(readAppVersion(dir), '3.0.0', 'a refused name changes nothing');
});

test('the version is read from package.json in one place, and a release tag becomes the join commands\' --version', () => {
  assert.equal(readAppVersion(APP_ROOT), pkg.version);
  assert.equal(readAppVersion(join(tmpdir(), 'sm-no-such-folder')), '');
  assert.equal(releaseTag('0.0.0-development'), undefined, 'a development build installs master');
  assert.equal(releaseTag('1.0.0'), 'v1.0.0');
  assert.match(joinCommands('https://manager.example.ts.net', 'pi-kitchen', readAppVersion(APP_ROOT)).linux, /raw\.githubusercontent\.com\/.*\/master\/deploy\/install\.sh/);
  assert.match(joinCommands('https://manager.example.ts.net', undefined, '1.0.0').linux, /\/v1\.0\.0\/deploy\/install\.sh[\s\S]*--version v1\.0\.0/);
  // install.sh stamps the tag it installed, with the same script.
  assert.match(read('deploy/install.sh'), /scripts\/stamp-version\.ts/);
});
