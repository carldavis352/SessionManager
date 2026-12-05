// Screenshots of the Sessions view: the list, a session's terminal, chat, summary and prompt box, its
// menu and dialogs (new session, move, ask).
import type { Page } from '@playwright/test';
import { sid } from '../demo-world/cast.ts';
import type { Shooter } from './harness.ts';

export const ids = {
  checkout: sid(1), releaseNotes: sid(2), invoice: sid(3), slowQuery: sid(4), overseer: sid(7), nightly: sid(8),
};

export async function openSession(page: Page, id: string): Promise<void> {
  await page.evaluate(path => { history.pushState({}, '', path); dispatchEvent(new PopStateEvent('popstate')); }, `/sessions/${id}`);
  await page.locator('#s-title').waitFor();
}

/** A picture of an invented error message, to attach to a prompt. */
export async function sampleImage(page: Page): Promise<Buffer> {
  const popup = await page.context().newPage();
  await popup.setViewportSize({ width: 420, height: 170 });
  await popup.setContent(`<body style="margin:0;font:15px system-ui;background:#fff;color:#222"><div style="padding:22px">
    <div style="font-weight:600;margin-bottom:10px">Pay now</div>
    <div style="border:1px solid #c33;border-radius:6px;padding:10px 12px">alex@</div>
    <div style="color:#c33;margin-top:8px">That does not look like an email address.</div></div></body>`);
  const buffer = await popup.screenshot();
  await popup.close();
  return buffer;
}

export async function sessionShots({ page, shot }: Shooter): Promise<void> {
  // The list, three ways.
  await page.locator('#by-devices').click();
  await shot('sessions-devices');
  await page.locator('#by-groups').click();
  await shot('sessions-groups');
  await page.locator('#by-recent').click();
  await shot('sessions-recent');
  await page.locator('#by-devices').click();

  // A session waiting for an answer: terminal, then chat with the question and its buttons.
  await openSession(page, ids.checkout);
  await page.locator('#s-status', { hasText: 'Needs you' }).waitFor();
  await page.locator('#terminal').getByText('Do you want to proceed').first().waitFor({ state: 'attached' }).catch(() => {});
  await page.waitForTimeout(800);
  await shot('session-terminal');
  await page.locator('#tab-chat').click();
  await page.locator('#chat li').first().waitFor();
  // Steps opened: the command and the files it changed.
  const lines = page.locator('#chat .steps-line');
  for (let i = 0; i < await lines.count(); i++) await lines.nth(i).click().catch(() => {});
  await page.locator('#chat .step-line').first().click().catch(() => {});
  await page.waitForTimeout(300);
  await shot('session-chat-steps');
  await page.locator('#pane-chat').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.locator('.live-choices').waitFor();
  await shot('session-needs-you');

  // The header's buttons, and the menu of a phone is the same list.
  await shot('session-actions', { clip: { x: 340, y: 56, width: 1100, height: 210 } });

  // Summary and Ask.
  await page.locator('#tab-summary').click();
  await page.locator('#pane-summary .summary-text').waitFor();
  await shot('session-summary');
  await page.locator('#tab-chat').click();
}

export async function sessionDialogs({ page, shot }: Shooter): Promise<void> {
  await openSession(page, ids.checkout);
  await page.locator('#new-session').click();
  await page.locator('#new-dialog').waitFor({ state: 'visible' });
  await page.locator('#new-dialog textarea').fill('Add input checks to the signup form, like the ones on checkout.');
  await shot('new-session', { around: 'dialog' });
  await page.locator('#new-dialog button[value=cancel]').click();

  // Groups: put it in groups of your own.
  await page.locator('#s-actions button', { hasText: 'Groups' }).first().click();
  await page.locator('#groups-dialog').waitFor({ state: 'visible' });
  await shot('session-groups', { around: 'dialog' });
  await page.locator('#groups-dialog button[value=cancel]').click();

  // Move: choose where it goes.
  await page.locator('#s-actions button', { hasText: 'Move' }).first().click();
  await page.locator('#move-dialog').waitFor({ state: 'visible' });
  await shot('move-session', { around: 'dialog' });
  await page.locator('#move-dialog button[value=cancel]').click();

  // Ask about everything.
  await page.locator('#ask-open').click();
  await page.locator('#ask-dialog label', { hasText: 'Only the session that is open' }).locator('input').uncheck();
  await page.locator('#ask-dialog textarea').fill('Is anything waiting on me?');
  await page.locator('#ask-dialog button[value=go]').click();
  await page.locator('#ask-dialog .ask-answer').waitFor();
  await shot('ask', { around: 'dialog' });
  await page.locator('#ask-dialog button[value=cancel]').click();

  // The documents a session wrote for you.
  await openSession(page, ids.releaseNotes);
  await page.locator('#tab-docs').click();
  await page.locator('#pane-docs').getByText('Release notes v2.3').first().waitFor().catch(() => {});
  await shot('session-docs');

  // Prompt box with a picture attached and a prompt typed.
  await openSession(page, ids.releaseNotes);
  await page.locator('#tab-chat').click();
  await page.locator('#attach-file').setInputFiles({ name: 'checkout-error.png', mimeType: 'image/png', buffer: await sampleImage(page) });
  await page.locator('#attachments li').first().waitFor();
  await page.locator('#prompt').fill('Also mention the new invoice export in the notes. The screenshot shows the error customers saw.');
  await shot('prompt-attachment');
  await page.locator('#prompt').fill('');
}
