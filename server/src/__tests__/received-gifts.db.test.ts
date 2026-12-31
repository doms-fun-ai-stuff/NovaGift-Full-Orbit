import './setup';
import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { Keypair } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mintSession } from '../lib/jwt.js';

/**
 * What a signed-in wallet reads of the gifts it received (routes/activity/received.ts), on PostgreSQL, because the
 * address is compared inside a JSON column. Only on the throwaway database of scripts/rehearsal/db-suites.mjs.
 */
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
const hex = () => randomBytes(32).toString('hex');
const someone = () => Keypair.random().publicKey();
const PASSPHRASE = 'Test SDF Network ; September 2015';
const design = { version: 1, assetVersion: 3, wrap: 'wax', skin: 'holoBlue', reveal: 'instant', celebration: 'none' };

describe.skipIf(!RUN_DB_TESTS)('the gifts a wallet received, on PostgreSQL', () => {
  let prisma: PrismaClient;
  let app: express.Express;
  const host = someone();

  beforeAll(async () => {
    vi.stubEnv('JWT_SECRET', hex());
    vi.stubEnv('HORIZON_URL', 'https://horizon-testnet.stellar.org'); // the suites share a process, and others leave the simulator's here
    vi.resetModules();
    ({ prisma } = await import('../db/client.js'));
    app = express().use('/api/activity/received', (await import('../routes/activity/received.js')).default);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma.$disconnect();
  });

  const read = (wallet: string) => request(app).get('/api/activity/received').set({ Authorization: 'Bearer ' + mintSession(wallet) });
  const giftsOf = async (wallet: string) => (await read(wallet).expect(200)).body.gifts as Array<Record<string, unknown>>;

  const projectOf = (name: string, eventType: 'DIRECT' | 'POOL', metadata: object) =>
    prisma.project.create({
      data: {
        name, kind: eventType === 'DIRECT' ? 'STANDARD' : 'QR_EVENT', ownerWallet: host, assetCode: 'XLM', budget: '3',
        qrEvent: { create: { eventType, amountAtomic: 30_000_000n, poolSize: 1, startAt: new Date(), endAt: new Date(Date.now() + 60_000), metadata } },
      },
      include: { qrEvent: true },
    });
  /** The payout of one gift, as the claim queues it and the worker confirms it. */
  const paid = (projectId: string, recipient: string, payload: object = {}, row: object = { confirmedAt: new Date() }) =>
    prisma.outbox.create({
      data: {
        type: 'QR_PAYOUT', txHash: hex(), ...row,
        payload: { recipient, amount: '3', amountAtomic: '30000000', assetCode: 'XLM', claimId: hex(), projectId, sponsorType: 'GIFT', ...payload },
      },
    });
  const passFor = (projectId: string, more: object) =>
    prisma.claimPass.create({ data: { projectId, tokenHash: hex(), status: 'REDEEMED', reservedAmount: '3', expiresAt: new Date(Date.now() + 60_000), ...more } });

  it('one wallet reads what was paid to it, and another wallet reads nothing of it', async () => {
    const [a, b] = [someone(), someone()];
    const project = await projectOf('For the garden', 'DIRECT', { senderName: 'Jules', note: 'Only for you, Ana', presentation: design });
    const pass = await passFor(project.id, { email: 'ana@inbox.test', walletAddress: a });
    const job = await paid(project.id, a, { claimId: pass.id });

    expect(await giftsOf(a)).toEqual([{
      amountAtomic: '30000000', assetCode: 'XLM', confirmedAt: job.confirmedAt!.toISOString(), txHash: job.txHash,
      explorerUrl: expect.stringContaining(job.txHash!), senderName: 'Jules', title: 'For the garden', presentation: design,
    }]);
    expect(await giftsOf(b)).toEqual([]);
    expect(await giftsOf(host), 'the sender received nothing').toEqual([]);

    vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:1');
    expect(await giftsOf(a), 'no public page shows a payment of the simulator').toMatchObject([{ explorerUrl: null, txHash: job.txHash }]);
    vi.stubEnv('HORIZON_URL', 'https://horizon-testnet.stellar.org');

    const answer = await read(a);
    expect(answer.headers['cache-control']).toBe('private, no-store');
    for (const secret of ['Only for you', 'ana@inbox.test', host, a, project.id, project.qrEvent!.id, pass.id, pass.tokenHash, job.id]) {
      expect(answer.text.includes(secret), 'nothing but what the recipient\'s own page showed').toBe(false);
    }
  });

  it('compares the whole stored address, and nothing else of the payout', async () => {
    const wallet = someone();
    const project = await projectOf('For someone else', 'DIRECT', {});
    await paid(project.id, someone(), { claimId: wallet, note: wallet });
    await paid(project.id, wallet + 'A');
    await paid(project.id, wallet.slice(0, -1));
    await paid(project.id, wallet.toLowerCase());
    expect(await giftsOf(wallet)).toEqual([]);
  });

  it('a gift tied to a wallet says who sent it, and not the title, which its page never showed', async () => {
    const wallet = someone();
    const project = await projectOf('Ana, birthday, do not tell', 'DIRECT', { senderName: 'Jules', note: 'Secret' });
    const locator = randomBytes(16).toString('hex');
    const pass = await passFor(project.id, { tokenHash: 'bound:' + locator, boundWallet: wallet, boundNetwork: PASSPHRASE, boundLocator: locator });
    await paid(project.id, wallet, { claimId: pass.id });
    const [gift] = await giftsOf(wallet);
    expect(gift).toMatchObject({ senderName: 'Jules', title: null, assetCode: 'XLM' });
    const { text } = await read(wallet);
    expect(text.includes(locator) || text.includes('birthday') || text.includes('Secret')).toBe(false);
  });

  it('a guest who took USDC reads the USDC that arrived, with the design of that very ticket', async () => {
    const guest = someone();
    const project = await projectOf('Volunteer night', 'POOL', {});
    const ticket = await prisma.qrCode.create({ data: { eventId: project.qrEvent!.id, code: randomBytes(4).toString('hex'), status: 'USED', assignedContact: 'guest@inbox.test', metadata: { presentation: design } } });
    await paid(project.id, guest, { claimId: ticket.id, sponsorType: 'QR_EVENT', requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '7450000' });
    expect(await giftsOf(guest)).toMatchObject([{ amountAtomic: '7450000', assetCode: 'USDC', title: 'Volunteer night', senderName: null, presentation: design }]);
    const { text } = await read(guest);
    expect(text.includes(ticket.code) || text.includes('guest@inbox.test')).toBe(false);
  });

  it('lists only what the ledger confirmed, never a refund, newest first and at most fifty', async () => {
    const wallet = someone();
    const project = await projectOf('Many', 'POOL', {});
    await paid(project.id, wallet, {}, { confirmedAt: null });
    await paid(project.id, wallet, {}, { confirmedAt: null, failedAt: new Date() });
    await paid(project.id, wallet, { sponsorType: 'REFUND' });
    await prisma.outbox.create({ data: { type: 'EMAIL', confirmedAt: new Date(), payload: { recipient: wallet, projectId: project.id, sponsorType: 'GIFT' } } });
    expect(await giftsOf(wallet)).toEqual([]);

    for (let i = 0; i < 52; i += 1) await paid(project.id, wallet, { sponsorType: 'CLAIM_PASS' }, { confirmedAt: new Date(Date.UTC(2026, 11, 1, 0, i)) });
    const gifts = await giftsOf(wallet);
    expect(gifts).toHaveLength(50);
    expect([gifts[0].confirmedAt, gifts[49].confirmedAt]).toEqual(['2026-12-01T00:51:00.000Z', '2026-12-01T00:02:00.000Z']);
  });

  it('asks for a session', async () => {
    await request(app).get('/api/activity/received').expect(401);
    await request(app).get('/api/activity/received').query({ wallet: host }).expect(401);
  });
});
