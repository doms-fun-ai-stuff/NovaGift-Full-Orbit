import { describe, expect, it } from 'vitest';
import { XLM, acceptance, type AcceptanceWorld } from './helpers/deposit-acceptance.js';

// The refund route does not wait for an unresolved reservation: it returns what is refundable when it
// is asked, from the ledger row as it stands. A payment that was prepared before the host ended the
// event, and that lands after the refund, is recorded once (by the next look, or by its hash) and is
// returned by a second refund. Nothing is lost and nothing is counted twice; the funding identity
// (funded = paid + reserved + available + excess + refunded) holds after every step. This is a stated
// limit of the reservation, not something it guards. The real routes (prepare and reconcile, and the
// Studio routes of qr.ts: end, refund, the hash post) on the in-memory database and the fake ledger.

type Funding = Record<string, string>;
const identity = (funding: Funding) => {
  const sum = ['paidAtomic', 'reservedAtomic', 'availableAtomic', 'excessAtomic', 'refundedAtomic'].reduce((total, field) => total + BigInt(funding[field]), 0n);
  expect([BigInt(funding.fundedAtomic), funding]).toEqual([sum, funding]);
};

/** A 6 XLM event with 4 XLM paid and recorded, the last 2 XLM prepared in a wallet prompt, and then ended by its host. */
async function endedWithAPaymentOnItsWay(w: AcceptanceWorld) {
  const owner = w.wallet();
  const p = w.project(owner);
  w.payByHand(p, XLM(4));
  const first = await w.check(p);
  expect([first.status, first.body.recorded, first.body.funding.fundedAtomic]).toEqual([200, 1, '40000000']);
  identity(first.body.funding);
  const prepared = await w.prepare(p, 'window-A-key', XLM(2));
  expect(prepared.status).toBe(200);
  const ended = await w.end(p);
  expect([ended.status, ended.body.project.status]).toEqual([200, 'ENDED']);
  return { p, prepared };
}

describe('a refund while a prepared payment is still on its way', () => {
  it('returns what was refundable then; the payment that lands afterwards is recorded once by the next look and returned by a second refund', async () => {
    const w = acceptance();
    const { p, prepared } = await endedWithAPaymentOnItsWay(w);

    // The first refund: exactly the 4 XLM that were recorded and unspent. The prepared payment is not in it.
    const refund1 = await w.refund(p);
    expect([refund1.status, refund1.body.refundAtomic]).toEqual([200, '40000000']);
    expect(refund1.body.funding).toMatchObject({ fundedAtomic: '40000000', refundedAtomic: '40000000', availableAtomic: '0', excessAtomic: '0' });
    identity(refund1.body.funding);
    // Nothing more to take back yet, and the reservation is untouched by the refund.
    expect([(await w.refund(p)).status, (await w.refund(p)).body.error]).toEqual([409, 'nothing_to_refund']);
    expect(w.memory.attempts(p.eventId).map((a) => a.state)).toEqual(['PREPARED']);

    // The wallet submits the prepared payment inside its limit: it lands after the refund.
    const landed = w.pay(p, prepared.body.xdr, w.time.now + 30_000);
    w.time.now += 60_000;
    const looked = await w.check(p);
    expect([looked.status, looked.body.recorded, looked.body.attempt]).toEqual([200, 1, null]);
    expect(looked.body.funding).toMatchObject({ fundedAtomic: '60000000', refundedAtomic: '40000000' });
    identity(looked.body.funding);
    expect(w.memory.deposits(p.eventId).filter((d) => d.txHash === landed.hash).length).toBe(1);
    // Looking again records nothing more.
    w.time.now += 60_000;
    const again = await w.check(p);
    expect([again.body.recorded, again.body.funding.fundedAtomic, w.memory.deposits(p.eventId).length]).toEqual([0, '60000000', 2]);

    // The second refund: exactly the late payment.
    const refund2 = await w.refund(p);
    expect([refund2.status, refund2.body.refundAtomic]).toEqual([200, '20000000']);
    expect(refund2.body.funding).toMatchObject({ fundedAtomic: '60000000', refundedAtomic: '60000000', availableAtomic: '0', excessAtomic: '0' });
    identity(refund2.body.funding);
    expect((await w.refund(p)).body.error).toBe('nothing_to_refund');
    expect(w.memory.raw().jobs.map((job) => [job.payload.sponsorType, job.payload.amountAtomic])).toEqual([['REFUND', '40000000'], ['REFUND', '20000000']]);
  });

  it('the same when the late payment is recorded by its hash instead of a look', async () => {
    const w = acceptance();
    const { p, prepared } = await endedWithAPaymentOnItsWay(w);
    const refund1 = await w.refund(p);
    expect(refund1.body.refundAtomic).toBe('40000000');
    identity(refund1.body.funding);

    const landed = w.pay(p, prepared.body.xdr, w.time.now + 30_000);
    const posted = await w.postHash(p, landed.hash);
    expect([posted.status, posted.body.alreadyRecorded, posted.body.funding.fundedAtomic]).toEqual([200, false, '60000000']);
    identity(posted.body.funding);
    // Recorded once: posting it again, and a look afterwards, add nothing; its reservation is settled with it.
    expect((await w.postHash(p, landed.hash)).body.alreadyRecorded).toBe(true);
    w.time.now += 60_000;
    expect((await w.check(p)).body).toMatchObject({ recorded: 0, attempt: null });
    expect([w.memory.deposits(p.eventId).length, w.memory.attempts(p.eventId).map((a) => a.state)]).toEqual([2, ['VERIFIED']]);

    const refund2 = await w.refund(p);
    expect([refund2.status, refund2.body.refundAtomic, refund2.body.funding.refundedAtomic]).toEqual([200, '20000000', '60000000']);
    identity(refund2.body.funding);
  });
});
