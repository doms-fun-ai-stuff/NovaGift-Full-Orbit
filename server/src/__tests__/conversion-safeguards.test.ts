import { describe, expect, it, vi } from 'vitest';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { NETWORK, T0, XLM, clock, config, conversionResultXdr, conversionWorld, distribution, type ConversionWorld } from './helpers/conversion-sim.js';
import { payment } from './helpers/deposit-attempt-sim.js';
import { settleConversion } from '../lib/conversion-settle.js';
import { ledgerTransaction } from '../lib/deposit-history.js';

// One test for each safeguard of the conversion that a reviewer could take out without a test noticing.
// Each fails when that one safeguard alone is removed. (What a safeguard protects is told elsewhere: the
// flow, the paces and the two windows in studio-conversion.test.ts, the reading of a ledger record in
// studio-conversion-ledger.test.ts.)

const refused = (answer: { status: number; body: Record<string, unknown> }, status: number, error: string) => {
  expect([answer.status, answer.body.error]).toEqual([status, error]);
  expect(Object.keys(answer.body)).not.toContain('xdr');
  expect(JSON.stringify(answer.body)).not.toMatch(/AAAA[A-Za-z0-9+/=]{40,}/);
};
const NO_READ = { made: [], health: 0, paths: 0 };
const states = (w: ConversionWorld) => w.db.attempts().map((row) => [row.kind, row.state]);

/** A conversion prepared by window A. */
async function preparedWorld(options: Parameters<typeof conversionWorld>[0] = {}) {
  const w = conversionWorld(options);
  const attempt = await w.quoted('quote-key-0001');
  const { body, tx } = await w.prepared(attempt.id, 'window-A-key');
  return { w, attempt, body, tx };
}

/** One more live quote of the same project, written by hand: no request makes one beside a conversion that is not over. */
const secondQuote = (w: ConversionWorld, of: string) =>
  w.db.client.studioConversion.create({ data: {
    ...structuredClone(w.conversion(of)), id: 'the-second-quote', createdAt: new Date(), state: 'QUOTED', requestHash: 'by-hand',
    quotedAt: new Date(Date.now() + clock.offset - 1_000), expiresAt: new Date(Date.now() + clock.offset + 200_000), resolvedAt: null,
  } as never });

describe('before anything is read', () => {
  it('a prepare whose project has a converted attempt waiting for its deposit is refused from the database', async () => {
    const { w, attempt, tx } = await preparedWorld();
    w.convert(tx);
    await w.confirm(attempt.id, 'window-A-key');
    const second = await secondQuote(w, attempt.id);
    w.reads();
    const answer = await w.prepare(second.id, 'window-B-key');
    refused(answer, 409, 'conversion_awaiting_deposit');
    expect(answer.body.attempt).toMatchObject({ id: attempt.id });
    expect(w.reads()).toEqual(NO_READ);
  });
});

describe('after the look, before the price', () => {
  it('a transaction past its limit that the look could not prove over still stands in the way: no price is asked for', async () => {
    const w = conversionWorld();
    expect((await w.depositPrepare('window-A-key')).status).toBe(200);
    w.time.now = T0 + 126_000; // past its limit and margin by the server's clock; no ledger has closed since
    refused(await w.quote('quote-key-0001'), 409, 'funding_in_progress');
    expect(w.reads().paths).toBe(0);
    expect(w.db.conversions().length).toBe(0);
  });

  it('a conversion that the look finds converted waits for its deposit: no price is asked for', async () => {
    const { w, attempt, tx } = await preparedWorld();
    w.convert(tx);
    w.time.now = T0 + 40_000; // past its limit and margin: the quote's own look settles it
    w.reads();
    const answer = await w.quote('quote-key-0002');
    refused(answer, 409, 'conversion_awaiting_deposit');
    expect(answer.body.attempt).toMatchObject({ id: attempt.id, state: 'CONVERTED' });
    expect(w.reads().paths).toBe(0);
  });

  it('an End during the look is told before the price is asked for', async () => {
    const w = conversionWorld();
    w.horizon.before.set('accountTransactions', () => { w.db.project(w.project.projectId).status = 'ENDED'; });
    const answer = await w.quote('quote-key-0001');
    refused(answer, 409, 'not_eligible');
    expect([answer.body.reason, w.reads().paths, w.db.conversions().length]).toEqual(['event_ended', 0, 0]);
  });

  it('an End while a first prepare reads the account is answered as what it is, not as a changed amount, and does not end the quote', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    w.horizon.before.set('accountWithLedger', () => { w.db.project(w.project.projectId).status = 'ENDED'; });
    const answer = await w.prepare(attempt.id);
    refused(answer, 409, 'not_eligible');
    expect([answer.body.reason, w.conversion().state, w.db.attempts().length]).toEqual(['event_ended', 'QUOTED', 0]);
  });
});

