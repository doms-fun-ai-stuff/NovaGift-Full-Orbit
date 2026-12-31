import { defineConfig } from '@playwright/test';
import { TESTNET_FRIENDBOT, TESTNET_HORIZON, TESTNET_SOROBAN_RPC, loopbackUrl, portOffset, rigPorts } from './scripts/rig/lib/config.mjs';
import { testBrowser } from './tests/rig/support/test-browser';

const engine = testBrowser();

/**
 * The judge's journey on Stellar Testnet: its browsers know five names, this machine's two (127.0.0.1 and localhost), the ledger,
 * the faucet and the Soroban RPC, and ask no proxy to find another. So a redirect, or a request nobody thought of, reaches no
 * other place (tests/rig/support/ledger-guard.ts). Names are limited this way, ports are not.
 */
const onlyItsPlaces = `--host-resolver-rules=${['MAP * ~NOTFOUND', ...['http://127.0.0.1', 'http://localhost', TESTNET_HORIZON, TESTNET_FRIENDBOT, TESTNET_SOROBAN_RPC].map((url) => `EXCLUDE ${new URL(url).hostname}`)].join(', ')}`;

// Browser test for the local rig (npm run demo:verify) or the Docker stack
// (npm run docker:verify, which sets RIG_WEB_URL). It drives an already-running
// stack and starts no servers of its own.
export default defineConfig({
  testDir: 'tests/rig',
  testMatch: '*.spec.ts',
  // The rehearsal persona specs have their own config (playwright.rehearsal.config.ts) and command.
  // The USDC funding journeys (tests/rig/usdc) need a rig started for them and are run one file at a time by
  // their own runner (tests/rig/usdc/run.mjs, npm run test:usdc), which sets RIG_OPTC_SPECS; a bare run of this
  // config (npm run test:rig:e2e) leaves them out, as before they existed.
  // The judge's journey on Stellar Testnet spends there, so nothing finds it without RIG_JUDGE_TESTNET=1.
  testIgnore: [
    'rehearsal/**',
    ...(process.env.RIG_OPTC_SPECS === '1' ? [] : ['usdc/**']),
    ...(process.env.RIG_JUDGE_TESTNET === '1' ? [] : ['tests/rig/judge-testnet/**']),
  ],
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 8 * 60_000,
  // demo:verify and docker:verify give each journey its own report and output folder.
  reporter: [['list'], ['json', { outputFile: process.env.RIG_E2E_REPORT ?? 'test-results/rig-e2e.json' }]],
  outputDir: process.env.RIG_OUTPUT_DIR ?? 'test-results/rig',
  expect: { timeout: 15_000 },
  use: {
    baseURL: process.env.RIG_WEB_URL ?? loopbackUrl(rigPorts(portOffset()).web),
    browserName: engine,
    // These are Chromium's own: the other engines start as they come.
    launchOptions: engine !== 'chromium' ? {} : {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
      args: ['--enable-unsafe-swiftshader', ...(process.env.RIG_JUDGE_TESTNET === '1' ? [onlyItsPlaces, '--no-proxy-server'] : [])],
    },
    // Fail a stuck click or page load in seconds instead of at the test timeout.
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    // No failure screenshots: a failure while the host's event page is open would picture every ticket code in full
    // (the tickets table), and on Testnet those are real, claimable tickets. README screenshots come from snap(), not this.
    screenshot: 'off',
    // Traces would capture the throwaway keys the test plants in the browser.
    trace: 'off',
  },
});
