import { describe, expect, it } from 'vitest';
import type request from 'supertest';
import { MINUTE, T0, XLM, acceptance } from './helpers/deposit-acceptance.js';

// Acceptance check C-24: an incomplete history authorizes nothing. While the server has not read the
// organizer's payment history up to the present, or cannot read it at all, it hands out no payment by
// any route. The organizer can still have a payment they already made credited by its hash.

/** No transaction anywhere in the answer. */
const noTransaction = (answer: request.Response) => {
  expect(Object.keys(answer.body)).not.toContain('xdr');
  expect(answer.text).not.toMatch(/AAAA[A-Za-z0-9+/=]{40,}/); // nothing shaped like a transaction envelope either
};

describe('C-24 an incomplete history authorizes nothing', () => {
  it('C-24: while the history is incomplete or unreachable no way of asking returns a transaction, reconcile reserves nothing, and a hash posted by hand is still verified and credited once', async () => {
    // ----- A history too long to read in the requests made here: it stays incomplete throughout. -----
    const w = acceptance();
    const organizer = w.wallet();
    const p = w.project(organizer, { createdAt: new Date(T0 - 240 * MINUTE) });
    const byHand = w.payByHand(p, XLM(6), T0 - 230 * MINUTE); // paid in full long ago, never reported
    w.ownPayments(organizer, 8000, T0 - 225 * MINUTE); // forty pages of other payments since
    const reservations = () => w.memory.attempts(p.eventId).length;

    // Prepare from a first device, the same device again, and a second device.
    for (const key of ['device-1-key', 'device-1-key', 'device-2-key']) {
      const answer = await w.prepare(p, key, XLM(6));
      expect([key, answer.status, answer.body.error]).toEqual([key, 409, 'history_incomplete']);
      noTransaction(answer);
      expect(reservations()).toBe(0);
    }
    // The general builder, asked for this project's payment.
    const general = await w.general(p, '6');
    expect(general.status).toBe(404);
    noTransaction(general);
    // "Check again": it reads on, and creates no reservation row.
    const before = w.memory.raw().attempts.length;
    const check = await w.check(p, 'device-1-key');
    expect([check.status, check.body.error]).toEqual([409, 'history_incomplete']);
    noTransaction(check);
    expect([w.memory.raw().attempts.length, before]).toEqual([0, 0]);
    expect(w.memory.backfill(p.eventId)).toMatch(/^\d+$/); // the look back is still open
    expect(w.memory.deposits(p.eventId)).toEqual([]); // and has not reached the old payment yet

    // The organizer types the hash of the payment they made: verified against the ledger and credited once.
    const typed = await w.postHash(p, byHand.hash);
    expect([typed.status, typed.body.alreadyRecorded, typed.body.deposit.txHash, typed.body.deposit.amountAtomic]).toEqual([200, false, byHand.hash, '60000000']);
    expect(typed.body.funding).toMatchObject({ fundedAtomic: '60000000', shortfallAtomic: '0', isFullyFunded: true });
    const typedAgain = await w.postHash(p, byHand.hash);
    expect([typedAgain.status, typedAgain.body.alreadyRecorded]).toEqual([200, true]);
    // A hash that is not this project's deposit is not credited.
    const other = w.ownPayments(organizer, 1)[0];
    const wrong = await w.postHash(p, other.hash);
    expect([wrong.status, wrong.body.error]).toEqual([422, 'deposit_wrong_destination']);
    // When the reading later reaches that payment, it is not credited a second time.
    const finished = await w.prepare(p, 'device-1-key', XLM(6));
    expect([finished.status, finished.body.error, finished.body.recorded]).toEqual([409, 'nothing_due', 0]);
    noTransaction(finished);
    expect(w.memory.backfill(p.eventId)).toBeNull();
    expect(w.memory.deposits(p.eventId).map((d) => [d.txHash, d.amountAtomic])).toEqual([[byHand.hash, XLM(6)]]);
    expect(w.memory.event(p.eventId).fundedAtomic).toBe(XLM(6));
    expect(reservations()).toBe(0);

    // ----- A history the server cannot read back at all (Horizon: 410, before recorded history). -----
    const lost = acceptance();
    const payer = lost.wallet();
    const q = lost.project(payer, { createdAt: new Date(T0 - 60 * MINUTE) });
    const paid = lost.payByHand(q, XLM(6), T0 - 30 * MINUTE);
    lost.ledger.faults.set('accountTransactions', () => 'gone');

    for (const key of ['device-1-key', 'device-1-key', 'device-2-key']) {
      const answer = await lost.prepare(q, key, XLM(6));
      expect([key, answer.status, answer.body.error]).toEqual([key, 409, 'history_unreachable']);
      // It says the history cannot be reconciled here and points to the hash.
      expect(answer.body.message).toMatch(/does not reach back far enough/);
      expect(answer.body.message).toMatch(/transaction hash/);
      noTransaction(answer);
    }
    const refusedBuild = await lost.general(q, '6');
    expect(refusedBuild.status).toBe(404);
    noTransaction(refusedBuild);
    const unreadable = await lost.check(q);
    expect([unreadable.status, unreadable.body.error]).toEqual([409, 'history_unreachable']);
    noTransaction(unreadable);
    expect([lost.memory.raw().attempts.length, lost.memory.cursor(q.eventId)]).toEqual([0, undefined]);

    // The hash by hand still works, once.
    const credited = await lost.postHash(q, paid.hash);
    expect([credited.status, credited.body.alreadyRecorded, credited.body.funding.fundedAtomic]).toEqual([200, false, '60000000']);
    expect((await lost.postHash(q, paid.hash)).body.alreadyRecorded).toBe(true);
    expect(lost.memory.deposits(q.eventId).map((d) => d.txHash)).toEqual([paid.hash]);
    expect(lost.memory.event(q.eventId).fundedAtomic).toBe(XLM(6));
    // And the unreadable history still authorizes nothing afterwards.
    const still = await lost.prepare(q, 'device-1-key', XLM(6));
    expect([still.status, still.body.error]).toEqual([409, 'history_unreachable']);
    noTransaction(still);
    expect(lost.memory.raw().attempts.length).toBe(0);
  }, 120_000);
});
