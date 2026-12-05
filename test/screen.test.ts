import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCREEN_TAIL, dropErased, plainScreen, screenQuestion, waitingForKey } from '../src/shared/screen.ts';
import { SLACK, fastest } from './helpers.ts';

test('what a CLI waits on is read from its screen', () => {
  const claude = 'Bash command\n  rm -rf build\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don\'t ask again for rm commands\n   3. No, and tell Claude what to do differently (esc)';
  assert.equal(waitingForKey(claude), 'an approval');
  assert.equal(waitingForKey('Would you like to run the following command?\n› 1. Yes, proceed (y)\n  2. Yes, and don\'t ask again (a)\n  3. No (esc)'), 'an approval');
  assert.equal(waitingForKey('Do you trust the files in this folder?\n❯ 1. Yes, proceed\n  2. No, exit'), 'the question whether to trust its folder');
  // Not numbered.
  assert.equal(waitingForKey(' Quick safety check: Is this a project you created or one you trust?\n Security guide\n ❯ No, exit\n   Yes, I trust this folder\n Enter to confirm · Esc to cancel'),
    'the question whether to trust its folder');
  // The same in a terminal a few words wide.
  assert.equal(waitingForKey(' Security\n guide\n ❯ No, exit\n Yes, I\n trust this\n folder\n Enter to\n confirm ·\n Esc to\n cancel'), 'the question whether to trust its folder');
  assert.equal(waitingForKey('Set up a provider now? [Y/n]'), 'a yes or no');
  // agy: its trust question and an approval, and its screen while it works or waits.
  assert.equal(waitingForKey('Accessing workspace:\nC:\\work\\example-project\nDo you trust the contents of this project?\nAntigravity CLI requires permission to read, edit, and execute files here.\n> Yes, I trust this folder\n  No, exit\n  ↑/↓ Navigate · enter Confirm\nGemini 4 Argon · low'),
    'the question whether to trust its folder');
  assert.equal(waitingForKey('Requesting permission for:\n   echo hello\nRun this command?\n> 1. Yes, run command\n  2. Yes, and always allow in this conversation for commands that start with \'echo hello\'\n  3. Yes, and always allow for commands that start with \'echo hello\' (Persist to settings.json)\n  4. No, cancel\n  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command\nesc to cancel                                       Gemini 4 Argon · low'),
    'an approval');
  assert.equal(waitingForKey('> Write about the sea\n⣟  Generating...\n>\n────────\nesc to cancel                                       Gemini 4 Argon · low'), undefined);
  assert.equal(waitingForKey('> Reply with blue\n  blue\n────────\n>\n────────\n? for shortcuts                                     Gemini 4 Argon · low'), undefined);
  // Codex: its trust question in a repository, and whether to update; then its input line.
  assert.equal(waitingForKey('Trust this folder? Codex can read, edit, and run files here, subject to your permissions.\nContinue only if you trust these files. Your trust decision will be saved.\n\n› 1. Trust and continue\n  2. Back'),
    'the question whether to trust its folder');
  assert.equal(waitingForKey('✨ Update available! 0.162.1 -> 0.164.0\n\n› 1. Update now (runs `npm install -g @openai/codex`)\n  2. Skip\n  3. Skip until next version'), 'an approval');
  assert.equal(waitingForKey('>_ OpenAI Codex (v0.164.0)\n\n› Ask Codex to do anything\n\n  ? for shortcuts'), undefined);
  // A question in its last message is not a key to press: that is a session stopping to ask.
  assert.equal(waitingForKey('● Should I also migrate the old rows? Let me know.\n\n> \n  ? for shortcuts'), undefined);
  assert.equal(waitingForKey('1. Yes, the tests pass.\n\n> '), undefined);
});

test('the screen is what was drawn since it was last cleared', () => {
  // A question drawn before the screen was cleared is no longer on it.
  const answered = '› 1. Trust and continue\r\n  2. Back\r\n\x1b[2J\x1b[H› Ask Codex to do anything';
  assert.equal(plainScreen(answered), '› Ask Codex to do anything');
  assert.equal(waitingForKey(plainScreen(answered)), undefined);
  assert.equal(plainScreen('a\x1b[?1049h\x1b[1;1Hb\x1b[2;1Hc'), 'b\nc');
  // Colours, titles and cursor moves are dropped; only the last lines are kept.
  assert.equal(plainScreen('\x1b]0;title\x07\x1b[31mred\x1b[0m\r\nline 2\r\nline 3', 2), 'line 2\nline 3');
});

