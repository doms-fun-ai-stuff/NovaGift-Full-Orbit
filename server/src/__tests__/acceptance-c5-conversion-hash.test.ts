import { describe, expect, it } from 'vitest';
import { XLM, preparedConversion, refused, usdcAcceptance, type UsdcWorld } from './helpers/usdc-acceptance.js';

// Acceptance check C-5: the hash of a conversion is no deposit. Funding from USDC gives the organizer two
// approvals and two hashes. The first one bought XLM into the organizer's own wallet; posted as a deposit
// (POST /projects/:id/deposits), by a page that mixed them up or by hand, it credits nothing.

/** The project is credited with nothing, and the whole amount is still due. */
const untouched = async (w: UsdcWorld) => {
  expect(w.credited()).toEqual([[], 0n]);
  expect(await w.funding()).toMatchObject({ fundedAtomic: '0', shortfallAtomic: '60000000', isFullyFunded: false, deposits: [] });
};

describe('C-5 the hash of a conversion posted as a deposit', () => {
  it('C-5: a successful conversion is refused before and after the server knows that it landed, credits nothing, and the deposit after it funds the project once', async () => {
    const w = usdcAcceptance();
    const conversion = await preparedConversion(w);
    expect(w.submit(conversion.xdr).record?.successful).toBe(true);

    // The page posts the first hash as if it were the payment: nothing has confirmed the conversion yet.
    refused(await w.postHash(conversion.txHash), 422, 'deposit_bad_shape');
    await untouched(w);
    expect(w.states()).toEqual(['PREPARED']); // and it settles nothing either
    expect((await w.confirm(conversion.id, 'window-A-key')).body.attempt.state).toBe('CONVERTED');
    refused(await w.postHash(conversion.txHash.toUpperCase()), 422, 'deposit_bad_shape');
    await untouched(w);

    // The second hash is the deposit: credited once.
    const deposit = await w.depositPrepare('window-A-key');
    expect(deposit.status).toBe(200);
    expect(w.submit(deposit.body.xdr).record?.successful).toBe(true);
    const posted = await w.postHash(deposit.body.attempt.txHash);
    expect([posted.status, posted.body.alreadyRecorded]).toEqual([200, false]);
    refused(await w.postHash(conversion.txHash), 422, 'deposit_bad_shape');
    expect(w.credited()).toEqual([[XLM(6)], XLM(6)]);
    expect(w.states()).toEqual(['COMPLETE']);
  });

  it("C-5: nor does a conversion that looks as much like the deposit as one can: under the project's memo, delivering the whole amount to the account the project is paid to", async () => {
    const w = usdcAcceptance();
    const before = BigInt(w.f.ledger.account(w.distribution)!.balance);
    const landed = w.convertByHand(w.distribution, '6.0000000', w.project.memo);
    expect([landed.successful, BigInt(w.f.ledger.account(w.distribution)!.balance) - before]).toEqual([true, XLM(6)]);
    refused(await w.postHash(landed.hash), 422, 'deposit_bad_shape');
    await untouched(w);
  });

  it('C-5: a conversion that failed on the ledger is refused as well, before and after the server knows that it failed', async () => {
    const w = usdcAcceptance();
    const conversion = await preparedConversion(w);
    await w.f.control('market', { usdcPerXlm: '0.3' }); // above the most it may spend
    expect(w.submit(conversion.xdr).record?.successful).toBe(false);
    refused(await w.postHash(conversion.txHash), 422, 'deposit_failed');
    await untouched(w);
    expect((await w.confirm(conversion.id, 'window-A-key')).body.attempt.state).toBe('FAILED');
    refused(await w.postHash(conversion.txHash), 422, 'deposit_failed');
    await untouched(w);
  });

  it('C-5: one that is not on the ledger yet is not found, and that credits nothing', async () => {
    const w = usdcAcceptance();
    const conversion = await preparedConversion(w);
    refused(await w.postHash(conversion.txHash), 404, 'deposit_not_found');
    await untouched(w);
  });
});
