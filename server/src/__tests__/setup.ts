import { expect } from 'vitest';
import { requireThrowawayDatabase } from './helpers/throwaway-database';

// Database tests empty whole tables. Server test setup requires an approved database name in
// NOVAGIFT_RUN_DATABASE_URL and restores both connection addresses before each file. Use the supplied launchers.
// Never export this variable yourself.
requireThrowawayDatabase();

// Token fixtures use the same network as the local rig.
process.env.NETWORK_PASSPHRASE ??= 'Test SDF Network ; September 2015';

// Placeholder used only by Vitest when importing QR modules.
process.env.POSTER_SIGNING_KEY ??= 'vitest-fixture-only';

declare module 'vitest' {
  interface Assertion {
    toBeOneOf(expected: unknown[]): void;
  }
}

expect.extend({
  toBeOneOf(received: unknown, list: unknown[]) {
    const pass = list.includes(received);
    return {
      pass,
      message: () =>
        pass
          ? `expected ${received} not to be one of ${JSON.stringify(list)}`
          : `expected ${received} to be one of ${JSON.stringify(list)}`,
    };
  },
});
