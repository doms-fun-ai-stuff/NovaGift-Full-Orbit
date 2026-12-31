import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Operation } from '@stellar/stellar-sdk';
import { CIRCLE, NETWORK, T0, TESTNET, XLM, config, conversionWorld, onTestnet } from './helpers/conversion-sim.js';
import { CIRCLE_TESTNET_USDC, TESTNET_HORIZON_URL } from '../lib/studio-conversion-ledger.js';
import { studioUsdcSwitches } from '../../../scripts/rig/lib/config.mjs';
import { derivedSettings } from '../../../scripts/rig/lib/envfile.mjs';

// EXPERIMENTAL: funding a Studio event from USDC on the public Testnet instead of the local simulation.
// Offline: the library is called as the routes call it, on the in-memory database and the fake Horizon of the
// reservation; the market's own answers (Horizon's root, the strict-receive price) come over a stand-in for
// fetch that answers for Horizon Testnet's address and for nothing else. No request leaves the process.
// What this shows: the second switch and its guard, and that the same two approvals fund an event once on a
// Testnet-shaped market. What it cannot show: Testnet's real market, a real wallet, or a real Horizon's answers.

const refused = (answer: { status: number; body: Record<string, unknown> }, status: number, error: string) => {
  expect([answer.status, answer.body.error]).toEqual([status, error]);
  expect(Object.keys(answer.body)).not.toContain('xdr');
};

