// The browser smoke test (npm run test:e2e), not part of npm test: a demo manager with a pretend
// device (scripts/demo.ts) on a free port, driven in a real browser. Set SM_E2E_CHANNEL to use an
// installed browser (chrome, msedge) instead of Playwright's own (npx playwright install chromium).
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'test/e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    ...(process.env.SM_E2E_CHANNEL ? { channel: process.env.SM_E2E_CHANNEL } : {}),
    trace: 'off',
    screenshot: 'only-on-failure',
    actionTimeout: 15_000,
  },
});
