// Made-up terminal screens for the demo world: what an AI CLI's window might look like, drawn with
// plain lines and colours (no cursor movement), so they look right at any width.
const ESC = String.fromCharCode(27);
const code = (n: string) => (t: string) => `${ESC}[${n}m${t}${ESC}[0m`;
const bold = code('1');
const dim = code('2');
const red = code('31');
const green = code('32');
const yellow = code('33');
const magenta = code('35');
const cyan = code('36');

/** What a row shows, without its colours. */
const visible = (text: string): number => text.replace(new RegExp(`${ESC}\\[[0-9;]*m`, 'g'), '').length;

/** Rows as a screen, ending with the cursor hidden (a screenshot should not catch it blinking). */
const lines = (...rows: string[]) => `${rows.join('\r\n')}\r\n${ESC}[?25l`;

/** Rows inside a box of the given inner width. */
function box(rows: string[], width: number): string[] {
  const edge = (t: string) => cyan(t);
  return [
    edge(`╭${'─'.repeat(width + 2)}╮`),
    ...rows.map(r => `${edge('│')} ${r}${' '.repeat(Math.max(0, width - visible(r)))} ${edge('│')}`),
    edge(`╰${'─'.repeat(width + 2)}╯`),
  ];
}

const banner = (name: string, model: string, cwd: string) => [
  ...box([bold(`✻ ${name}`), dim(`${model} · ${cwd}`)], 58),
  '',
];

const promptBox = () => box([dim('>')], 58);

/** A session waiting on an approval: the question Needs you shows with its answer buttons. */
export const approvalScreen = (cwd: string): string => lines(
  ...banner('Claude Code', 'opus · high', cwd),
  `${dim('>')} Refactor the checkout form so every field is checked when the customer leaves it.`,
  '',
  `${green('●')} I will start with the form and the helpers it uses.`,
  '',
  `${green('●')} ${bold('Read')}(src/checkout/CheckoutForm.tsx)`,
  dim('  ⎿  Read 142 lines'),
  '',
  `${green('●')} ${bold('Update')}(src/checkout/validate.ts)`,
  dim('  ⎿  Updated src/checkout/validate.ts with 18 additions and 4 removals'),
  `       ${red('- return value.includes(\'@\');')}`,
  `       ${green('+ return /^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(value);')}`,
  '',
  `${green('●')} Now the tests need to run with coverage.`,
  '',
  ...box([
    bold('Bash command'),
    '',
    '  npm test -- --coverage checkout',
    `  ${dim('Run the checkout tests with coverage')}`,
    '',
    'Do you want to proceed?',
    `${cyan('❯')} 1. Yes`,
    "  2. Yes, and don't ask again for npm test commands",
    '  3. No, and tell it what to do differently (esc)',
  ], 58),
);

/** A session at work: output scrolling by. */
export const workingScreen = (name: string, model: string, cwd: string, task: string): string => lines(
  ...banner(name, model, cwd),
  `${dim('>')} ${task}`,
  '',
  `${magenta('●')} Reading the merged pull requests since v2.2`,
  dim('  ⎿  git log v2.2..HEAD --merges --oneline'),
  dim('     a41f9d2 Merge pull request #212 from acme-co/invoice-pdf'),
  dim('     7be03c1 Merge pull request #214 from acme-co/fix-cart-total'),
  dim('     0d5ce88 Merge pull request #219 from acme-co/dark-mode'),
  '',
  `${magenta('●')} Grouping them into features, fixes and chores`,
  `${yellow('✻')} Writing RELEASE_NOTES.md… ${dim('(14s · esc to interrupt)')}`,
);

/** A session that finished and waits for the next prompt. */
export const idleScreen = (name: string, model: string, cwd: string, task: string, answer: string[]): string => lines(
  ...banner(name, model, cwd),
  `${dim('>')} ${task}`,
  '',
  ...answer.map(a => `${green('●')} ${a}`),
  '',
  ...promptBox(),
  dim('  ? for shortcuts'),
);

/** A Hermes session on a Raspberry Pi. */
export const piScreen = (cwd: string): string => lines(
  ...banner('Hermes Agent', 'default · telegram gateway on', cwd),
  `${dim('>')} Add a weather widget to the kitchen display that refreshes every 15 minutes.`,
  '',
  `${green('●')} Done. The widget reads the forecast every 15 minutes and shows it top right.`,
  dim('  ⎿  display/widgets/weather.py (new, 48 lines)'),
  dim('  ⎿  display/layout.yaml (+3 -0)'),
  '',
  ...promptBox(),
);
