import './setup';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';

// "Ended" versus "expired" for a saved spot is decided by the server's clock (round 4 regression fix): the link
// page (GET /api/qr/passes/:token) and the Studio list (GET /api/qr/projects/:id/claim-passes) carry endedEarly,
// true only for an EXPIRED pass whose expiry is still ahead of the server's business clock (a host release).
// Real PostgreSQL through the real routes. Gate: RUN_DB_TESTS=true (scripts/rehearsal/db-suites.mjs).
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';

vi.hoisted(() => {
  process.env.NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
  process.env.HORIZON_URL = 'http://127.0.0.1:9';
  return true;
});
vi.mock('../config/env.js', () => ({
  env: {
    APP_BASE_URL: 'http://localhost:5173',
    QR_BASE_URL: 'http://localhost:5173',
    HORIZON_URL: 'http://127.0.0.1:9',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    JWT_SECRET: 'pass-ended-early-db-test',
    USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    PAYOUT_SLIPPAGE_BPS: 100,
  },
}));
vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn().mockResolvedValue({ success: true, id: 'msg-test' }) }));
const OWNER = 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG';
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: any, _res: unknown, next: () => void) => {
    req.auth = { wallet: 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG' };
    next();
  },
}));

const HOUR = 3_600_000;
const unique = () => randomBytes(6).toString('hex');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let prisma: PrismaClient;
let app: express.Express;
let clockDir = '';
const saved = { testClock: process.env.NOVAGIFT_TEST_CLOCK, clockFile: process.env.NOVAGIFT_CLOCK_FILE };

/** Moves the server's business clock, as npm run rig:clock does for a rig (the clock re-reads at most every 250 ms). */
async function moveServerClock(ms: number) {
  writeFileSync(join(clockDir, 'offset'), String(ms));
  await sleep(400);
}

