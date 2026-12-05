// Sign in, start a session on the pretend device, type into it, see its output and its
// conversation, and answer the question it asks from the Needs you box.
import { expect, test } from '@playwright/test';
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
  await page.locator('#ask-open').click();
  await page.locator('#ask-dialog textarea').fill('is anything waiting on me?');
  await page.locator('#ask-dialog button[value=go]').click();
  await expect(page.locator('#ask-dialog .ask-answer')).toContainText('Demo AI:');
});