describe('a transaction past its limit is left to the look, which can prove it over', () => {
  it('at the quote: the reservation in the way ends, and the quote is given', async () => {
    const w = conversionWorld();
    await w.depositPrepare('window-A-key');
    w.horizon.closeLedger(T0 + 126_000);
    w.time.now = T0 + 127_000;
    expect((await w.quote('quote-key-0001')).status).toBe(201);
    expect(states(w)).toEqual([['DEPOSIT', 'EXPIRED']]);
  });

  it('at the prepare: an equal sequence number does not skip the look then, so the wallet\'s old reservation for another project ends and the conversion is prepared', async () => {
    config.STUDIO_USDC_QUOTE_SECONDS = 300;
    const w = conversionWorld();
    const other = w.db.seedProject({ ownerWallet: w.owner });
    const attempt = await w.quoted('quote-key-0001');
    expect((await w.depositPrepare('window-A-key', XLM(6), other)).status).toBe(200); // never signed
    w.horizon.closeLedger(T0 + 126_000);
    w.time.now = T0 + 127_000;
    clock.offset = 127_000;
    expect(BigInt(w.horizon.chain.accounts.get(w.owner)!.sequence as string)).toBe(w.conversion().lookSequence);
    expect((await w.prepare(attempt.id)).status).toBe(200);
    expect(states(w)).toEqual([['DEPOSIT', 'EXPIRED'], ['CONVERSION', 'PREPARED']]);
  });

  // The page of project B is told only that something is unresolved, and asks "Check again" for B.
  it.each(['DEPOSIT', 'CONVERSION'])('at "Check again" for project B: the reservation (%s) that the wallet abandoned on project A ends too, once a ledger proves it, and B can be quoted', async (kind) => {
    const w = conversionWorld({ paced: true });
    const a = w.db.seedProject({ ownerWallet: w.owner });
    if (kind === 'DEPOSIT') expect((await w.depositPrepare('window-A-key', XLM(6), a)).status).toBe(200); // never signed
    else expect((await w.prepare((await w.quoted('quote-key-0001', { target: a })).id, 'window-A-key', a)).status).toBe(200);
    const limit = +w.db.attempts(a.eventId)[0].validUntil;
    const ofA = () => w.db.attempts(a.eventId).map((row) => [row.kind, row.state]);

    // Its limit and 5 seconds are over by the server's clock, and no ledger has closed after them: nothing is proven yet.
    w.horizon.closeLedger(limit + 5_000);
    w.time.now = limit + 6_000;
    const early = await w.check('page-of-B-key');
    expect([early.status, early.body.attempt, early.body.otherProjectId, ofA()]).toEqual([200, null, a.projectId, [[kind, 'PREPARED']]]);
    expect((await w.funding()).conversion).toMatchObject({ eligible: false, reason: 'unresolved_attempt', attempt: null });

    // One second later on the ledger it is. (The look's pace is B's own: 15 seconds after the last one.)
    w.horizon.closeLedger(limit + 6_000);
    w.time.now += 15_000;
    const checked = await w.check('page-of-B-key');
    expect([checked.status, checked.body.attempt, checked.body.otherProjectId, ofA()]).toEqual([200, null, null, [[kind, 'EXPIRED']]]);
    expect((await w.funding()).conversion).toMatchObject({ eligible: true, reason: null });
    refused(await w.quote('quote-key-0002'), 429, 'look_throttled'); // the check was a look, and so is the quote's
    w.time.now += 15_000;
    expect((await w.quote('quote-key-0002')).status).toBe(201);
  });
});

