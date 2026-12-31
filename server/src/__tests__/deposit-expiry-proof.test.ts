import { describe, expect, it } from 'vitest';
import type request from 'supertest';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { MINUTE, NETWORK, T0, XLM, acceptance } from './helpers/deposit-acceptance.js';
import { payment, timeout } from './helpers/deposit-attempt-sim.js';

// When a prepared payment may be called over (EXPIRED) without having been seen on the ledger.
//
// "Not found" for its hash proves nothing by itself: a lagging Horizon instance or a cached 404 says the
// same about a payment that was applied. Calling it over then releases a second payment, and the
// project is paid twice. So the proof must stand on ONE Horizon answer, as the payout worker's does
// (lib/payout-reconcile.ts): either
//   (a) the organizer's account, read together with the ledger that answer reflects, still has its
//       sequence number below the payment's, and that very ledger closed after the time limit plus
//       5 seconds: the slot is unused and can no longer be used by this payment; or
//   (b) a verified record in the organizer's own history shows a different transaction holding exactly
//       the payment's sequence number.
// Anything else leaves the reservation PREPARED and releases nothing.
//
// The real routes and the reader the server uses in production, over a simulated ledger that can show
// what a lagging instance shows (see helpers/deposit-acceptance.ts).

const LIMIT = T0 + 120_000; // the time limit (validUntil) of a payment prepared at T0

/** A project whose payment device 1 prepared at T0 and has not been seen since. */
async function reserved() {
  const w = acceptance();
  const organizer = w.wallet();
  const p = w.project(organizer, { createdAt: new Date(T0 - 60 * MINUTE) });
  const first = await w.prepare(p, 'device-1-key', XLM(6));
  expect(first.status).toBe(200);
  const sequence = (w.memory.attempts(p.eventId)[0].sequence as bigint).toString();
  const states = () => w.memory.attempts(p.eventId).map((a) => a.state);
  /** Another device asks, well after the limit by the server's clock and after a ledger that closed past it. */
  const laterDevice = async (ledgerClosedAtMs = LIMIT + 30_000) => {
    w.ledger.closeLedger(ledgerClosedAtMs);
    w.time.now = LIMIT + 60_000;
    return w.prepare(p, 'device-2-key', XLM(6));
  };
  return { w, organizer, p, first, sequence, states, laterDevice };
}

/** Nothing was released: no transaction in the answer. */
const nothingReleased = (answer: request.Response) => {
  expect(answer.status).not.toBe(200);
  expect(Object.keys(answer.body)).not.toContain('xdr');
};

