/**
 * How long the payout options remember an account (lib/payout-assets.ts, readAccountCached). A guest's page can open the
 * USDC line itself and ask again right away, so "no account" and "no line" are forgotten after about 2 seconds, and an
 * account that can take USDC after about 15, as before. Claims and the payout worker never read this cache.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';

vi.mock('../config/env.js', () => ({
  env: { HORIZON_URL: 'http://127.0.0.1:65535', USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', PAYOUT_SLIPPAGE_BPS: 100 },
}));

import { forgetQuotes, readAccountCached, usdcIssuer, usdcTrustProblem } from '../lib/payout-assets.js';

const address = Keypair.random().publicKey();
const line = (over = {}) => ({ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: usdcIssuer(), balance: '0.0000000', limit: '1000.0000000', is_authorized: true, ...over });
/** What Horizon has for the account at the moment: null for none, else its lines beside the XLM. */
let ledger: object[] | null;
let reads = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  forgetQuotes();
  reads = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    expect(String(input)).toMatch(new RegExp(`/accounts/${address}$`));
    reads += 1;
    const body = ledger ? { balances: [...ledger, { asset_type: 'native', balance: '10.0000000' }] } : { status: 404 };
    return new Response(JSON.stringify(body), { status: ledger ? 200 : 404, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);
const problem = async () => usdcTrustProblem(await readAccountCached(address), usdcIssuer()!);

it('an account that is not there, or has no line for the USDC, is read again after 2 seconds', async () => {
  ledger = null;
  expect(await problem()).toBe('no_account');
  wait(1_999);
  expect([await problem(), reads]).toEqual(['no_account', 1]);
  ledger = [line({ asset_issuer: Keypair.random().publicKey() })]; // another USDC is not this one
  wait(1);
  expect([await problem(), reads]).toEqual(['no_trustline', 2]);
  ledger = [line()]; // opened a moment later
  wait(1_999);
  expect([await problem(), reads]).toEqual(['no_trustline', 2]);
  wait(1);
  expect([await problem(), reads]).toEqual([null, 3]);
});

it.each([
  ['can take USDC', {}, null],
  ['has a line the issuer has not authorized', { is_authorized: false }, 'not_authorized'],
])('an account that %s is read once in 15 seconds, as before', async (_what, over, expected) => {
  ledger = [line(over)];
  expect([await problem(), reads]).toEqual([expected, 1]);
  wait(14_999);
  expect([await problem(), reads]).toEqual([expected, 1]);
  wait(1);
  expect([await problem(), reads]).toEqual([expected, 2]);
});