describe('the bytes that are released again', () => {
  it('are the reserved transaction: stored bytes with another hash go to nobody, also not to the window that prepared them', async () => {
    const { w, attempt } = await preparedWorld();
    const row = w.db.attempts()[0];
    // Another transaction of the owner's, with the very sequence number and limit of the reserved one.
    const foreign = payment({ from: w.owner, to: distribution.publicKey(), stroops: XLM(50), sequence: String(row.sequence), maxTime: row.validUntil.getTime() / 1000 });
    row.unsignedXdr = foreign.toXDR();
    refused(await w.prepare(attempt.id, 'window-A-key'), 409, 'conversion_pending');
  });

  it('do not go out when their time runs out during the last read, by the real clock or by the business clock', async () => {
    for (const clockThatMoves of ['real', 'business'] as const) {
      const { w, attempt } = await preparedWorld();
      w.horizon.before.set('accountWithLedger', () => {
        if (clockThatMoves === 'real') w.time.now += 31_000;
        else clock.offset += 31_000;
      });
      refused(await w.prepare(attempt.id, 'window-A-key'), 409, 'quote_expired');
      clock.offset = 0;
    }
  });

  it('do not go out when the schedule changes during the last read, though the total stays the same', async () => {
    const { w, attempt } = await preparedWorld();
    w.horizon.before.set('accountWithLedger', () => { w.db.event(w.project.eventId).endAt = new Date(Date.now() + 7_200_000); });
    refused(await w.prepare(attempt.id, 'window-A-key'), 409, 'funding_changed');
  });
});

describe('what a landed transaction settles', () => {
  const landed = async (options: { successful: boolean }) => {
    const made = await preparedWorld();
    const record = made.w.convert(made.tx, options.successful ? 'success' : 'over_sendmax');
    const found = ledgerTransaction(await made.w.horizon.reader.transaction(record.hash), NETWORK);
    const settle = () => settleConversion(made.w.db.client, made.w.horizon.reader, structuredClone(made.w.db.attempts()[0]) as never, found);
    return { ...made, settle };
  };

  it('its own event\'s conversion only: a row whose conversion is another event\'s settles nothing', async () => {
    const { w, settle } = await landed({ successful: true });
    w.conversion().eventId = w.db.seedProject({ ownerWallet: w.owner }).eventId;
    await expect(settle()).rejects.toThrow();
    expect([states(w), w.conversion().state]).toEqual([[['CONVERSION', 'PREPARED']], 'PREPARED']);
  });

  it('a row of its own owner and its own network only', async () => {
    for (const other of [{ ownerWallet: Keypair.random().publicKey() }, { network: Networks.PUBLIC }]) {
      const { w } = await landed({ successful: true });
      Object.assign(w.db.attempts()[0], other);
      const found = ledgerTransaction(await w.horizon.reader.transaction(w.db.attempts()[0].txHash as string), NETWORK);
      await expect(settleConversion(w.db.client, w.horizon.reader, structuredClone(w.db.attempts()[0]) as never, found)).rejects.toThrow();
      expect(w.conversion().state).toBe('PREPARED');
    }
  });

  it('a row of kind CONVERSION only, also when a deposit\'s row names the conversion', async () => {
    const { w } = await landed({ successful: true });
    const found = ledgerTransaction(await w.horizon.reader.transaction(w.db.attempts()[0].txHash as string), NETWORK);
    const deposit = { ...structuredClone(w.db.attempts()[0]), kind: 'DEPOSIT' };
    await expect(settleConversion(w.db.client, w.horizon.reader, deposit as never, found)).rejects.toThrow();
    expect(w.conversion().state).toBe('PREPARED');
  });

  it('through the deposit after it: only a deposit of the same event funds from it', async () => {
    const { w, attempt, tx } = await preparedWorld();
    w.convert(tx);
    await w.confirm(attempt.id, 'window-A-key');
    const other = w.db.seedProject({ ownerWallet: w.owner });
    expect((await w.depositPrepare('window-B-key', XLM(6), other)).status).toBe(200);
    expect(w.db.attempts(other.eventId)[0]).toMatchObject({ kind: 'DEPOSIT', route: 'XLM', conversionId: null });
  });

  it('a failure only what is still PREPARED: a conversion proven over stays EXPIRED; a success settles it all the same', async () => {
    for (const [successful, row, conversion] of [[false, 'EXPIRED', 'EXPIRED'], [true, 'VERIFIED', 'CONVERTED']] as const) {
      const { w, settle } = await landed({ successful });
      Object.assign(w.db.attempts()[0], { state: 'EXPIRED' });
      w.conversion().state = 'EXPIRED';
      await settle();
      expect([successful, w.db.attempts()[0].state, w.conversion().state]).toEqual([successful, row, conversion]);
    }
  });

  it('through the requests: an operation record of another transaction, or with another maximum, settles nothing', async () => {
    for (const change of [{ transaction_hash: 'e'.repeat(64) }, { source_max: '1.5075001' }]) {
      const { w, attempt, tx } = await preparedWorld();
      const record = w.convert(tx) as unknown as { operations: Array<Record<string, unknown>> };
      Object.assign(record.operations[0], change);
      refused(await w.confirm(attempt.id, 'window-A-key'), 502, 'attempt_unverifiable');
      expect([states(w), w.conversion().state]).toEqual([[['CONVERSION', 'PREPARED']], 'PREPARED']);
    }
  });

  it('through the requests: a result that delivered another amount, or to another wallet, settles nothing, whatever the operation record says', async () => {
    for (const change of [(owner: string) => conversionResultXdr(owner, XLM(6) - 1n, 'success'), () => conversionResultXdr(Keypair.random().publicKey(), XLM(6), 'success')]) {
      const { w, attempt, tx } = await preparedWorld();
      (w.convert(tx) as { resultXdr: string }).resultXdr = change(w.owner);
      refused(await w.confirm(attempt.id, 'window-A-key'), 502, 'attempt_unverifiable');
      expect(w.conversion().state).toBe('PREPARED');
    }
  });
});

