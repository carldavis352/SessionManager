// Made-up conversations for the demo world: what the Chat tab shows, with the steps an AI took.
import type { ChatMessage, ToolKind, ToolStep } from '../../src/shared/protocol/index.ts';

type At = (minutesAgo: number) => string;

const step = (id: string, tool: string, kind: ToolKind, title: string, input: string, output: string, extra: Partial<ToolStep> = {}): ToolStep =>
  ({ id, tool, kind, title, input, output, done: true, ...extra });

const user = (at: string, text: string): ChatMessage => ({ role: 'user', text, timestamp: at });
const ai = (at: string, text: string, steps?: ToolStep[]): ChatMessage => ({ role: 'assistant', text, timestamp: at, ...(steps ? { steps } : {}) });

/** The checkout refactor: reading, editing and a command waiting for approval. */
export function checkoutChat(at: At): ChatMessage[] {
  return [
    user(at(46), 'Refactor the checkout form so every field is checked when the customer leaves it, with a clear message under the field. Add tests.'),
    ai(at(45), 'I will start by reading the form and the helpers it uses.', [
      step('t1', 'Read', 'read', 'src/checkout/CheckoutForm.tsx', 'src/checkout/CheckoutForm.tsx', '142 lines'),
      step('t2', 'Grep', 'search', 'validate', 'validate  src/', '7 matches in 3 files'),
    ]),
    ai(at(41), [
      'The form only checks everything when the customer presses **Pay**. I will:',
      '',
      '1. move each check into `validate.ts` so it can be tested alone,',
      '2. run a field\'s check when it loses focus,',
      '3. show the message under the field.',
      '',
      'The email check is the one that needs the most care:',
      '',
      '```ts',
      'export function validateEmail(value: string): string | undefined {',
      "  if (!value.trim()) return 'Enter your email address.';",
      "  return /^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(value)",
      '    ? undefined',
      "    : 'That does not look like an email address.';",
      '}',
      '```',
    ].join('\n'), [
      step('t3', 'Edit', 'edit', 'src/checkout/validate.ts', 'src/checkout/validate.ts', 'Updated with 18 additions and 4 removals', { added: 18, removed: 4 }),
      step('t4', 'Edit', 'edit', 'src/checkout/CheckoutForm.tsx', 'src/checkout/CheckoutForm.tsx', 'Updated with 24 additions and 9 removals', { added: 24, removed: 9 }),
      step('t5', 'Write', 'edit', 'src/checkout/validate.test.ts', 'src/checkout/validate.test.ts', 'Created with 41 lines', { added: 41, removed: 0 }),
    ]),
    user(at(19), 'Looks good. Run the checkout tests with coverage too.'),
    ai(at(18), 'Running the checkout tests with coverage now. It needs your approval to run the command.', [
      step('t6', 'Bash', 'command', 'npm test -- --coverage checkout', 'npm test -- --coverage checkout', '', { done: false }),
    ]),
  ];
}

export function releaseNotesChat(at: At): ChatMessage[] {
  return [
    user(at(12), 'Draft the release notes for v2.3 from the pull requests merged since v2.2. Group them as features, fixes and chores.'),
    ai(at(11), 'I found 14 merged pull requests since `v2.2`. Grouping them now.', [
      step('r1', 'exec', 'command', 'git log v2.2..HEAD --merges --oneline', 'git log v2.2..HEAD --merges --oneline', '14 lines'),
      step('r2', 'read_file', 'read', 'CHANGELOG.md', 'CHANGELOG.md', '88 lines'),
    ]),
    ai(at(1), [
      '## v2.3',
      '',
      '**Features**',
      '- Dark mode for the settings page (#219)',
      '- Invoices can be exported as PDF (#212)',
      '',
      '**Fixes**',
      '- The cart total no longer double-counts a coupon (#214)',
      '',
      'I also put the draft on a page you can share: [v2.3 release notes](https://claude.ai/artifacts/demo-release-notes-v23).',
      '',
      'I am writing it to `RELEASE_NOTES.md` next.',
    ].join('\n')),
  ];
}

export function slowQueryChat(at: At): ChatMessage[] {
  return [
    user(at(95), 'The dashboard takes four seconds to load for big accounts. Find out why.'),
    ai(at(93), 'Looking at the queries the dashboard runs on load.', [
      step('q1', 'Grep', 'search', 'SELECT', 'SELECT  src/api', '31 matches in 9 files'),
      step('q2', 'Bash', 'command', 'EXPLAIN ANALYZE on the usage query', 'psql -c "EXPLAIN ANALYZE SELECT ..."', 'Seq Scan on events (cost=0.00..48210.00)'),
    ]),
    ai(at(88), [
      'Found it: the usage query scans the whole `events` table because there is no index on `account_id`.',
      '',
      '```sql',
      'CREATE INDEX CONCURRENTLY events_account_id_idx',
      '  ON events (account_id, created_at DESC);',
      '```',
      '',
      'With that index the query drops from about 3.8 s to 40 ms on the copy I tried it on. I have not applied it to anything real.',
      '',
      'The timings are in [query timings before and after](https://claude.ai/artifacts/demo-query-timings).',
    ].join('\n')),
  ];
}

export function overseerChat(at: At): ChatMessage[] {
  return [
    user(at(30), 'Start the invoice PDF task on the laptop and tell me when it is done.'),
    ai(at(29), 'Looking at which computers are online.', [
      step('o1', 'mcp__sessions__list_devices', 'other', 'list_devices', '{}', '4 computers: workstation, laptop, pi-kitchen and cloud-vm are online; mini-pc is offline'),
    ]),
    ai(at(28), 'The laptop is online and has Claude and Codex. I will start a Claude session there.', [
      step('o2', 'mcp__sessions__start_session', 'other', 'start_session on laptop', '{"device":"laptop","provider":"claude","folder":"/Users/alex/code/acme-web"}', 'Started session "Migrate invoice PDF export"'),
      step('o3', 'mcp__sessions__update_task', 'other', 'update_task 7', '{"task":7,"status":"doing"}', 'Task 7 is now doing'),
    ]),
    ai(at(5), 'It is running. I will check on it again in a few minutes and report here when the task reaches review.'),
  ];
}

export function hermesChat(at: At): ChatMessage[] {
  return [
    user(at(210), 'Add a weather widget to the kitchen display that refreshes every 15 minutes.'),
    ai(at(205), 'Done. The widget reads the forecast every 15 minutes and shows it in the top right corner.', [
      step('h1', 'write_file', 'edit', 'display/widgets/weather.py', 'display/widgets/weather.py', 'New file, 48 lines', { added: 48, removed: 0 }),
      step('h2', 'patch', 'edit', 'display/layout.yaml', 'display/layout.yaml', '3 additions', { added: 3, removed: 0 }),
    ]),
  ];
}

export function agyChat(at: At): ChatMessage[] {
  return [
    user(at(160), 'Summarise the open pull requests and say which are ready to merge.'),
    ai(at(158), [
      'There are 5 open pull requests:',
      '',
      '| # | Title | State |',
      '| --- | --- | --- |',
      '| 221 | Add coupon codes | ready to merge |',
      '| 223 | Upgrade the date library | waiting for review |',
      '| 224 | Fix the mobile menu | ready to merge |',
      '| 226 | Draft: new onboarding | not ready |',
      '| 227 | Remove old feature flags | waiting for review |',
    ].join('\n')),
  ];
}
