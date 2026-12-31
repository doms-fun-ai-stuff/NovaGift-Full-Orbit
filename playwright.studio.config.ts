import { defineConfig, devices } from '@playwright/test';

// LEGACY: runs tests/e2e/studio.spec.ts against a separate NovaGift stack on port 5182, not this
// tree's rig; no npm script runs it. See docs/RUNNING.md "Run the checks".
// Use the existing NovaGift gateway. Never launch the general e2e config's
// API, outbox worker, or wallet harness against a developer's database.
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: 'studio.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 45000,
  reporter: 'list',
  expect: { timeout: 9000 },
  use: {
    baseURL: 'http://localhost:5182',
    browserName: 'chromium',
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
      args: ['--enable-unsafe-swiftshader'],
    },
    screenshot: 'only-on-failure',
    trace: 'off',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 960 } },
    },
    { name: 'pixel', use: { ...devices['Pixel 5'] } },
  ],
});