describe('a payment by hand that took the prepared conversion\'s sequence number', () => {
  it('ends the conversion, and is recorded once as the project\'s deposit when it is one: by the reservation\'s code, whichever request looks', async () => {
    for (const ask of ['confirm', 'check'] as const) {
      const { w, attempt } = await preparedWorld();
      const byHand = w.payByHand(XLM(6), { closedAtMs: T0 + 10_000 });
      expect(byHand.sequence).toBe(String(w.db.attempts()[0].sequence));
      w.time.now = T0 + 126_000;
      if (ask === 'confirm') expect((await w.confirm(attempt.id, 'window-A-key')).body).toMatchObject({ attempt: { state: 'EXPIRED' }, funding: { fundedAtomic: '60000000' } });
      else expect((await w.check()).body).toMatchObject({ recorded: 1, attempt: null });
      expect((await w.check()).body.recorded).toBe(0);
      expect(w.db.deposits().map((d) => [d.txHash, d.amountAtomic])).toEqual([[byHand.hash, XLM(6)]]);
      expect([states(w), w.conversion().state, w.db.event(w.project.eventId).fundedAtomic]).toEqual([[['CONVERSION', 'EXPIRED']], 'EXPIRED', XLM(6)]);
    }
  });
});

describe('a first prepare', () => {
  it('that must look again and finds the history out of reach prepares nothing', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    w.payByHand(XLM(6)); // the sequence number has moved on, so the look is not skipped
    w.horizon.faults.set('accountTransactions', () => 'gone');
    refused(await w.prepare(attempt.id), 409, 'history_unreachable');
    expect(w.db.attempts()).toEqual([]);
  });

  it('of an attempt that belongs to another project of the same organizer is refused', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    const other = w.db.seedProject({ ownerWallet: w.owner });
    refused(await w.prepare(attempt.id, 'window-A-key', other), 403, 'forbidden');
    expect([w.conversion().state, w.db.attempts().length]).toEqual(['QUOTED', 0]);
  });
});

describe('a quote', () => {
  it('is joined by a second window only when the wallet can still pay its maximum', async () => {
    const w = conversionWorld();
    await w.quoted('quote-key-0001');
    w.fundOwner('100.0000000', '0.5000000');
    refused(await w.quote('quote-key-0002'), 422, 'insufficient_usdc');
    expect(w.conversion().requestAliases).toEqual([]);
  });

  it('is not priced while a conversion that was called over turns out to have landed: that one is looked up once more, and waits for its deposit', async () => {
    const { w, attempt, tx } = await preparedWorld();
    w.convert(tx);
    Object.assign(w.db.attempts()[0], { state: 'EXPIRED' }); // called over all the same: by hand, for the proof does not do this
    w.conversion().state = 'EXPIRED';
    w.reads();
    const answer = await w.quote('quote-key-0002');
    refused(answer, 409, 'conversion_awaiting_deposit');
    expect([(answer.body.attempt as Record<string, any>).id, w.reads().paths, states(w)]).toEqual([attempt.id, 0, [['CONVERSION', 'VERIFIED']]]);
  });

  it('is looked up once more also when a quote that only ran out came after it: that one released nothing and hides nothing', async () => {
    const { w, attempt, tx } = await preparedWorld();
    w.convert(tx);
    Object.assign(w.db.attempts()[0], { state: 'EXPIRED' });
    w.conversion().state = 'EXPIRED';
    const later = await secondQuote(w, attempt.id);
    w.conversion(later.id).state = 'EXPIRED';
    w.reads();
    const answer = await w.quote('quote-key-0002');
    refused(answer, 409, 'conversion_awaiting_deposit');
    expect([(answer.body.attempt as Record<string, any>).id, w.reads().paths, states(w)]).toEqual([attempt.id, 0, [['CONVERSION', 'VERIFIED']]]);
  });
});

