import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import { NETWORK, T0, XLM, conversionWorld, distribution } from './helpers/conversion-sim.js';
import { payment, sha256 } from './helpers/deposit-attempt-sim.js';
import { clearReservationsForDelete, kindReaders } from '../lib/deposit-attempt.js';
import { HorizonUnavailableError, loadFunding } from '../lib/funding.js';
import { ledgerTransaction } from '../lib/deposit-history.js';

// deposit-attempt.ts was written for one kind of transaction and now carries two. Every reader of a
// PREPARED row must ask its kind, and a missed branch must fail closed: a conversion is never verified
// or recorded as a deposit, never released by the deposit's prepare, never reported as the page's own
// payment, and it holds or leaves a draft exactly as a deposit's row does. One test for each reader,
// and the pin that the conversion's own code has no way to record a deposit.

const lib = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib');
const noTransaction = (body: Record<string, unknown>) => {
  expect(Object.keys(body)).not.toContain('xdr');
  expect(JSON.stringify(body)).not.toMatch(/AAAA[A-Za-z0-9+/=]{40,}/);
};

/** A prepared conversion, and its row as the database holds it. */
async function preparedConversion(options: Parameters<typeof conversionWorld>[0] = {}) {
  const w = conversionWorld(options);
  const attempt = await w.quoted();
  const { body, tx } = await w.prepared(attempt.id, 'window-A-key');
  const row = () => w.db.attempts().find((a) => a.kind === 'CONVERSION')!;
  return { w, attempt, body, tx, row };
}

/**
 * A row that says CONVERSION but whose bytes and hash are a perfectly valid deposit of the project, by
 * this very window: the worst case for a reader that forgets to ask the kind.
 */
async function conversionRowHoldingADeposit() {
  const { w, attempt, row } = await preparedConversion();
  const deposit = payment({ from: w.owner, to: distribution.publicKey(), memo: w.project.memo, stroops: XLM(6), maxTime: T0 / 1000 + 120, sequence: '4294967297' });
  Object.assign(row(), { txHash: deposit.hash().toString('hex'), unsignedXdr: deposit.toXDR(), keyHash: sha256('window-A-key'), validUntil: new Date(T0 + 120_000) });
  const context = { networkPassphrase: NETWORK, distributionAddress: distribution.publicKey(), ownerWallet: w.owner, memo: w.project.memo };
  const input = {
    project: { id: w.project.projectId, ownerWallet: w.owner, createdAt: w.project.createdAt }, eventId: w.project.eventId,
    distributionAddress: distribution.publicKey(), idempotencyKey: 'window-A-key', expectedDueAtomic: XLM(6),
  };
  const means = { db: w.db.client, horizon: w.horizon.reader, clock: () => w.time.now, lookIntervalMs: 0, heldLookupIntervalMs: 0 };
  return { w, attempt, row, deposit, context, input, means };
}

