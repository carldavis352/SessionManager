// The Repos view's pure parts: choosing lines of a change (and the numbers the device is sent for
// them, which its patch building reads the same way), the list by company, finding a file by name,
// which branches to compare, and what Fetch, Pull and Push say.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { RepoBranch, RepoChange, RepoCopy, RepoDiff, RepoGroup } from '../src/shared/protocol/index.ts';
import {
  changedIndexes, chosenFiles, countKinds, dragRange, finding, forgetDiff, hunkHeading, hunkPressed, leftOut, leftOutNow, offFrom, pickFor, pickState,
} from '../web/src/logic/repodiff.ts';
import type { LinePick } from '../web/src/logic/repodiff.ts';
import {
  cleanPath, companiesNow, compareChoices, copyMatches, eachRepo, findFiles, foldersOf, fullPath, fuzzy, guessPair, mainOf, pairFor, pairOf,
  parentOf, repoAddress, sortGroups, syncButtons, whereText,
} from '../web/src/logic/repoboard.ts';
import { choosePatch, parseDiff } from '../src/worker/git/patch.ts';

const GIT_DIFF = [
  'diff --git a/notes.md b/notes.md',
  'index 1111111..2222222 100644',
  '--- a/notes.md',
  '+++ b/notes.md',
  '@@ -1,3 +1,4 @@',
  ' one',
  '-two',
  '+TWO',
  '+two and a half',
  ' three',
  '@@ -10,2 +11,2 @@ section',
  ' ten',
  '-eleven',
  '+ELEVEN',
  '',
].join('\n');

/** The diff as the device sends it to the page. */
const diffOf = (text = GIT_DIFF): RepoDiff => ({ path: 'notes.md', id: 'diff-1', hunks: parseDiff(text).hunks });

test('lines are numbered across hunks from 0, context lines included', () => {
  const diff = diffOf();
  // one(0) -two(1) +TWO(2) +half(3) three(4) | ten(5) -eleven(6) +ELEVEN(7)
  assert.deepEqual(changedIndexes(diff), [1, 2, 3, 6, 7]);
  assert.equal(hunkHeading(diff.hunks[1]!), '@@ -10,2 +11,2 @@ section');
  assert.deepEqual(countKinds(diff, [1, 2, 3]), { added: 2, removed: 1 });
});

test('a pick says which lines go in; all in is no pick, all out is none', () => {
  const diff = diffOf();
  assert.equal(pickFor(diff, new Set()), undefined);
  assert.deepEqual(pickFor(diff, new Set([1, 2, 3, 6, 7])), { none: true });
  // A context line left out changes nothing.
  assert.equal(pickFor(diff, new Set([0, 4])), undefined);
  const pick = pickFor(diff, new Set([3, 6, 7]))!;
  assert.equal(pickState(pick), 'some');
  assert.equal(pickState(undefined), 'all');
  assert.equal(pickState({ none: true }), 'none');
  const change: RepoChange = { path: 'notes.md', kind: 'modified' };
  const other: RepoChange = { path: 'old.txt', kind: 'renamed', from: 'older.txt' };
  const picks = new Map<string, LinePick>([['notes.md', pick]]);
  assert.deepEqual(chosenFiles([change, other], picks), [
    { path: 'notes.md', lines: [1, 2], diff: 'diff-1' },
    { path: 'old.txt', from: 'older.txt' },
  ]);
  picks.set('old.txt', { none: true });
  assert.deepEqual(chosenFiles([change, other], picks).map(p => p.path), ['notes.md']);
});

test('the numbers sent build the patch with only the chosen lines (as the device reads them)', () => {
  const parsed = parseDiff(GIT_DIFF);
  const pick = pickFor(diffOf(), new Set([3, 6, 7]))!;
  const [sent] = chosenFiles([{ path: 'notes.md', kind: 'modified' }], new Map([['notes.md', pick]]));
  const patch = choosePatch(parsed, new Set(sent!.lines))!;
  assert.match(patch, /^-two$/m);
  assert.match(patch, /^\+TWO$/m);
  assert.doesNotMatch(patch, /two and a half/);
  // The second hunk had nothing chosen: left out of the patch.
  assert.doesNotMatch(patch, /ELEVEN/);
});