describe('a sequence number that the wallet has used meanwhile for another project', () => {
  /** Another project of the wallet is paid with its ordinary deposit, and settled by its own window: nothing of it is PREPARED any more. */
  const payElsewhere = async (w: ConversionWorld) => {
    const other = w.db.seedProject({ ownerWallet: w.owner });
    const deposit = await w.depositPrepare('other-window', XLM(6), other);
    expect(deposit.status).toBe(200);
    const landed = w.pay(deposit.body.xdr as string);
    expect((await w.depositPrepare('other-window', XLM(6), other)).body.error).toBe('nothing_due');
    return BigInt(landed.sequence);
  };
  /** These run one after another, each right before the next transaction that a slow request begins by itself. */
  const beforeItsTransactions = (w: ConversionWorld, ...steps: Array<() => Promise<unknown>>) => {
    const next = () => {
      const step = steps.shift();
      w.db.hooks.beforeTransaction = !step ? null : async () => {
        w.db.hooks.beforeTransaction = null;
        await step();
        next();
      };
    };
    next();
  };

  it('a slow conversion is not reserved on it: it starts again from the account, once, and its transaction can be applied', async () => {
    const w = conversionWorld({ paced: true });
    const attempt = await w.quoted();
    let used = 0n;
    beforeItsTransactions(w, async () => { used = await payElsewhere(w); w.reads(); });
    const { tx } = await w.prepared(attempt.id);
    expect([used > 0n, BigInt(tx.sequence)]).toEqual([true, used + 1n]);
    // One more account read and the look, under the allowance that admitted the request; no second health read, no price.
    const { made, health, paths } = w.reads();
    expect([health, paths, made.filter((method) => method === 'accountWithLedger').length]).toEqual([0, 0, 1]);
    expect(w.db.attempts(w.project.eventId).map((row) => [row.kind, row.state, row.sequence])).toEqual([['CONVERSION', 'PREPARED', used + 1n]]);
    w.convert(tx);
    expect((await w.confirm(attempt.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'CONVERTED' });
  });

  it('it is used at the very moment of the insert, when it is no longer in the way and no earlier check has seen it: not reserved either', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    const table = w.db.client.eventDepositAttempt as unknown as { create: (args: unknown) => Promise<unknown> };
    const create = table.create;
    let used = 0n;
    table.create = async (args) => {
      table.create = create;
      used = await payElsewhere(w);
      return create(args);
    };
    // The slow request's transaction is open meanwhile, so its rollback would undo the other project's rows too in this
    // in-memory database (studio-conversion.db.test.ts asks the same of PostgreSQL). What counts is the number.
    const { tx } = await w.prepared(attempt.id);
    expect([used > 0n, BigInt(tx.sequence)]).toEqual([true, used + 1n]);
  });

  it('a slow deposit is not reserved on the number a conversion used: it is built on the next one, and funds from that conversion', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    let used = 0n;
    beforeItsTransactions(w, async () => {
      const { tx } = await w.prepared(attempt.id, 'window-B-key');
      used = BigInt(tx.sequence);
      w.convert(tx);
      expect((await w.confirm(attempt.id, 'window-B-key')).body.attempt).toMatchObject({ state: 'CONVERTED' });
    });
    const deposit = await w.depositPrepare('window-A-key');
    expect([deposit.status, deposit.body.attempt]).toMatchObject([200, { kind: 'DEPOSIT', route: 'USDC' }]);
    expect(w.db.attempts().map((row) => [row.kind, row.state, row.sequence])).toEqual([['CONVERSION', 'VERIFIED', used], ['DEPOSIT', 'PREPARED', used + 1n]]);
  });

  it('a second time in the same request, or an account answer that has not moved on: nothing is reserved, the quote stays, and the next press works', async () => {
    const twice = conversionWorld();
    const a = await twice.quoted();
    beforeItsTransactions(twice, () => payElsewhere(twice), () => payElsewhere(twice));
    refused(await twice.prepare(a.id), 409, 'conversion_pending');
    expect([twice.conversion().state, twice.db.attempts(twice.project.eventId)]).toEqual(['QUOTED', []]);
    expect((await twice.prepare(a.id)).status).toBe(200);

    const lagging = conversionWorld();
    const b = await lagging.quoted();
    const old = { sequence: lagging.horizon.chain.accounts.get(lagging.owner)!.sequence as string, ledger: lagging.horizon.chain.ledger };
    beforeItsTransactions(lagging, async () => { await payElsewhere(lagging); lagging.horizon.chain.staleAccounts.set(lagging.owner, old); lagging.reads(); });
    refused(await lagging.prepare(b.id), 502, 'horizon_unavailable');
    expect(lagging.reads().made).toEqual(['accountWithLedger']); // that one read, and no loop
    expect([lagging.conversion().state, lagging.db.attempts(lagging.project.eventId)]).toEqual(['QUOTED', []]);
  });
});