test('only a bounded tail of the output is looked at, however much was written', () => {
  const approval = '\x1b[2J\x1b[HBash command\r\n  rm -rf build\r\n\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No (esc)\r\n';
  // Megabytes of output without a clear: the work before is never scanned.
  const noisy = `${'\x1b[32mcompiling module\x1b[0m\r\n'.repeat(200_000)}${approval.slice(7)}`;
  let screen = '';
  assert.ok(fastest(() => { screen = plainScreen(noisy, 60); }) < 200 * SLACK, 'quick');
  assert.equal(waitingForKey(screen), 'an approval');
  assert.ok(screen.split('\n').length <= 60);
  // A tail cut in the middle of an escape sequence leaves no stray pieces of it.
  const cut = 'x'.repeat(SCREEN_TAIL) + '\x1b[38;5;196mhello\x1b[0m\r\nworld';
  // The last 20 characters start inside the colour code ("196mhello…"): that piece is skipped, not shown.
  assert.equal(plainScreen(cut, 40, 20), 'world');
});

test('the question on screen and its numbered choices, for answering from a phone', () => {
  const rows = [
    '╭──────────────────────────────────────────╮',
    '│ Bash command                             │',
    '│   rm -rf build                           │',
    '│                                          │',
    '│ Do you want to proceed?                  │',
    '│ ❯ 1. Yes                                 │',
    '│   2. Yes, and don\'t ask again            │',
    '│   3. No (esc)                            │',
    '╰──────────────────────────────────────────╯',
    '',
  ];
  const q = screenQuestion(rows);
  assert.deepEqual(q.lines, ['Bash command', '  rm -rf build', '', 'Do you want to proceed?']);
  assert.deepEqual(q.options, [
    { n: 1, label: 'Yes', chosen: true },
    { n: 2, label: 'Yes, and don\'t ask again', chosen: false },
    { n: 3, label: 'No (esc)', chosen: false },
  ]);
  // A yes or no with no numbered choices: the lines only.
  assert.deepEqual(screenQuestion(['Set up a provider now? [Y/n]', '', '']), { lines: ['Set up a provider now? [Y/n]'], options: [] });
  // Only the last run numbered from 1 counts; a lone "1." is not a choice.
  assert.deepEqual(screenQuestion(['1. Old', '2. Older', 'Pick one', '› 1. Trust and continue', '  2. Back']).options.map(o => o.label), ['Trust and continue', 'Back']);
  assert.deepEqual(screenQuestion(['Steps:', '1. Build it']).options, []);
});

test('a question a CLI erased when it redrew its frame no longer counts, however little was drawn in its place', () => {
  const question = ' Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No (esc)\r\n';
  // Ink erases the frame before (each line, moving up), then draws the new one where it began.
  const erase = (n: number) => `${'\x1b[2K\x1b[1A'.repeat(n - 1)}\x1b[2K\x1b[G`;
  const drawn = `● Reading files\r\n${question}`;
  assert.equal(waitingForKey(plainScreen(drawn)), 'an approval');
  assert.equal(waitingForKey(plainScreen(`${drawn}${erase(4)}● Ran it\r\n`)), undefined);
  assert.match(plainScreen(`${drawn}${erase(4)}● Ran it\r\n`), /^● Reading files\n\s*● Ran it$/);
  // Drawn again after being erased: still asking.
  assert.equal(waitingForKey(plainScreen(`${drawn}${erase(4)}${question}`)), 'an approval');
  assert.equal(dropErased('no erasing here'), 'no erasing here');
  assert.equal(dropErased('progress 10%\r\x1b[2Kprogress 20%'), 'progress 20%', 'a line erased where it is');
});

test('reading a screen full of erased lines takes one pass, however many there are', () => {
  const slack = Math.max(1, Number(process.env.SM_PERF_SLACK) || 1);
  const flood = 'a\n\x1b[2K'.repeat(Math.ceil(SCREEN_TAIL / 6));
  const ups = `${'line\r\n'.repeat(3000)}${'\x1b[2K\x1b[1A'.repeat(2000)}\x1b[2K`;
  for (const output of [flood, ups, flood.repeat(4)]) {
    plainScreen(output);
    const start = performance.now();
    for (let i = 0; i < 10; i++) plainScreen(output);
    const each = (performance.now() - start) / 10;
    // Twice the 250 ms loop's budget at most: a quadratic pass took about 130 ms here.
    assert.ok(each < 10 * slack, `${each.toFixed(1)} ms per read`);
  }
  assert.equal(dropErased('a\nb\x1b[2K\x1b[1A\x1b[2Kc'), 'c');
  assert.equal(dropErased('x\ny\nz\n\x1b[2K\x1b[1A\x1b[2Kq'), 'x\ny\nq');
});
