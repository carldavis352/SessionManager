// Screenshots of the Access dialog, a part at a time: the password, AI app tokens, sessions given the
// session tools, browsers signed in, computers (waiting, joined, and the pairing code to add one)
// and remote AI connections.
import type { Page } from '@playwright/test';
import type { Shooter } from './harness.ts';

/** Scrolls the Access dialog so this part starts at its top, as a reader following the steps would see it. */
async function part(page: Page, heading: string): Promise<void> {
  await page.locator('#access-dialog .ac-part', { has: page.getByRole('heading', { name: heading, exact: true }) }).first().evaluate(el => {
    const dialog = el.closest('dialog')!;
    dialog.scrollTop = el.getBoundingClientRect().top - dialog.getBoundingClientRect().top + dialog.scrollTop - 10;
  });
  await page.waitForTimeout(200);
}

export async function accessShots({ page, shot, pending }: Shooter): Promise<void> {
  // The computer waiting to join, above everything.
  await page.locator('#view-sessions').click();
  await pending(true);
  await shot('computer-waiting', { clip: { x: 0, y: 0, width: 1440, height: 110 } });
  await pending(false);

  await page.locator('#access-open').click();
  await page.locator('#access-dialog').waitFor({ state: 'visible' });
  await page.waitForTimeout(800);
  await part(page, 'Password');
  await shot('access-password', { around: 'dialog' });

  // An AI app token is made, and shown the once.
  await page.locator('#access-dialog input[placeholder*="Claude Desktop on laptop"]').fill('Claude Desktop on laptop');
  await page.locator('#access-dialog button', { hasText: 'Make token' }).click();
  await page.waitForTimeout(600);
  await part(page, 'AI apps');
  await shot('access-ai-apps', { around: 'dialog' });

  await part(page, 'Sessions given the session tools');
  await shot('access-session-tools', { around: 'dialog' });
  await part(page, 'Browsers signed in');
  await shot('access-browsers', { around: 'dialog' });

  // Computers: those waiting, those joined, and adding another with a pairing code.
  await part(page, 'Computers');
  await pending(true);
  await shot('access-computers', { around: 'dialog' });
  await pending(false);
  await page.locator('#access-dialog input[placeholder*="pi-kitchen"]').fill('pi-kitchen');
  await page.locator('#access-dialog button', { hasText: 'Add a computer' }).click();
  await page.locator('#access-dialog .ac-setups', { hasText: 'Linux or Raspberry Pi' }).waitFor();
  await page.locator('#access-dialog .ac-setups summary', { hasText: 'Linux or Raspberry Pi' }).click();
  await part(page, 'Computers');
  await page.locator('#access-dialog .ac-setups', { hasText: 'Linux or Raspberry Pi' }).scrollIntoViewIfNeeded();
  await shot('access-add-computer', { around: 'dialog' });
  await page.locator('#access-dialog').getByRole('button', { name: 'Done', exact: true }).last().click();

  // Remote AI connections: one waiting for approval, one connected.
  await part(page, 'Remote AI connections (experimental)');
  await shot('access-remote', { around: 'dialog' });
  await page.locator('#access-dialog button[value=cancel]').click();
}
