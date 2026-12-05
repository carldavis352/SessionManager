// Screenshots of the Repos view: the list, a repository's changes, a change with lines chosen, the
// file editor, branches and compare, on the demo's own computer (workstation).
import type { Page } from '@playwright/test';
import type { Shooter } from './harness.ts';

const section = (page: Page, name: string) => page.locator(`#rs-${name}`);

async function openRepo(page: Page, repo: string, device: string): Promise<void> {
  const group = page.locator('#r-list .repo-group', { has: page.locator('.repo-name', { hasText: repo }) });
  await group.locator('a.copy', { hasText: device }).first().click();
  await page.locator('#r-title', { hasText: repo }).waitFor();
  await page.waitForTimeout(600);
}

export async function repoShots({ page, shot }: Shooter): Promise<void> {
  await page.locator('#view-repos').click();
  await page.locator('#r-list .repo-group').first().waitFor();
  await shot('repos-list');

  await openRepo(page, 'acme-web', 'workstation');
  await page.locator('#rs-changes .rows li').first().waitFor();

  // One change: its lines, with one left out of what will be committed.
  await page.locator('#rs-changes .rows li', { hasText: 'ThemeToggle' }).first().click();
  await page.locator('#r-diff .dl').first().waitFor();
  await page.locator('#r-diff .dl.in .dl-gutter').nth(1).click();
  await page.locator('#r-summary').fill('Let the theme follow the computer');
  await shot('repos-diff');
  await page.locator('#r-summary').fill('');

  // A file in the editor.
  await section(page, 'files').locator('.rsec-head').click({ trial: true }).catch(() => {});
  await page.locator('#r-find').click();
  await page.locator('#repo-find-dialog input').fill('theme.ts');
  await page.locator('#repo-find-dialog li').first().waitFor();
  await page.keyboard.press('Enter');
  await page.locator('#r-editor .monaco-editor').waitFor();
  await page.waitForTimeout(1200);
  await shot('repos-editor');

  // Branches: the dialog that switches or makes one, then compare.
  await page.locator('#r-branch').click();
  await page.locator('#repo-branch-dialog').waitFor({ state: 'visible' });
  await shot('repos-branches', { around: 'dialog' });
  await page.keyboard.press('Escape');

  // One section at a time (the tabs layout): changes with the commit box, compare and history.
  await page.locator('#r-layout').click();
  const tab = (name: string) => page.locator(`#r-tabs button[data-section=${name}]`);
  await tab('changes').click();
  await shot('repos-changes');
  await tab('compare').click();
  await page.locator('#rs-compare select.cmp-branch').first().waitFor();
  await page.locator('#rs-compare .cmp-files').waitFor().catch(() => {});
  await shot('repos-compare');
  await tab('history').click();
  await page.locator('#rs-history .rows li').first().waitFor();
  await shot('repos-history');
}
