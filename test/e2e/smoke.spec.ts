// Sign in, start a session on the pretend device, type into it, see its output and its
// conversation, and answer the question it asks from the Needs you box.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

// Made when the test runs: never a credential written in the repository.
const token = `e2e-${randomBytes(18).toString('hex')}`;
let demo: ChildProcess;
let base = '';

test.beforeAll(async () => {
  demo = spawn(process.execPath, ['scripts/demo.ts', '--port', '0'], { env: { ...process.env, SM_DEMO_TOKEN: token }, stdio: ['ignore', 'pipe', 'inherit'] });
  base = await new Promise<string>((resolve, reject) => {
    let out = '';
    demo.stdout!.on('data', chunk => {
      out += String(chunk);
      const ready = out.match(/Ready: (\{.*\})/);
      if (ready) resolve(`http://127.0.0.1:${(JSON.parse(ready[1]!) as { port: number }).port}`);
    });
    demo.once('exit', code => reject(new Error(`the demo manager stopped (${code})`)));
  });
});

test.afterAll(() => { demo?.kill(); });

/**
 * A button of the top bar or of a session's row, wherever it is: on its line, or in the line's ⋯
 * when the window is too narrow for all of them (the top bar's `more-open`, the session's `s-overflow`).
 */
async function press(page: Page, id: string, more: 'more-open' | 's-overflow'): Promise<void> {
  const button = page.locator(`#${id}`);
  if (await button.isVisible()) return button.click();
  const label = (await button.textContent())?.trim() ?? '';
  await page.locator(`#${more}`).click();
  await page.locator('#menu-sheet button', { hasText: label }).first().click();
}

test('sign in, start a session, type, see output, answer Needs you', async ({ page }) => {
  await page.goto(`${base}/`);
  await page.locator('#password').fill(token);
  await page.locator('#password').press('Enter');
  await expect(page.locator('#summary')).toContainText('1 of 1 devices connected');

  await page.locator('#new-session').click();
  await page.locator('#new-dialog button[value=go]').click();
  await expect(page).toHaveURL(/\/sessions\/[\w-]+$/);
  await expect(page.locator('#s-status')).toBeVisible();

  // Typed into the terminal, it comes back on the screen (read with Copy text).
  await page.locator('#terminal').click();
  await page.keyboard.type('hello there');
  await page.locator('#copy-open').click();
  await expect(page.locator('#copy-dialog textarea')).toHaveValue(/hello there/);
  await page.locator('#copy-dialog button[value=cancel]').click();
  await page.locator('#terminal').click();
  await page.keyboard.press('Enter');

  // A prompt from the box: its conversation shows in Chat.
  await page.locator('#prompt').fill('add a dark mode');
  await page.locator('#send').click();
  await page.locator('#tab-chat').click();
  await expect(page.locator('#chat')).toContainText('Done with add a dark mode', { timeout: 15_000 });

  // Its summary, written by the demo's pretend AI, and a question about it.
  await page.locator('#tab-summary').click();
  await page.locator('#pane-summary button', { hasText: 'Update summary' }).click();
  await expect(page.locator('#pane-summary .summary-text')).toContainText('Demo AI:', { timeout: 15_000 });
  await page.locator('#pane-summary input').fill('what is it doing?');
  await page.locator('#pane-summary button', { hasText: 'Ask' }).click();
  await expect(page.locator('#pane-summary .summary-answer')).toContainText('Demo AI:');
  await page.locator('#tab-chat').click();

  // A prompt that makes it ask: Needs you, with its choices.
  await page.locator('#prompt').fill('please ask first');
  await page.locator('#send').click();
  await expect(page.locator('#s-status')).toHaveText('Needs you', { timeout: 15_000 });
  await expect(page).toHaveTitle(/^\(1\) /);
  await page.locator('.live-choices button', { hasText: 'Yes' }).click();
  await expect(page.locator('#s-status')).not.toHaveText('Needs you', { timeout: 15_000 });

  // Ask, about everything: the demo's pretend AI answers.
  await press(page, 'ask-open', 'more-open');
  await page.locator('#ask-dialog textarea').fill('is anything waiting on me?');
  await page.locator('#ask-dialog button[value=go]').click();
  await expect(page.locator('#ask-dialog .ask-answer')).toContainText('Demo AI:');
});

test('a Claude session with Remote Control: chosen when starting it, its link shown, and turned off from its page', async ({ page }) => {
  await page.goto(`${base}/`);
  await page.locator('#password').fill(token);
  await page.locator('#password').press('Enter');
  await expect(page.locator('#summary')).toContainText('1 of 1 devices connected');

  await page.locator('#new-session').click();
  const remote = page.locator('#new-dialog label.check', { hasText: 'Remote Control' });
  await expect(remote).toBeVisible();
  // Off until the owner turns it on for the computer.
  await expect(remote.locator('input')).not.toBeChecked();
  await remote.locator('input').check();
  await page.locator('#new-dialog input[placeholder^="Otherwise it is named"]').fill('release notes');
  await page.locator('#new-dialog button[value=go]').click();
  await expect(page).toHaveURL(/\/sessions\/[\w-]+$/);

  // The address its CLI gave: a link to follow it in Claude.
  const link = page.locator('#s-badges a', { hasText: 'Remote Control: open in Claude' });
  await expect(link).toHaveAttribute('href', 'https://claude.ai/code/session_01DemoRemoteControl0001', { timeout: 15_000 });
  await expect(link).toHaveAttribute('rel', /noopener/);
  await expect(page.locator('#s-remote')).toHaveText('Remote Control: on');

  // Off: it starts again without it.
  await press(page, 's-remote', 's-overflow');
  await page.locator('#menu-sheet button', { hasText: 'Restart it without' }).click();
  await expect(page.locator('#s-remote')).toHaveText('Remote Control', { timeout: 15_000 });
  await expect(link).toHaveCount(0);
});
