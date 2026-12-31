/**
 * The four routes that store a design, each through its own route file and unchanged:
 *   POST /api/qr/projects/:id/standard/prepare   a standard gift       (routes/standard.ts, lib/gift-design.ts)
 *   POST /api/qr/events                          a QR event's tickets  (routes/qr.ts)
 *   POST /api/envelope/create                    the earlier envelope  (routes/envelope.ts)
 *   POST /api/gift                               the earlier gift API  (routes/gift.ts, services/gift.ts)
 *
 * 1. What a new gift may carry (newPresentationSchema in shared/presentation.ts): a design of the
 *    current collection in its current edition, or one of the original set. Every route stores
 *    those and refuses every earlier edition with nothing written; a stored one is still read.
 * 2. The points check. Every design that needs Aura Points, on every route: refused ten points
 *    below its threshold with nothing written, stored at the threshold. The designs come from
 *    server/src/config/skins.ts and from what the route accepts, never from a list in this file,
 *    so a finish or a design added later is covered without a new test.
 */
import { readFileSync } from 'node:fs';
import { Agent, type Server as HttpServer } from 'node:http';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Each test sends a table of requests (up to 140) through a route: the usual 5 seconds may not be enough on a busy machine.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

vi.hoisted(() => {
  process.env.NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
  process.env.HORIZON_URL = 'https://horizon-testnet.stellar.org';
  process.env.JWT_SECRET = 'isolated-session-fixture';
  process.env.LINK_SIGNING_KEY = 'isolated-invite-fixture';
  return true;
});

// One mocked database for all four routes. db.tx is the transaction client of the request in hand.
const db = vi.hoisted(() => ({
  tx: {} as any,
  $queryRaw: vi.fn(), // the delivered gifts behind a wallet's Aura Points
  project: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
  qrEvent: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn() },
  outbox: { findMany: vi.fn(), findFirst: vi.fn() },
  claimPassToken: { findUnique: vi.fn() },
  claimPass: { findUnique: vi.fn() },
  wallet: { findFirst: vi.fn(), findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  envelope: { findMany: vi.fn(), findUnique: vi.fn() },
}));
vi.mock('../db/client.js', () => ({ prisma: { ...db, $transaction: (fn: any) => fn(db.tx) } }));
vi.mock('../db/tx.js', () => ({ withTx: (fn: any) => fn(db.tx) }));
vi.mock('../config/env.js', () => ({
  env: {
    APP_BASE_URL: 'http://localhost:5173',
    QR_BASE_URL: 'http://localhost:5173',
    HORIZON_URL: 'https://horizon-testnet.stellar.org',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    JWT_SECRET: 'isolated-session-fixture',
    ESCROW_CONTRACT_ID: 'test',
    FUNDING_SECRET_KEY: 'stub',
  },
}));
vi.mock('../config.js', () => ({ config: { novaGiftContractId: 'test-only', enableFeeSponsorship: false } }));
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn().mockResolvedValue({ success: true, id: 'x' }) }));
vi.mock('../lib/funding.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/funding.js')>()),
  loadFunding: vi.fn(async () => ({ eventId: 'ledger-1', shortfallAtomic: '50000000' })),
}));
// The envelope route builds a contract call for its answer; none of it decides what is stored.
vi.mock('../lib/oracle.js', () => ({}));
vi.mock('../lib/assets.js', () => ({ getAssetContract: () => 'test', getAssetDecimals: () => 7, formatAssetAmount: String }));
vi.mock('../lib/stellar.js', () => ({
  newId: () => 'a'.repeat(64),
  sha256Hex: () => 'test-hash',
  buildCreateXDR: () => 'prepared',
  fundingHash: () => 'b'.repeat(64),
}));
vi.mock('../lib/escrow.js', () => ({}));
vi.mock('../lib/accounts.js', () => ({}));
// This file sends several hundred requests from one address: the limits are not what is tested.
const through = (_req: unknown, _res: unknown, next: () => void) => next();
vi.mock('express-rate-limit', async (importOriginal) => ({ ...(await importOriginal<object>()), default: () => through, rateLimit: () => through }));
vi.mock('../middlewares/rate.js', async (importOriginal) => ({ ...(await importOriginal<object>()), createLimiter: through, openLimiter: through }));
vi.mock('../middleware/rate-limit.js', () => ({ rateLimitGiftByMethod: through }));
vi.mock('../lib/rate-limiter.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/rate-limiter.js')>()),
  rateLimiters: { claimPassStatus: through, claim: through },
}));

import { SKIN_THRESHOLDS } from '../config/skins.js';
import { mintSession } from '../lib/jwt.js';
import * as shared from '../shared/presentation.js';

