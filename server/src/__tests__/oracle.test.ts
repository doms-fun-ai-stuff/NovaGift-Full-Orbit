import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { rpc, xdr } from '@stellar/stellar-sdk';

const { env } = vi.hoisted(() => ({
  env: {} as Record<string, unknown>,
}));

vi.mock('../config/env.js', () => ({ env }));

import { fetchReflectorPrice, isOracleEnabled, priceMode, scaledDecimal } from '../lib/oracle.js';

const TESTNET_FEED = 'CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63';
// Raw lastprice answers read from the Testnet feed on 2026-12-19 (XLM, USDC) and an unlisted asset.
const LIVE_XLM = 'AAAAEQAAAAEAAAACAAAADwAAAAVwcmljZQAAAAAAAAoAAAAAAAAAAAAACsjvW8EcAAAADwAAAAl0aW1lc3RhbXAAAAAAAAAFAAAAAGsm42w=';
const LIVE_USDC = 'AAAAEQAAAAEAAAACAAAADwAAAAVwcmljZQAAAAAAAAoAAAAAAAAAAAAAWu6D0mwgAAAADwAAAAl0aW1lc3RhbXAAAAAAAAAFAAAAAGsm42w=';
const NONE = 'AAAAAQ==';
const LIVE_AS_OF = new Date(1797710700 * 1000).toISOString();

const answer = (retvalXdr: string) => ({ result: { retval: xdr.ScVal.fromXDR(retvalXdr, 'base64') }, transactionData: {}, latestLedger: 1 });
const simulation = () => vi.spyOn(rpc.Server.prototype, 'simulateTransaction');

/** The contract method and arguments a mocked simulation was asked for. */
function calledWith(spy: ReturnType<typeof simulation>, call = 0) {
  const tx = spy.mock.calls[call][0] as unknown as { operations: Array<{ func: xdr.HostFunction }> };
  const invoke = tx.operations[0].func.invokeContract();
  return { method: invoke.functionName().toString(), args: invoke.args().map((a) => a.toXDR('base64')) };
}

