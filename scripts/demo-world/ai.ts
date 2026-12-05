// The demo world's pretend AI: it answers the manager's questions (summaries, Ask, skill drafts,
// where repositories belong) with made-up text that fits the made-up sessions. It calls no model.
export interface Question {
  system?: string;
  prompt: string;
}

const SUMMARIES: [RegExp, string][] = [
  [/checkout/i, [
    'Goal: every checkout field is checked when the customer leaves it, with a clear message under the field.',
    '',
    'Done so far',
    '- Moved the name and email checks into validate.ts',
    '- Wired each field to check on blur in CheckoutForm.tsx',
    '- Added validate.test.ts (41 lines)',
    '',
    'Now: waiting for your approval to run npm test -- --coverage checkout.',
    '',
    'Next: fix whatever the tests find, then open a pull request.',
  ].join('\n')],
  [/release notes/i, [
    'Goal: release notes for v2.3 from the pull requests merged since v2.2.',
    '',
    '- 14 pull requests found and grouped as features, fixes and chores',
    '- Draft written to release-notes-v2.3.md',
    '',
    'Next: copy the draft into RELEASE_NOTES.md and check the wording.',
  ].join('\n')],
  [/dashboard|query/i, [
    'Goal: find out why the usage dashboard takes four seconds for big accounts.',
    '',
    'Found: the usage query scans the whole events table; there is no index on account_id.',
    '',
    'Suggested fix: add the index events (account_id, created_at DESC). It brings the query from about 3.8 s to 40 ms on a copy. Nothing was changed on a real database.',
  ].join('\n')],
];

export function pretend(r: Question): string {
  const system = r.system ?? '';
  // Asked where repositories go: each one listed goes to a made-up company.
  if (/keep their git repositories in order/.test(system)) {
    const repos = [...new Set(r.prompt.match(/demo-workstation:[^\s"]+/g) ?? [])];
    return JSON.stringify({ suggestions: repos.map(repo => ({ repo, company: 'Example Studio', project: 'Newsletter', why: 'a guess from its name' })) });
  }
  if (/running summary of an AI coding session/.test(system)) return SUMMARIES.find(([pattern]) => pattern.test(r.prompt))?.[1] ?? 'The session has just started.';
  if (/answer questions about one AI coding session/i.test(system)) {
    return /checkout/i.test(r.prompt)
      ? 'It is waiting for you to approve running the checkout tests with coverage (npm test -- --coverage checkout). Nothing else is blocking it; answer in the Needs you box and it carries on.'
      : 'It finished its last task and is waiting for the next prompt.';
  }
  if (/keep track of AI coding sessions running across their computers/i.test(system)) {
    return [
      'Yes, one thing: Checkout validation on laptop is waiting for your approval to run the checkout tests.',
      '',
      'The others are fine:',
      '- Draft the release notes for v2.3 (laptop, Codex) is working.',
      '- Overseer (cloud-vm) is checking on the invoice task.',
      '- mini-pc is offline; its nightly update resumes when it is back.',
    ].join('\n');
  }
  if (/You write skills for AI coding agents/.test(system)) {
    return '## Triage a bug report\n\n1. Reproduce the bug first, and say how.\n2. Find the smallest change that fixes it.\n3. Add a test that fails without the fix.\n4. Never change unrelated code in the same commit.';
  }
  return 'A pretend answer from the demo.';
}
