// Screenshots at a phone's size (390x844): signing in, the list, a session's chat, the question it
// asks, and its menu.
import type { Shooter } from './harness.ts';
import { signIn } from './harness.ts';
import type { Demo } from './harness.ts';

export async function phoneShots({ page, shot }: Shooter, demo: Demo): Promise<void> {
  await page.goto(`${demo.base}/`);
  await page.locator('#password').waitFor();
  await shot('phone-sign-in');
  await signIn(page, demo);
  await page.locator('.session-item').first().waitFor();
  await shot('phone-sessions');

  await page.locator('.session-item', { hasText: 'Checkout validation' }).first().click();
  await page.locator('#s-title').waitFor();
  await page.locator('#tab-chat').click();
  await page.locator('#chat li').first().waitFor();
  await shot('phone-chat');
  await page.locator('#pane-chat').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.locator('.live-choices').waitFor();
  await shot('phone-needs-you');

  await page.locator('#s-more').click();
  await page.locator('#menu-sheet').waitFor({ state: 'visible' });
  await shot('phone-menu');
  await page.locator('#menu-cancel').click();

}
