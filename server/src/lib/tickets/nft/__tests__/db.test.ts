import { readFileSync, readdirSync } from 'node:fs';
import { inspect } from 'node:util';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** The options of every client made, in order. No client here ever connects to anything. */
const made = vi.hoisted(() => [] as Array<{ datasourceUrl?: string; log?: unknown }>);
vi.mock('@prisma/client', () => ({
  PrismaClient: class {
    constructor(options: { datasourceUrl?: string; log?: unknown }) {
      made.push(options);
    }
  },
}));

const UNNAMED = 'postgresql://private-user@db-host.example:5433/private-name?schema=public&connection_limit=20&sslmode=require';
const ADDRESS = `${UNNAMED}&application_name=private-app`;

/** The module as a new process would load it. */
async function freshDb() {
  vi.resetModules();
  return import('../db.js');
}

beforeEach(() => {
  made.length = 0;
  vi.stubEnv('PASS_NFT', '');
  vi.stubEnv('PASS_NFT_RECONCILE', '');
  vi.stubEnv('DATABASE_URL', ADDRESS);
});
afterAll(() => vi.unstubAllEnvs());

describe('the database connections of the NFT code', () => {
  it('do not exist while both the feature and reconciling are off', async () => {
    const { nftDb } = await freshDb();
    expect(() => nftDb()).toThrow('save as NFT is switched off');
    expect(made).toEqual([]);
  });

  it.each(['PASS_NFT', 'PASS_NFT_RECONCILE'])('are made once, on first use, with %s', async (name) => {
    vi.stubEnv(name, '1');
    const { nftDb } = await freshDb();
    expect(made).toEqual([]);
    const db = nftDb();
    expect(nftDb()).toBe(db);
    expect(made).toHaveLength(1);
  });

  it.each([
    ['names its own connections', ADDRESS],
    ['gives no name', UNNAMED],
  ])('are five to the same database under their own name, when the shared address %s', async (_, address) => {
    vi.stubEnv('PASS_NFT', '1');
    vi.stubEnv('DATABASE_URL', address);
    const { NFT_DB_CONNECTIONS, nftDb } = await freshDb();
    nftDb();
    expect(NFT_DB_CONNECTIONS).toBe(5);
    const [{ datasourceUrl, log }] = made;
    const url = new URL(datasourceUrl ?? '');
    expect(url.searchParams.getAll('connection_limit')).toEqual(['5']);
    // The journeys tell the two pools apart by exactly this name.
    expect(url.searchParams.getAll('application_name')).toEqual(['novapass-nft']);
    // Everything else is the shared address.
    const shared = new URL(address);
    shared.searchParams.set('connection_limit', '5');
    shared.searchParams.set('application_name', 'novapass-nft');
    expect(url.href).toBe(shared.href);
    // Prisma prints nothing by itself: its messages can name the host.
    expect(log).toEqual([]);
  });

  it('never put the address into an error', async () => {
    vi.stubEnv('PASS_NFT', '1');
    for (const address of [ADDRESS.replace('5433', 'not-a-port'), 'private-user at db-host.example', '']) {
      vi.stubEnv('DATABASE_URL', address);
      const { nftDb } = await freshDb();
      let failure: unknown;
      try {
        nftDb();
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(Error);
      // The message, the stack, the cause and every property of its own, hidden ones too.
      const everything = inspect(failure, { showHidden: true, depth: 6 });
      expect(everything).toContain('the database address cannot be read');
      expect(everything).not.toMatch(/private-user|db-host|private-name|private-app|not-a-port/);
      expect(made).toEqual([]);
    }
  });
});

describe('the sources of the NFT code', () => {
  const NFT = new URL('../', import.meta.url);
  const sources = [
    ...readdirSync(NFT)
      .filter((name) => name.endsWith('.ts'))
      .map((name) => ({ name, text: readFileSync(new URL(name, NFT), 'utf8') })),
    { name: 'routes/ticketNft.ts', text: readFileSync(new URL('../../../../routes/ticketNft.ts', import.meta.url), 'utf8') },
  ];
  const naming = (pattern: RegExp) => sources.filter(({ text }) => pattern.test(text)).map(({ name }) => name);

  /**
   * Any module of server/src/db, however it is imported. The NFT code's own file is ./db.js, without a folder.
   * This is a check of the text of this folder's top-level files and of the route file, nothing more: a call from
   * them into another module that itself uses the shared client would pass it. None exists today; a reviewer has
   * to look for one whenever an import from outside this folder is added.
   */
  const SHARED_CLIENT = /['"`][^'"`\n]*\/db\/[^'"`\n]*['"`]/;

  it('never import the shared database client, whose connections the door needs', () => {
    expect("import { prisma } from '../../../db/client.js';").toMatch(SHARED_CLIENT);
    expect("await import('../db/client.js')").toMatch(SHARED_CLIENT);
    expect("import { nftDb } from './db.js';").not.toMatch(SHARED_CLIENT);

    const names = sources.map(({ name }) => name);
    const database = ['deployment.ts', 'eligibility.ts', 'guest-auth.ts', 'mint.ts', 'sweep.ts', 'view.ts', 'routes/ticketNft.ts'];
    expect(names).toEqual(expect.arrayContaining(database));
    expect(naming(SHARED_CLIENT)).toEqual([]);
  });

  it('make a client in one place only', () => {
    expect(naming(/new PrismaClient\b/)).toEqual(['db.ts']);
  });
});
