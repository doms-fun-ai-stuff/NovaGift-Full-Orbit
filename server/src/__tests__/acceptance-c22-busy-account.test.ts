import { describe, expect, it } from 'vitest';
import type { Operation } from '@stellar/stellar-sdk';
import { MINUTE, T0, XLM, acceptance, distribution } from './helpers/deposit-acceptance.js';

// Acceptance check C-22: a busy NovaGift account. Hundreds of payouts leave the shared distribution
// account every few minutes. The base looked for a project's deposit in that account's last 200
// transactions, so on a busy account it could not say whether one had been paid. The reservation
// reads the organizer's own history instead, which the payouts are not in.

describe('C-22 a busy NovaGift account', () => {
  it("C-22: after 250 payouts in the preceding minutes a new project's first prepare releases one transaction, and its deposit is recorded once and funds the project once", async () => {
    const w = acceptance();
    const organizer = w.wallet();
    // 260 payouts from the distribution account in the nine minutes before now, two seconds apart.
    w.payouts(260, T0 - 9 * MINUTE, 2_000);
    const p = w.project(organizer, { createdAt: new Date(T0 - 15_000) });

    // The base's scan over that same account cannot vouch for anything: its one page is full of payouts.
    expect(await w.scan(p)).toEqual({ recorded: 0, found: 0, refused: 0, complete: false });

    // The first prepare, on the first request: reconciled and released.
    w.ledger.forget();
    const newestLedger = (BigInt(w.ledger.chain.ledger) << 32n).toString();
    const first = await w.prepare(p, 'device-1-key', XLM(6));
    expect(first.status).toBe(200);
    const tx = w.decode(first.body.xdr);
    const payment = tx.operations[0] as Operation.Payment;
    expect([tx.source, tx.operations.length, payment.type, payment.destination, payment.amount, tx.memo.value?.toString()])
      .toEqual([organizer.publicKey(), 1, 'payment', distribution.publicKey(), '6.0000000', p.memo]);
    expect(w.memory.attempts(p.eventId).map((a) => [a.state, a.txHash])).toEqual([['PREPARED', tx.hash().toString('hex')]]);
    // It read the organizer's own history (one page back to the project's creation, one page forward to
    // the present) and not one page of the busy account's.
    expect(w.historyPages(organizer.publicKey())).toEqual([{ order: 'desc', limit: 200 }, { order: 'asc', cursor: newestLedger, limit: 200 }]);
    expect(w.historyPages(distribution.publicKey())).toEqual([]);

    // The organizer pays it; nobody reports the hash; 260 more payouts leave the account.
    const paid = w.pay(p, first.body.xdr);
    w.payouts(260);
    w.time.now = w.ledger.chain.closedAtMs;

    // The base's scan still cannot see it: the deposit lies behind more than a page of payouts.
    expect(await w.scan(p)).toEqual({ recorded: 0, found: 0, refused: 0, complete: false });
    expect(w.memory.deposits(p.eventId)).toEqual([]);

    // Any next request credits it: recorded once, funded once.
    const second = await w.prepare(p, 'device-2-key', XLM(6));
    expect([second.status, second.body.error, second.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(Object.keys(second.body)).not.toContain('xdr');
    expect(second.body.funding).toMatchObject({ fundedAtomic: '60000000', shortfallAtomic: '0', isFullyFunded: true });
    for (const again of [await w.check(p), await w.check(p, 'device-1-key'), await w.prepare(p, 'device-3-key', XLM(6))]) {
      expect(again.body.recorded).toBe(0);
    }
    expect(w.memory.deposits(p.eventId).map((d) => [d.txHash, d.source, d.amountAtomic, d.ledger]))
      .toEqual([[paid.hash, organizer.publicKey(), XLM(6), paid.ledger]]);
    expect(w.memory.event(p.eventId).fundedAtomic).toBe(XLM(6));
    expect(w.memory.attempts(p.eventId).map((a) => a.state)).toEqual(['VERIFIED']);
  });
});
