// Text made to defeat the Markdown reader (and the chat's code-block finder) costs it little: 256 KB
// of it in well under 50 ms, so a message can never freeze the tab.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../web/src/logic/markdown.ts';
import { messageParts } from '../web/src/logic/chatparts.ts';

const SIZE = 256 * 1024;
const one = (unit: string) => unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE);
/** Lines just under the length past which a line is shown as plain text. */
const lines = (unit: string) => {
  const line = unit.repeat(Math.floor(3990 / unit.length));
  return `${line}\n`.repeat(Math.ceil(SIZE / (line.length + 1)));
};

const CASES: Record<string, string> = {
  'open links': one('[a]('), 'open links, lines': lines('[a]('), 'brackets': one('['), 'brackets, lines': lines('['),
  'open bold': one('**a '), 'open bold, lines': lines('**a '), 'open underline, lines': lines('__a '), 'open strike, lines': lines('~~a '),
  'open italic, lines': lines('*a '), 'link titles, lines': lines('[a](b "'), 'backticks': one('`'), 'code spans, lines': lines('`a '),
  'web addresses': one('http://.'), 'table rule spaces': `|\n${' '.repeat(SIZE)}x`, 'table rule dashes': `|\n${'--|'.repeat(SIZE / 3)}x`,
  'heading spaces': `# ${' '.repeat(SIZE)}x #`, 'heading hashes': `# a${' #'.repeat(SIZE / 2)}x`, 'rule-like': `${'- '.repeat(SIZE / 2)}x`,
  'one-letter lines': 'a\n'.repeat(SIZE / 2), 'fence info': `\`\`\`${'a'.repeat(SIZE)}\``, 'fence spaces': `\`\`\`${' '.repeat(SIZE)}\``,
  'many fences': '```\n'.repeat(SIZE / 4), 'everything': lines('**[`_~ http://a '),
  'a run of line breaks': `x${'\n'.repeat(SIZE)}y`, 'a run of spaces': `x${' '.repeat(SIZE)}y`, 'an open fence of blank lines': `\`\`\`\n${' \n'.repeat(SIZE / 2)}`,
};

/** 50 ms, scaled by SM_PERF_SLACK on slow shared machines such as CI runners (a quadratic case takes seconds). */
const LIMIT = 50 * (Number(process.env.SM_PERF_SLACK) || 1);

/**
 * The quickest of up to ten runs, in milliseconds, stopping at the first one inside the limit: one
 * slow moment of the machine is not the code. A quadratic case is slow in every run, so it still fails.
 */
function fastest(run: () => void): number {
  let best = Infinity;
  for (let i = 0; i < 10 && best >= LIMIT; i++) {
    const start = performance.now();
    run();
    best = Math.min(best, performance.now() - start);
    if (best > LIMIT * 10) break; // plainly slow: no need to time it ten times
  }
  return best;
}

for (const [name, text] of Object.entries(CASES)) {
  test(`markdown stays fast: ${name}`, () => {
    assert.ok(text.length >= SIZE * 0.9, 'a big input');
    const ms = fastest(() => parse(text));
    assert.ok(ms < LIMIT, `parse took ${ms.toFixed(1)} ms`);
    const parts = fastest(() => messageParts(text));
    assert.ok(parts < LIMIT, `messageParts took ${parts.toFixed(1)} ms`);
  });
}

test('an over-long line is shown as it is, marks and all', () => {
  const long = `**${'a'.repeat(5000)}**`;
  assert.deepEqual(parse(long), [{ tag: 'p', children: [long] }]);
});
