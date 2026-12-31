import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { distribution, fixture, network, owner, payment } from './helpers/funding-sim.js';
import { clearReservationsForDelete } from '../lib/deposit-attempt.js';

// Deleting a draft that has a deposit reservation (EventDepositAttempt). The reservation's foreign key
// keeps its project's ledger row, so the delete route has to know the reservation: it settles an
// unresolved one from the ledger first, refuses while a payment may still arrive or has reached the
// ledger, and removes only reservations that expired (never landed, nothing moved).
// The real qr routes, verification and library run on the in-memory database of the funding tests;
// Horizon is faked at the fetch level.

type World = ReturnType<typeof fixture>;
const LIMIT = Date.parse('2030-04-01T12:02:00Z'); // the reservation's time limit

/** A reservation of this project, as prepare stores it. Returns its row. */
function reserve(f: World, state: 'PREPARED' | 'VERIFIED' | 'FAILED' | 'EXPIRED', txHash = randomBytes(32).toString('hex')) {
  const row = {
    id: 'c' + randomBytes(12).toString('hex'), eventId: f.event.id, ownerWallet: owner, network, route: 'XLM', kind: 'DEPOSIT', conversionId: null,
    keyHash: createHash('sha256').update('window-A-key').digest('hex'), txHash, unsignedXdr: 'the unsigned payment',
    sequence: 101n, amountAtomic: 50_000_000n, feeAtomic: 100n, validUntil: new Date(LIMIT), state,
    resultCode: null, feeChargedAtomic: null, ledger: null, createdAt: new Date(LIMIT - 120_000),
    resolvedAt: state === 'PREPARED' ? null : new Date(LIMIT),
  };
  f.attempts.push(row);
  return row;
}

/**
 * Horizon also answering the organizer's account as of ledger 900, which closed at this time: its sequence
 * number is still below the reservation's (the slot is unused). The transaction lookups stay the fixture's.
 */
function slotUnusedAsOfLedgerClosedAt(f: World, closedAtMs: number, asked: string[] = []) {
  const read = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async (url: string) => {
    const { pathname, search } = new URL(url);
    asked.push(pathname + search);
    if (pathname === '/accounts/' + owner) {
      return Response.json(
        { id: owner, account_id: owner, sequence: '100', subentry_count: 0, balances: [{ asset_type: 'native', balance: '100.0000000' }] },
        { headers: { 'Latest-Ledger': '900' } }
      );
    }
    if (pathname === '/ledgers/900') return Response.json({ sequence: 900, closed_at: new Date(closedAtMs).toISOString(), paging_token: '3865470566400' });
    return read(url);
  });
  return asked;
}

