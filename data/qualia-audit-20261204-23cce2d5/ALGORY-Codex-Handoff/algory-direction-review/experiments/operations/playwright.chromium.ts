import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e', testMatch: 'paper-recovery.pw.ts', timeout: 45000, workers: 1,
  reporter: [['list']],
  use: { browserName: 'chromium', headless: true, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop-chromium', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'mobile-chromium', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
});
