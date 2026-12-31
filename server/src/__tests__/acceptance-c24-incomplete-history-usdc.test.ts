import { describe, expect, it } from 'vitest';
import { XLM, noTransaction, refused, usdcAcceptance, type UsdcWorld } from './helpers/usdc-acceptance.js';

// Acceptance check C-24 with USDC: an incomplete history authorizes nothing (acceptance-c24-incomplete-history.test.ts
// is the same check for plain XLM). While the server has not read the organizer's own history up to the
// present, or cannot read it at all, an earlier payment may be waiting there: no way of asking for the
// conversion or for the deposit after it returns a transaction, and no price is asked for. A payment the
// organizer already made can still be credited by its hash.

interface Obstacle {
  begin(w: UsdcWorld): void;
  /** One way of asking, met with the obstacle as it stands: a request that reads on does not shorten it for the next one. */
  ask<T>(w: UsdcWorld, request: () => PromiseLike<T>): Promise<T>;
  end(w: UsdcWorld): Promise<void>;
}
/** More payments than one request reads (ten pages of 200): the reading is begun and not finished. */
const incomplete: Obstacle = {
  begin: (w) => { for (let i = 0; i < 2_001; i++) w.unrelated(w.owner, '0.0000001'); },
  ask: async (w, request) => {
    const positions = structuredClone(w.memory.raw().cursors);
    const answer = await request();
    const kept = w.memory.raw().cursors;
    kept.splice(0, kept.length, ...positions);
    return answer;
  },
  end: async (w) => {
    let check = await w.check();
    for (let more = 0; more < 3 && check.body.error === 'history_incomplete'; more++) check = await w.check(); // it reads on
    expect([check.status, check.body.error]).toEqual([200, undefined]);
  },
};
/** Horizon answers 410 for the organizer's history. Accounts, hashes and prices are still answered. */
const unreachable: Obstacle = {
  begin: (w) => { w.horizon.gone = (path) => path.startsWith('/accounts/' + w.owner + '/transactions'); },
  ask: async (_w, request) => await request(),
  end: async (w) => { w.horizon.gone = null; },
};

describe('C-24 an incomplete history authorizes nothing, funding from USDC', () => {
  it.each([['incomplete', incomplete], ['unreachable', unreachable]] as const)('C-24: while the history is %s: the quote, the prepare of a conversion quoted before, the same key again, a second key and the deposit after a conversion return no transaction, no price is asked for, and a hash posted by hand is still verified and credited once', async (state, obstacle) => {
    const w = usdcAcceptance();
    const code = 'history_' + state;
    const askAll = async (ways: Array<[string, () => PromiseLike<Parameters<typeof refused>[0]>]>) => {
      for (const [way, request] of ways) {
        const answer = await obstacle.ask(w, request);
        expect([way, answer.status, answer.body.error]).toEqual([way, 409, code]);
        noTransaction(answer);
      }
    };

    // ----- Before the conversion. -----
    const quoted = await w.quote('quote-key-0001');
    expect(quoted.status).toBe(201);
    const id = quoted.body.attempt.id as string;
    obstacle.begin(w);
    await askAll([
      ['the prepare of a conversion quoted before', () => w.prepare(id, 'window-A-key')],
      ['the same key again', () => w.prepare(id, 'window-A-key')],
      ['a second key', () => w.prepare(id, 'window-B-key')],
      ['a quote', () => w.quote('quote-key-0002')],
      ['the same quote again', () => w.quote('quote-key-0002')],
      ['a quote with another key', () => w.quote('quote-key-0003')],
      ['a payment of plain XLM', () => w.depositPrepare('window-A-key')],
      ['Check again', () => w.check('window-A-key')],
    ]);
    expect([w.attempts(), w.states(), await w.prices()]).toEqual([[], ['QUOTED'], 1]); // the price of the first quote

    // The history can be read again: that same quote is used, and lands.
    await obstacle.end(w);
    const prepared = await w.prepare(id, 'window-A-key');
    expect([prepared.status, prepared.body.error]).toEqual([200, undefined]);
    const conversion = w.submit(prepared.body.xdr).record!;
    expect(conversion.successful).toBe(true);
    expect((await w.confirm(id, 'window-A-key')).body.attempt.state).toBe('CONVERTED');
    expect((await w.check()).status).toBe(200);

    // ----- After it: the deposit. The organizer has paid by hand, and nobody reported it. -----
    obstacle.begin(w);
    const byHand = w.payByHand('6.0000000');
    expect(byHand.successful).toBe(true);
    const deposits: Parameters<typeof askAll>[0] = [
      ['the deposit after a conversion', () => w.depositPrepare('window-A-key')],
      ['the same key again', () => w.depositPrepare('window-A-key')],
      ['a second key', () => w.depositPrepare('window-B-key')],
    ];
    await askAll([
      ...deposits,
      ['a quote that names the conversion', () => w.quote('quote-key-0004', { acknowledgeConversionId: id })],
      ['Check again', () => w.check('window-A-key')],
    ]);
    expect([w.attempts(), w.states(), await w.prices(), w.credited()]).toEqual([[['CONVERSION', 'VERIFIED']], ['CONVERTED'], 1, [[], 0n]]);

    // The organizer types the hash of the payment they made: verified on the ledger, and credited once.
    const typed = await w.postHash(byHand.hash);
    expect([typed.status, typed.body.alreadyRecorded, typed.body.deposit.amountAtomic, typed.body.funding.shortfallAtomic]).toEqual([200, false, '60000000', '0']);
    noTransaction(typed);
    expect((await w.postHash(byHand.hash)).body.alreadyRecorded).toBe(true);
    refused(await w.postHash(conversion.hash), 422, 'deposit_bad_shape'); // the conversion's own hash is no deposit
    await askAll(deposits); // paid, and still no transaction while the history is not read

    // The reading reaches that payment later and does not credit it again.
    await obstacle.end(w);
    const finished = await w.depositPrepare('window-A-key');
    refused(finished, 409, 'nothing_due');
    expect((await w.check()).body.recorded).toBe(0);
    expect(w.credited()).toEqual([[XLM(6)], XLM(6)]);
  }, 120_000);
});