type Design = Record<string, unknown>;
type Server = { app: HttpServer; agent: Agent; forgetAura: () => void };
type Outcome = { status: number; body: any; stored: Design | undefined; wrote: boolean };

const OWNER = 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG';
const GUEST = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const bearer = 'Bearer ' + mintSession(OWNER);
const XLM = (n: number) => BigInt(n) * 10_000_000n;

/** The four routes, the points check and everything that reads a stored design, as built. */
async function serverAsBuilt(): Promise<Server> {
  const [standard, qr, envelope, gift, aura] = await Promise.all([
    import('../routes/standard.js'),
    import('../routes/qr.js'),
    import('../routes/envelope.js'),
    import('../routes/gift.js'),
    import('../lib/aura.js'),
  ]);
  const app = express()
    .use(express.json())
    .use('/api/qr', standard.default)
    .use('/api/qr', qr.default)
    .use('/api/envelope', envelope.default)
    .use('/api/gift', gift.default);
  // One listening server and one kept-alive connection for the whole table: several thousand
  // requests must not open several thousand connections on a machine that others are using.
  const server = { app: app.listen(0, '127.0.0.1'), agent: new Agent({ keepAlive: true, maxSockets: 1 }), forgetAura: aura.forgetAura };
  started.push(server);
  return server;
}
const started: Server[] = [];
afterAll(() => {
  for (const each of started) {
    each.agent.destroy();
    each.app.close();
  }
});

/** The signed-in wallet (project owner and sender) has this many Aura Points: ten for each delivered gift. */
function points(server: Server, auraPoints: number) {
  server.forgetAura();
  db.$queryRaw.mockReset().mockResolvedValue([{ delivered: BigInt(auraPoints / 10) }]);
}

const standardProject = (fields: Design = {}) => ({
  id: 'proj-1', name: 'Thank-you gifts', kind: 'STANDARD', status: 'DRAFT', ownerWallet: OWNER, assetCode: 'XLM', qrEvent: null, ...fields,
});
const recipient = (id: string, email: string) => ({
  id, projectId: 'proj-1', name: id, email, amount: { toFixed: () => '3' }, claimPassId: null, status: 'DRAFT',
});

