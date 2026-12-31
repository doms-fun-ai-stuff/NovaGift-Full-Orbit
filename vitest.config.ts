import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    // Vitest 2 starts as many workers as there are processors minus one unless told
    // otherwise, so `npm test -- --maxWorkers=4` on a 24-processor machine asked for
    // at least 23 and at most 4 and stopped with "minThreads and maxThreads must not
    // conflict". One is the floor; the pool still grows to maxWorkers.
    minWorkers: 1,
    // Node 25 and newer have a localStorage of their own, which would hide the one of jsdom.
    poolOptions: { forks: { execArgv: 'localStorage' in globalThis ? ['--no-experimental-webstorage'] : [] } },
    // networkGuard first: a unit test that tries to leave this machine fails, naming the address.
    setupFiles: ['./src/test/networkGuard.ts', './vitest.setup.ts', './src/test/setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'tests/**/*.{test,spec}.ts'],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      'server/**',
      'archive/**',
      'tests/e2e/**',
      'tests/rig/**', // Playwright specs, run by npm run demo:verify (and npm run test:rig:e2e against a running rig)
      'tests/load/**',
      'tests/ledger.spec.ts',
    ],
    env: {
      VITE_API_URL: 'http://localhost:4000',
      VITE_SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org',
      VITE_NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
