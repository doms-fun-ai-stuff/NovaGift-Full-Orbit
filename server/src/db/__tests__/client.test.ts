/**
 * One process has one database client.
 *
 * server.ts takes `prismaPromise` for its start-up check, and every other file takes `prisma`. Both must be the same
 * client: each client has a pool of its own, so a second one holds connections beyond the limit in the database
 * address. Until 28 Dec 2026 this file made two (found by the keepsake NFT pilot's scenario "Two doors under a full
 * guest queue", which saw three connections where the limit was two).
 *
 * What this does not prove: anything about PostgreSQL or about Prisma's own pool. The client here is a stand-in that
 * counts how often it is made. That the server holds no more connections than its limit, idle ones included, is
 * measured by that scenario against a real database (scripts/pass-nft/journey.mjs). Not covered by any test: a client
 * that cannot be made. The module then does not load, and nothing tries again.
 *
 * It is one test on purpose. A second test in this file, which asked two callers after the module was loaded, passed on
 * the old client.ts on 28 Dec 2026 although it counted the clients too, and why was not found. So nothing here depends
 * on what one test leaves for the next: the module is loaded once, with the stand-in in place before it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let made: object[];

beforeEach(() => {
  made = [];
  vi.resetModules();
  vi.doMock('@prisma/client', () => ({
    PrismaClient: class {
      $queryRaw = vi.fn(async () => [{ one: 1 }]);
      envelope = { count: vi.fn(async () => 0) };
      constructor() {
        made.push(this);
      }
    },
  }));
});

afterEach(() => {
  vi.doUnmock('@prisma/client');
  vi.resetModules();
});

describe("the server's database client", () => {
  it('is one client: for the start-up check, for everything else, and for two callers at once', async () => {
    // As server.ts imports it, and as every other file does. Loading the module is itself the case that went wrong:
    // its own two calls, for `prismaPromise` and for `prisma`, are made before the first of them has its client.
    const { prismaPromise } = await import('../client.js');
    const { prisma, getPrisma } = await import('../client.js');

    // What the start-up check does with it (server.ts, bootSelfCheck).
    const forTheCheck = await prismaPromise;
    await forTheCheck.$queryRaw`SELECT 1`;
    await forTheCheck.envelope.count();

    expect(made).toHaveLength(1);
    expect(forTheCheck).toBe(prisma);

    // Later callers, two at once: the same client again, and still no second one. Once the module is loaded the old file
    // answered these two the same way; what it got wrong is counted above.
    const [one, other] = await Promise.all([getPrisma(), getPrisma()]);
    expect(one).toBe(prisma);
    expect(other).toBe(prisma);
    expect(made).toHaveLength(1);
  });
});
