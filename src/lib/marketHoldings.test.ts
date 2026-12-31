import { describe, it, expect } from 'vitest';
import type { MarketPrice } from '@/api/prices.api';
import { CIRCLE_TESTNET_USDC_ISSUER, holdingsOf, marketRows, priceSymbolOf, priceSymbolsFor, pricedTotal, sourceText } from './marketHoldings';

const LOOKALIKE_ISSUER = 'GDLOOKALIKEUSDCISSUERXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX';
const NOW = Date.parse('2026-12-19T20:00:00Z');
const price = (symbol: string, over: Partial<MarketPrice> = {}): MarketPrice => ({
  symbol,
  priceUsd: symbol === 'USDC' ? '1.00' : '0.1188',
  source: symbol === 'USDC' ? 'pegged' : 'reflector',
  asOf: '2026-12-19T19:58:00Z',
  stale: false,
  ...over,
});

describe('market holdings', () => {
  it('prices assets by code and issuer, never by code alone', () => {
    expect(priceSymbolOf('XLM', null)).toBe('XLM');
    expect(priceSymbolOf('USDC', CIRCLE_TESTNET_USDC_ISSUER)).toBe('USDC');
    expect(priceSymbolOf('USDC', LOOKALIKE_ISSUER)).toBeNull();
    expect(priceSymbolOf('XLM', LOOKALIKE_ISSUER)).toBeNull(); // an issued "XLM" is not lumens
  });

  it('lists XLM and every other asset with a balance, and asks prices only for priceable ones', () => {
    const holdings = holdingsOf('45.1234567', [
      { code: 'XLM', issuer: null, balance: '45.1234567' },
      { code: 'USDC', issuer: CIRCLE_TESTNET_USDC_ISSUER, balance: '10.0000000' },
      { code: 'USDC', issuer: LOOKALIKE_ISSUER, balance: '500.0000000' },
      { code: 'AQUA', issuer: LOOKALIKE_ISSUER, balance: '0.0000000' },
    ]);
    expect(holdings.map((h) => [h.code, h.issuer, h.priceSymbol])).toEqual([
      ['XLM', null, 'XLM'],
      ['USDC', CIRCLE_TESTNET_USDC_ISSUER, 'USDC'],
      ['USDC', LOOKALIKE_ISSUER, null],
    ]);
    expect(priceSymbolsFor(holdings)).toEqual(['XLM', 'USDC']);
    expect(holdingsOf('0', [])).toEqual([{ code: 'XLM', issuer: null, balance: '0', priceSymbol: 'XLM' }]);
  });

  it('values each holding exactly, largest first, and totals only what has a price', () => {
    const holdings = holdingsOf('45.1234567', [
      { code: 'USDC', issuer: CIRCLE_TESTNET_USDC_ISSUER, balance: '10.0000000' },
      { code: 'USDC', issuer: LOOKALIKE_ISSUER, balance: '500.0000000' },
    ]);
    const prices = [price('XLM'), price('USDC')];
    const rows = marketRows(holdings, (s) => prices.find((p) => p.symbol === s));
    expect(rows.map((r) => [r.code, r.issuer === LOOKALIKE_ISSUER ? 'lookalike' : 'ok', r.valueUsd])).toEqual([
      ['USDC', 'ok', '10'],
      ['XLM', 'ok', '5.36066665596'],
      ['USDC', 'lookalike', null],
    ]);
    expect(pricedTotal(rows)).toBe('15.36066665596');
  });

  it('gives no total when nothing can be priced', () => {
    const rows = marketRows(holdingsOf('2', []), () => price('XLM', { priceUsd: null, source: 'unavailable' }));
    expect(rows[0].valueUsd).toBeNull();
    expect(pricedTotal(rows)).toBeNull();
  });

  it('says where each price came from and how old it is', () => {
    expect(sourceText('XLM', price('XLM'), NOW)).toBe('Reflector, 2 min ago');
    expect(sourceText('XLM', price('XLM', { asOf: '2026-12-19T19:59:40Z' }), NOW)).toBe('Reflector, just now');
    expect(sourceText('XLM', price('XLM', { asOf: '2026-12-19T19:53:00Z', stale: true }), NOW)).toBe('Reflector, 7 min ago (stale)');
    expect(sourceText('USDC', price('USDC'), NOW)).toBe('Pegged to USD');
    expect(sourceText('XLM', price('XLM', { source: 'simulated' }), NOW)).toBe('Simulated');
    expect(sourceText('XLM', price('XLM', { priceUsd: null, source: 'unavailable' }), NOW)).toBe('Unavailable right now');
    expect(sourceText('XLM', price('XLM', { source: 'unknown' }), NOW)).toBe('Unavailable right now');
    expect(sourceText('XTAR', price('XTAR', { priceUsd: null, source: 'none' }), NOW)).toBe('No reference price');
    expect(sourceText(null, undefined, NOW)).toBe('No reference price');
  });
});