describe('what the wallet holds, and who is asked for it', () => {
  it('a quote needs both network fees above the wallet\'s reserve: the conversion\'s and the deposit\'s after it', async () => {
    const w = conversionWorld(); // a wallet with one trustline must keep 1.5 XLM
    w.fundOwner('1.5000199');
    refused(await w.quote('quote-key-0001'), 422, 'insufficient_fee_balance');
    w.fundOwner('1.5000200');
    expect((await w.quote('quote-key-0002')).status).toBe(201);
  });

  it('without XLM for both fees no price is asked for, and nothing is kept for the key: the same request works once the XLM is there', async () => {
    for (const balance of ['1.5000000', '1.5000199']) {
      const w = conversionWorld();
      w.fundOwner(balance);
      const answer = await w.quote('quote-key-0001');
      refused(answer, 422, 'insufficient_fee_balance');
      expect([answer.body.neededAtomic, w.reads().paths, w.db.conversions().length]).toEqual(['200', 0, 0]);
      w.fundOwner('1.5000200');
      expect((await w.quote('quote-key-0001')).status).toBe(201);
      expect(w.reads().paths).toBe(1);
    }
  });

  it('USDC that the wallet\'s own open offers may still sell is not counted', async () => {
    const w = conversionWorld(); // 500 USDC, and the 6 XLM cost at most 1.5075
    const line = (w.horizon.chain.accounts.get(w.owner)!.balances as Array<Record<string, unknown>>)[1];
    line.selling_liabilities = '498.4925001';
    refused(await w.quote('quote-key-0001'), 422, 'insufficient_usdc');
    line.selling_liabilities = '498.4925000';
    expect((await w.quote('quote-key-0002')).status).toBe(201);
  });

  it('the stored bytes do not go out again when the wallet can no longer convert: its authorization is withdrawn, its USDC or its XLM is spent', async () => {
    for (const [change, status, code] of [
      [(line: Record<string, unknown>) => { line.is_authorized = false; }, 422, 'not_authorized'],
      [(line: Record<string, unknown>) => { line.balance = '1.0000000'; }, 422, 'insufficient_usdc'],
      [(_line: Record<string, unknown>, native: Record<string, unknown>) => { native.balance = '1.5000199'; }, 422, 'insufficient_fee_balance'],
    ] as const) {
      const { w, attempt } = await preparedWorld();
      const [native, line] = w.horizon.chain.accounts.get(w.owner)!.balances as Array<Record<string, unknown>>;
      change(line, native);
      refused(await w.prepare(attempt.id, 'window-A-key'), status, code);
    }
  });

  it('a server that says it is the simulator but works with another USDC is not asked for anything', async () => {
    const w = conversionWorld();
    const answered = fetch;
    vi.stubGlobal('fetch', async (url: string) => {
      const answer = await answered(url);
      return String(url).endsWith('/health') ? Response.json({ ...(await answer.json()), usdcIssuer: distribution.publicKey() }) : answer;
    });
    refused(await w.quote('quote-key-0001'), 403, 'conversion_disabled');
    expect(w.reads()).toMatchObject({ made: [], paths: 0 });
  });

  it('without the rig\'s own mode set there is no conversion, whatever else is in place: nothing is read', async () => {
    const { w, attempt } = await preparedWorld();
    w.reads();
    vi.stubEnv('RIG_MODE', undefined);
    refused(await w.quote('quote-key-0002'), 403, 'conversion_disabled');
    refused(await w.prepare(attempt.id, 'window-A-key'), 403, 'conversion_disabled');
    expect(w.reads()).toEqual(NO_READ);
  });

  it('a quote that names a converted attempt where there is none is refused before a price is asked for', async () => {
    const w = conversionWorld();
    refused(await w.quote('quote-key-0001', { acknowledgeConversionId: 'no-such-attempt' }), 409, 'idempotency_conflict');
    expect([w.reads().paths, w.db.conversions().length]).toEqual([0, 0]);
  });
});