describe('the EXPIRED proof stands on one Horizon answer', () => {
  it("R1 reproduction: a stale 'not found' for the hash, twice, with a ledger read that has moved past the limit, does not expire the reservation: no second transaction is released and the project is funded once when the payment is then seen", async () => {
    const { w, p, first, states, laterDevice } = await reserved();
    // The organizer paid inside the time limit. A lagging Horizon instance (or a cached 404) does not
    // show the payment yet, by its hash or in the history; a fresh one answers the newest ledger and
    // the account, whose sequence number the payment has used.
    const paid = w.pay(p, first.body.xdr);
    w.ledger.chain.unseen.add(paid.hash);
    w.ledger.forget();

    const second = await laterDevice();
    expect([second.status, second.body.error]).toEqual([409, 'funding_in_progress']);
    nothingReleased(second);
    expect(states()).toEqual(['PREPARED']);
    // The hash was asked for and was "not found"; that expired nothing.
    expect(w.ledger.calls.filter((c) => c.method === 'transaction' && c.args[0] === paid.hash).length).toBeGreaterThanOrEqual(1);
    // Asking again, by any route, releases nothing either.
    nothingReleased(await w.prepare(p, 'device-3-key', XLM(6)));
    nothingReleased(await w.prepare(p, 'device-1-key', XLM(6)));
    const check = await w.check(p);
    expect([check.status, check.body.attempt?.state]).toEqual([200, 'PREPARED']);
    expect(w.memory.raw().attempts.length).toBe(1);

    // The payment is then seen: recorded once, funded once, and there never was a second transaction.
    w.ledger.chain.unseen.clear();
    const seen = await w.prepare(p, 'device-2-key', XLM(6));
    expect([seen.status, seen.body.error, seen.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(w.memory.deposits(p.eventId).map((d) => [d.txHash, d.amountAtomic])).toEqual([[paid.hash, XLM(6)]]);
    expect(w.memory.event(p.eventId).fundedAtomic).toBe(XLM(6));
    expect(w.memory.raw().attempts.map((a) => [a.state, a.txHash])).toEqual([['VERIFIED', paid.hash]]);
  });

  it('the ledger that counts is the one the account answer names: an account read that lags behind the limit expires nothing, whatever the newest ledger says', async () => {
    const { w, organizer, p, first, sequence, states, laterDevice } = await reserved();
    const before = w.ledger.chain.ledger; // closed before the payment was even prepared
    const paid = w.pay(p, first.body.xdr);
    // Everything this instance knows is old: no such hash, the account one sequence number below, as of an old ledger.
    w.ledger.chain.unseen.add(paid.hash);
    w.ledger.chain.staleAccounts.set(organizer.publicKey(), { sequence: (BigInt(sequence) - 1n).toString(), ledger: before });
    const second = await laterDevice();
    expect([second.status, second.body.error]).toEqual([409, 'funding_in_progress']);
    nothingReleased(second);
    expect(states()).toEqual(['PREPARED']);
  });

  it('proof (a): the sequence number still below the payment\'s at a ledger that closed exactly 5 s after the limit: it stays PREPARED; at one that closed strictly later: EXPIRED', async () => {
    const { w, organizer, p, first, states, laterDevice } = await reserved();
    const exactly = await laterDevice(LIMIT + 5_000);
    expect([exactly.status, exactly.body.error]).toEqual([409, 'funding_in_progress']);
    nothingReleased(exactly);
    expect(states()).toEqual(['PREPARED']);

    w.ledger.forget();
    const later = await laterDevice(LIMIT + 6_000);
    expect(later.status).toBe(200);
    expect(states()).toEqual(['EXPIRED', 'PREPARED']);
    expect(later.body.attempt.txHash).not.toBe(first.body.attempt.txHash);
    // What it stood on: the account together with the ledger its answer names, and that ledger's close time.
    const named = w.ledger.chain.ledger;
    expect(w.ledger.calls.filter((c) => c.method === 'ledger').map((c) => c.args[0])).toEqual([named]);
    expect(w.ledger.calls.some((c) => c.method === 'account' && c.args[0] === organizer.publicKey())).toBe(true);
    // The payment called over was never applied, and the new one uses the same sequence number: only one can ever land.
    expect(w.decode(later.body.xdr).sequence).toBe(w.decode(first.body.xdr).sequence);
    expect(w.memory.deposits(p.eventId)).toEqual([]);
  });

  it('proof (b): another transaction of the organizer holds exactly its sequence number: EXPIRED at once, before the time limit', async () => {
    const { w, organizer, p, sequence, states } = await reserved();
    // The organizer pays someone else from the same wallet: that transaction takes the sequence number.
    const holder = w.ledger.land(payment({ from: organizer.publicKey(), to: Keypair.random().publicKey(), memo: 'lunch', stroops: 1n, sequence, signer: organizer }));
    expect(holder.sequence).toBe(sequence);
    w.time.now = T0 + 20_000; // well inside the time limit
    const check = await w.check(p);
    expect([check.status, check.body.attempt, check.body.recorded]).toEqual([200, null, 0]);
    expect(states()).toEqual(['EXPIRED']);
    // A failed transaction holds its sequence number just the same.
    const again = await reserved();
    again.w.ledger.land(payment({ from: again.organizer.publicKey(), to: Keypair.random().publicKey(), stroops: 1n, sequence: again.sequence }), { successful: false });
    again.w.time.now = T0 + 20_000;
    expect((await again.w.check(again.p)).body.attempt).toBeNull();
    expect(again.states()).toEqual(['EXPIRED']);
  });

  it('an account answer that says the account changed in a later ledger than the one it names contradicts itself: it proves nothing, and one that agrees does', async () => {
    const { w, organizer, states, laterDevice } = await reserved();
    const account = w.ledger.chain.accounts.get(organizer.publicKey())!;
    account.last_modified_ledger = w.ledger.chain.ledger + 2; // laterDevice closes one more ledger, and the answer names that one
    const second = await laterDevice();
    expect([second.status, second.body.error]).toEqual([409, 'funding_in_progress']);
    nothingReleased(second);
    expect(states()).toEqual(['PREPARED']);
    account.last_modified_ledger = w.ledger.chain.ledger + 1; // exactly the ledger the next answer names
    expect((await laterDevice()).status).toBe(200);
    expect(states()).toEqual(['EXPIRED', 'PREPARED']);
  });

  it('the sequence number is used but no record shows what holds it: it stays PREPARED', async () => {
    const { w, organizer, sequence, states, laterDevice } = await reserved();
    // The account has moved past the slot; the history this instance shows has nothing in it.
    const holder = w.ledger.land(payment({ from: organizer.publicKey(), to: Keypair.random().publicKey(), stroops: 1n, sequence }));
    w.ledger.chain.unseen.add(holder.hash);
    const second = await laterDevice();
    expect([second.status, second.body.error]).toEqual([409, 'funding_in_progress']);
    nothingReleased(second);
    expect(states()).toEqual(['PREPARED']);
  });

  it('proof (b) takes no record on trust: an envelope that does not hash to its record, or a record from another account, proves nothing', async () => {
    // A record that claims the slot but whose envelope is not that transaction.
    const doctored = await reserved();
    const holder = doctored.w.ledger.land(payment({ from: doctored.organizer.publicKey(), to: Keypair.random().publicKey(), stroops: 1n, sequence: doctored.sequence }));
    doctored.w.ledger.chain.rewrite = (record) => (record.hash === holder.hash ? { ...record, id: 'e'.repeat(64), hash: 'e'.repeat(64) } : record);
    nothingReleased(await doctored.laterDevice());
    expect(doctored.states()).toEqual(['PREPARED']);

    // A payment TO the organizer, from an account whose own sequence number happens to be the same.
    const foreign = await reserved();
    const sender = Keypair.random().publicKey();
    foreign.w.ledger.land(payment({ from: sender, to: foreign.organizer.publicKey(), stroops: 1n, sequence: foreign.sequence }));
    // The organizer's own number has moved past the slot, with nothing of theirs shown in it.
    foreign.w.ledger.chain.staleAccounts.set(foreign.organizer.publicKey(), { sequence: foreign.sequence, ledger: foreign.w.ledger.chain.ledger });
    const answer = await foreign.laterDevice();
    expect([answer.status, answer.body.error]).toEqual([409, 'funding_in_progress']);
    nothingReleased(answer);
    expect(foreign.states()).toEqual(['PREPARED']);
  });

  it('proof (b) counts a fee-bumped record by its inner transaction', async () => {
    // Another transaction of the organizer in the slot, wrapped in a fee bump by a sponsor: it holds the slot.
    const { w, organizer, p, sequence, states } = await reserved();
    const sponsor = Keypair.random();
    const inner = payment({ from: organizer.publicKey(), to: Keypair.random().publicKey(), stroops: 1n, sequence, signer: organizer });
    const bump = TransactionBuilder.buildFeeBumpTransaction(sponsor, '200', inner, NETWORK);
    bump.sign(sponsor);
    w.ledger.land(bump);
    w.time.now = T0 + 20_000;
    expect((await w.check(p)).body.attempt).toBeNull();
    expect(states()).toEqual(['EXPIRED']);

    // The reserved payment itself, wrapped in a fee bump and not yet found by its hash: it is the payment, not a rival.
    const own = await reserved();
    const signed = own.w.decode(own.first.body.xdr);
    signed.sign(own.organizer);
    const wrapped = TransactionBuilder.buildFeeBumpTransaction(sponsor, '200', signed, NETWORK);
    wrapped.sign(sponsor);
    const landed = own.w.ledger.land(wrapped);
    own.w.ledger.faults.set('transaction', () => null); // the lookup by hash still says "not found"
    own.w.time.now = T0 + 20_000;
    const check = await own.w.check(own.p);
    expect([check.status, check.body.recorded, check.body.attempt]).toEqual([200, 1, null]);
    expect(own.states()).toEqual(['VERIFIED']);
    expect(own.w.memory.deposits(own.p.eventId).map((d) => [d.txHash, d.ledger])).toEqual([[own.first.body.attempt.txHash, landed.ledger]]);
  });

  it('an account answer that does not name its ledger, or names one whose close time cannot be read, releases nothing and expires nothing', async () => {
    const damaged: Array<[string, (w: Awaited<ReturnType<typeof reserved>>['w']) => void]> = [
      ['the account answer comes without the header that names its ledger', (w) => { w.ledger.chain.namesItsLedger = false; }],
      ['the named ledger is not held by this Horizon (404)', (w) => { w.ledger.chain.holdsLedgers = false; }],
      ['the named ledger cannot be read (503)', (w) => { w.ledger.faults.set('ledger', timeout); }],
      ['the named ledger has no close time', (w) => { w.ledger.faults.set('ledger', (n: number) => ({ sequence: n, paging_token: '1' })); }],
      ['the named ledger has an unreadable close time', (w) => { w.ledger.faults.set('ledger', (n: number) => ({ sequence: n, closed_at: 'soon', paging_token: '1' })); }],
      ['the answer is for another ledger than the one named', (w) => { w.ledger.faults.set('ledger', (n: number) => w.ledger.ledgerJson(n - 1, LIMIT + 30_000)); }],
    ];
    for (const [what, damage] of damaged) {
      const { w, states, laterDevice } = await reserved();
      damage(w); // the next ledger to close is the one the account answer will name
      const answer = await laterDevice();
      expect([what, answer.status, answer.body.error]).toEqual([what, 502, 'horizon_unavailable']);
      nothingReleased(answer);
      expect([what, states()]).toEqual([what, ['PREPARED']]);
    }
  });
});
