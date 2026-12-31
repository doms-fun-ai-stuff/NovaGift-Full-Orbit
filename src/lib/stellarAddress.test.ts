import { describe, it, expect } from 'vitest';
import { isValidStellarAddress, normalizeAddress, shortAddress } from './stellarAddress';

const VALID = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';

describe('isValidStellarAddress', () => {
  it('accepts a real account address, with stray spaces or lower case', () => {
    expect(isValidStellarAddress(VALID)).toBe(true);
    expect(isValidStellarAddress(`  ${VALID} `)).toBe(true);
    expect(isValidStellarAddress(VALID.toLowerCase())).toBe(true);
  });

  it('rejects partial input, a bad checksum, secrets and contract addresses', () => {
    expect(isValidStellarAddress('')).toBe(false);
    expect(isValidStellarAddress(VALID.slice(0, 20))).toBe(false);
    expect(isValidStellarAddress(VALID.slice(0, 55) + 'A')).toBe(false);
    expect(isValidStellarAddress('S' + VALID.slice(1))).toBe(false);
    expect(isValidStellarAddress('CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC')).toBe(false);
  });
});

describe('normalizeAddress and shortAddress', () => {
  it('normalizes and shortens', () => {
    expect(normalizeAddress(' gabc ')).toBe('GABC');
    expect(shortAddress(VALID)).toBe('GAAZ…CWN7');
    expect(shortAddress('GABC')).toBe('GABC');
  });
});