describe('deleting a draft that has a deposit reservation', () => {
  it('a draft with an EXPIRED reservation is deleted and its reservation rows are gone', async () => {
    const f = fixture();
    reserve(f, 'EXPIRED');
    reserve(f, 'EXPIRED');
    const result = await f.remove();
    expect([result.status, result.body]).toEqual([200, { deleted: true, projectId: f.project.id }]);
    expect(f.state.deleted).toBe(true);
    expect(f.attempts).toEqual([]);
  });

  it('with a PREPARED one it is refused with payment_in_progress and nothing is deleted', async () => {
    const f = fixture();
    const reservation = reserve(f, 'PREPARED');
    const asked = slotUnusedAsOfLedgerClosedAt(f, LIMIT - 60_000); // the ledger has not passed its time limit
    const result = await f.remove();
    expect(result.status).toBe(409);
    expect(result.body).toEqual({
      error: 'project_not_deletable',
      reason: 'payment_in_progress',
      message: 'This project cannot be deleted. A payment for it may still be on its way; try again in a few minutes.',
    });
    expect(f.state.deleted).toBe(false);
    expect(f.attempts.map((row) => [row.id, row.state])).toEqual([[reservation.id, 'PREPARED']]);
    // The ledger was asked what became of it before anything was decided: its hash, then the account with the ledger that answer names.
    expect(asked.slice(0, 3)).toEqual(['/transactions/' + reservation.txHash, '/accounts/' + owner, '/ledgers/900']);
  });

  it('with a FAILED one it is refused with has_money_history and nothing is deleted', async () => {
    const f = fixture();
    const reservation = reserve(f, 'FAILED');
    reserve(f, 'EXPIRED');
    const result = await f.remove();
    expect(result.status).toBe(409);
    expect(result.body).toEqual({
      error: 'project_not_deletable',
      reason: 'has_money_history',
      message: 'This project cannot be deleted. A payment for it reached the ledger.',
    });
    expect(f.state.deleted).toBe(false);
    expect(f.attempts.map((row) => row.state)).toEqual(['FAILED', 'EXPIRED']); // not even the expired one is removed
    expect(f.attempts[0].id).toBe(reservation.id);
  });

  it('a PREPARED reservation whose transaction has in fact landed is settled by the pre-check and the delete is refused as funded, as today', async () => {
    const f = fixture();
    const landed = payment(100, f.event.depositMemo); // the owner signed and paid it; the hash was never posted
    f.history.unshift(landed);
    const reservation = reserve(f, 'PREPARED', landed.hash);
    const result = await f.remove();
    expect(result.status).toBe(409);
    expect(result.body).toMatchObject({ error: 'project_not_deletable', reason: 'funded' });
    expect(f.state.deleted).toBe(false);
    expect(f.attempts.map((row) => [row.id, row.state, row.ledger])).toEqual([[reservation.id, 'VERIFIED', landed.ledger]]);
    expect(f.deposits.map((deposit) => [deposit.txHash, deposit.amountAtomic])).toEqual([[landed.hash, 50_000_000n]]);
    expect(f.event.fundedAtomic).toBe(50_000_000n);
  });

  it('a PREPARED reservation whose time limit has passed on the ledger is settled as EXPIRED by the pre-check, and the draft is deleted', async () => {
    const f = fixture();
    const reservation = reserve(f, 'PREPARED');
    const asked = slotUnusedAsOfLedgerClosedAt(f, LIMIT + 6_000);
    const result = await f.remove();
    expect([result.status, result.body]).toEqual([200, { deleted: true, projectId: f.project.id }]);
    expect(f.state.deleted).toBe(true);
    expect(f.attempts).toEqual([]);
    expect(asked.slice(0, 3)).toEqual(['/transactions/' + reservation.txHash, '/accounts/' + owner, '/ledgers/900']);
  });

  it("a PREPARED reservation whose payment a lagging Horizon does not show is not called over by the pre-check, whatever the newest ledger says: the draft is kept", async () => {
    const f = fixture();
    const reservation = reserve(f, 'PREPARED'); // its payment was applied; this Horizon's lookup and history do not show it yet
    const ledgerAt = (sequence: number, closedAtMs: number) => ({ sequence, closed_at: new Date(closedAtMs).toISOString().replace('.000Z', 'Z'), paging_token: String(BigInt(sequence) << 32n) });
    const read = f.fetcher.getMockImplementation()!;
    f.fetcher.mockImplementation(async (url: string) => {
      const { pathname } = new URL(url);
      // A fresh instance answers the newest ledger (well past the time limit) and the account: its sequence number is used.
      if (pathname === '/ledgers') return Response.json({ _embedded: { records: [ledgerAt(901, LIMIT + 30_000)] } });
      if (pathname === '/ledgers/901') return Response.json(ledgerAt(901, LIMIT + 30_000));
      if (pathname === '/accounts/' + owner) {
        return Response.json(
          { id: owner, account_id: owner, sequence: reservation.sequence.toString(), subentry_count: 0, balances: [{ asset_type: 'native', balance: '100.0000000' }] },
          { headers: { 'Latest-Ledger': '901' } }
        );
      }
      if (pathname === '/accounts/' + owner + '/transactions') return Response.json({ _embedded: { records: [] } });
      return read(url); // the hash: 404; the distribution account's recent payments: none
    });
    const result = await f.remove();
    expect([result.status, result.body.error, result.body.reason]).toEqual([409, 'project_not_deletable', 'payment_in_progress']);
    expect(f.state.deleted).toBe(false);
    expect(f.attempts.map((row) => [row.id, row.state])).toEqual([[reservation.id, 'PREPARED']]);
  });

  it('fails closed with 502 when the ledger cannot say what became of the reservation', async () => {
    const f = fixture();
    reserve(f, 'PREPARED'); // the fixture's Horizon answers the account without naming the ledger it reflects
    const result = await f.remove();
    expect([result.status, result.body.error]).toEqual([502, 'horizon_unavailable']);
    expect(f.state.deleted).toBe(false);
    expect(f.attempts.map((row) => row.state)).toEqual(['PREPARED']);
  });

  it('a draft with no reservation deletes exactly as today', async () => {
    const f = fixture();
    const asked = slotUnusedAsOfLedgerClosedAt(f, LIMIT);
    const result = await f.remove();
    expect([result.status, result.body]).toEqual([200, { deleted: true, projectId: f.project.id }]);
    expect(f.state.deleted).toBe(true);
    // One read of the ledger, the same as before: the distribution account's recent payments.
    expect(asked).toEqual(['/accounts/' + distribution.publicKey() + '/transactions?order=desc&limit=200&include_failed=true']);
  });
});