/** Each route, sent one design by the signed-in owner: its answer, and what it wrote to the database. */
const routes: Record<string, (server: Server, presentation: Design) => Promise<Outcome>> = {
  'POST /api/qr/projects/:id/standard/prepare': async (server, presentation) => {
    db.project.findUnique.mockReset().mockResolvedValue(standardProject());
    const create = vi.fn().mockResolvedValue({ id: 'ledger-1' });
    const update = vi.fn().mockResolvedValue({ id: 'ledger-1' });
    db.tx = {
      $queryRaw: vi.fn((sql: TemplateStringsArray) => (sql.join(' ').includes('FROM "Project"') ? [standardProject()] : [])),
      recipient: { findMany: vi.fn().mockResolvedValue([recipient('r1', 'ana@example.com'), recipient('r2', 'ben@example.com')]) },
      qrEvent: { create, update, findUnique: vi.fn().mockResolvedValue(null) },
      project: { update: vi.fn() },
    };
    const response = await request(server.app).post('/api/qr/projects/proj-1/standard/prepare').set('Authorization', bearer).agent(server.agent).send({ presentation, note: 'Enjoy!' });
    return { status: response.status, body: response.body, stored: create.mock.calls[0]?.[0].data.metadata?.presentation, wrote: create.mock.calls.length + update.mock.calls.length > 0 };
  },
  'POST /api/qr/events': async (server, presentation) => {
    const projectId = 'cjld2cjxh0000qzrmn831i7rn';
    db.project.findUnique.mockReset().mockResolvedValue({ ownerWallet: OWNER });
    db.project.findUniqueOrThrow.mockReset().mockResolvedValue({ id: projectId, kind: 'QR_EVENT', status: 'DRAFT', budget: '100', ownerWallet: OWNER, qrEvent: null });
    const create = vi.fn(async ({ data }: any) => ({ id: 'event-1', ...data }));
    const update = vi.fn();
    db.tx = { $queryRaw: vi.fn().mockResolvedValue([]), qrEvent: { create, update } };
    const response = await request(server.app).post('/api/qr/events').set('Authorization', bearer).agent(server.agent).send({
      projectId, eventType: 'POOL', poolSize: 2, amount: '3', presentation,
      startAt: new Date().toISOString(), endAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    return { status: response.status, body: response.body, stored: create.mock.calls[0]?.[0].data.metadata?.presentation, wrote: create.mock.calls.length + update.mock.calls.length > 0 };
  },
  'POST /api/envelope/create': async (server, presentation) => {
    const create = vi.fn(async ({ data }: any) => data);
    db.tx = { envelope: { create }, jti: { create: vi.fn() }, emailInvite: { create: vi.fn() } };
    const response = await request(server.app).post('/api/envelope/create').set('Authorization', bearer).agent(server.agent).send({ sender: OWNER, amount: '10', expiresInMinutes: 60, presentation });
    return { status: response.status, body: response.body, stored: create.mock.calls[0]?.[0].data.metadata?.presentation, wrote: create.mock.calls.length > 0 };
  },
  'POST /api/gift': async (server, presentation) => {
    db.wallet.findFirst.mockReset().mockResolvedValue({ id: 'wallet-1', publicKey: OWNER });
    db.wallet.findUnique.mockReset().mockResolvedValue({ id: 'wallet-1', publicKey: OWNER });
    const create = vi.fn(async ({ data }: any) => data);
    const queued = vi.fn();
    db.tx = { envelope: { create }, outbox: { create: queued } };
    const response = await request(server.app).post('/api/gift').set('Authorization', bearer).agent(server.agent).send({
      mode: 'SINGLE', recipients: [GUEST], amountAtomic: '10000000', assetCode: 'XLM', expiryTs: Math.floor(Date.now() / 1000) + 3600, presentation,
    });
    return { status: response.status, body: response.body, stored: create.mock.calls[0]?.[0].data.metadata?.presentation, wrote: create.mock.calls.length + queued.mock.calls.length > 0 };
  },
};
const routeNames = Object.keys(routes);
const STORED: Record<string, number> = {
  'POST /api/qr/projects/:id/standard/prepare': 200,
  'POST /api/qr/events': 200,
  'POST /api/envelope/create': 201,
  'POST /api/gift': 201,
};
/** How a route says "this is not a design a gift can be issued in": 400, and its own word for a refused body. */
const refusal = (route: string, outcome: Outcome) => [outcome.status, route.startsWith('POST /api/qr') ? outcome.body.error : route === 'POST /api/gift' ? outcome.body.error : outcome.body.error?.code];
const REFUSED: Record<string, unknown[]> = {
  'POST /api/qr/projects/:id/standard/prepare': [400, 'validation_failed'],
  'POST /api/qr/events': [400, 'validation_failed'],
  'POST /api/envelope/create': [400, 'INVALID_INPUT'],
  'POST /api/gift': [400, 'Invalid input'],
};
/** The finish, threshold and points a route names when it refuses a locked design (each route has its own body). */
const lockOf = (outcome: Outcome) => {
  const said = outcome.body?.error?.details ?? outcome.body ?? {};
  return [outcome.status, said.skinId, said.minAuraPoints, said.auraPoints];
};

// Every combination of edition, shape and finish; the schema says which are designs.
const wraps = [undefined, 'envelope', 'wax', 'present', 'heirloom', 'card'];
const grid: Design[] = [1, 2, 3, 4, 5, 6].flatMap((assetVersion) =>
  wraps.flatMap((wrap) => shared.skinIds.map((skin) => ({ version: 1, assetVersion, skin, ...(wrap ? { wrap } : {}), reveal: 'unfold', celebration: 'starlight' })))
);
const name = (design: Design) => [design.wrap ?? 'no wrap', design.skin, 'edition ' + design.assetVersion, design.inside ? 'inside ' + design.inside : '', design.initial ? 'initial ' + design.initial : ''].filter(Boolean).join(', ');
const readable = grid.filter((design) => shared.storedPresentationSchema.safeParse(design).success);
const newEditions = readable.filter((design) => (design.assetVersion as number) >= 3);
const earlier = readable.filter((design) => (design.assetVersion as number) <= 2);
/** What a new gift may carry: the 65 designs of the original set and the 22 of the current collection. */
const issuable = readable.filter((design) => shared.newPresentationSchema.safeParse(design).success);
/** One combination that is no design, for every edition and shape (the whole grid is checked against the schema in presentation-editions.test.ts). */
const noDesign = [1, 2, 3, 4, 5, 6].flatMap((assetVersion) =>
  wraps.flatMap((wrap) => grid.filter((design) => design.assetVersion === assetVersion && design.wrap === wrap && !readable.includes(design)).slice(0, 1))
);
const threshold = (id: unknown) => SKIN_THRESHOLDS[id as keyof typeof SKIN_THRESHOLDS];
/** The finishes that need points, from the one table that decides it. */
const gated = shared.skinIds.filter((id) => threshold(id) > 0);

/** The 85 designs accepted before editions 3 to 5 existed, from the samples recorded at f97481a. */
const before = new Set(
  (JSON.parse(readFileSync(new URL('./fixtures/presentation-stored-editions-1-2.json', import.meta.url), 'utf8')) as { samples: Array<{ about: string; stored: string }> }).samples
    .filter((sample) => !sample.about.startsWith('no readable design'))
    .map((sample) => JSON.parse(sample.stored).presentation as Design)
    .map((design) => name({ ...design, inside: undefined }))
);

describe('what the tables hold (so an empty table cannot pass)', () => {
  it('has 106 readable designs: the 85 issued before and 21 of editions 3 to 5; 9 finishes need points', () => {
    expect(readable).toHaveLength(106);
    expect(new Set(earlier.map(name))).toEqual(before);
    expect(earlier).toHaveLength(85);
    expect(newEditions).toHaveLength(21);
    expect(issuable).toHaveLength(87);
    expect(gated).toEqual(['holoBlue', 'cameo', 'emerald', 'sunset', 'starlight', 'auroraUnique', 'solarFlare', 'lumenBeam', 'obsidian']);
    for (const id of gated) expect(threshold(id) % 10, id).toBe(0);
  });
});

describe('the four routes that store a design', () => {
  let server: Server;
  beforeAll(async () => {
    server = await serverAsBuilt();
  });

  it.each(routeNames)('%s: stores each of the 87 designs issued today as chosen, and refuses the 19 earlier ones and what is no design with nothing written', async (route) => {
    points(server, 1000);
    const wrong: string[] = [];
    for (const design of [...readable, ...noDesign]) {
      const outcome = await routes[route](server, design);
      const expected = issuable.includes(design);
      const ok = expected
        ? outcome.status === STORED[route] && JSON.stringify(outcome.stored) === JSON.stringify(design)
        : JSON.stringify(refusal(route, outcome)) === JSON.stringify(REFUSED[route]) && !outcome.wrote;
      if (!ok) wrong.push(name(design) + ': expected ' + (expected ? 'stored' : 'refused') + ', answered ' + outcome.status + (outcome.wrote ? ' and wrote' : ''));
    }
    expect(wrong).toEqual([]);
    expect(noDesign.length).toBeGreaterThanOrEqual(30);
  });

  it('reads each of the 106 readable designs on the recipient\'s page, also one that is no longer issued', async () => {
    for (const design of readable) {
      const at = Date.now();
      db.claimPassToken.findUnique.mockReset().mockResolvedValue(null);
      db.outbox.findFirst.mockReset().mockResolvedValue(null);
      db.claimPass.findUnique.mockReset().mockResolvedValue({
        id: 'pass-1', projectId: 'proj-1', status: 'ISSUED', reservedAmount: { toString: () => '3' }, expiresAt: new Date(at + 3_600_000),
        issuedAt: new Date(at), redeemedAt: null, walletAddress: null,
        project: {
          ...standardProject(), status: 'ACTIVE',
          qrEvent: {
            id: 'ledger-1', projectId: 'proj-1', eventType: 'DIRECT', poolSize: 1, amountAtomic: XLM(3), startAt: new Date(at - 60_000), endAt: new Date(at - 60_000),
            graceMinutes: 0, redemptionMode: 'DURING_EVENT_AND_AFTER', redemptionEndsAt: new Date(at + 3_600_000), metadata: { presentation: design },
          },
        },
      });
      const open = await request(server.app).get('/api/qr/passes/' + 'a'.repeat(64)).agent(server.agent);
      expect([open.status, open.body.presentation], name(design)).toEqual([200, design]);
    }
  });

  // The points check: every design a route stores, whose finish needs points.
  describe.each(gated.map((id) => [id, threshold(id)] as const))('a design in %s needs %i Aura Points', (finish, needed) => {
    const inFinish = issuable.filter((design) => design.skin === finish);
    // A free design with this finish inside it: an original envelope, and an edition 4 gift with an initial.
    const lined: Design[] = [
      { version: 1, assetVersion: 1, skin: 'silver', inside: finish, reveal: 'unfold', celebration: 'starlight' },
      { version: 1, assetVersion: 4, initial: 'N', skin: 'silver', wrap: 'present', inside: finish, reveal: 'unfold', celebration: 'confetti' },
    ];

    it.each(routeNames)('%s: refused at ' + (needed - 10) + ' points with nothing written, stored at ' + needed, async (route) => {
      expect(inFinish.length).toBeGreaterThanOrEqual(4); // the four original shapes at least
      for (const design of [...inFinish, ...lined]) {
        points(server, needed - 10);
        const short = await routes[route](server, design);
        expect([...lockOf(short), short.wrote], name(design) + ' at ' + (needed - 10)).toEqual([403, finish, needed, needed - 10, false]);
        points(server, needed);
        const earned = await routes[route](server, design);
        expect([earned.status, earned.stored], name(design) + ' at ' + needed).toEqual([STORED[route], shared.storedPresentationSchema.parse(design)]);
      }
    });
  });
});