describe('Reflector oracle', () => {
  beforeEach(() => {
    Object.assign(env, {
      ENABLE_REFLECTOR: 'true',
      REFLECTOR_CONTRACT_ID: TESTNET_FEED,
      REFLECTOR_URL: 'https://soroban-testnet.stellar.org',
      REFLECTOR_FALLBACK_URLS: '',
      REFLECTOR_RPC_TIMEOUT_MS: 4000,
      NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads XLM as Asset::Other("XLM") and scales the 14-decimal answer exactly', async () => {
    const spy = simulation().mockResolvedValue(answer(LIVE_XLM) as never);
    await expect(fetchReflectorPrice('XLM')).resolves.toEqual({
      status: 'price',
      price: { priceUsd: '0.11858125504796', asOf: LIVE_AS_OF },
    });
    const other = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Other'), xdr.ScVal.scvSymbol('XLM')]).toXDR('base64');
    expect(calledWith(spy)).toEqual({ method: 'lastprice', args: [other] });
    expect(spy).toHaveBeenCalledTimes(1); // the known feed's decimals need no read
  });

  it('reads USDC when the feed lists it', async () => {
    simulation().mockResolvedValue(answer(LIVE_USDC) as never);
    const result = await fetchReflectorPrice('USDC');
    expect(result).toEqual({ status: 'price', price: { priceUsd: '0.99980460321824', asOf: LIVE_AS_OF } });
  });

  it('reports an asset the feed does not list (None)', async () => {
    simulation().mockResolvedValue(answer(NONE) as never);
    await expect(fetchReflectorPrice('XTAR')).resolves.toEqual({ status: 'not_listed' });
  });

  it('times out a slow RPC', async () => {
    env.REFLECTOR_RPC_TIMEOUT_MS = 30;
    simulation().mockReturnValue(new Promise(() => {}) as never);
    await expect(fetchReflectorPrice('XLM')).resolves.toEqual({ status: 'unavailable', reason: 'timeout' });
  });

  it('falls back to the next RPC when one fails', async () => {
    env.REFLECTOR_FALLBACK_URLS = 'https://rpc-two.example.test';
    const spy = simulation()
      .mockResolvedValueOnce({ error: 'HostError: storage' } as never)
      .mockResolvedValueOnce(answer(LIVE_XLM) as never);
    await expect(fetchReflectorPrice('XLM')).resolves.toMatchObject({ status: 'price' });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('is unavailable when every RPC fails', async () => {
    simulation().mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(fetchReflectorPrice('XLM')).resolves.toEqual({ status: 'unavailable', reason: 'rpc_error' });
  });

  it('treats an answer that is not PriceData as malformed and stops there', async () => {
    env.REFLECTOR_FALLBACK_URLS = 'https://rpc-two.example.test';
    const spy = simulation().mockResolvedValue({ result: { retval: xdr.ScVal.scvU32(7) }, transactionData: {} } as never);
    await expect(fetchReflectorPrice('XLM')).resolves.toEqual({ status: 'unavailable', reason: 'malformed' });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('does nothing when switched off or without a contract id', async () => {
    const spy = simulation();
    env.ENABLE_REFLECTOR = 'false';
    expect(isOracleEnabled()).toBe(false);
    await expect(fetchReflectorPrice('XLM')).resolves.toEqual({ status: 'unavailable', reason: 'disabled' });
    Object.assign(env, { ENABLE_REFLECTOR: 'true', REFLECTOR_CONTRACT_ID: 'not-a-contract' });
    await expect(fetchReflectorPrice('XLM')).resolves.toEqual({ status: 'unavailable', reason: 'disabled' });
    expect(spy).not.toHaveBeenCalled();
  });

  it("reads an unknown feed's decimals once, then reuses them", async () => {
    env.REFLECTOR_CONTRACT_ID = 'CBRV5ZEQSSCQ4FFO64OF46I3UASBVEJNE5C2MCFWVIXL4Z7DMD7PJJMF';
    const spy = simulation()
      .mockResolvedValueOnce({ result: { retval: xdr.ScVal.scvU32(7) }, transactionData: {} } as never)
      .mockResolvedValue(answer(LIVE_XLM) as never);
    await expect(fetchReflectorPrice('XLM')).resolves.toMatchObject({ price: { priceUsd: '1185812.5504796' } });
    await fetchReflectorPrice('XLM');
    expect(spy.mock.calls.map((_, i) => calledWith(spy, i).method)).toEqual(['decimals', 'lastprice', 'lastprice']);
  });

  it('reports the price mode for health checks: simulated on loopback, else reflector or unavailable', () => {
    Object.assign(env, { HORIZON_URL: 'https://horizon-testnet.stellar.org' });
    expect(priceMode()).toBe('reflector');
    env.ENABLE_REFLECTOR = 'false';
    expect(priceMode()).toBe('unavailable');
    env.HORIZON_URL = 'http://127.0.0.1:24080';
    expect(priceMode()).toBe('simulated');
    Object.assign(env, { HORIZON_URL: 'https://horizon-testnet.stellar.org', REFLECTOR_URL: 'http://localhost:8000' });
    expect(priceMode()).toBe('simulated');
  });

  it('scales any i128 exactly, without floating point', () => {
    expect(scaledDecimal(11858125504796n, 14)).toBe('0.11858125504796');
    expect(scaledDecimal(100000000000000n, 14)).toBe('1');
    expect(scaledDecimal(5n, 3)).toBe('0.005');
    expect(scaledDecimal(123450n, 2)).toBe('1234.5');
    expect(scaledDecimal(7n, 0)).toBe('7');
    expect(scaledDecimal(170141183460469231731687303715884105727n, 14)).toBe('1701411834604692317316873.03715884105727');
  });
});
