import { randomBytes } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import qr from '../routes/qr.js';

/**
 * What a guest is told of a ticket never says how the host paid for the event: no conversion, no quote, no amount of
 * USDC, no route. The rows these routes read carry a finished conversion here, with everything the database keeps of
 * one, so an answer that passed on a whole row, or asked for a relation of it, would show it.
 */
const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  qrCode: { findUnique: vi.fn() },
  claimPass: { aggregate: vi.fn() },
  outbox: { findFirst: vi.fn() },
  studioConversion: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
  studioQuoteReply: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
  eventDepositAttempt: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
}));
vi.mock('../db/client.js', () => ({ prisma: db }));
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../config/env.js', () => ({ env: { APP_BASE_URL: 'http://127.0.0.1:5173', QR_BASE_URL: 'http://127.0.0.1:5173', NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015' } }));
vi.mock('../lib/funding.js', async (load) => ({
  ...(await load<typeof import('../lib/funding.js')>()),
  horizonGet: async () => ({}),
  distributionAddress: () => null,
}));

vi.stubEnv('JWT_SECRET', randomBytes(32).toString('hex'));
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => vi.resetAllMocks());
const app = express().use(express.json()).use('/api/qr', qr);

const XLM = 10_000_000n;
const guest = Keypair.random().publicKey();
const issuer = Keypair.random().publicKey();
/** A finished conversion of 1.1990001 USDC, at most 1.2060000, into the 6 XLM of the event. */
const conversion = {
  id: 'cconversion000000000000001', eventId: 'event', ownerWallet: Keypair.random().publicKey(), requestHash: 'a1'.repeat(32), requestAliases: ['a2'.repeat(32)], acknowledgeConversionId: null,
  revision: 'b1'.repeat(32), network: 'Test SDF Network ; September 2015', issuer, state: 'COMPLETE', destAtomic: 60_000_000n, estimatedSourceAtomic: 12_000_003n, sendMaxAtomic: 12_060_007n,
  toleranceBps: 50, networkFeeAtomic: 113n, depositFeeAtomic: 117n, lookSequence: 7_700_000_001n, lookLedger: 770_001, quotedAt: new Date(), expiresAt: new Date(), actualSourceAtomic: 11_990_001n,
  feeChargedAtomic: 113n, ledger: 770_003, failureCode: null, resolvedAt: new Date(), createdAt: new Date(),
};
const attempt = {
  id: 'cattempt00000000000000001', eventId: 'event', ownerWallet: conversion.ownerWallet, network: conversion.network, route: 'USDC', kind: 'CONVERSION', conversionId: conversion.id, keyHash: 'c1'.repeat(32),
  txHash: 'd1'.repeat(32), unsignedXdr: 'AAAAunsigned', sequence: 7_700_000_002n, amountAtomic: 60_000_000n, feeAtomic: 113n, validUntil: new Date(), state: 'VERIFIED', ledger: 770_003,
};
/** What gives it away: ids, hashes, the issuer, and each amount of USDC as stroops and as a figure. */
const TRACES = [
  conversion.id, conversion.requestHash, conversion.requestAliases[0], conversion.revision, issuer, conversion.ownerWallet, attempt.id, attempt.keyHash, attempt.txHash, attempt.unsignedXdr,
  '12000003', '12060007', '11990001', '1.2000003', '1.2060007', '1.1990001',
];