describe('which reservations hold a draft and which are removed with it', () => {
  type State = 'PREPARED' | 'VERIFIED' | 'FAILED' | 'EXPIRED';
  const decide = async (states: State[]) => {
    const f = fixture();
    states.forEach((state) => reserve(f, state));
    const held = await clearReservationsForDelete(f.client as never, f.event.id);
    return [held, f.attempts.map((row) => row.state)];
  };

  it('a payment that may still arrive holds it, before anything else', async () => {
    expect(await decide(['PREPARED'])).toEqual(['payment_in_progress', ['PREPARED']]);
    expect(await decide(['EXPIRED', 'FAILED', 'PREPARED'])).toEqual(['payment_in_progress', ['EXPIRED', 'FAILED', 'PREPARED']]);
  });

  it('a payment that reached the ledger, paid or failed, holds it', async () => {
    expect(await decide(['FAILED'])).toEqual(['has_money_history', ['FAILED']]);
    expect(await decide(['VERIFIED'])).toEqual(['has_money_history', ['VERIFIED']]);
    expect(await decide(['EXPIRED', 'VERIFIED', 'EXPIRED'])).toEqual(['has_money_history', ['EXPIRED', 'VERIFIED', 'EXPIRED']]);
  });

  it('only reservations that expired are removed, and only when nothing holds the draft', async () => {
    expect(await decide([])).toEqual([null, []]);
    expect(await decide(['EXPIRED'])).toEqual([null, []]);
    expect(await decide(['EXPIRED', 'EXPIRED', 'EXPIRED'])).toEqual([null, []]);
  });

  it('removes only reservations that are EXPIRED when it deletes: one whose payment was recorded between its read and its delete is left in place', async () => {
    const f = fixture();
    reserve(f, 'EXPIRED');
    const seenAfterAll = reserve(f, 'EXPIRED');
    const model = (f.client as unknown as { eventDepositAttempt: { findMany: (args: unknown) => Promise<unknown[]> } }).eventDepositAttempt;
    const findMany = model.findMany;
    // Right after the read, the payment of the second one is recorded: the trigger makes it VERIFIED.
    model.findMany = async (args) => {
      const rows = await findMany(args);
      seenAfterAll.state = 'VERIFIED';
      return rows;
    };
    expect(await clearReservationsForDelete(f.client as never, f.event.id)).toBeNull();
    // It stays, and on PostgreSQL its foreign key then refuses the delete of the event row.
    expect(f.attempts.map((row) => [row.id, row.state])).toEqual([[seenAfterAll.id, 'VERIFIED']]);
  });

  it("leaves another project's reservations alone", async () => {
    const f = fixture();
    reserve(f, 'EXPIRED');
    reserve(f, 'PREPARED').eventId = 'another-event';
    expect(await clearReservationsForDelete(f.client as never, f.event.id)).toBeNull();
    expect(f.attempts.map((row) => [row.eventId, row.state])).toEqual([['another-event', 'PREPARED']]);
  });
});
