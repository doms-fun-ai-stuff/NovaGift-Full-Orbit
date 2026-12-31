import { describe, expect, it } from 'vitest';
import type request from 'supertest';
import { Account, Asset, Keypair, Memo, MuxedAccount, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { MINUTE, NETWORK, T0, XLM, acceptance, distribution, type AcceptanceProject } from './helpers/deposit-acceptance.js';
import { payment, xlmText } from './helpers/deposit-attempt-sim.js';

// A payment is built on the account as it was read at the start of its request. Until the request
// reserves it, another project of the same wallet can reserve the same sequence number, be paid and be
// settled: then nothing is PREPARED any more, neither of the two unique indexes refuses, and the page is
// handed a transaction the ledger can only answer with tx_bad_seq.
//
// So a reservation whose sequence number is not above the highest one that any settled attempt of this
// wallet used on this network (landed or failed) is not stored. The request then starts again, once, from
// the account read. The real routes and the production reader, over a simulated ledger.

/** Two projects (or more) of one wallet, all needing 6 XLM. */
function world(options: Parameters<typeof acceptance>[0] = {}) {
  const w = acceptance(options);
  const organizer = w.wallet();
  const project = (minutesAgo = 60) => w.project(organizer, { createdAt: new Date(T0 - minutesAgo * MINUTE) });
  const slow = project();
  /** Another project of the wallet is prepared, its payment reaches the ledger, and it is settled there. */
  const useSequence = async (successful = true, p = project()) => {
    const answer = await w.prepare(p, 'device-2-key', XLM(6));
    expect(answer.status).toBe(200);
    const tx = w.decode(answer.body.xdr);
    tx.sign(organizer);
    w.ledger.land(tx, { successful });
    w.time.now += 16_000; // its own look a moment ago does not hold its Check again back
    expect((await w.check(p)).body.attempt).toBeNull();
    expect(w.memory.attempts(p.eventId).map((a) => a.state)).toEqual([successful ? 'VERIFIED' : 'FAILED']);
    return BigInt(tx.sequence);
  };
  /** Runs these once each, one per fee read of the slow request: its last read, after its account answer and its look. */
  const duringTheFeeRead = (...steps: Array<() => Promise<unknown>>) => {
    const next = () => {
      const step = steps.shift();
      if (!step) return;
      w.ledger.before.set('feeStats', async () => {
        w.ledger.before.delete('feeStats');
        await step();
        next();
      });
    };
    next();
  };
  const accountSequence = () => BigInt(w.ledger.chain.accounts.get(organizer.publicKey())!.sequence as string);
  const rowsOf = (p: AcceptanceProject) => w.memory.attempts(p.eventId).map((a) => [a.state, a.sequence]);
  return { w, organizer, slow, project, useSequence, duringTheFeeRead, accountSequence, rowsOf };
}
const nothingReleased = (answer: request.Response) => {
  expect(answer.status).not.toBe(200);
  expect(Object.keys(answer.body)).not.toContain('xdr');
};

describe('a sequence number that a settled attempt of the wallet already used is never reserved', () => {
  it.each([['landed', true], ['failed on the ledger', false]])('another project\'s payment %s while this request read the ledger: it starts again from the account, once, and its payment can be applied', async (_what, successful) => {
    const { w, organizer, slow, useSequence, duringTheFeeRead, accountSequence, rowsOf } = world();
    let used = 0n;
    duringTheFeeRead(async () => { used = await useSequence(successful); });
    const answer = await w.prepare(slow, 'device-1-key', XLM(6));
    expect(used).toBeGreaterThan(0n);
    expect(answer.status).toBe(200);
    const tx = w.decode(answer.body.xdr);
    expect(BigInt(tx.sequence)).toBe(used + 1n);
    expect(accountSequence()).toBe(used); // the very next number: the ledger can apply it
    expect(rowsOf(slow)).toEqual([['PREPARED', used + 1n]]); // one reservation, and none of the first round
    tx.sign(organizer);
    w.ledger.land(tx);
    w.time.now += 16_000;
    expect((await w.check(slow)).body).toMatchObject({ recorded: 1, attempt: null });
  });

  it('settled at the very moment of the insert, when it is no longer in the way and no earlier check has seen it: not reserved either', async () => {
    const { w, slow, project, rowsOf } = world();
    const p = project();
    const table = w.memory.client.eventDepositAttempt as unknown as { create: (args: unknown) => Promise<unknown> };
    const create = table.create;
    let used = 0n;
    table.create = async (args) => {
      table.create = create;
      const other = await w.prepare(p, 'device-2-key', XLM(6));
      used = BigInt(w.decode(other.body.xdr).sequence);
      w.pay(p, other.body.xdr);
      await w.check(p);
      return create(args);
    };
    // The slow request's own transaction is open meanwhile, so its rollback would undo the other project's rows too
    // in this in-memory database (deposit-attempt.db.test.ts asks the same of PostgreSQL). What counts is the number.
    const answer = await w.prepare(slow, 'device-1-key', XLM(6));
    expect(used).toBeGreaterThan(0n);
    expect(answer.status).toBe(200);
    expect(BigInt(w.decode(answer.body.xdr).sequence)).toBe(used + 1n);
    expect(rowsOf(slow)).toEqual([['PREPARED', used + 1n]]);
  });

  it('the account answer is the same again (a server that lags): refused as an answer that proves nothing, after that one read, and nothing is reserved', async () => {
    const { w, organizer, slow, useSequence, duringTheFeeRead, rowsOf } = world();
    const before = { sequence: w.ledger.chain.accounts.get(organizer.publicKey())!.sequence as string, ledger: w.ledger.chain.ledger };
    duringTheFeeRead(async () => {
      await useSequence();
      w.ledger.chain.staleAccounts.set(organizer.publicKey(), before);
      w.ledger.forget();
    });
    const answer = await w.prepare(slow, 'device-1-key', XLM(6));
    expect([answer.status, answer.body.error]).toEqual([502, 'horizon_unavailable']);
    nothingReleased(answer);
    expect(rowsOf(slow)).toEqual([]);
    expect(w.ledger.calls.map((c) => c.method)).toEqual(['account']);
  });

  it('it happens once more in the second round: no third one; the page is told to check again in a moment', async () => {
    const { w, slow, useSequence, duringTheFeeRead, rowsOf } = world();
    duringTheFeeRead(() => useSequence(), () => useSequence());
    const answer = await w.prepare(slow, 'device-1-key', XLM(6));
    expect([answer.status, answer.body.error]).toEqual([409, 'funding_in_progress']);
    expect(answer.body.message).toMatch(/Check again in a moment\.$/);
    expect(Object.keys(answer.body)).not.toContain('attempt');
    nothingReleased(answer);
    expect(rowsOf(slow)).toEqual([]);
    expect((await w.prepare(slow, 'device-1-key', XLM(6))).status).toBe(200); // the next press
  });

  it('only what this wallet used on this network counts, and a reservation that expired used nothing', async () => {
    const { w, organizer, slow, project, rowsOf } = world();
    const elsewhere = project();
    const row = (fields: Record<string, unknown>) => ({
      eventId: elsewhere.eventId, ownerWallet: organizer.publicKey(), network: 'Test SDF Network ; September 2015', keyHash: 'k', txHash: String(Math.random()),
      unsignedXdr: 'none', sequence: 9_000_000_000_000n, amountAtomic: XLM(6), feeAtomic: 100n, validUntil: new Date(T0), state: 'VERIFIED', ...fields,
    });
    await w.memory.insertAttempt(row({ ownerWallet: w.wallet().publicKey() }));
    await w.memory.insertAttempt(row({ network: 'Public Global Stellar Network ; September 2015' }));
    await w.memory.insertAttempt(row({ state: 'EXPIRED' }));
    expect((await w.prepare(slow, 'device-1-key', XLM(6))).status).toBe(200);
    expect(rowsOf(slow).length).toBe(1);
  });
});

describe('what starting again costs', () => {
  it('with the paces of production, at once and without a new allowance: one more account read, one more page and one more fee read; the next look then waits its 15 seconds from there', async () => {
    const { w, organizer, slow, project, duringTheFeeRead } = world({ paced: true });
    w.ownPayments(organizer, 1, T0 - 50 * MINUTE);
    // The project's history has been read before, so a look is one page and the root answer.
    expect((await w.prepare(slow, 'device-1-key', XLM(5))).body.error).toBe('funding_changed');
    w.time.now += 16_000;
    duringTheFeeRead(async () => {
      const quick = project(); // paid and settled within the same second: its own window asks again
      w.pay(quick, (await w.prepare(quick, 'device-2-key', XLM(6))).body.xdr);
      expect((await w.prepare(quick, 'device-2-key', XLM(6))).body.error).toBe('nothing_due');
      w.ledger.forget();
    });
    expect((await w.prepare(slow, 'device-1-key', XLM(6))).status).toBe(200);
    const made = w.ledger.calls.map((c) => c.method);
    expect(made.filter((method) => method === 'account').length).toBe(1);
    expect(made.filter((method) => method === 'accountTransactions').length).toBe(1);
    expect(made.filter((method) => method === 'feeStats').length).toBe(1);
    expect(made.length).toBeLessThanOrEqual(5);
    w.time.now += 14_000;
    expect((await w.check(slow)).status).toBe(429);
    w.time.now += 1_000;
    expect((await w.check(slow)).status).toBe(200);
  });

  it('one request reads at most ten history pages in all: with none left it does not start again', async () => {
    const { w, organizer, slow, project, useSequence, duringTheFeeRead, rowsOf } = world();
    w.ownPayments(organizer, 1, T0 - 50 * MINUTE);
    await w.check(slow);
    w.ownPayments(organizer, 1_900, T0 - 40 * MINUTE, 10); // ten pages to the present, the last one not full
    w.time.now += 16_000;
    w.ledger.forget();
    duringTheFeeRead(() => useSequence(true, project(1)));
    const answer = await w.prepare(slow, 'device-1-key', XLM(6));
    expect([answer.status, answer.body.error]).toEqual([409, 'funding_in_progress']);
    nothingReleased(answer);
    expect(rowsOf(slow)).toEqual([]);
  }, 30_000);
});

// The same number can be used up by a payment the organizer makes by hand. It has no attempt of its own, so
// what the request itself saw on the ledger after its account answer decides: the transaction that holds an
// expired reservation's number, and the organizer's own transactions in the history its look read.
describe('a sequence number that this request\'s own look saw used on the ledger is never reserved', () => {
  /** The organizer pays by hand with the account's next sequence number. */
  const byHand = (s: ReturnType<typeof world>, to: string, memo?: string) =>
    s.w.ledger.land(payment({ from: s.organizer.publicKey(), to, memo, sequence: (s.accountSequence() + 1n).toString(), signer: s.organizer }));
  /** Another project of the wallet, whose prepared payment was left unsigned until after its time limit. */
  const abandoned = async (s: ReturnType<typeof world>) => {
    const p = s.project();
    expect((await s.w.prepare(p, 'device-2-key', XLM(6))).status).toBe(200);
    s.w.time.now = T0 + 127_000;
    return p;
  };
  /** Once, before this kind of read is answered. */
  const once = (s: ReturnType<typeof world>, method: Parameters<typeof s.w.ledger.before.set>[0], step: () => unknown) =>
    s.w.ledger.before.set(method, async () => {
      s.w.ledger.before.delete(method);
      await step();
    });
  /** The released payment carries the account's next number, and the ledger applies it. */
  const applied = async (s: ReturnType<typeof world>, answer: request.Response) => {
    expect(answer.status).toBe(200);
    const tx = s.w.decode(answer.body.xdr);
    expect(BigInt(tx.sequence)).toBe(s.accountSequence() + 1n);
    expect(s.rowsOf(s.slow)).toEqual([['PREPARED', BigInt(tx.sequence)]]);
    tx.sign(s.organizer);
    s.w.ledger.land(tx);
    s.w.time.now += 16_000;
    expect((await s.w.check(s.slow)).body).toMatchObject({ recorded: 1, attempt: null });
  };
  /** How often the organizer's own account was read (the funding answer reads the distribution account's). */
  const accountReads = (s: ReturnType<typeof world>) =>
    s.w.ledger.calls.filter((c) => c.method === 'account' && c.args[0] === s.organizer.publicKey()).length;

  it('a payment by hand took the number of another project\'s expired reservation, after this request read the account: recorded there, and this payment is built on the next number', async () => {
    const s = world();
    const p = await abandoned(s);
    once(s, 'transaction', () => { byHand(s, distribution.publicKey(), p.memo); });
    const answer = await s.w.prepare(s.slow, 'device-1-key', XLM(6));
    expect(s.rowsOf(p)).toEqual([['EXPIRED', s.accountSequence()]]);
    expect(s.w.memory.event(p.eventId).fundedAtomic).toBe(XLM(6));
    await applied(s, answer);
  });

  it('the holder of an expired reservation\'s number failed on the ledger, so the history lists it nowhere else: the next number all the same', async () => {
    const s = world();
    const p = await abandoned(s);
    once(s, 'transaction', () => {
      s.w.ledger.land(payment({ from: s.organizer.publicKey(), to: distribution.publicKey(), memo: p.memo, sequence: (s.accountSequence() + 1n).toString(), signer: s.organizer }), { successful: false });
    });
    await applied(s, await s.w.prepare(s.slow, 'device-1-key', XLM(6)));
  });

  it('another request called that reservation over meanwhile, by the unused number, and then the number was taken: what this look proved still counts', async () => {
    const s = world();
    const p = await abandoned(s);
    once(s, 'transaction', () => {
      // Proven over as unused by the other request; its row says nothing about a holder.
      Object.assign(s.w.memory.attempts(p.eventId)[0], { state: 'EXPIRED', resolvedAt: new Date(s.w.time.now) });
      s.w.ledger.land(payment({ from: s.organizer.publicKey(), to: distribution.publicKey(), memo: p.memo, sequence: (s.accountSequence() + 1n).toString(), signer: s.organizer }), { successful: false });
    });
    await applied(s, await s.w.prepare(s.slow, 'device-1-key', XLM(6)));
  });

  it('another request saw the number taken, after this one\'s look: the check under the lock finds it with the expired reservation', async () => {
    const s = world();
    s.w.ownPayments(s.organizer, 1, T0 - 50 * MINUTE);
    await s.w.check(s.slow); // its history has been read before, so the next look ends with the root answer
    const p = await abandoned(s);
    once(s, 'root', async () => { // after the history was read
      byHand(s, distribution.publicKey(), p.memo);
      expect((await s.w.check(p)).body).toMatchObject({ recorded: 1, attempt: null });
    });
    await applied(s, await s.w.prepare(s.slow, 'device-1-key', XLM(6)));
    expect(s.rowsOf(p).map(([state]) => state)).toEqual(['EXPIRED']);
  });

  it.each([
    ['for another project of the wallet', (s: ReturnType<typeof world>) => { byHand(s, distribution.publicKey(), s.project().memo); }],
    ['to somebody else', (s: ReturnType<typeof world>) => { byHand(s, Keypair.random().publicKey()); }],
    ['whose fee somebody else paid (a fee bump)', (s: ReturnType<typeof world>) => {
      const inner = payment({ from: s.organizer.publicKey(), to: Keypair.random().publicKey(), sequence: (s.accountSequence() + 1n).toString(), signer: s.organizer });
      s.w.ledger.land(TransactionBuilder.buildFeeBumpTransaction(Keypair.random(), '200', inner, NETWORK));
    }],
    ['from the wallet\'s multiplexed address', (s: ReturnType<typeof world>) => {
      const account = s.w.ledger.chain.accounts.get(s.organizer.publicKey())!;
      const tx = new TransactionBuilder(new MuxedAccount(new Account(s.organizer.publicKey(), account.sequence as string), '7'), { fee: '100', networkPassphrase: NETWORK, timebounds: { minTime: 0, maxTime: 0 } })
        .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: xlmText(1n) })).addMemo(Memo.text('lunch')).build();
      s.w.ledger.land(tx).involved.push(s.organizer.publicKey());
      account.sequence = tx.sequence;
    }],
  ])('the look finds a payment by hand %s, made after the account was read: this payment is built on the next number', async (_which, pay) => {
    for (const readBefore of [false, true]) { // a first look reads newest first, a later one forward from its position
      const s = world();
      s.w.ownPayments(s.organizer, 1, T0 - 50 * MINUTE);
      if (readBefore) await s.w.check(s.slow);
      once(s, 'accountTransactions', () => pay(s));
      await applied(s, await s.w.prepare(s.slow, 'device-1-key', XLM(6)));
    }
  });

  it('it happens once more in the second round: no third one, and nothing is reserved', async () => {
    const s = world();
    s.w.ledger.before.set('accountTransactions', () => { byHand(s, Keypair.random().publicKey()); });
    const answer = await s.w.prepare(s.slow, 'device-1-key', XLM(6));
    expect([answer.status, answer.body.error]).toEqual([409, 'funding_in_progress']);
    nothingReleased(answer);
    expect(s.rowsOf(s.slow)).toEqual([]);
    expect(accountReads(s)).toBe(2);
  });

  it('the account answer is behind the history again (a server that lags): refused as an answer that proves nothing, and nothing is reserved', async () => {
    const s = world();
    const before = { sequence: s.accountSequence().toString(), ledger: s.w.ledger.chain.ledger };
    once(s, 'accountTransactions', () => {
      byHand(s, Keypair.random().publicKey());
      s.w.ledger.chain.staleAccounts.set(s.organizer.publicKey(), before);
    });
    const answer = await s.w.prepare(s.slow, 'device-1-key', XLM(6));
    expect([answer.status, answer.body.error]).toEqual([502, 'horizon_unavailable']);
    nothingReleased(answer);
    expect(s.rowsOf(s.slow)).toEqual([]);
  });

  it('what somebody else sent the wallet used none of its numbers: one round', async () => {
    const s = world();
    once(s, 'accountTransactions', () => {
      s.w.ledger.land(payment({ from: Keypair.random().publicKey(), to: s.organizer.publicKey(), sequence: '9000000000000000000' }));
    });
    const answer = await s.w.prepare(s.slow, 'device-1-key', XLM(6));
    expect(accountReads(s)).toBe(1);
    await applied(s, answer);
  });

  it('an expired reservation whose number nobody took used none: the same number again, in one round', async () => {
    const s = world();
    const p = await abandoned(s);
    s.w.ledger.closeLedger(T0 + 126_000);
    s.w.ledger.forget();
    const answer = await s.w.prepare(s.slow, 'device-1-key', XLM(6));
    expect(s.rowsOf(p)).toEqual([['EXPIRED', s.accountSequence() + 1n]]);
    expect(accountReads(s)).toBe(2); // the request's own answer, and the proof's
    await applied(s, answer);
  });
});
