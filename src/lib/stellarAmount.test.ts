import { describe, it, expect } from 'vitest';
import { formatAsset, formatXlm, stroopsToXlm, trimDecimal, xlmToStroops, formatDecimalAmount } from './stellarAmount';

describe('stroopsToXlm', () => {
  it('formats whole and fractional amounts exactly', () => {
    expect(stroopsToXlm('30000000')).toBe('3');
    expect(stroopsToXlm('60000000')).toBe('6');
    expect(stroopsToXlm('15000001')).toBe('1.5000001');
    expect(stroopsToXlm('1')).toBe('0.0000001');
    expect(stroopsToXlm('0')).toBe('0');
    expect(stroopsToXlm(25000000n)).toBe('2.5');
  });

  it('stays exact beyond the float-safe integer range', () => {
    // 2^63 - 1 stroops, the largest Stellar amount: a float would round this.
    expect(stroopsToXlm('9223372036854775807')).toBe('922337203685.4775807');
  });

  it('keeps the sign of negative amounts', () => {
    expect(stroopsToXlm('-5000000')).toBe('-0.5');
  });

  it('rejects anything that is not an integer string', () => {
    expect(() => stroopsToXlm('3.5')).toThrow();
    expect(() => stroopsToXlm('abc')).toThrow();
    expect(() => stroopsToXlm('')).toThrow();
  });
});

describe('xlmToStroops', () => {
  it('round-trips with stroopsToXlm', () => {
    for (const s of ['0', '1', '30000000', '15000001', '9223372036854775807']) {
      expect(xlmToStroops(stroopsToXlm(s))).toBe(BigInt(s));
    }
  });

  it('refuses more than seven decimals rather than rounding', () => {
    expect(() => xlmToStroops('1.00000001')).toThrow();
    expect(() => xlmToStroops('-1')).toThrow();
  });
});

describe('formatXlm', () => {
  it('appends the asset code and shows a dash when the value is missing', () => {
    expect(formatXlm('30000000')).toBe('3 XLM');
    expect(formatXlm(null)).toBe('—');
    expect(formatXlm(undefined)).toBe('—');
  });
});

describe('formatAsset', () => {
  it('formats USDC exactly with seven trimmed decimals', () => {
    expect(formatAsset('66123456', 'USDC')).toBe('6.6123456 USDC');
    expect(formatAsset('66100000', 'USDC')).toBe('6.61 USDC');
    expect(formatAsset('1', 'USDC')).toBe('0.0000001 USDC');
    expect(formatAsset(null, 'USDC')).toBe('—');
  });
});

describe('trimDecimal', () => {
  it('drops trailing zeros only from decimal strings', () => {
    expect(trimDecimal('3.0000000')).toBe('3');
    expect(trimDecimal('3.5000000')).toBe('3.5');
    expect(trimDecimal('30')).toBe('30');
    expect(trimDecimal('3')).toBe('3');
  });

  it('formats an API amount exactly, grouped, with up to 7 decimals', () => {
    expect(formatDecimalAmount('100', 'XLM')).toBe('100 XLM');
    expect(formatDecimalAmount('100.5', 'XLM')).toBe('100.5 XLM');
    expect(formatDecimalAmount('1000.123456', 'USDC')).toBe('1,000.123456 USDC');
    expect(formatDecimalAmount('0.0000001', 'XLM')).toBe('0.0000001 XLM');
    expect(formatDecimalAmount('1000000', 'XLM')).toBe('1,000,000 XLM');
    expect(formatDecimalAmount('1234567.8900000', 'USDC')).toBe('1,234,567.89 USDC');
    expect(formatDecimalAmount('invalid', 'XLM')).toBe('invalid XLM');
    expect(formatDecimalAmount('', 'XLM')).toBe(' XLM');
  });
});