describe('the experimental Testnet switch: off unless everything names the one public market', () => {
  it('the constants are the ones the settings default to', () => {
    expect([TESTNET_HORIZON_URL, CIRCLE_TESTNET_USDC]).toEqual([TESTNET, CIRCLE]);
    expect(readFileSync(new URL('../config/env.ts', import.meta.url), 'utf8')).toContain("CIRCLE_TESTNET_USDC_ISSUER = '" + CIRCLE_TESTNET_USDC + "'");
  });

  it('a server on Testnet with the second switch off refuses, asks the market nothing and offers nothing', async () => {
    onTestnet('false');
    const w = conversionWorld({ testnet: true });
    refused(await w.quote(), 403, 'conversion_disabled');
    expect([w.market.health, w.market.paths, w.db.conversions().length, w.db.attempts().length]).toEqual([0, 0, 0, 0]);
    expect((await w.funding()).conversion).toMatchObject({ enabled: false, eligible: false, reason: 'disabled' });
  });

  it('npm run demo:testnet switches it on: a server given the settings that start writes offers it, with 90 seconds for a quote; given a plain Testnet start\'s it does not', async () => {
    const serve = (settings: Record<string, string | undefined>) => {
      // As config/env.ts reads them: an unset switch is off, an unset issuer is Circle's on Testnet.
      Object.assign(config, {
        STUDIO_USDC_FUNDING: settings.STUDIO_USDC_FUNDING ?? 'false', STUDIO_USDC_FUNDING_TESTNET: settings.STUDIO_USDC_FUNDING_TESTNET ?? 'false',
        STUDIO_USDC_QUOTE_SECONDS: Number(settings.STUDIO_USDC_QUOTE_SECONDS ?? 30), STUDIO_USDC_TOLERANCE_BPS: Number(settings.STUDIO_USDC_TOLERANCE_BPS ?? 50),
        USDC_ISSUER: settings.USDC_ISSUER || CIRCLE, HORIZON_URL: settings.HORIZON_URL,
      });
      for (const name of ['HORIZON_URL', 'NETWORK_PASSPHRASE', 'RIG_MODE', 'SIM_ASSETS_URL', 'USDC_ISSUER']) vi.stubEnv(name, settings[name] ?? '');
    };
    const started = (offered: boolean) => derivedSettings('testnet', 0, { RIG_DB_PASSWORD: 'x' }, { studioUsdc: studioUsdcSwitches({}, { offered }) });
    const w = conversionWorld({ testnet: true });
    serve(started(true));
    expect((await w.funding()).conversion).toMatchObject({
      enabled: true, eligible: true, simulated: false, network: { label: 'Stellar Testnet', horizonUrl: TESTNET }, sourceAsset: { issuer: CIRCLE }, policy: { quoteSeconds: 90, toleranceBps: 50 },
    });
    serve(started(false));
    expect((await w.funding()).conversion).toBeUndefined();
  });

  it('the second switch alone does nothing: with funding from USDC itself switched off there is no conversion block at all', async () => {
    onTestnet();
    config.STUDIO_USDC_FUNDING = 'false';
    const w = conversionWorld({ testnet: true });
    refused(await w.quote(), 403, 'conversion_disabled');
    expect((await w.funding()).conversion).toBeUndefined();
    expect([w.market.health, w.market.paths]).toEqual([0, 0]);
  });

  it.each([
    ['another public Horizon in the validated settings', () => { config.HORIZON_URL = 'https://horizon.stellar.org'; vi.stubEnv('HORIZON_URL', 'https://horizon.stellar.org'); }],
    ['another Testnet Horizon than the pinned address', () => { config.HORIZON_URL = 'https://horizon-testnet.example.org'; vi.stubEnv('HORIZON_URL', 'https://horizon-testnet.example.org'); }],
    ["the process's own address differing from the validated one", () => { vi.stubEnv('HORIZON_URL', 'https://horizon-testnet.example.org'); }],
    ['plain http to the pinned host', () => { config.HORIZON_URL = 'http://horizon-testnet.stellar.org'; vi.stubEnv('HORIZON_URL', 'http://horizon-testnet.stellar.org'); }],
    ['another issuer in the validated settings', () => { config.USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'; }],
    ["another issuer in the process's own settings", () => { vi.stubEnv('USDC_ISSUER', 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'); }],
    ['the rig saying it is the simulation', () => { vi.stubEnv('RIG_MODE', 'sim'); }],
    ["the simulator's assets address being set", () => { vi.stubEnv('SIM_ASSETS_URL', TESTNET + '/__sim/assets'); }],
    ['another passphrase in the validated settings', () => { config.NETWORK_PASSPHRASE = 'Public Global Stellar Network ; September 2015'; }],
    ["another passphrase in the process's own settings", () => { vi.stubEnv('NETWORK_PASSPHRASE', 'Public Global Stellar Network ; September 2015'); }],
  ])('refused before anything is asked: %s', async (_name, unsettle) => {
    onTestnet();
    unsettle();
    try {
      const w = conversionWorld({ testnet: true });
      refused(await w.quote(), 403, 'conversion_disabled');
      expect([w.market.health, w.market.paths, w.db.conversions().length]).toEqual([0, 0, 0]);
    } finally {
      config.NETWORK_PASSPHRASE = NETWORK;
    }
  });

  it('the live check: a Horizon whose root names another network is refused, and one that does not answer is "try again", both before any price is asked', async () => {
    onTestnet();
    const w = conversionWorld({ testnet: true });
    w.market.rootNetwork = 'Public Global Stellar Network ; September 2015';
    refused(await w.quote('quote-key-0001'), 403, 'conversion_disabled');
    w.market.rootNetwork = NETWORK;
    w.market.healthy = false;
    w.time.now = T0 + 20_000;
    refused(await w.quote('quote-key-0002'), 502, 'horizon_unavailable'); // a public Horizon's bad minute: retryable, not a refusal
    expect([w.market.paths, w.db.conversions().length, w.db.attempts().length]).toEqual([0, 0, 0]);
  });

  it('a conversion quoted on the simulator is never prepared on Testnet: its issuer is not the pinned one', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    expect(attempt.simulated).toBe(true);
    onTestnet();
    refused(await w.prepare(attempt.id), 403, 'conversion_disabled');
    expect(w.db.attempts().length).toBe(0);
  });

  it('nor is a conversion prepared on the simulator settled on Testnet: confirm refuses it and reads nothing of the ledger', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    await w.prepared(attempt.id);
    onTestnet();
    w.reads(); // the counter is taken and emptied: what the quote and the prepare read is set aside
    refused(await w.confirm(attempt.id, 'window-A-key'), 403, 'conversion_disabled');
    expect(w.reads()).toEqual({ made: [], health: 0, paths: 0 }); // and the refused confirm read nothing
  });

  it('nor with the feature switched off meanwhile, and nor a Testnet one on the simulation: the rule goes by the ledger, not by the switch', async () => {
    const simulated = conversionWorld();
    const first = await simulated.quoted();
    await simulated.prepared(first.id);
    onTestnet();
    config.STUDIO_USDC_FUNDING = 'false';
    simulated.reads();
    refused(await simulated.confirm(first.id, 'window-A-key'), 403, 'conversion_disabled');
    expect([simulated.reads(), simulated.conversion().state]).toEqual([{ made: [], health: 0, paths: 0 }, 'PREPARED']);

    config.STUDIO_USDC_FUNDING = 'true';
    const w = conversionWorld({ testnet: true });
    const attempt = await w.quoted();
    await w.prepared(attempt.id);
    config.STUDIO_USDC_FUNDING = 'false';
    vi.stubEnv('RIG_MODE', 'sim');
    w.reads();
    refused(await w.confirm(attempt.id, 'window-A-key'), 403, 'conversion_disabled');
    expect([w.reads(), w.conversion().state]).toEqual([{ made: [], health: 0, paths: 0 }, 'PREPARED']);
  });

  it('on its own ledger a conversion already released is settled with the feature switched off, as before', async () => {
    onTestnet();
    const w = conversionWorld({ testnet: true });
    const attempt = await w.quoted();
    const { tx } = await w.prepared(attempt.id);
    config.STUDIO_USDC_FUNDING = 'false';
    w.convert(tx);
    expect((await w.confirm(attempt.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'CONVERTED', simulated: false });
  });
});

describe('on a Testnet-shaped market: the same two approvals, the event credited once and only by the deposit', () => {
  it('quote, conversion, confirmation, deposit: every answer names Testnet and Circle\'s USDC, and nothing says "simulated"', async () => {
    onTestnet();
    const w = conversionWorld({ testnet: true });
    expect((await w.funding()).conversion).toMatchObject({
      enabled: true, eligible: true, reason: null, simulated: false,
      network: { label: 'Stellar Testnet', passphrase: NETWORK, horizonUrl: TESTNET }, sourceAsset: { code: 'USDC', issuer: CIRCLE },
    });
    const attempt = await w.quoted();
    expect(attempt).toMatchObject({
      state: 'QUOTED', simulated: false, sourceAsset: { type: 'credit_alphanum4', code: 'USDC', issuer: CIRCLE },
      destAtomic: '60000000', estimatedSourceAtomic: '15000000', sendMaxAtomic: '15075000', toleranceBps: 50, txHash: null,
    });
    expect(w.reads()).toMatchObject({ health: 1, paths: 1 }); // the root answer once, the price once
    expect(w.db.attempts().length).toBe(0);

    // First approval: a strict-receive path payment from the owner to the owner, Circle's USDC into exactly the XLM due.
    const { body, tx } = await w.prepared(attempt.id);
    expect([body.networkPassphrase, body.horizonUrl]).toEqual([NETWORK, TESTNET]);
    const op = tx.operations[0] as Operation.PathPaymentStrictReceive;
    expect([tx.operations.length, op.type, tx.source, op.destination, op.sendAsset.code, op.sendAsset.issuer, op.sendMax, op.destAsset.isNative(), op.destAmount, op.path, tx.memo.type, tx.signatures.length])
      .toEqual([1, 'pathPaymentStrictReceive', w.owner, w.owner, 'USDC', CIRCLE, '1.5075000', true, '6.0000000', [], 'none', 0]);
    expect(w.db.attempts()[0]).toMatchObject({ kind: 'CONVERSION', route: 'USDC', state: 'PREPARED', network: NETWORK });

    const landed = w.convert(tx);
    const confirmed = await w.confirm(attempt.id, 'window-A-key');
    expect(confirmed.body.attempt).toMatchObject({ state: 'CONVERTED', simulated: false, actualSourceAtomic: '15000000', feeChargedAtomic: '100', ledger: landed.ledger });
    expect([w.db.deposits().length, w.db.event(w.project.eventId).fundedAtomic]).toEqual([0, 0n]); // a conversion never credits

    // Second approval: the ordinary deposit, linked to the conversion.
    w.time.now = T0 + 20_000;
    const deposit = await w.depositPrepare('window-A-key');
    expect(deposit.body.attempt).toMatchObject({ kind: 'DEPOSIT', route: 'USDC', state: 'PREPARED', amountAtomic: '60000000' });
    const paid = w.pay(deposit.body.xdr as string);
    w.time.now = T0 + 40_000;
    const checked = await w.check('window-A-key');
    expect([checked.status, checked.body.recorded, checked.body.attempt]).toEqual([200, 1, null]);

    expect(w.db.deposits().map((d) => [d.txHash, d.amountAtomic])).toEqual([[paid.hash, XLM(6)]]);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
    expect(w.db.attempts().map((a) => [a.kind, a.state])).toEqual([['CONVERSION', 'VERIFIED'], ['DEPOSIT', 'VERIFIED']]);
    expect(w.conversion()).toMatchObject({ state: 'COMPLETE', issuer: CIRCLE, network: NETWORK });
    expect(w.market.paths).toBe(0); // one price request in all: the quote's
    // What a refund would give back is the event's XLM, like any event's: the summary knows no USDC.
    expect(await w.funding()).toMatchObject({ fundedAtomic: '60000000', availableAtomic: '60000000', shortfallAtomic: '0' });
    // What the owner is still told afterwards: a payment made with Testnet's own USDC, and its two transactions.
    expect((await w.funding()).usdcHistory).toEqual([{
      id: attempt.id, simulated: false, actualSourceAtomic: '15000000', destAtomic: '60000000', txHash: landed.hash,
      deposit: { amountAtomic: '60000000', txHash: paid.hash }, completedAt: w.conversion().resolvedAt.toISOString(),
    }]);
  });

  // Horizon Testnet's own answers of 28 December 2026: five cheaper detours, and the direct route not listed.
  const real = (name: string) => (JSON.parse(readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8')) as { _embedded: { records: unknown[] } })._embedded.records;
  const hidden = () => {
    onTestnet();
    const w = conversionWorld({ testnet: true });
    w.market.listed = real('testnet-paths-without-the-direct-one.json');
    w.market.pool = real('testnet-pool-xlm-usdc.json');
    return w;
  };

  it('the direct route is there and Horizon does not list it: the pool itself is asked, once, and the same direct conversion is offered at its price', async () => {
    const w = hidden();
    const attempt = await w.quoted();
    expect(attempt).toMatchObject({ state: 'QUOTED', destAtomic: '60000000', estimatedSourceAtomic: '94559159', sendMaxAtomic: '95031955', toleranceBps: 50 });
    expect([w.market.paths, w.market.pools]).toEqual([1, 1]);
    const { tx } = await w.prepared(attempt.id);
    const op = tx.operations[0] as Operation.PathPaymentStrictReceive;
    expect([op.type, op.sendAsset.issuer, op.sendMax, op.destAsset.isNative(), op.destAmount, op.path]).toEqual(['pathPaymentStrictReceive', CIRCLE, '9.5031955', true, '6.0000000', []]);
    w.convert(tx);
    expect((await w.confirm(attempt.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'CONVERTED' });
    expect(w.market.pools).toBe(1); // the price is asked for once, with the quote
  });

  it('a direct route in the list is taken as before, and no pool is asked', async () => {
    const w = hidden();
    w.market.listed = null;
    expect(await w.quoted()).toMatchObject({ estimatedSourceAtomic: '15000000' });
    expect([w.market.paths, w.market.pools]).toEqual([1, 0]);
  });

  it.each([
    ['no such pool either', [], 422, 'no_route'],
    ['a pool that does not answer (HTTP 503)', 503, 502, 'horizon_unavailable'],
    ['an address that is not there (HTTP 404)', 404, 502, 'horizon_unavailable'],
    ['two pools', 'twice', 502, 'horizon_unavailable'],
    ['an answer that is no collection', { body: { records: [] } }, 502, 'horizon_unavailable'],
  ])('the direct route is not listed, and %s: the event is unchanged, and "try again" is told from "no route"', async (_name, pool, status, error) => {
    const w = hidden();
    w.market.pool = pool === 'twice' ? [...real('testnet-pool-xlm-usdc.json'), ...real('testnet-pool-xlm-usdc.json')] : (pool as unknown[] | number);
    refused(await w.quote(), status, error);
    expect([w.db.conversions().length, w.db.attempts().length, w.db.event(w.project.eventId).fundedAtomic]).toEqual([0, 0, 0n]);
  });

  it.each([
    ['nothing', null],
    ['a path without a path', { source_amount: '1.0000000', destination_amount: '6.0000000' }],
    ['an amount that is a number', { source_amount: 1, destination_amount: '6.0000000', path: [{}] }],
    ['an amount that is none', { source_amount: '1e2', destination_amount: '6.0000000', path: [{}] }],
  ])('a list with %s in it does not say that the direct route is missing: "try again", and no pool is asked', async (_name, record) => {
    const w = hidden();
    w.market.listed = [...(w.market.listed as unknown[]), record];
    w.market.pool = [];
    refused(await w.quote(), 502, 'horizon_unavailable');
    expect([w.market.paths, w.market.pools, w.db.conversions().length]).toEqual([1, 0, 0]);
    // Beside a direct route it disqualifies itself alone, as before.
    const direct = { ...(real('testnet-paths-without-the-direct-one.json')[0] as object), source_amount: '1.5000000', path: [] };
    const beside = hidden();
    beside.market.listed = [record, direct];
    expect(await beside.quoted()).toMatchObject({ estimatedSourceAtomic: '15000000' });
    expect(beside.market.pools).toBe(0);
  });

  it('no route on the market: 422 no_route, nothing stored, and the event unchanged', async () => {
    onTestnet();
    const w = conversionWorld({ testnet: true });
    w.market.price = null;
    refused(await w.quote(), 422, 'no_route');
    expect([w.db.conversions().length, w.db.attempts().length, w.db.event(w.project.eventId).fundedAtomic]).toEqual([0, 0, 0n]);
  });

  it('the market moves above the approved maximum: the conversion fails on the ledger, costs its fee and credits nothing', async () => {
    onTestnet();
    const w = conversionWorld({ testnet: true });
    const attempt = await w.quoted();
    const { tx } = await w.prepared(attempt.id);
    w.convert(tx, 'over_sendmax');
    const confirmed = await w.confirm(attempt.id, 'window-A-key');
    expect(confirmed.body.attempt).toMatchObject({ state: 'FAILED', failureCode: 'op_over_source_max', feeChargedAtomic: '100', actualSourceAtomic: null });
    expect([w.db.deposits().length, w.db.event(w.project.eventId).fundedAtomic]).toEqual([0, 0n]);
  });

  it('a wallet without the trustline to Circle\'s USDC is told so before any price is asked', async () => {
    onTestnet();
    const w = conversionWorld({ testnet: true, usdc: null });
    refused(await w.quote(), 422, 'no_trustline');
    expect(w.market.paths).toBe(0);
  });
});
