import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';

const { env } = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));

vi.mock('../config/env.js', () => ({ env }));

import pricesRoutes, { clearPriceCache, olderPriceRoutes } from '../routes/prices.js';
import * as oracle from '../lib/oracle.js';

const app = express().use('/api/prices', pricesRoutes, olderPriceRoutes);
const AS_OF = '2026-12-19T20:05:00.000Z';
const NOW = Date.parse('2026-12-19T20:06:00.000Z');
const reflector = (priceUsd: string, asOf = AS_OF) => ({ status: 'price' as const, price: { priceUsd, asOf } });

/** The oracle answers per symbol; anything unlisted answers None. */
function oracleAnswers(answers: Record<string, oracle.ReflectorAnswer>) {
  return vi.spyOn(oracle, 'fetchReflectorPrice').mockImplementation(async (symbol) => answers[symbol] ?? { status: 'not_listed' });
}

const get = (path: string) => request(app).get('/api/prices' + path);
const bySymbol = (body: { prices: Array<{ symbol: string }> }) => Object.fromEntries(body.prices.map((p) => [p.symbol, p]));

describe('Prices', () => {
  beforeEach(() => {
    Object.assign(env, {
      HORIZON_URL: 'https://horizon-testnet.stellar.org',
      SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org',
      REFLECTOR_URL: 'https://soroban-testnet.stellar.org',
      ENABLE_REFLECTOR: 'true',
      REFLECTOR_CONTRACT_ID: 'CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63',
      NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    });
    clearPriceCache();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('on Testnet', () => {
    it('serves XLM from Reflector with its source, time and the network', async () => {
      oracleAnswers({ XLM: reflector('0.11858125504796') });
      const res = await get('?symbols=XLM');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        network: 'testnet',
        note: 'Reference prices from the Reflector oracle; Testnet balances have no real value.',
        source: 'reflector',
        ok: true,
        prices: [{ symbol: 'XLM', priceUsd: '0.11858125504796', source: 'reflector', asOf: AS_OF, stale: false, updatedAt: AS_OF }],
      });
      expect(res.body).not.toHaveProperty('reason');
    });

    it('serves USDC from Reflector when listed, pegged at 1 otherwise; test tokens and unknown symbols have none', async () => {
      oracleAnswers({ XLM: reflector('0.1186'), USDC: reflector('0.9998') });
      const listed = bySymbol((await get('?symbols=XLM,USDC,XTAR,NOPE')).body);
      expect(listed.USDC).toMatchObject({ priceUsd: '0.9998', source: 'reflector' });
      expect(listed.XTAR).toMatchObject({ priceUsd: null, source: 'none', asOf: null, stale: false });
      expect(listed.NOPE).toMatchObject({ priceUsd: null, source: 'none' });

      clearPriceCache();
      oracleAnswers({ XLM: reflector('0.1186') });
      const pegged = bySymbol((await get('?symbols=USDC')).body);
      expect(pegged.USDC).toMatchObject({ priceUsd: '1', source: 'pegged', asOf: null });
    });

    it('asks the oracle only for assets it can quote', async () => {
      const spy = oracleAnswers({});
      await get('?symbols=XTAR,AQUA');
      expect(spy).not.toHaveBeenCalled();
    });

    it('answers null with source unavailable when the oracle cannot be read, never a stand-in price', async () => {
      oracleAnswers({ XLM: { status: 'unavailable', reason: 'timeout' } });
      const res = await get('?symbols=XLM');
      expect(res.body).toMatchObject({
        ok: false,
        reason: 'oracle_unavailable',
        source: 'unavailable',
        prices: [{ symbol: 'XLM', priceUsd: null, source: 'unavailable', asOf: null, stale: false }],
      });
    });

    it('says when the oracle is switched off', async () => {
      vi.spyOn(oracle, 'isOracleEnabled').mockReturnValue(false);
      oracleAnswers({ XLM: { status: 'unavailable', reason: 'disabled' } });
      expect((await get('?symbols=XLM')).body).toMatchObject({ ok: false, reason: 'oracle_disabled' });
    });

    it('marks a price the oracle recorded more than 10 minutes ago as stale', async () => {
      oracleAnswers({ XLM: reflector('0.1186', '2026-12-19T19:40:00.000Z') });
      expect((await get('?symbols=XLM')).body.prices[0]).toMatchObject({ priceUsd: '0.1186', stale: true });
    });
  });

  describe('cache', () => {
    it('reads the oracle once per asset per minute, even for concurrent requests', async () => {
      const spy = oracleAnswers({ XLM: reflector('0.1186') });
      await Promise.all([get('?symbols=XLM'), get('?symbols=XLM'), get('/single/XLM')]);
      await get('?symbols=XLM');
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('serves a stale value while refreshing, then nothing once it is older than 10 minutes', async () => {
      const spy = oracleAnswers({ XLM: reflector('0.1186') });
      await get('?symbols=XLM');
      spy.mockResolvedValue({ status: 'unavailable', reason: 'rpc_error' });

      vi.setSystemTime(NOW + 61_000);
      const stale = await get('?symbols=XLM');
      expect(stale.body.prices[0]).toMatchObject({ priceUsd: '0.1186', source: 'reflector', stale: true });
      expect(stale.body.ok).toBe(true);
      expect(spy).toHaveBeenCalledTimes(2); // one background refresh

      vi.setSystemTime(NOW + 9 * 60_000);
      expect((await get('?symbols=XLM')).body.prices[0]).toMatchObject({ priceUsd: '0.1186', stale: true });

      vi.setSystemTime(NOW + 10 * 60_000 + 1);
      expect((await get('?symbols=XLM')).body.prices[0]).toMatchObject({ priceUsd: null, source: 'unavailable' });
    });

    it('a refresh that succeeds replaces the stale value', async () => {
      const spy = oracleAnswers({ XLM: reflector('0.1186') });
      await get('?symbols=XLM');
      vi.setSystemTime(NOW + 61_000);
      spy.mockResolvedValue(reflector('0.1200', '2026-12-19T20:06:30.000Z'));
      await get('?symbols=XLM'); // stale, refresh starts
      await new Promise((resolve) => setImmediate(resolve));
      expect((await get('?symbols=XLM')).body.prices[0]).toMatchObject({ priceUsd: '0.1200', stale: false });
    });
  });

  describe('in the local simulator', () => {
    it('answers fixed prices labelled simulated without asking the oracle', async () => {
      env.HORIZON_URL = 'http://127.0.0.1:24080';
      const spy = oracleAnswers({});
      const res = await get('?symbols=XLM,USDC,XTAR');
      expect(res.body).toMatchObject({
        network: 'simulated',
        note: 'Simulated prices for the local test ledger; they are not market data.',
        source: 'simulated',
        ok: true,
      });
      expect(bySymbol(res.body)).toMatchObject({
        // As the simulation's own market sells it (DEFAULT_USDC_PER_XLM in scripts/rig/sim-horizon.mjs): one price everywhere.
        XLM: { priceUsd: '0.25', source: 'simulated', asOf: null },
        USDC: { priceUsd: '1', source: 'simulated' },
        XTAR: { priceUsd: null, source: 'none' },
      });
      expect(spy).not.toHaveBeenCalled();
    });

    it('also when only the RPC is loopback', async () => {
      Object.assign(env, { REFLECTOR_URL: 'http://localhost:8000/soroban/rpc' });
      oracleAnswers({});
      expect((await get('?symbols=XLM')).body.network).toBe('simulated');
    });
  });

  describe('symbols', () => {
    it('trims and upper-cases, defaults to XLM, drops entries that cannot be asset codes and caps the list', async () => {
      oracleAnswers({ XLM: reflector('0.1186') });
      expect((await get('?symbols= xlm ')).body.prices.map((p: { symbol: string }) => p.symbol)).toEqual(['XLM']);
      expect((await get('')).body.prices.map((p: { symbol: string }) => p.symbol)).toEqual(['XLM']);
      expect((await get('?symbols=,,,')).body.prices.map((p: { symbol: string }) => p.symbol)).toEqual(['XLM']);
      expect((await get('?symbols=XLM,<b>,TOOLONGASSETCODE1')).body.prices.map((p: { symbol: string }) => p.symbol)).toEqual(['XLM']);
      const many = Array.from({ length: 30 }, (_, i) => 'T' + i).join(',');
      expect((await get('?symbols=' + many)).body.prices).toHaveLength(20);
    });
  });

  describe('GET /api/prices/single/:symbol', () => {
    it('follows the same rules and keeps the price fields at the top level', async () => {
      oracleAnswers({ XLM: reflector('0.11858125504796') });
      const res = await get('/single/xlm');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        symbol: 'XLM',
        priceUsd: '0.11858125504796',
        source: 'reflector',
        asOf: AS_OF,
        stale: false,
        updatedAt: AS_OF,
        network: 'testnet',
        ok: true,
      });
    });

    it('answers source none for an unknown symbol instead of an error', async () => {
      oracleAnswers({});
      const res = await get('/single/INVALID');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ symbol: 'INVALID', priceUsd: null, source: 'none', ok: true });
    });
  });
});