describe('a conversion never credits', () => {
  it('nothing in the conversion\'s own code imports, names or can reach a function that records a deposit', () => {
    const forbidden = /\b(recordDeposit|verifyDeposit|scanDeposits|reconcileDeposits|examine|recordHolder)\b/;
    for (const file of ['studio-conversion.ts', 'studio-conversion-ledger.ts', 'conversion-settle.ts']) {
      const code = readFileSync(join(lib, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect([file, forbidden.test(code)]).toEqual([file, false]);
      // What each takes from the funding ledger is on this list, and nothing on it writes a deposit.
      const fromFunding = [...code.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\/funding\.js'/g)].flatMap((m) => m[1].split(',').map((name) => name.replace(/\btype\b/, '').trim()).filter(Boolean));
      const allowed = ['HorizonUnavailableError', 'parseStroops', 'distributionAddress', 'loadFunding', 'lockEventForSpend', 'Db', 'Funding'];
      expect([file, fromFunding.filter((name) => !allowed.includes(name))]).toEqual([file, []]);
    }
    // conversion-settle.ts, which the reservation calls for a conversion's row, imports neither the reservation nor the conversion's requests.
    const settle = readFileSync(join(lib, 'conversion-settle.ts'), 'utf8');
    expect(settle).not.toMatch(/from\s*'\.\/(deposit-attempt|studio-conversion)\.js'/);
    const imports = [...settle.matchAll(/from\s*'(\.\/[^']+)'/g)].map((m) => m[1]).sort();
    expect(imports).toEqual(['./deposit-history.js', './funding.js', './studio-conversion-ledger.js']);
    // And the reservation's one recorder is still where it was: this pin is about the right name.
    expect(readFileSync(join(lib, 'deposit-attempt.ts'), 'utf8')).toMatch(/\brecordDeposit\(/);
  });

  it('a conversion that landed leaves the project\'s funding exactly as it was, whichever request settles it', async () => {
    for (const settle of ['confirm', 'deposit prepare', 'check again'] as const) {
      const { w, attempt, tx } = await preparedConversion();
      w.convert(tx);
      w.time.now = T0 + 20_000;
      if (settle === 'confirm') await w.confirm(attempt.id);
      if (settle === 'deposit prepare') await w.depositPrepare('window-B-key');
      if (settle === 'check again') expect((await w.check()).body.recorded).toBe(0);
      expect([settle, w.conversion().state, w.db.deposits().length, w.db.event(w.project.eventId).fundedAtomic]).toEqual([settle, 'CONVERTED', 0, 0n]);
      expect((await loadFunding(w.db.client, w.project.eventId)).fundedAtomic).toBe('0');
    }
  });
});

describe('each reader of a PREPARED row fails closed for a row that is not a deposit', () => {
  it('settleFound: a CONVERSION row whose transaction would pass every deposit rule is not recorded, and an unknown kind settles nothing', async () => {
    const { w, row, deposit, means } = await conversionRowHoldingADeposit();
    deposit.sign(w.ownerKeys);
    const landed = w.horizon.land(deposit);
    const found = ledgerTransaction(await w.horizon.reader.transaction(landed.hash), NETWORK);
    // Called directly: it goes to the conversion's settling, which does not recognise a payment, and nothing is written.
    const settling = kindReaders.settleFound(means.db, means.horizon, structuredClone(row()) as never, found, distribution.publicKey());
    await expect(settling).rejects.toThrow();
    await expect(settling).rejects.not.toBeInstanceOf(HorizonUnavailableError); // not "try again": it is on the ledger and is not what was released
    expect([w.db.deposits().length, w.db.event(w.project.eventId).fundedAtomic, row().state]).toEqual([0, 0n, 'PREPARED']);
    // Through the requests: the look and the held lookup answer 502 and credit nothing.
    w.time.now = T0 + 126_000;
    const answer = await w.depositPrepare('window-B-key');
    expect([answer.status, answer.body.error]).toEqual([502, 'attempt_unverifiable']);
    noTransaction(answer.body);
    expect([w.db.deposits().length, w.db.event(w.project.eventId).fundedAtomic, row().state]).toEqual([0, 0n, 'PREPARED']);
    // A kind this code does not know: never a deposit either.
    await expect(kindReaders.settleFound(means.db, means.horizon, { ...structuredClone(row()), kind: 'REFUND' } as never, found, distribution.publicKey())).rejects.toThrow();
    expect(w.db.deposits().length).toBe(0);
  });

  it('askAgain: the same key never gets a conversion\'s bytes from the deposit\'s prepare, and it reads nothing for them', async () => {
    const { w, row, context, input, means } = await conversionRowHoldingADeposit();
    w.reads();
    const direct = await kindReaders.askAgain(input, structuredClone(row()) as never, context, means as never);
    expect([direct?.status, direct?.body.error]).toEqual([409, 'funding_in_progress']);
    noTransaction(direct!.body);
    expect(w.reads().made).toEqual([]);
    // Through the request, inside the limit, with the key that prepared the row.
    const answer = await w.depositPrepare('window-A-key');
    expect([answer.status, answer.body.error, (answer.body.attempt as Record<string, unknown>).kind]).toEqual([409, 'funding_in_progress', 'CONVERSION']);
    noTransaction(answer.body);
    expect(JSON.stringify(answer.body)).not.toContain(row().txHash);
  });

  it('releaseAgain: past the limit and unproven, the same key still gets no bytes of a conversion', async () => {
    const { w, row, context, means } = await conversionRowHoldingADeposit();
    const funding = await loadFunding(w.db.client, w.project.eventId);
    const direct = kindReaders.releaseAgain(structuredClone(row()) as never, context, XLM(6), funding, 0, means.clock);
    expect([direct.status, direct.body.error]).toEqual([409, 'funding_in_progress']);
    noTransaction(direct.body);
    // The same row as a DEPOSIT would be released: the kind is what stops it.
    expect(kindReaders.releaseAgain({ ...structuredClone(row()), kind: 'DEPOSIT' } as never, context, XLM(6), funding, 0, means.clock).status).toBe(200);
    // Through the request: after the limit the look cannot prove it over, and step 3 refuses the same key.
    w.time.now = T0 + 126_000;
    w.horizon.chain.unseen.add(row().txHash);
    const answer = await w.depositPrepare('window-A-key');
    expect([answer.status, answer.body.error]).toEqual([409, 'funding_in_progress']);
    noTransaction(answer.body);
  });

  it('stillPays: a conversion\'s row never counts as the payment the project needs, whatever its bytes say', async () => {
    const { row, context } = await conversionRowHoldingADeposit();
    expect(kindReaders.stillPays(structuredClone(row()) as never, context, XLM(6))).toBe(false);
    expect(kindReaders.stillPays({ ...structuredClone(row()), kind: 'DEPOSIT' } as never, context, XLM(6))).toBe(true);
  });

  it('lookUpHeld: a conversion found on the ledger is settled as a conversion and is not answered as a deposit that was recorded', async () => {
    // Converted: no "nothing_due" or "funding_changed" with recorded; the request goes on to its own deposit.
    const done = await preparedConversion({ paced: true });
    done.w.convert(done.tx);
    done.w.time.now = T0 + 20_000; // inside the conversion's limit; the quote's look was 20 seconds ago
    const deposit = await done.w.depositPrepare('window-B-key');
    expect(deposit.status).toBe(200);
    expect(deposit.body.attempt).toMatchObject({ kind: 'DEPOSIT', route: 'USDC' });
    expect(done.w.db.attempts().map((a) => [a.kind, a.state, a.conversionId])).toEqual([
      ['CONVERSION', 'VERIFIED', done.attempt.id], ['DEPOSIT', 'PREPARED', done.attempt.id],
    ]);
    expect([done.w.conversion().state, done.w.db.deposits().length]).toEqual(['CONVERTED', 0]);

    // Failed: FAILED with its fee; the deposit that follows is a plain XLM one.
    const failed = await preparedConversion({ paced: true });
    failed.w.convert(failed.tx, 'too_few_offers');
    failed.w.time.now = T0 + 20_000;
    const plain = await failed.w.depositPrepare('window-B-key');
    expect([plain.status, (plain.body.attempt as Record<string, unknown>).route]).toEqual([200, 'XLM']);
    expect(failed.w.db.attempts().map((a) => [a.kind, a.state, a.feeChargedAtomic])).toEqual([['CONVERSION', 'FAILED', 100n], ['DEPOSIT', 'PREPARED', null]]);
    expect(failed.w.conversion()).toMatchObject({ state: 'FAILED', failureCode: 'op_too_few_offers', feeChargedAtomic: 100n });

    // A conversion that is found changes nothing that is due, so nothing is answered from the amount due at that
    // point: the request goes on to its look. Here the page asks for 4 XLM because the organizer has just paid 2
    // by hand; the look records those 2, and the deposit for the remaining 4 is prepared.
    const partly = await preparedConversion();
    partly.w.convert(partly.tx);
    const byHand = partly.w.payByHand(XLM(2), { closedAtMs: T0 + 12_000 });
    partly.w.time.now = T0 + 20_000;
    const rest = await partly.w.depositPrepare('window-B-key', XLM(4));
    expect([rest.status, rest.body.error, (rest.body.attempt as Record<string, unknown> | undefined)?.amountAtomic]).toEqual([200, undefined, '40000000']);
    expect(partly.w.db.deposits().map((d) => [d.txHash, d.amountAtomic])).toEqual([[byHand.hash, XLM(2)]]);

    // Not found: funding_in_progress naming a conversion, nothing settled, one read.
    const waiting = await preparedConversion({ paced: true });
    waiting.w.reads();
    waiting.w.time.now = T0 + 20_000;
    const held = await waiting.w.depositPrepare('window-B-key');
    expect([held.status, held.body.error, (held.body.attempt as Record<string, unknown>).kind]).toEqual([409, 'funding_in_progress', 'CONVERSION']);
    expect(String(held.body.message)).toMatch(/conversion/i);
    expect(waiting.w.reads().made).toEqual(['transaction']);
    expect([waiting.row().state, waiting.w.conversion().state]).toEqual(['PREPARED', 'PREPARED']);
  });

  it('the reconcile answer: a conversion is reported with its kind, never as the asking window\'s own payment and never with its hash', async () => {
    const { w, body } = await preparedConversion();
    for (const key of ['window-A-key', 'window-B-key', undefined]) {
      const answer = await w.check(key);
      expect(answer.status).toBe(200);
      expect(answer.body.attempt).toEqual({
        kind: 'CONVERSION', route: 'USDC', state: 'PREPARED', amountAtomic: '60000000', validUntil: body.attempt.validUntil, mine: false, pastLimit: false,
      });
      expect(JSON.stringify(answer.body)).not.toContain(body.attempt.txHash);
      noTransaction(answer.body);
    }
  });

  it('clearReservationsForDelete (R-2): one rule for both kinds, and "over" means proven over, not past the limit by the clock', async () => {
    for (const kind of ['CONVERSION', 'DEPOSIT'] as const) {
      const make = async () => {
        const w = conversionWorld();
        if (kind === 'CONVERSION') {
          const attempt = await w.quoted();
          const { tx } = await w.prepared(attempt.id);
          return { w, tx, land: (outcome: 'success' | 'failed') => w.convert(tx, outcome === 'success' ? 'success' : 'over_sendmax'), settle: () => w.confirm(attempt.id, 'window-A-key') };
        }
        const deposit = await w.depositPrepare('window-A-key');
        const tx = TransactionBuilder.fromXDR(deposit.body.xdr as string, NETWORK) as Transaction;
        return { w, tx, land: (outcome: 'success' | 'failed') => w.pay(deposit.body.xdr as string, { successful: outcome === 'success' }), settle: () => w.check() };
      };
      const clear = (w: ReturnType<typeof conversionWorld>) => clearReservationsForDelete(w.db.client, w.project.eventId);
      const rows = (w: ReturnType<typeof conversionWorld>) => w.db.attempts().map((a) => [a.kind, a.state]);

      // PREPARED, also long past its time limit by the server's clock with no ledger to prove it: the draft stays.
      const prepared = await make();
      prepared.w.time.now = T0 + 3_600_000;
      expect([kind, await clear(prepared.w), rows(prepared.w)]).toEqual([kind, 'payment_in_progress', [[kind, 'PREPARED']]]);

      // It landed: money history.
      const landed = await make();
      landed.land('success');
      landed.w.time.now = T0 + 20_000;
      await landed.settle();
      expect([kind, await clear(landed.w), rows(landed.w)]).toEqual([kind, 'has_money_history', [[kind, 'VERIFIED']]]);

      // It failed on the ledger and its fee was charged: money history too.
      const failed = await make();
      failed.land('failed');
      failed.w.time.now = T0 + 20_000;
      await failed.settle();
      expect([kind, await clear(failed.w), rows(failed.w)]).toEqual([kind, 'has_money_history', [[kind, 'FAILED']]]);
      expect(failed.w.db.attempts()[0].feeChargedAtomic).toBe(100n);

      // Proven over by the ledger: its row goes with the draft, and so do the quotes that never moved anything.
      const over = await make();
      const limit = over.w.db.attempts()[0].validUntil.getTime();
      over.w.horizon.closeLedger(limit + 6_000);
      over.w.time.now = limit + 7_000;
      await over.settle();
      expect(rows(over.w)).toEqual([[kind, 'EXPIRED']]);
      expect([kind, await clear(over.w), rows(over.w), over.w.db.conversions().length, over.w.db.quoteReplies().length]).toEqual([kind, null, [], 0, 0]);
      over.w.db.deleteDraft(over.w.project.projectId); // and the ledger row can go: nothing refers to it
    }
  });

  it('a draft with only an unsigned quote is deleted with it', async () => {
    const w = conversionWorld();
    await w.quoted();
    expect([w.db.conversions().length, w.db.quoteReplies().length]).toEqual([1, 1]);
    expect(await clearReservationsForDelete(w.db.client, w.project.eventId)).toBeNull();
    expect([w.db.conversions().length, w.db.quoteReplies().length]).toEqual([0, 0]);
  });
});