test('lines left out are remembered by what they say, and found again in a changed diff', () => {
  const pick = pickFor(diffOf(), new Set([3]))!;
  assert.deepEqual(leftOut(pick), ['+two and a half']);
  assert.deepEqual(forgetDiff(pick), { keys: ['+two and a half'] });
  // The file changed on the device: a line came in above; the line left out is still left out.
  const moved = diffOf(GIT_DIFF.replace('@@ -1,3 +1,4 @@\n one', '@@ -1,3 +1,5 @@\n+zero\n one'));
  const off = offFrom(['+two and a half'], moved);
  assert.deepEqual([...off], [4]);
  assert.deepEqual([...leftOutNow(moved, { keys: ['+two and a half'] })], [4]);
  assert.deepEqual([...leftOutNow(moved, { none: true })], changedIndexes(moved));
  assert.deepEqual(finding(new Map<string, LinePick>([['a', { keys: [] }], ['b', { none: true }]])), ['a']);
  // Two lines saying the same: each left out once.
  assert.deepEqual([...offFrom(['+x'], { hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 2, lines: [{ kind: '+', text: 'x' }, { kind: '+', text: 'x' }] }] })], [0]);
});

test('a drag puts every changed line between its ends in, or leaves them out', () => {
  const changed = [1, 2, 3, 6, 7];
  assert.deepEqual([...dragRange(new Set(), changed, 2, 6, false)].sort(), [2, 3, 6]);
  assert.deepEqual([...dragRange(new Set([1, 2, 3]), changed, 3, 1, true)], []);
  assert.equal(hunkPressed([1, 2, 3], new Set()), 'true');
  assert.equal(hunkPressed([1, 2, 3], new Set([2])), 'mixed');
  assert.equal(hunkPressed([1, 2, 3], new Set([1, 2, 3])), 'false');
});

const copy = (deviceId: string, more: Partial<RepoCopy> = {}): RepoCopy => ({ deviceId, path: `/home/alex/${deviceId}/example-project`, name: 'example-project', changed: 0, ...more });
const group = (key: string, name: string, copies: RepoCopy[]): RepoGroup => ({ key, name, copies });

test('the list follows the owner\'s companies now; repositories in none are under Other', () => {
  const groups = [group('example.com/acme/site', 'site', [copy('laptop')]), group('example.com/acme/api', 'api', [copy('workstation')]), group('laptop:/tmp/scratch', 'scratch', [copy('laptop')])];
  const filing = { companies: [{ id: 'c1', name: 'Acme Co', repos: ['example.com/acme/api', 'example.com/acme/site'] }, { id: 'c2', name: 'Beta', repos: ['example.com/acme/site'] }], projects: [] };
  const companies = companiesNow(groups, filing);
  assert.deepEqual(companies.map(c => [c.name, c.repos.map(r => r.name)]), [['Acme Co', ['api', 'site']], ['Beta', ['site']], ['Other', ['scratch']]]);
  const once = eachRepo(companies);
  assert.equal(once.length, 3);
  assert.equal(once.find(r => r.group.name === 'site')!.company.name, 'Acme Co, Beta');
});

test('copies sort by work or by latest commit, and filter by words and work', () => {
  const a = group('a', 'alpha', [copy('laptop', { changed: 1 })]);
  const b = group('b', 'beta', [copy('laptop', { changed: 5, lastCommit: { hash: 'a1', subject: 's', author: 'x', at: '2026-01-02T00:00:00Z' } })]);
  const c = group('c', 'gamma', [copy('laptop', { lastCommit: { hash: 'b2', subject: 's', author: 'x', at: '2026-03-01T00:00:00Z' } })]);
  const rows = () => [a, b, c].map(g => ({ group: g, copies: [...g.copies] }));
  const name = (id: string) => id;
  assert.deepEqual(sortGroups(rows(), 'name', name).map(g => g.group.name), ['alpha', 'beta', 'gamma']);
  assert.deepEqual(sortGroups(rows(), 'changes', name).map(g => g.group.name), ['beta', 'alpha', 'gamma']);
  assert.deepEqual(sortGroups(rows(), 'recent', name).map(g => g.group.name), ['gamma', 'beta', 'alpha']);
  assert.equal(copyMatches(['acme', 'lap'], false, 'site Acme Co laptop main', copy('laptop')), true);
  assert.equal(copyMatches(['other'], false, 'site Acme Co laptop main', copy('laptop')), false);
  assert.equal(copyMatches([], true, '', copy('laptop')), false);
  assert.equal(copyMatches([], true, '', copy('laptop', { ahead: 2 })), true);
});