function ticket(status = 'ACTIVE') {
  const project = { id: 'cproject00000000000000001', name: 'Volunteer Night', ownerWallet: conversion.ownerWallet, status: 'ACTIVE', kind: 'QR_EVENT', assetCode: 'XLM', budget: '6' };
  const event = {
    id: 'event', projectId: project.id, eventType: 'POOL', poolSize: 2, redeemed: 0, generated: 2, amountAtomic: 3n * XLM, fundedAtomic: 6n * XLM, spentAtomic: 0n, refundedAtomic: 0n, metadata: null,
    startAt: new Date(Date.now() - 60_000), endAt: new Date(Date.now() + 3_600_000), graceMinutes: 0, redemptionEndsAt: null,
    conversions: [{ ...conversion, attempts: [attempt] }], depositAttempts: [attempt], quoteReplies: [{ answer: { attempt: { id: conversion.id } } }],
  };
  const row = { id: 'ticket', code: randomBytes(5).toString('hex').toUpperCase(), eventId: event.id, status, assignedContact: null, metadata: null, claimPass: null };
  const queue = vi.fn();
  db.qrCode.findUnique.mockImplementation(async () => ({ ...row, qrEvent: { ...event, project } }));
  db.claimPass.aggregate.mockResolvedValue({ _sum: { reservedAmount: null } });
  const tx = {
    qrCode: { findUnique: db.qrCode.findUnique, updateMany: vi.fn(async () => ({ count: 1 })) },
    qrEvent: { update: vi.fn(), updateMany: vi.fn(async () => ({ count: 1 })) },
    claimPass: { count: async () => 0, findUnique: async () => null, updateMany: async () => ({ count: 0 }), aggregate: async () => ({ _sum: { reservedAmount: null } }) },
    outbox: { create: queue },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('FROM "Project"')) return [{ ...project }];
      if (sql.includes('FROM "QrEvent"')) return [{ ...event }];
      if (sql.includes('FROM "QrCode"')) return [{ ...row }];
      throw new Error('unexpected read');
    },
  };
  db.$transaction.mockImplementation(async (run: (client: typeof tx) => unknown) => run(tx));
  return { row, queue, read: () => request(app).get(`/api/qr/${row.code}`), claim: () => request(app).post('/api/qr/claim').send({ code: row.code, wallet: guest }) };
}

/** Every name in an answer, however deep. */
const names = (value: unknown): string[] =>
  value === null || typeof value !== 'object' ? [] : Object.entries(value).flatMap(([key, inner]) => [...(Array.isArray(value) ? [] : [key]), ...names(inner)]);

function saysNothingOfIt(body: unknown) {
  const text = JSON.stringify(body);
  expect(TRACES.filter((trace) => text.includes(trace)), 'nothing of the conversion').toEqual([]);
  expect(names(body).filter((name) => /conver|quote|route|sendmax|source|issuer|tolerance|attempt/i.test(name)), 'and no field for it').toEqual([]);
  expect(text).not.toMatch(/convert|conversion|quote/i);
  for (const model of [db.studioConversion, db.studioQuoteReply, db.eventDepositAttempt]) for (const read of Object.values(model)) expect(read, 'the route does not even look').not.toHaveBeenCalled();
  for (const [query] of db.qrCode.findUnique.mock.calls) expect(names(query).filter((name) => /conver|quote|attempt/i.test(name)), 'nor ask for it with the ticket').toEqual([]);
}

describe('a guest is told nothing of how the host paid for the event', () => {
  it('reading a ticket that can be claimed', async () => {
    const { body } = await ticket().read().expect(200);
    expect(body).toMatchObject({ active: true, amount: '3', assetCode: 'XLM', eventName: 'Volunteer Night', giftFree: true });
    saysNothingOfIt(body);
  });

  it('claiming it', async () => {
    const t = ticket();
    const { body } = await t.claim().expect(200);
    expect(body).toMatchObject({ success: true, amount: '3', assetCode: 'XLM', receiveAsset: 'XLM', minReceiveAtomic: null, message: '3 XLM claimed successfully - payment processing' });
    saysNothingOfIt(body);
    // Nor does the payout that is queued for it.
    expect(t.queue).toHaveBeenCalledOnce();
    saysNothingOfIt(t.queue.mock.calls[0][0].data.payload);
  });

  it('reading a ticket that was used, with its receipt, and claiming it a second time', async () => {
    const t = ticket('USED');
    db.outbox.findFirst.mockResolvedValue({
      id: 'job', type: 'QR_PAYOUT', dedupeKey: 'qr_payout:ticket', status: 'DONE', attempts: 1, txHash: 'e1'.repeat(32), createdAt: new Date(), updatedAt: new Date(), runAfter: new Date(), lastError: null,
      payload: { recipient: guest, amount: '3', amountAtomic: '30000000', assetCode: 'XLM', claimId: 'ticket', projectId: 'cproject00000000000000001', eventId: 'event', sponsorType: 'QR_EVENT', requestedAsset: 'XLM' },
    });
    const { body } = await t.read().expect(200);
    expect(body).toMatchObject({ active: false, status: 'USED', payout: expect.objectContaining({}) });
    saysNothingOfIt(body);
    const again = await t.claim();
    expect([again.status, again.body.error]).toEqual([400, 'code_already_used']);
    saysNothingOfIt(again.body);
  });
});
