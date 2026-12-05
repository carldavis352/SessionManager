// Screenshots of the work views and the dialogs from the top bar: the companies board and a task,
// giving a task to the overseer, skills, models, CLIs, the explorer and the artifacts.
import type { Page } from '@playwright/test';
import type { Shooter } from './harness.ts';

const closeDialog = async (page: Page, id: string) => {
  await page.locator(`${id} button[value=cancel]`).click();
  await page.locator(id).waitFor({ state: 'hidden' });
};

export async function workShots({ page, shot }: Shooter): Promise<void> {
  // The board of Acme Co.
  await page.locator('#view-work').click();
  await page.locator('.work-side').getByText('Acme Co').first().click();
  await page.locator('.card').first().waitFor();
  await shot('companies-board');

  // A task, and giving it to the overseer.
  await page.locator('.card-title', { hasText: 'Move the invoice PDF export' }).first().click();
  await page.locator('#task-dialog').waitFor({ state: 'visible' });
  await page.waitForTimeout(500);
  await shot('task-dialog', { around: 'dialog' });
  await closeDialog(page, '#task-dialog');
  await page.locator('.card-title', { hasText: 'Speed up the usage dashboard' }).first().click();
  await page.locator('#task-dialog').waitFor({ state: 'visible' });
  await page.locator('#task-dialog button', { hasText: 'Run' }).first().click();
  await page.locator('#new-dialog').waitFor({ state: 'visible' });
  await page.locator('#new-dialog input[value=overseer]').check();
  await shot('give-to-overseer', { around: 'dialog' });
  await closeDialog(page, '#new-dialog');
  if (await page.locator('#task-dialog').isVisible()) await closeDialog(page, '#task-dialog');

  // The overseer: where its sessions start.
  await page.locator('#overseer-open').click();
  await page.locator('#overseer-dialog').waitFor({ state: 'visible' });
  await shot('overseer', { around: 'dialog' });
  await closeDialog(page, '#overseer-dialog');

  // Skills.
  await page.locator('#skills-open').click();
  await page.locator('#skills-dialog').waitFor({ state: 'visible' });
  await page.locator('#skills-dialog li', { hasText: 'Deploy to staging' }).first().click();
  await shot('skills', { around: 'dialog' });
  await closeDialog(page, '#skills-dialog');

  // Models and CLIs.
  await page.locator('#models-open').click();
  await page.locator('#models-dialog').waitFor({ state: 'visible' });
  await shot('models', { around: 'dialog' });
  await closeDialog(page, '#models-dialog');
  await page.locator('#clis-open').click();
  await page.locator('#clis-dialog').waitFor({ state: 'visible' });
  await shot('clis', { around: 'dialog' });
  await closeDialog(page, '#clis-dialog');

  // The explorer and the artifacts.
  await page.locator('#view-explorer').click();
  await page.locator('#explorer .explorer-head select').selectOption({ label: 'workstation' });
  await page.locator('#explorer a.x-entry').first().waitFor();
  await page.locator('#explorer a.x-entry', { hasText: 'work' }).first().click();
  await page.locator('#explorer a.x-entry', { hasText: 'acme-web' }).first().click();
  await page.locator('#explorer .x-entry.file').first().waitFor();
  await shot('explorer');
  await page.locator('#view-artifacts').click();
  await page.waitForTimeout(800);
  await shot('artifacts');
}
