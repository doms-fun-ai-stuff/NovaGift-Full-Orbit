import { describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import { MINUTE, T0, XLM, acceptance, distribution } from './helpers/deposit-acceptance.js';
import { payment } from './helpers/deposit-attempt-sim.js';

// The transaction that took a reserved payment's sequence number (proof (b) of deposit-attempt.ts).
//
// It proves that the reserved payment can never land. It is also a transaction of the organizer's own,
// and it may itself be the payment for the project, made by hand from another device: then it is judged
// by the deposit rules and recorded, once, before anything new is released, like any deposit a look
// finds. The forward read of the history is served stale here, so nothing else would find it in time.
//
// The real routes and the reader the server uses in production, over a simulated ledger.

const LIMIT = T0 + 120_000; // the time limit of a payment prepared at T0

/** A project whose payment device 1 prepared at T0, not seen since; more projects of the same wallet on request. */
async function reserved() {
  const w = acceptance();
  const organizer = w.wallet();
  const p = w.project(organizer, { createdAt: new Date(T0 - 60 * MINUTE) });
  const first = await w.prepare(p, 'device-1-key', XLM(6));
  expect(first.status).toBe(200);
  const slot = (w.memory.attempts(p.eventId)[0].sequence as bigint).toString();
  const states = () => w.memory.attempts(p.eventId).map((a) => a.state);
  /** A payment of the organizer's that takes the reserved sequence number (or the one given). */
  const takeSlot = (fields: { memo?: string; to?: string; stroops?: bigint; sequence?: string } = {}, outcome: { successful?: boolean } = {}) =>
    w.ledger.land(payment({
      from: organizer.publicKey(), to: fields.to ?? distribution.publicKey(), memo: fields.memo, stroops: fields.stroops ?? XLM(6),
      sequence: fields.sequence ?? slot, signer: organizer,
    }), outcome);
  /** The history listing without failed transactions (what the look reads forward) comes from an instance that lags: it does not show this one. */
  const staleListing = (hash: string) => {
    const listing = w.ledger.reader.accountTransactions;
    w.ledger.reader.accountTransactions = async (address, query) => {
      if (query.includeFailed) return listing(address, query);
      w.ledger.chain.unseen.add(hash);
      const page = await listing(address, query);
      w.ledger.chain.unseen.delete(hash);
      return page;
    };
    return () => { w.ledger.reader.accountTransactions = listing; };
  };
  /** Well after the limit, by the server's clock and by the ledger. */
  const afterLimit = () => {
    w.ledger.closeLedger(LIMIT + 30_000);
    w.time.now = LIMIT + 60_000;
  };
  return { w, organizer, p, first, slot, states, takeSlot, staleListing, afterLimit };
}

describe('the holder of a reserved sequence number is judged by the deposit rules', () => {
  it('a payment for the project made by hand took the slot: recorded once, nothing due, and no second payment is released', async () => {
    const { w, p, states, takeSlot, staleListing, afterLimit } = await reserved();
    const byHand = takeSlot({ memo: p.memo });
    const fresh = staleListing(byHand.hash);
    afterLimit();
    const second = await w.prepare(p, 'device-2-key', XLM(6));
    expect([second.status, second.body.error, second.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(Object.keys(second.body)).not.toContain('xdr');
    expect(states()).toEqual(['EXPIRED']);
    // Once: the history then shows it too, and records nothing more.
    fresh();
    expect((await w.check(p)).body.recorded).toBe(0);
    expect(w.memory.deposits(p.eventId).map((d) => [d.txHash, d.amountAtomic])).toEqual([[byHand.hash, XLM(6)]]);
    expect(w.memory.event(p.eventId).fundedAtomic).toBe(XLM(6));
  });

  it('"Check again" records it as well, and counts it', async () => {
    const { w, p, takeSlot, staleListing } = await reserved();
    const byHand = takeSlot({ memo: p.memo, stroops: XLM(2) });
    staleListing(byHand.hash);
    w.time.now = T0 + 20_000; // inside the limit: this proof does not wait for it
    const check = await w.check(p);
    expect([check.status, check.body.recorded, check.body.attempt, check.body.funding.shortfallAtomic]).toEqual([200, 1, null, '40000000']);
  });

  it('for the asking project when the reservation was another project\'s: recorded for the project it pays, and nothing more is released for that one', async () => {
    const { w, organizer, p, states, takeSlot, staleListing, afterLimit } = await reserved();
    const other = w.project(organizer, { createdAt: new Date(T0 - 60 * MINUTE) });
    const byHand = takeSlot({ memo: other.memo });
    staleListing(byHand.hash);
    afterLimit();
    const answer = await w.prepare(other, 'device-2-key', XLM(6));
    expect([answer.status, answer.body.error, answer.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(states()).toEqual(['EXPIRED']);
    expect(w.memory.deposits(other.eventId).map((d) => d.txHash)).toEqual([byHand.hash]);
    expect(w.memory.deposits(p.eventId)).toEqual([]);
  });

  it('for the reservation\'s own project when another project of the wallet asks: recorded there, not counted here, and this one goes on', async () => {
    const { w, organizer, p, states, takeSlot, staleListing, afterLimit } = await reserved();
    const other = w.project(organizer, { createdAt: new Date(T0 - 60 * MINUTE) });
    const byHand = takeSlot({ memo: p.memo });
    staleListing(byHand.hash);
    afterLimit();
    const stale = await w.prepare(other, 'device-2-key', XLM(5)); // a page that shows an old amount: its refusal says what was recorded
    expect([stale.status, stale.body.error, stale.body.recorded]).toEqual([409, 'funding_changed', 0]);
    expect((await w.prepare(other, 'device-2-key', XLM(6))).status).toBe(200);
    expect(states()).toEqual(['EXPIRED']);
    expect(w.memory.deposits(p.eventId).map((d) => d.txHash)).toEqual([byHand.hash]);
    expect(w.memory.deposits(other.eventId)).toEqual([]);
  });

  it.each([['A, whose reservation it ends, then B', 'A'], ['B, then A', 'B']])('one transaction holds the slot of project A\'s reservation and pays project B of the same wallet: looks for %s credit B once, and A\'s reservation is over', async (_order, begin) => {
    const { w, organizer, p: a, states, takeSlot, afterLimit } = await reserved();
    const b = w.project(organizer, { createdAt: new Date(T0 - 60 * MINUTE) });
    const byHand = takeSlot({ memo: b.memo });
    afterLimit();
    for (const p of begin === 'A' ? [a, b, a, b] : [b, a, b, a]) expect((await w.check(p)).status).toBe(200);
    expect(states()).toEqual(['EXPIRED']);
    expect(w.memory.deposits().map((d) => [d.eventId, d.txHash, d.amountAtomic])).toEqual([[b.eventId, byHand.hash, XLM(6)]]);
    expect([w.memory.event(a.eventId).fundedAtomic, w.memory.event(b.eventId).fundedAtomic]).toEqual([0n, XLM(6)]);
    // B needs nothing more, and A can be paid: neither is offered the other's payment.
    expect((await w.prepare(b, 'device-2-key', XLM(6))).body.error).toBe('nothing_due');
    expect((await w.prepare(a, 'device-2-key', XLM(6))).status).toBe(200);
  });

  it('a holder the deposit rules refuse is not recorded: another memo, another destination, or a payment that failed', async () => {
    for (const [name, fields, successful] of [
      ['another memo', { memo: 'lunch' }, true],
      ['another destination', { to: Keypair.random().publicKey() }, true],
      ['a payment that failed', {}, false],
    ] as const) {
      const { w, p, states, takeSlot, staleListing, afterLimit } = await reserved();
      staleListing(takeSlot({ memo: p.memo, ...fields }, { successful }).hash);
      afterLimit();
      const next = await w.prepare(p, 'device-2-key', XLM(6));
      expect([name, next.status, states(), w.memory.deposits(p.eventId)]).toEqual([name, 200, ['EXPIRED', 'PREPARED'], []]);
    }
  });
});

// The walk to the slot reads the owner's history newest first, at most five pages of 200 a look. A wallet
// with more transactions than that after the holder of the slot was never read down to it: every look read
// the same five pages, and the wallet could pay for none of its projects any more. The walk now keeps its
// place with the reservation. The forward read cannot stand in for it: it asks for successful transactions
// only (a failed one holds a slot just the same), and it may have passed the holder before the reservation
// was stored.
describe('the walk to the slot goes on where the last one stopped', () => {
  const PAGES = 5;
  /** The organizer's own transactions after the slot, one after another. */
  const later = (r: Awaited<ReturnType<typeof reserved>>, count: number) => {
    const friend = Keypair.random().publicKey();
    for (let i = 1; i <= count; i++) r.takeSlot({ to: friend, stroops: 1n, sequence: (BigInt(r.slot) + BigInt(i)).toString() });
  };
  /** The pages of the walk (it alone lists failed transactions) since the last call. */
  const walked = (r: Awaited<ReturnType<typeof reserved>>) => {
    const pages = r.w.historyPages(r.organizer.publicKey()).filter((q) => q.includeFailed);
    r.w.ledger.forget();
    return pages;
  };

  it.each([['a successful', true], ['a failed', false]])('%s transaction in the slot with 1,050 later ones: the first look does not reach it, the second goes on and proves the reservation over', async (_what, successful) => {
    const r = await reserved();
    r.takeSlot({ to: Keypair.random().publicKey(), stroops: 1n }, { successful });
    later(r, 1_050);
    r.afterLimit();
    walked(r);
    const first = await r.w.prepare(r.p, 'device-2-key', XLM(6));
    expect([first.status, first.body.error, r.states()]).toEqual([409, 'funding_in_progress', ['PREPARED']]);
    const before = walked(r);
    expect(before.length).toBe(PAGES); // no page more than before
    expect(before[0].cursor).toBeUndefined();

    const second = await r.w.prepare(r.p, 'device-2-key', XLM(6));
    expect([second.status, r.states()]).toEqual([200, ['EXPIRED', 'PREPARED']]);
    const after = walked(r);
    expect(after.length).toBe(1);
    expect(BigInt(after[0].cursor as string)).toBeLessThan(BigInt(before[PAGES - 1].cursor as string)); // below the last page read
  }, 30_000);

  it('a holder the forward read had passed before the reservation was even stored: still found, below 1,050 later transactions', async () => {
    const w = acceptance();
    const organizer = w.wallet();
    const p = w.project(organizer, { createdAt: new Date(T0 - 60 * MINUTE) });
    const friend = Keypair.random().publicKey();
    const send = (sequence: bigint) => w.ledger.land(payment({ from: organizer.publicKey(), to: friend, stroops: 1n, sequence: sequence.toString(), signer: organizer }));
    // The request has read the account; before it reads the history, the wallet pays somebody else, and another
    // request's look reads that payment and moves the stored position past it. This request's look goes on from
    // there and does not see it: it has the very number the reservation is then built on.
    const next = BigInt(w.ledger.chain.accounts.get(organizer.publicKey())!.sequence as string) + 1n;
    let holder: ReturnType<typeof send> | undefined;
    const { account } = w.ledger.reader;
    w.ledger.reader.account = async (address) => {
      const answer = await account(address);
      w.ledger.reader.account = account;
      holder = send(next);
      expect((await w.check(p)).status).toBe(200);
      return answer;
    };
    expect((await w.prepare(p, 'device-1-key', XLM(6))).status).toBe(200);
    expect(w.memory.attempts(p.eventId)[0].sequence).toBe(next);
    // The stored position already stands on the holder: no forward read of this project will list it again.
    expect(w.memory.cursor(p.eventId)).toBe(holder!.token.toString());

    for (let i = 1n; i <= 1_050n; i++) send(next + i);
    w.ledger.closeLedger(LIMIT + 30_000);
    w.time.now = LIMIT + 60_000;
    expect((await w.prepare(p, 'device-2-key', XLM(6))).body.error).toBe('funding_in_progress');
    expect((await w.prepare(p, 'device-2-key', XLM(6))).status).toBe(200);
    expect(w.memory.attempts(p.eventId).map((a) => a.state)).toEqual(['EXPIRED', 'PREPARED']);
  }, 30_000);

  it('a walk that came past the slot and found no holder starts from the top again: an instance that did not show the record yet blocks nothing for good', async () => {
    const r = await reserved();
    const other = { to: Keypair.random().publicKey(), stroops: 1n };
    const holder = r.takeSlot(other);
    later(r, 1_050);
    r.w.ledger.chain.unseen.add(holder.hash);
    r.afterLimit();
    const looks: Array<[number, boolean]> = [];
    const look = async () => {
      walked(r);
      await r.w.prepare(r.p, 'device-2-key', XLM(6));
      const pages = walked(r);
      looks.push([pages.length, pages[0]?.cursor === undefined]);
    };
    await look(); // five pages from the top
    await look(); // to the end of the listing: nothing holds the slot, so nothing is proven
    expect(r.states()).toEqual(['PREPARED']);
    r.w.ledger.chain.unseen.delete(holder.hash);
    await look(); // from the top again
    await look(); // and on, down to the holder
    expect(looks).toEqual([[PAGES, true], [1, false], [PAGES, true], [1, false]]);
    expect(r.states()).toEqual(['EXPIRED', 'PREPARED']);
  }, 30_000);

  it('a payment for the project is recorded from there too', async () => {
    const r = await reserved();
    const byHand = r.takeSlot({ memo: r.p.memo });
    later(r, 1_050);
    r.staleListing(byHand.hash);
    r.afterLimit();
    expect((await r.w.prepare(r.p, 'device-2-key', XLM(6))).body.error).toBe('funding_in_progress');
    const second = await r.w.prepare(r.p, 'device-2-key', XLM(6));
    expect([second.status, second.body.error, second.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(r.w.memory.deposits(r.p.eventId).map((d) => d.txHash)).toEqual([byHand.hash]);
  }, 30_000);
});
