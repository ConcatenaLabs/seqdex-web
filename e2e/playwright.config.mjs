// The site's browser checks: every page on a mocked relay, in Chromium, with no live host.
// Specs are named *.spec.mjs and live outside any `test/` folder, so the repository's own
// `node --test` never picks them up.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './specs',
  testMatch: '**/*.spec.mjs',
  outputDir: './test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // The fixtures are deterministic: a check that passes only on a second try is a failure.
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['github']] : [['list']],
  use: {
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    screenshot: { mode: 'only-on-failure', fullPage: true },
    trace: 'retain-on-failure',
    // Behind the request mocks: no name but the loopback address resolves in the browser.
    launchOptions: { args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] },
  },
});
