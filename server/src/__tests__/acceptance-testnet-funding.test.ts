import { describe, expect, it } from 'vitest';
import { CIRCLE, SECOND, TESTNET, XLM, config, landedConversion, refused, usdcAcceptance } from './helpers/usdc-acceptance.js';

// EXPERIMENTAL, offline: the whole journey of an event funded from USDC with the server in its Testnet mode,
// through the real routes (the reservation, the conversion and the Studio routes, mounted as server.ts mounts
// them) on the in-memory database. Behind Horizon Testnet's address stands the repository's own ledger engine
// with Circle's Testnet issuer: every read is the fetch the server makes in production, to that address and to
// no other; the server submits nothing; no request leaves the process. It shows that conversion, deposit and
// refund hold together when nothing of the rig's simulation is configured. It cannot show Testnet's own market,
// a real Horizon's answers, or a wallet.

describe('funded from USDC in the experimental Testnet mode: conversion, deposit, and the refund in XLM', () => {
  it('two approvals fund the event once; after the end the organizer takes the unspent XLM back once, as XLM, and nothing of the refund knows USDC', async () => {
    const w = usdcAcceptance({ testnet: true });
    expect((await w.funding()).conversion).toMatchObject({
      enabled: true, eligible: true, simulated: false,
      network: { label: 'Stellar Testnet', horizonUrl: TESTNET }, sourceAsset: { code: 'USDC', issuer: CIRCLE },
    });

    // Approval 1: the conversion lands and is confirmed from the ledger's own record. It credits nothing.
    const conversion = await landedConversion(w);
    expect(w.credited()).toEqual([[], 0n]);
    const built = w.decode(conversion.xdr).operations[0] as unknown as { type: string; sendAsset: { code: string; issuer: string }; destination: string; path: unknown[] };
    expect([built.type, built.sendAsset.code, built.sendAsset.issuer, built.destination, built.path]).toEqual(['pathPaymentStrictReceive', 'USDC', CIRCLE, w.owner, []]);

    // Approval 2: the ordinary deposit, linked to the conversion. Only it credits the event.
    const deposit = await w.depositPrepare('window-A-key');
    expect([deposit.status, deposit.body.attempt.route, deposit.body.horizonUrl]).toEqual([200, 'USDC', TESTNET]);
    w.wait(10 * SECOND);
    expect(w.submit(deposit.body.xdr).record?.successful).toBe(true);
    expect((await w.check('window-A-key')).body.recorded).toBe(1);
    expect(w.credited()).toEqual([[XLM(6)], XLM(6)]);
    expect([w.attempts(), w.states()]).toEqual([[['CONVERSION', 'VERIFIED'], ['DEPOSIT', 'VERIFIED']], ['COMPLETE']]);
    expect(await w.prices()).toBe(1); // one price in the whole journey

    // The refund: not while the event runs; after its end all of the unspent XLM, once, to the organizer's own wallet.
    refused(await w.refund(), 409, 'project_still_active');
    expect((await w.end()).status).toBe(200);
    const refund = await w.refund();
    expect([refund.status, refund.body.refundAtomic]).toEqual([200, '60000000']);
    const jobs = w.memory.raw().jobs;
    expect(jobs.map((job) => [job.payload.recipient, job.payload.amountAtomic, job.payload.assetCode, job.payload.sponsorType])).toEqual([[w.owner, '60000000', 'XLM', 'REFUND']]);
    // An XLM payment and nothing else: the refund asks for no other asset, promises no minimum and names no issuer.
    expect([jobs[0].payload.requestedAsset, jobs[0].payload.minReceiveAtomic, jobs[0].payload.requestedIssuer]).toEqual([undefined, undefined, undefined]);
    refused(await w.refund(), 409, 'nothing_to_refund');
    expect(await w.funding()).toMatchObject({ fundedAtomic: '60000000', refundedAtomic: '60000000', availableAtomic: '0', excessAtomic: '0' });

    // Everything the server asked went to Horizon Testnet's address (the stand-in for fetch refuses any other), and
    // nothing asked was a path only the simulator has.
    const asked = w.reads();
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.filter((path) => path.startsWith('/health') || path.startsWith('/__sim'))).toEqual([]);
    expect(asked).toContain('/'); // the live check: Horizon's root answer
  });

  it('the same server with the second switch off: no quote, no price asked, and the event can still be paid in XLM', async () => {
    const w = usdcAcceptance({ testnet: true });
    config.STUDIO_USDC_FUNDING_TESTNET = 'false';
    try {
      refused(await w.quote('quote-key-0001'), 403, 'conversion_disabled');
      expect((await w.funding()).conversion).toMatchObject({ enabled: false, reason: 'disabled' });
      expect(await w.prices()).toBe(0);
      const deposit = await w.depositPrepare('window-A-key');
      expect([deposit.status, deposit.body.attempt.route]).toEqual([200, 'XLM']);
    } finally {
      config.STUDIO_USDC_FUNDING_TESTNET = 'true';
    }
  });
});