describe('a sequence number that this request\'s own look saw used by a payment by hand', () => {
  /** Once, before this kind of read is answered. */
  const once = (w: ConversionWorld, method: 'transaction' | 'accountTransactions', step: () => unknown) =>
    w.horizon.before.set(method, () => {
      w.horizon.before.delete(method);
      step();
    });
  const lunch = (w: ConversionWorld) => w.payByHand(1n, { target: { ...w.project, memo: 'lunch' }, closedAtMs: T0 + 1_000 });
  const accountNumber = (w: ConversionWorld) => BigInt(w.horizon.chain.accounts.get(w.owner)!.sequence as string);

  it('it took the number of another project\'s expired reservation, after this request read the account: recorded there, and the conversion is built on the next number', async () => {
    config.STUDIO_USDC_QUOTE_SECONDS = 300;
    const w = conversionWorld({ paced: true });
    const other = w.db.seedProject({ ownerWallet: w.owner });
    const attempt = await w.quoted();
    expect((await w.depositPrepare('other-window', XLM(6), other)).status).toBe(200); // never signed
    w.time.now = T0 + 127_000;
    clock.offset = 127_000;
    once(w, 'transaction', () => w.payByHand(XLM(6), { target: other, closedAtMs: T0 + 20_000 }));
    const { tx } = await w.prepared(attempt.id);
    expect(BigInt(tx.sequence)).toBe(accountNumber(w) + 1n);
    expect(w.db.event(other.eventId).fundedAtomic).toBe(XLM(6));
    expect(w.db.attempts().map((row) => [row.kind, row.state, row.sequence])).toEqual([['DEPOSIT', 'EXPIRED', accountNumber(w)], ['CONVERSION', 'PREPARED', accountNumber(w) + 1n]]);
    w.convert(tx);
    expect((await w.confirm(attempt.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'CONVERTED' });
  });

  it('it is in the history the look read: one more round, under the allowance that admitted the request, and the next number', async () => {
    const w = conversionWorld({ paced: true });
    const attempt = await w.quoted();
    lunch(w); // the account has moved on since the quote, so the look is not skipped
    once(w, 'accountTransactions', () => lunch(w));
    w.reads();
    const { tx } = await w.prepared(attempt.id);
    expect(BigInt(tx.sequence)).toBe(accountNumber(w) + 1n);
    const { made, health, paths } = w.reads();
    expect([health, paths, made.filter((method) => method === 'accountWithLedger').length]).toEqual([1, 0, 2]);
  });

  it('a second time in the same request, or an account answer that has not moved on: nothing is reserved, the quote stays, and the next press works', async () => {
    const twice = conversionWorld();
    const a = await twice.quoted();
    lunch(twice);
    twice.horizon.before.set('accountTransactions', () => { lunch(twice); });
    twice.reads();
    refused(await twice.prepare(a.id), 409, 'conversion_pending');
    expect(twice.reads().made.filter((method) => method === 'accountWithLedger').length).toBe(2);
    expect([twice.conversion().state, twice.db.attempts()]).toEqual(['QUOTED', []]);
    twice.horizon.before.delete('accountTransactions');
    expect((await twice.prepare(a.id)).status).toBe(200);

    const lagging = conversionWorld();
    const b = await lagging.quoted();
    lunch(lagging);
    const old = { sequence: String(accountNumber(lagging)), ledger: lagging.horizon.chain.ledger };
    once(lagging, 'accountTransactions', () => { lunch(lagging); lagging.horizon.chain.staleAccounts.set(lagging.owner, old); });
    refused(await lagging.prepare(b.id), 502, 'horizon_unavailable');
    expect([lagging.conversion().state, lagging.db.attempts()]).toEqual(['QUOTED', []]);
  });
});

describe('one request of a conversion reads at most ten history pages in all', () => {
  it('a prepare whose look used them up does not start again when the sequence number was used meanwhile', async () => {
    const w = conversionWorld();
    w.payByHand(1n, { target: { ...w.project, memo: 'lunch' } });
    const attempt = await w.quoted();
    for (let i = 0; i < 1_900; i++) w.payByHand(1n, { closedAtMs: T0 + 1_000 + i, target: { ...w.project, memo: 'lunch' } });
    const other = w.db.seedProject({ ownerWallet: w.owner, createdAt: new Date(T0 + 3_600_000) });
    w.db.hooks.beforeTransaction = async () => {
      w.db.hooks.beforeTransaction = null;
      w.pay((await w.depositPrepare('other-window', XLM(6), other)).body.xdr as string);
      expect((await w.depositPrepare('other-window', XLM(6), other)).body.error).toBe('nothing_due');
      w.reads();
    };
    refused(await w.prepare(attempt.id), 409, 'conversion_pending');
    expect(w.reads()).toEqual(NO_READ);
    expect(w.db.attempts(w.project.eventId)).toEqual([]);
  }, 30_000);
});

describe('the network fee of a conversion', () => {
  const HIGH = 'The Stellar network asks for an unusually high fee right now, so nothing was prepared. Try again later.';

  it('10,000 stroops for the operation is quoted and prepared; 10,001 is refused at the quote, before any price request, and nothing is stored', async () => {
    const w = conversionWorld();
    w.horizon.chain.baseFee = '10000';
    const attempt = await w.quoted();
    expect((await w.prepared(attempt.id)).tx.fee).toBe('10000');

    const high = conversionWorld();
    high.horizon.chain.baseFee = '10001';
    const answer = await high.quote('quote-key-0001');
    refused(answer, 503, 'network_fee_high');
    expect([answer.body.message, typeof answer.body.serverTime, high.reads().paths]).toEqual([HIGH, 'string', 0]);
    expect([high.db.conversions().length, high.db.quoteReplies().length]).toEqual([0, 0]); // not kept for the key: the fee may fall
    high.horizon.chain.baseFee = '100';
    expect((await high.quote('quote-key-0001')).status).toBe(201);
  });

  it('an answer that is not a number is one that could not be read', async () => {
    const w = conversionWorld();
    w.horizon.chain.baseFee = 'high';
    refused(await w.quote('quote-key-0001'), 502, 'horizon_unavailable');
    expect([w.reads().paths, w.db.conversions().length]).toEqual([0, 0]);
  });

  it('a stored quote that carries a higher fee all the same builds and reserves nothing', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    w.conversion().networkFeeAtomic = 10_001n;
    const answer = await w.prepare(attempt.id);
    refused(answer, 503, 'network_fee_high');
    expect([answer.body.message, w.db.attempts().length, w.conversion().state]).toEqual([HIGH, 0, 'QUOTED']);
  });

  it('the deposit after a conversion is bounded by its own prepare', async () => {
    const { w, attempt, tx } = await preparedWorld();
    w.convert(tx);
    await w.confirm(attempt.id, 'window-A-key');
    w.horizon.chain.baseFee = '10001';
    refused(await w.depositPrepare('window-A-key'), 503, 'network_fee_high');
    expect(states(w)).toEqual([['CONVERSION', 'VERIFIED']]);
  });
});

describe('the network and the issuer of a quote', () => {
  it('a quote made for another issuer or another network is not prepared', async () => {
    for (const change of [{ issuer: Keypair.random().publicKey() }, { network: Networks.PUBLIC }]) {
      const w = conversionWorld();
      const attempt = await w.quoted();
      Object.assign(w.conversion(), change);
      w.reads();
      refused(await w.prepare(attempt.id), 403, 'conversion_disabled');
      expect(w.reads()).toEqual(NO_READ);
    }
  });
});
