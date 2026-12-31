import { defineConfig } from '@playwright/test';
import { loopbackUrl, portOffset, rigPorts } from './scripts/rig/lib/config.mjs';

// The rehearsal persona specs (tests/rig/rehearsal/), beside the three judged journeys and
// never inside demo:verify. They drive an already-running rig (RIG_PORT_OFFSET picks the copy;
// RIG_MODE=sim or testnet) and start no servers of their own.
export default defineConfig({
  testDir: 'tests/rig/rehearsal',
  testMatch: '*.spec.ts',
  workers: 1,
  fullyParallel: false,
  // A retry would hide a flaky payment path; an expected failure is declared in the spec with test.fail.
  retries: 0,
  timeout: 15 * 60_000,
  reporter: [['list'], ['json', { outputFile: process.env.REHEARSAL_REPORT ?? 'test-results/rehearsal-browser.json' }]],
  outputDir: process.env.REHEARSAL_OUTPUT_DIR ?? 'test-results/rehearsal-browser',
  expect: { timeout: 15_000 },
  use: {
    baseURL: process.env.RIG_WEB_URL ?? loopbackUrl(rigPorts(portOffset()).web),
    browserName: 'chromium',
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
      args: ['--enable-unsafe-swiftshader'],
    },
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    // Claim links, ticket codes and the planted dev-wallet keys appear on these pages:
    // no traces, no video, no HAR and no screenshots, even on failure.
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
});
