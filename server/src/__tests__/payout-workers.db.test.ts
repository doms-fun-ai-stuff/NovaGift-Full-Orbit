import './setup';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { PayoutWaitError, storeSignedPayout } from '../lib/payout-reconcile.js';

// Use two independent connections to the coordinator's disposable, migrated simulation DB.
// The store treats signed bytes as opaque. No real transaction or network is needed here.
describe.skipIf(process.env.RUN_DB_TESTS !== 'true')('payout hash ownership on PostgreSQL', () => {
  let a: PrismaClient, b: PrismaClient;
  beforeAll(async () => {
    const { PrismaClient } = await import('@prisma/client');
    a = new PrismaClient();
    b = new PrismaClient();
  });
  afterAll(async () => { await Promise.all([a?.$disconnect(), b?.$disconnect()]); });

  it('admits exactly one simultaneous store, even across confirmation, then accepts a fresh build', async () => {
    const hash = randomBytes(32).toString('hex');
    const next = randomBytes(32).toString('hex');
    const data = { type: 'QR_PAYOUT', payload: { amount: '3', sponsorType: 'GIFT' } };
    const clients = [a, b];
    const jobs = await Promise.all(clients.map(client => client.outbox.create({ data })));
    const store = (i: number, h: string) => storeSignedPayout(clients[i], jobs[i].id, 'opaque simulation bytes', h);
    const results = await Promise.allSettled([store(0, hash), store(1, hash)]);
    const winner = results.findIndex(r => r.status === 'fulfilled');
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const loser = 1 - winner;
    const failed = results[loser];
    expect(failed.status === 'rejected' && failed.reason instanceof PayoutWaitError).toBe(true);
    const read = () => a.outbox.findUniqueOrThrow({ where: { id: jobs[loser].id } });
    const won = await a.outbox.update({ where: { id: jobs[winner].id }, data: { confirmedAt: new Date(), processedAt: new Date() } });
    expect(won.txHash === hash).toBe(true);
    await expect(store(loser, hash)).rejects.toBeInstanceOf(PayoutWaitError);
    const waiting = await read();
    expect([waiting.txHash, waiting.txXdr, waiting.submittedAt, waiting.confirmedAt, waiting.attempts])
      .toEqual([null, null, null, null, 0]);
    await store(loser, next);
    expect((await read()).txHash === next).toBe(true);
    await a.outbox.update({ where: { id: jobs[loser].id }, data: { confirmedAt: new Date(), processedAt: new Date() } });
    // The index must not constrain other outbox kinds or change the existing same-job guard.
    await a.outbox.create({ data: { type: 'TEST', payload: {}, txHash: hash, processedAt: new Date() } });
    await expect(store(winner, next)).rejects.toThrow('payout_xdr_conflict');
  });
});