test('Go to file finds letters in order, best in the file name', () => {
  assert.equal(fuzzy('xyz', 'src/app.ts'), undefined);
  const found = findFiles('app', ['docs/application-notes.md', 'src/app.ts', 'web/src/main.ts']);
  assert.equal(found[0]!.path, 'src/app.ts');
  assert.deepEqual(found[0]!.at, [4, 5, 6]);
  assert.equal(findFiles('mn', ['web/src/main.ts']).length, 1);
});

const branch = (name: string, more: Partial<RepoBranch> = {}): RepoBranch => ({ name, ...more });

test('which branches to compare: the one checked out against main, or the newest other against main', () => {
  const list = { branches: [branch('feature', { current: true, upstream: 'origin/feature' }), branch('main'), branch('origin/docs', { remote: 'origin', local: 'docs' })], defaultBranch: 'main' };
  assert.deepEqual(compareChoices(list), ['feature', 'main', 'origin/feature', 'origin/docs']);
  assert.equal(mainOf(list), 'main');
  assert.deepEqual(guessPair(list), { base: 'main', head: 'feature' });
  assert.deepEqual(pairFor(list, list.branches[1]!), { base: 'main', head: 'feature' });
  const onMain = { branches: [branch('main', { current: true }), branch('fix')] };
  assert.deepEqual(guessPair(onMain), { base: 'main', head: 'fix' });
  assert.deepEqual(pairOf('main...feature/x'), { base: 'main', head: 'feature/x' });
  assert.equal(pairOf('main..x'), null);
  assert.equal(pairOf(null), null);
});

test('Fetch, Pull and Push say what they would do', () => {
  const info = { path: '/r', name: 'r', changed: 0, remote: 'https://example.com/acme/r.git', branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1 };
  const b = syncButtons(info, true, null);
  assert.equal(b.push.label, 'Push ↑2');
  assert.equal(b.pull.label, 'Pull ↓1');
  assert.equal(b.push.disabled, false);
  assert.match(b.push.title, /pull first/);
  const fresh = syncButtons({ ...info, upstream: undefined, ahead: undefined, behind: undefined }, true, null);
  assert.equal(fresh.push.label, 'Publish branch');
  assert.equal(fresh.pull.disabled, true);
  assert.equal(syncButtons(info, false, 'push').push.label, 'Pushing…');
  assert.equal(syncButtons({ ...info, remote: undefined, upstream: undefined }, true, null).fetch.disabled, true);
  assert.deepEqual(whereText(info), ['on main', '2 commits not pushed', '1 behind origin/main']);
  assert.deepEqual(whereText({ ...info, error: 'not a git repository' }), ['not a git repository']);
});

test('paths in a repository', () => {
  assert.equal(cleanPath(' \\docs//guides\\a.md/ '), 'docs/guides/a.md');
  assert.equal(parentOf('a/b/c.ts'), 'a/b');
  assert.equal(parentOf('c.ts'), '');
  assert.deepEqual(foldersOf('a/b/c.ts'), ['a', 'a/b']);
  assert.equal(fullPath('C:\\code\\site\\', 'src/a.ts', true), 'C:\\code\\site\\src\\a.ts');
  assert.equal(fullPath('/home/alex/site', 'src/a.ts', false), '/home/alex/site/src/a.ts');
  assert.equal(repoAddress({ deviceId: 'laptop', path: '/home/alex/site' }, { file: 'a b.md', change: '' }), '/repos?device=laptop&repo=%2Fhome%2Falex%2Fsite&file=a+b.md');
  assert.equal(repoAddress(null), '/repos');
});

