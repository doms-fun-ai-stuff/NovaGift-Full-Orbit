import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: [
      'server/src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}',
      'server/tests/auth-sep10.test.ts',
    ],
    exclude: ['**/node_modules/**', '**/dist/**'],
    // networkGuard first: a server or database test that tries to leave this machine fails, naming the address.
    setupFiles: ['./src/test/networkGuard.ts', './server/src/__tests__/setup.ts'],
    sequence: { concurrent: false },
    maxConcurrency: 1,
    fileParallelism: false,
    pool: 'forks',
    poolOptions: {
      threads: { minThreads: 1, maxThreads: 1, singleThread: true },
      forks: { singleFork: true }
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
})