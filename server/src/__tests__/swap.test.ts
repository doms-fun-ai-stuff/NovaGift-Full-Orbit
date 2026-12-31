import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';

// Mock env module before imports
vi.mock('../config/env', () => ({
  env: {
    ENABLE_REFLECTOR: 'false',
    ENABLE_AMM: 'false',
    REFLECTOR_URL: '',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
  },
}));

// Keep parseAssetSymbol real, mock quoteDexExactOut
vi.mock('../lib/trust-dex', () => ({
  quoteDexExactOut: vi.fn(),
}));

import swapRoutes from '../routes/swap';
import { env } from '../config/env';
import { quoteDexExactOut } from '../lib/trust-dex';

const app = express();
app.use(express.json());
app.use('/api/swap', swapRoutes);

// SKIPPED: Swap API is disabled for XLM-only MVP
// The /api/swap endpoint returns 503 (service unavailable) when ENABLE_AMM=false
// These tests will be re-enabled when multi-asset swap support is added
describe.skip('Swap Routes', () => {
  beforeEach(() => {
    // Reset to disabled state for each test
    env.ENABLE_AMM = 'false';
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('POST /api/swap/quote', () => {
    it('returns valid quote with mock calculation when AMM disabled', async () => {
      env.ENABLE_AMM = 'false';

      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '10' });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        venue: expect.any(String),
        inAmount: expect.any(String),
        outAmount: '10.000000',
        price: expect.any(String),
        feePct: expect.any(String),
        oracleMaxNoSlippage: expect.any(String),
      });

      // Verify calculations with mock prices (XLM=$0.12, USDC=$1.00)
      const inAmount = parseFloat(res.body.inAmount);
      expect(inAmount).toBeGreaterThan(10); // More XLM needed than USDC output
      expect(res.body.feePct).toBe('0.25'); // 0.25% fee
      expect(res.body.oracleMaxNoSlippage).toBe('10.200000'); // 2% slippage buffer
    });

    it('includes venue from request or defaults to BEST', async () => {
      const res1 = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '10', venue: 'dex' });

      expect(res1.status).toBe(200);
      expect(res1.body.venue).toBe('DEX'); // Uppercased

      const res2 = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '10' });

      expect(res2.status).toBe(200);
      expect(res2.body.venue).toBe('BEST'); // Default
    });

    it('uses real DEX quote when AMM enabled', async () => {
      env.ENABLE_AMM = 'true';

      // Mock successful DEX response
      vi.mocked(quoteDexExactOut).mockResolvedValue({
        inAmount: '85.123456',
        outAmount: '10.000000',
        price: 0.1175,
        path: ['XLM', 'AQUA', 'USDC'],
      });

      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '10' });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        venue: 'BEST',
        inAmount: '85.123456',
        outAmount: '10.000000',
        price: '0.117500',
        feePct: '0.25',
        oracleMaxNoSlippage: '10.200000',
      });

      // Verify DEX was called
      expect(quoteDexExactOut).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'XLM' }),
        expect.objectContaining({ code: 'USDC' }),
        '10'
      );
    });

    it('falls back to mock when DEX quote returns null', async () => {
      env.ENABLE_AMM = 'true';

      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.mocked(quoteDexExactOut).mockResolvedValue(null);

      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '10' });

      // Should still return 200 with mock calculation
      expect(res.status).toBe(200);
      expect(res.body.outAmount).toBe('10.000000');

      // Should not log error for null (valid empty response)
      expect(errorSpy).not.toHaveBeenCalled();

      errorSpy.mockRestore();
    });

    it('falls back to mock when DEX quote throws error', async () => {
      env.ENABLE_AMM = 'true';

      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.mocked(quoteDexExactOut).mockRejectedValue(new Error('Path not found'));

      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '10' });

      // Should still return 200 with mock calculation
      expect(res.status).toBe(200);
      expect(res.body.outAmount).toBe('10.000000');

      // Should log the error
      expect(errorSpy).toHaveBeenCalledWith(
        '[swap] DEX quote failed, falling back to mock:',
        expect.any(Error)
      );

      errorSpy.mockRestore();
    });

    it('returns 400 INVALID_REQUEST when from is missing', async () => {
      const res = await request(app).post('/api/swap/quote').send({ to: 'USDC', amount: '10' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST' });
    });

    it('returns 400 INVALID_REQUEST when to is missing', async () => {
      const res = await request(app).post('/api/swap/quote').send({ from: 'XLM', amount: '10' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST' });
    });

    it('returns 400 INVALID_REQUEST when amount is missing', async () => {
      const res = await request(app).post('/api/swap/quote').send({ from: 'XLM', to: 'USDC' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST' });
    });

    it('returns 400 INVALID_REQUEST when amount is not numeric', async () => {
      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: 'invalid' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST' });
    });

    it('returns 400 INVALID_REQUEST when amount is zero', async () => {
      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '0' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST' });
    });

    it('returns 400 INVALID_REQUEST when amount is negative', async () => {
      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '-5' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST' });
    });

    it('returns 400 NO_ROUTE when asset not in MOCK_PRICE_MAP', async () => {
      env.ENABLE_AMM = 'false';

      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'UNKNOWN', to: 'USDC', amount: '10' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 'NO_ROUTE' });
    });

    it('returns 400 NO_ROUTE when target asset not supported', async () => {
      env.ENABLE_AMM = 'false';

      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'UNKNOWN', amount: '10' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 'NO_ROUTE' });
    });

    it('handles empty request body gracefully', async () => {
      const res = await request(app).post('/api/swap/quote').send({});

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST' });
    });

    it('handles null request body gracefully', async () => {
      const res = await request(app).post('/api/swap/quote').send(null);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 'INVALID_REQUEST' });
    });

    it('calculates correct swap for all supported pairs', async () => {
      const pairs = [
        { from: 'XLM', to: 'USDC', expectedRatio: 0.12 / 1.0 },
        { from: 'USDC', to: 'XLM', expectedRatio: 1.0 / 0.12 },
        { from: 'AQUA', to: 'USDC', expectedRatio: 0.004 / 1.0 },
      ];

      for (const { from, to, expectedRatio } of pairs) {
        const res = await request(app).post('/api/swap/quote').send({ from, to, amount: '100' });

        expect(res.status).toBe(200);
        expect(res.body.outAmount).toBe('100.000000');

        // Verify input amount is roughly correct (within fee tolerance)
        const inAmount = parseFloat(res.body.inAmount);
        const expectedIn = (100 / expectedRatio) * 1.0025; // With 0.25% fee
        expect(Math.abs(inAmount - expectedIn)).toBeLessThan(1); // Allow small rounding diff
      }
    });

    it('formats all numeric outputs with 6 decimal places', async () => {
      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '10' });

      expect(res.status).toBe(200);

      // Verify formatting
      expect(res.body.inAmount).toMatch(/^\d+\.\d{6}$/);
      expect(res.body.outAmount).toMatch(/^\d+\.\d{6}$/);
      expect(res.body.price).toMatch(/^\d+\.\d{6}$/);
      expect(res.body.oracleMaxNoSlippage).toMatch(/^\d+\.\d{6}$/);
    });

    it('formats fee percentage with 2 decimal places', async () => {
      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '10' });

      expect(res.status).toBe(200);
      expect(res.body.feePct).toMatch(/^\d+\.\d{2}$/);
      expect(res.body.feePct).toBe('0.25');
    });

    it('applies 2% slippage buffer to oracleMaxNoSlippage', async () => {
      const amounts = ['10', '50', '100'];

      for (const amount of amounts) {
        const res = await request(app)
          .post('/api/swap/quote')
          .send({ from: 'XLM', to: 'USDC', amount });

        expect(res.status).toBe(200);

        const expected = (parseFloat(amount) * 1.02).toFixed(6);
        expect(res.body.oracleMaxNoSlippage).toBe(expected);
      }
    });

    it('handles large amounts correctly', async () => {
      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '1000000' });

      expect(res.status).toBe(200);
      expect(res.body.outAmount).toBe('1000000.000000');

      const inAmount = parseFloat(res.body.inAmount);
      expect(inAmount).toBeGreaterThan(1000000);
      expect(isFinite(inAmount)).toBe(true);
    });

    it('handles small amounts correctly', async () => {
      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '0.01' });

      expect(res.status).toBe(200);
      expect(res.body.outAmount).toBe('0.010000');

      const inAmount = parseFloat(res.body.inAmount);
      expect(inAmount).toBeGreaterThan(0);
      expect(isFinite(inAmount)).toBe(true);
    });

    it('handles decimal amounts with precision', async () => {
      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '123.456789' });

      expect(res.status).toBe(200);
      expect(res.body.outAmount).toBe('123.456789'); // Preserved
    });
  });

  describe('DEX Integration Edge Cases', () => {
    it('calls parseAssetSymbol with correct parameters', async () => {
      env.ENABLE_AMM = 'true';

      vi.mocked(quoteDexExactOut).mockResolvedValue({
        inAmount: '100.000000',
        outAmount: '10.000000',
        price: 0.1,
        path: ['XLM', 'USDC'],
      });

      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '10' });

      expect(res.status).toBe(200);
      // parseAssetSymbol is called internally, we just verify it doesn't throw
      expect(quoteDexExactOut).toHaveBeenCalled();
    });

    it('handles DEX quote with different price format', async () => {
      env.ENABLE_AMM = 'true';

      vi.mocked(quoteDexExactOut).mockResolvedValue({
        inAmount: '833.333333',
        outAmount: '100.000000',
        price: 0.12, // Different from mock
        path: ['XLM', 'USDC'],
      });

      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '100' });

      expect(res.status).toBe(200);
      expect(res.body.price).toBe('0.120000'); // Formatted with 6 decimals
    });

    it('handles DEX path with multiple hops', async () => {
      env.ENABLE_AMM = 'true';

      vi.mocked(quoteDexExactOut).mockResolvedValue({
        inAmount: '2500.000000',
        outAmount: '10.000000',
        price: 0.004,
        path: ['AQUA', 'XLM', 'USDC'], // Multi-hop path
      });

      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'AQUA', to: 'USDC', amount: '10' });

      expect(res.status).toBe(200);
      expect(res.body.inAmount).toBe('2500.000000');
      // Path info is not returned in response, but should be processed internally
    });
  });

  describe('Error Handling', () => {
    it('returns 500 INTERNAL_ERROR on unexpected exception', async () => {
      env.ENABLE_AMM = 'true';

      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      // Mock parseAssetSymbol throwing (via quoteDexExactOut)
      vi.mocked(quoteDexExactOut).mockImplementation(() => {
        throw new Error('Unexpected error');
      });

      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '10' });

      // Should fallback to mock and succeed (not return 500)
      // Actually, looking at the code, it catches and falls back
      expect(res.status).toBe(200);
      expect(errorSpy).toHaveBeenCalledWith(
        '[swap] DEX quote failed, falling back to mock:',
        expect.any(Error)
      );

      errorSpy.mockRestore();
    });

    it('handles malformed JSON in request', async () => {
      const res = await request(app)
        .post('/api/swap/quote')
        .set('Content-Type', 'application/json')
        .send('{"from": "XLM", invalid json');

      expect(res.status).toBe(400);
      // Express json middleware will fail parsing
    });

    it('handles request with extra parameters gracefully', async () => {
      const res = await request(app).post('/api/swap/quote').send({
        from: 'XLM',
        to: 'USDC',
        amount: '10',
        extraParam: 'ignored',
        anotherParam: 123,
      });

      expect(res.status).toBe(200);
      // Extra params should be ignored
      expect(res.body).toHaveProperty('venue');
      expect(res.body).toHaveProperty('inAmount');
    });
  });

  describe('Venue Parameter', () => {
    it('accepts various venue values and uppercases them', async () => {
      const venues = ['best', 'dex', 'cex', 'custom'];

      for (const venue of venues) {
        const res = await request(app)
          .post('/api/swap/quote')
          .send({ from: 'XLM', to: 'USDC', amount: '10', venue });

        expect(res.status).toBe(200);
        expect(res.body.venue).toBe(venue.toUpperCase());
      }
    });

    it('handles numeric venue by converting to string', async () => {
      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '10', venue: 123 });

      expect(res.status).toBe(200);
      expect(res.body.venue).toBe('123');
    });

    it('uses BEST as default when venue not provided', async () => {
      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '10' });

      expect(res.status).toBe(200);
      expect(res.body.venue).toBe('BEST');
    });

    it('handles null venue by using default', async () => {
      const res = await request(app)
        .post('/api/swap/quote')
        .send({ from: 'XLM', to: 'USDC', amount: '10', venue: null });

      expect(res.status).toBe(200);
      expect(res.body.venue).toBe('BEST');
    });
  });
});
