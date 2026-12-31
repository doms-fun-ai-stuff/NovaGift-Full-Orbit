import { describe, expect, it } from 'vitest';
import type { Operation } from '@stellar/stellar-sdk';
import { MINUTE, T0, XLM, acceptance } from './helpers/deposit-acceptance.js';

// Acceptance check C-23: a deposit hidden behind several pages of later transactions. The server reads
// the organizer's own payment history: back to the project's creation the first time, forward from where
// it stopped afterwards, ten pages of 200 per request at most.

describe('C-23 a deposit hidden behind several pages', () => {
  it("C-23 (a): behind 250 later transactions of the organizer's own account it is found, credited once, and the amount due is worked out again before anything is offered", async () => {
    // Paid in full by hand, never reported, then 260 other payments from the same wallet.
    const full = acceptance();
    const organizer = full.wallet();
    const p = full.project(organizer, { createdAt: new Date(T0 - 60 * MINUTE) });
    const paid = full.payByHand(p, XLM(6), T0 - 50 * MINUTE);
    const later = full.ownPayments(organizer, 260, T0 - 49 * MINUTE);
    const first = await full.prepare(p, 'device-1-key', XLM(6));
    expect([first.status, first.body.error, first.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(Object.keys(first.body)).not.toContain('xdr');
    expect(first.body.funding).toMatchObject({ fundedAtomic: '60000000', shortfallAtomic: '0' });
    // Two pages back were needed: the deposit lies below the 200 newest. Then one page forward, to the present.
    expect(full.historyPages(organizer.publicKey())).toEqual([
      { order: 'desc', limit: 200 },
      { order: 'desc', limit: 200, cursor: later[60].token.toString() },
      { order: 'asc', cursor: later[259].token.toString(), limit: 200 },
    ]);
    expect(full.memory.deposits(p.eventId).map((d) => [d.txHash, d.amountAtomic])).toEqual([[paid.hash, XLM(6)]]);
    expect(full.memory.attempts(p.eventId)).toEqual([]);
    const again = await full.prepare(p, 'device-2-key', XLM(6));
    expect([again.body.error, again.body.recorded]).toEqual(['nothing_due', 0]);
    expect(full.memory.deposits(p.eventId).length).toBe(1);
    expect(full.memory.event(p.eventId).fundedAtomic).toBe(XLM(6));

    // Paid in part: the first answer is the new amount due, never a transaction for the old one.
    const part = acceptance();
    const payer = part.wallet();
    const q = part.project(payer, { createdAt: new Date(T0 - 60 * MINUTE) });
    const some = part.payByHand(q, XLM(2), T0 - 50 * MINUTE);
    part.ownPayments(payer, 260, T0 - 49 * MINUTE);
    const stale = await part.prepare(q, 'device-1-key', XLM(6));
    expect([stale.status, stale.body.error, stale.body.recorded]).toEqual([409, 'funding_changed', 1]);
    expect(Object.keys(stale.body)).not.toContain('xdr');
    expect(stale.body.funding).toMatchObject({ fundedAtomic: '20000000', shortfallAtomic: '40000000' });
    expect(stale.body.funding.deposit.amountDueAtomic).toBe('40000000');
    expect(part.memory.attempts(q.eventId)).toEqual([]);
    // A device that still asks for the old amount is refused again; one that asks for what is due gets exactly that.
    const stillStale = await part.prepare(q, 'device-1-key', XLM(6));
    expect([stillStale.body.error, stillStale.body.recorded, Object.keys(stillStale.body).includes('xdr')]).toEqual(['funding_changed', 0, false]);
    const offer = await part.prepare(q, 'device-1-key', XLM(4));
    expect(offer.status).toBe(200);
    const payment = part.decode(offer.body.xdr).operations[0] as Operation.Payment;
    expect([payment.amount, offer.body.attempt.amountAtomic, offer.body.deposit.amountAtomic]).toEqual(['4.0000000', '40000000', '40000000']);
    expect(part.memory.deposits(q.eventId).map((d) => d.txHash)).toEqual([some.hash]);
    expect(part.memory.event(q.eventId).fundedAtomic).toBe(XLM(2));
  });

  it('C-23 (b): a history longer than one request may read releases nothing until the reading reaches the present, continuing across requests', async () => {
    const w = acceptance();
    const organizer = w.wallet();
    const p = w.project(organizer, { createdAt: new Date(T0 - 180 * MINUTE) });
    w.ownPayments(organizer, 1, T0 - 240 * MINUTE); // older than the project
    const since = w.ownPayments(organizer, 4100, T0 - 170 * MINUTE); // more than twenty pages since the project began
    const nth = (n: number) => since[since.length - n].token.toString(); // the n-th newest
    const pages = () => {
      const asked = w.historyPages(organizer.publicKey());
      w.ledger.forget();
      return { back: asked.filter((q) => q.order === 'desc').map((q) => q.cursor ?? 'top'), forward: asked.filter((q) => q.order === 'asc').length };
    };

    // First request: ten pages back, not at the project's creation yet. Nothing is released.
    const first = await w.prepare(p, 'device-1-key', XLM(6));
    expect([first.status, first.body.error, Object.keys(first.body).includes('xdr')]).toEqual([409, 'history_incomplete', false]);
    const one = pages();
    expect(one).toEqual({ back: ['top', ...[200, 400, 600, 800, 1000, 1200, 1400, 1600, 1800].map(nth)], forward: 0 });
    expect(w.memory.attempts(p.eventId)).toEqual([]);

    // Second request, from another device: it goes on where the first stopped. Still nothing.
    const second = await w.prepare(p, 'device-2-key', XLM(6));
    expect([second.status, second.body.error, Object.keys(second.body).includes('xdr')]).toEqual([409, 'history_incomplete', false]);
    const two = pages();
    expect(two).toEqual({ back: [2000, 2200, 2400, 2600, 2800, 3000, 3200, 3400, 3600].map(nth), forward: 1 });
    expect(w.memory.attempts(p.eventId)).toEqual([]);

    // Third request: the reading reaches the project's creation and the present. Only now is a payment released.
    const third = await w.prepare(p, 'device-1-key', XLM(6));
    expect(third.status).toBe(200);
    const three = pages();
    expect(three).toEqual({ back: [3800, 4000].map(nth), forward: 1 });
    expect(w.memory.attempts(p.eventId).map((a) => [a.state, a.unsignedXdr])).toEqual([['PREPARED', third.body.xdr]]);

    // No page of the reading back was asked twice, and no request read more than ten pages.
    const back = [...one.back, ...two.back, ...three.back];
    expect(new Set(back).size).toBe(back.length);
    expect([one, two, three].map((r) => r.back.length + r.forward)).toEqual([10, 10, 3]);
  });

  it('C-23 (c): a later look asks only for what is new, counted by pages requested', async () => {
    const w = acceptance();
    const organizer = w.wallet();
    const p = w.project(organizer, { createdAt: new Date(T0 - 60 * MINUTE) });
    const old = w.ownPayments(organizer, 450, T0 - 50 * MINUTE);
    const asked = () => {
      const pages = w.historyPages(organizer.publicKey());
      w.ledger.forget();
      return pages;
    };

    // The first look reads everything since the project began: three pages back, then one forward to the present.
    expect((await w.check(p)).status).toBe(200);
    expect(asked().map((page) => page.order)).toEqual(['desc', 'desc', 'desc', 'asc']);

    // Nothing new: one page, forward from the newest payment already read, and it is empty.
    let position = old[449].token.toString();
    expect((await w.check(p)).status).toBe(200);
    expect(asked()).toEqual([{ order: 'asc', cursor: position, limit: 200 }]);

    // Three new payments: one page.
    const three = w.ownPayments(organizer, 3);
    expect((await w.check(p)).status).toBe(200);
    expect(asked()).toEqual([{ order: 'asc', cursor: position, limit: 200 }]);
    position = three[2].token.toString();

    // 250 new payments: two pages, the second continuing after the first; none of the 453 old ones is read again.
    const many = w.ownPayments(organizer, 250);
    expect((await w.check(p)).status).toBe(200);
    expect(asked()).toEqual([
      { order: 'asc', cursor: position, limit: 200 },
      { order: 'asc', cursor: many[199].token.toString(), limit: 200 },
    ]);
    position = many[249].token.toString();

    // A deposit paid by hand since: prepare asks for one page and finds it.
    const paid = w.payByHand(p, XLM(2));
    const answer = await w.prepare(p, 'device-1-key', XLM(6));
    expect([answer.status, answer.body.error, answer.body.recorded]).toEqual([409, 'funding_changed', 1]);
    expect(asked()).toEqual([{ order: 'asc', cursor: position, limit: 200 }]);
    expect(w.memory.deposits(p.eventId).map((d) => d.txHash)).toEqual([paid.hash]);
    expect(w.memory.cursor(p.eventId)).toBe(paid.token.toString());
  });
});