beforeAll(async () => {
  if (!RUN_DB_TESTS) return;
  clockDir = mkdtempSync(join(tmpdir(), 'ngtest-clock-'));
  writeFileSync(join(clockDir, 'offset'), '0');
  process.env.NOVAGIFT_TEST_CLOCK = '1';
  process.env.NOVAGIFT_CLOCK_FILE = join(clockDir, 'offset');
  ({ prisma } = await import('../db/client.js'));
  const qrRoutes = (await import('../routes/qr.js')).default;
  app = express().use(express.json()).use('/api/qr', qrRoutes);
});
afterAll(async () => {
  if (!RUN_DB_TESTS) return;
  await moveServerClock(0);
  for (const [key, value] of [['NOVAGIFT_TEST_CLOCK', saved.testClock], ['NOVAGIFT_CLOCK_FILE', saved.clockFile]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(clockDir, { recursive: true, force: true });
  await prisma.$disconnect();
});

/** A live QR event, and a pass per spec with a link whose raw token stays in memory. */
async function eventWithPasses(specs: Array<{ status: 'ISSUED' | 'REDEEMED' | 'EXPIRED'; expiresInMs: number }>) {
  const project = await prisma.project.create({
    data: { kind: 'QR_EVENT', name: 'Ended early ' + unique(), assetCode: 'XLM', budget: '9', status: 'ACTIVE', ownerWallet: OWNER },
  });
  await prisma.qrEvent.create({
    data: {
      projectId: project.id,
      startAt: new Date(Date.now() - HOUR),
      endAt: new Date(Date.now() + HOUR),
      eventType: 'POOL',
      poolSize: 3,
      amountAtomic: 30_000_000n,
      fundedAtomic: 90_000_000n,
      graceMinutes: 0,
      redemptionMode: 'DURING_EVENT_AND_AFTER',
      redemptionEndsAt: new Date(Date.now() + 48 * HOUR),
      depositMemo: 'NG-' + unique().toUpperCase().slice(0, 10),
    },
  });
  const passes = [];
  for (const spec of specs) {
    const raw = randomBytes(32).toString('hex');
    const pass = await prisma.claimPass.create({
      data: {
        projectId: project.id,
        email: unique() + '@example.com',
        tokenHash: createHash('sha256').update(raw).digest('hex'),
        status: spec.status,
        reservedAmount: '3',
        expiresAt: new Date(Date.now() + spec.expiresInMs),
        ...(spec.status === 'REDEEMED' ? { redeemedAt: new Date(), walletAddress: OWNER } : {}),
      },
    });
    passes.push({ id: pass.id, raw });
  }
  return { projectId: project.id, passes };
}

const linkPage = (raw: string) => request(app).get('/api/qr/passes/' + raw);
const studioRows = async (projectId: string) =>
  Object.fromEntries(
    ((await request(app).get('/api/qr/projects/' + projectId + '/claim-passes')).body.claimPasses as Array<{ id: string; endedEarly: unknown }>).map((p) => [p.id, p.endedEarly]),
  );

describe.skipIf(!RUN_DB_TESTS)('endedEarly is decided by the server clock, on a real database', () => {
  it('a spot the host released before its expiry reads endedEarly true on the link page and in Studio', async () => {
    const ev = await eventWithPasses([{ status: 'ISSUED', expiresInMs: 2 * HOUR }]);
    const [pass] = ev.passes;
    const released = await request(app).post('/api/qr/projects/' + ev.projectId + '/claim-passes/' + pass.id + '/revoke').send({});
    expect(released.status).toBe(200);

    const page = await linkPage(pass.raw);
    expect([page.status, page.body.status, page.body.endedEarly]).toEqual([200, 'EXPIRED', true]);
    expect((await studioRows(ev.projectId))[pass.id]).toBe(true);
  });

  it('a spot past its expiry by the server clock reads endedEarly false, also when only the server clock was moved forward', async () => {
    const ev = await eventWithPasses([
      { status: 'EXPIRED', expiresInMs: -HOUR }, // expired by real time
      { status: 'ISSUED', expiresInMs: 2 * HOUR }, // released below, then the server clock passes its expiry
      { status: 'ISSUED', expiresInMs: 2 * HOUR }, // never released: lapses when the server clock passes its expiry
    ]);
    const [lapsed, released, waiting] = ev.passes;
    expect((await linkPage(lapsed.raw)).body.endedEarly).toBe(false);
    expect((await studioRows(ev.projectId))[lapsed.id]).toBe(false);

    expect((await request(app).post('/api/qr/projects/' + ev.projectId + '/claim-passes/' + released.id + '/revoke').send({})).status).toBe(200);
    expect((await linkPage(released.raw)).body.endedEarly).toBe(true);

    // Business time moves three hours ahead; this machine's clock (the "device") does not.
    await moveServerClock(3 * HOUR);
    try {
      const releasedPage = await linkPage(released.raw);
      expect([releasedPage.body.status, releasedPage.body.endedEarly]).toEqual(['EXPIRED', false]);
      const waitingPage = await linkPage(waiting.raw);
      expect([waitingPage.body.status, waitingPage.body.endedEarly]).toEqual(['EXPIRED', false]);
      const rows = await studioRows(ev.projectId);
      expect([rows[lapsed.id], rows[released.id], rows[waiting.id]]).toEqual([false, false, false]);
    } finally {
      await moveServerClock(0);
    }
  });

  // Walk 3.3: the link said "Redemption opens after event ends." without saying when that is.
  it('a waiting spot says from when it can be collected, and says nothing once it can', async () => {
    const ev = await eventWithPasses([{ status: 'ISSUED', expiresInMs: 48 * HOUR }]);
    const open = (await linkPage(ev.passes[0].raw)).body;
    expect([open.canRedeem, 'opensAt' in open]).toEqual([true, false]);
    const event = await prisma.qrEvent.update({ where: { projectId: ev.projectId }, data: { redemptionMode: 'AFTER_EVENT', graceMinutes: 15 } });
    const opensAt = new Date(event.endAt.getTime() + 15 * 60_000).toISOString();
    expect((await linkPage(ev.passes[0].raw)).body).toMatchObject({ canRedeem: false, opensAt });
  });

  it('a waiting spot and a collected spot read endedEarly false', async () => {
    const ev = await eventWithPasses([
      { status: 'ISSUED', expiresInMs: 2 * HOUR },
      { status: 'REDEEMED', expiresInMs: 2 * HOUR },
    ]);
    const [waiting, collected] = ev.passes;
    const page = await linkPage(waiting.raw);
    expect([page.body.status, page.body.endedEarly]).toEqual(['ISSUED', false]);
    // A collected spot's link shows its receipt, which leaves the flag out: a missing flag reads as false.
    const receipt = await linkPage(collected.raw);
    expect([receipt.body.status, receipt.body.endedEarly ?? false]).toEqual(['REDEEMED', false]);
    const rows = await studioRows(ev.projectId);
    expect([rows[waiting.id], rows[collected.id]]).toEqual([false, false]);
  });

  it('a gift that was collected in the moment its time ran out shows its receipt, and one that was not reads expired', async () => {
    const { passes: [collected, missed] } = await eventWithPasses([{ status: 'ISSUED', expiresInMs: -1 }, { status: 'ISSUED', expiresInMs: -1 }]);
    // The guest's collection holds the row and is not finished: the page still reads "waiting", and its sweep has to wait for the row.
    const page = await prisma.$transaction(async (tx) => {
      await tx.claimPass.update({ where: { id: collected.id }, data: { status: 'REDEEMED', redeemedAt: new Date(), walletAddress: OWNER } });
      const asked = linkPage(collected.raw).then((res) => res.body);
      await vi.waitFor(async () => {
        const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`SELECT count(*)::int AS waiting FROM pg_locks WHERE NOT granted`;
        expect(waiting).toBeGreaterThan(0);
      }, { timeout: 4_000, interval: 50 });
      return { asked };
    });
    expect(await page.asked).toMatchObject({ status: 'REDEEMED', walletAddress: OWNER });
    expect((await prisma.claimPass.findUniqueOrThrow({ where: { id: collected.id } })).status).toBe('REDEEMED');
    expect((await linkPage(missed.raw)).body.status).toBe('EXPIRED');
  });

  it('a reminder link that was never used shows the receipt of a collected gift, also after its time; of any other gift it reads expired', async () => {
    const { passes } = await eventWithPasses([{ status: 'REDEEMED', expiresInMs: -HOUR }, { status: 'EXPIRED', expiresInMs: -HOUR }]);
    const [collected, missed] = await Promise.all(passes.map(async ({ id }) => {
      const raw = randomBytes(32).toString('hex');
      await prisma.claimPassToken.create({ data: { claimPassId: id, purpose: 'REMINDER', tokenHash: createHash('sha256').update(raw).digest('hex'), expiresAt: new Date(Date.now() - HOUR) } });
      return raw;
    }));
    expect((await linkPage(collected)).body).toMatchObject({ status: 'REDEEMED', walletAddress: OWNER });
    const late = await linkPage(missed);
    expect([late.status, late.body.error]).toEqual([400, 'token_expired']);
  });
});