test('the editor\'s CSP shims act only on what the editor makes', async () => {
  const { rewritesMarkup, rewritesStyleAttribute, takesStyleElement, EDITOR_SELECTOR } = await import('../web/src/logic/editorscope.ts');
  assert.match(EDITOR_SELECTOR, /\.monaco-editor/);
  assert.match(EDITOR_SELECTOR, /\[data-editor-host\]/);
  // The terminal makes its own <style> elements too (its scroll bar, its DOM renderer): taken the same way.
  assert.match(EDITOR_SELECTOR, /\.xterm\b/);
  assert.match(EDITOR_SELECTOR, /\[data-terminal-host\]/);
  // Markup: inside the editor or not in the page yet, only with style attributes, never where it parses in context.
  const markup = (more: Partial<Parameters<typeof rewritesMarkup>[0]>) => rewritesMarkup({ connected: true, inEditor: true, styled: true, contextual: false, ...more });
  assert.equal(markup({}), true);
  assert.equal(markup({ inEditor: false }), false);
  assert.equal(markup({ inEditor: false, connected: false }), true);
  assert.equal(markup({ styled: false }), false);
  assert.equal(markup({ contextual: true }), false);
  // setAttribute('style'): an element not in the page yet, or one inside the editor; the page's own keep the browser's way.
  assert.equal(rewritesStyleAttribute({ connected: false, inEditor: false }), true);
  assert.equal(rewritesStyleAttribute({ connected: true, inEditor: true }), true);
  assert.equal(rewritesStyleAttribute({ connected: true, inEditor: false }), false);
  // <style>: inside the editor, or in the head as the editor makes its sheets; never one with a nonce.
  const style = (more: Partial<Parameters<typeof takesStyleElement>[0]>) => takesStyleElement({ nonce: false, target: 'head', media: 'screen', type: 'text/css', ...more });
  assert.equal(style({}), true);
  assert.equal(style({ type: 'TEXT/CSS' }), true);
  assert.equal(style({ media: '' }), false);
  assert.equal(style({ type: '' }), false);
  assert.equal(style({ target: 'other' }), false);
  assert.equal(style({ target: 'editor', media: '', type: '' }), true);
  assert.equal(style({ target: 'editor', nonce: true }), false);
});

test('an untrusted repository says which of its settings make git run programs', async () => {
  const { untrustedText } = await import('../web/src/logic/repoboard.ts');
  assert.match(untrustedText(['core.fsmonitor', 'filter.lfs.clean']), /core\.fsmonitor, filter\.lfs\.clean/);
  assert.match(untrustedText(Array.from({ length: 10 }, (_, i) => `filter.f${i}.clean`)), /and 2 more/);
  assert.match(untrustedText([]), /trust it/);
});

test('beside the file, the sections open show; as tabs, only the one chosen', async () => {
  const { sectionOpen } = await import('../web/src/logic/repoboard.ts');
  const open = new Set(['changes', 'history']);
  assert.deepEqual(['changes', 'history', 'files'].map(s => sectionOpen('sections', open, 'files', s)), [true, true, false]);
  assert.deepEqual(['changes', 'history', 'files'].map(s => sectionOpen('tabs', open, 'files', s)), [false, false, true]);
});

test('from the first load only <style> elements are taken; style attributes and markup are rewritten only once the editor or the terminal\'s DOM drawing needs it', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = (path: string) => readFile(new URL(`../web/src/${path}`, import.meta.url), 'utf8');
  const [shim = '', styles = '', editor = '', terminal = ''] = await Promise.all(['app/cspshim.ts', 'views/repos/cspstyles.ts', 'views/repos/editor.ts', 'ui/terminal.ts'].map(read));
  assert.doesNotMatch(shim, /installAttrShim/);
  assert.doesNotMatch(styles, /^import .*cspattrs|installAttrShim\(/m, 'the <style> shim does not bring the attribute shim with it');
  assert.match(editor, /installAttrShim\(\)/);
  assert.match(terminal, /renderer = 'dom';\s+installAttrShim\(\)/);
});
