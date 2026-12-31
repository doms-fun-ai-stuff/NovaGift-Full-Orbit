import { describe, it, expect } from 'vitest';
import { addDecimals, compareDecimals, formatPrice, formatUsd, isDecimal, multiplyDecimals, roundDecimal } from './decimal';

describe('exact decimal arithmetic', () => {
  it('multiplies exactly, without floating point', () => {
    expect(multiplyDecimals('45.1234567', '0.1188')).toBe('5.36066665596');
    expect(multiplyDecimals('0.1', '0.2')).toBe('0.02'); // 0.1 * 0.2 is 0.020000000000000004 in floating point
    expect(multiplyDecimals('10000000', '1.00')).toBe('10000000');
    expect(multiplyDecimals('0', '0.1188')).toBe('0');
    expect(multiplyDecimals('1e3', '1')).toBeNull();
    expect(multiplyDecimals('-1', '1')).toBeNull();
  });

  it('adds exactly across different scales', () => {
    expect(addDecimals(['5.36066665596', '10', '0.0000001'])).toBe('15.36066675596');
    expect(addDecimals(['0.1', '0.2'])).toBe('0.3');
    expect(addDecimals([])).toBe('0');
  });

  it('compares across scales', () => {
    expect(compareDecimals('10', '9.9999999')).toBe(1);
    expect(compareDecimals('1.50', '1.5')).toBe(0);
    expect(compareDecimals('0.1188', '1')).toBe(-1);
  });

  it('rounds half up only when asked, to a fixed number of places', () => {
    expect(roundDecimal('5.36066665596', 2)).toBe('5.36');
    expect(roundDecimal('0.005', 2)).toBe('0.01');
    expect(roundDecimal('0.0049999', 2)).toBe('0.00');
    expect(roundDecimal('9.995', 2)).toBe('10.00');
    expect(roundDecimal('3', 4)).toBe('3.0000');
  });

  it('formats dollars with grouping, and a tiny amount as under a cent', () => {
    expect(formatUsd('1234567.891')).toBe('$1,234,567.89');
    expect(formatUsd('0')).toBe('$0.00');
    expect(formatUsd('0.004')).toBe('< $0.01');
    expect(formatPrice('0.11883456')).toBe('$0.1188');
    expect(formatPrice('1')).toBe('$1.00');
  });

  it('accepts only plain decimal strings', () => {
    expect(isDecimal('0.1188')).toBe(true);
    expect(isDecimal('12')).toBe(true);
    expect(isDecimal(0.12)).toBe(false);
    expect(isDecimal('1,000')).toBe(false);
    expect(isDecimal('')).toBe(false);
  });
});
