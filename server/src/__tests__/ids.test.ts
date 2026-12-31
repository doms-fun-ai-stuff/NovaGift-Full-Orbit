import { describe, it, expect, vi, afterEach } from 'vitest';

// randomBytes stays real unless a test hands it fixed bytes.
const bytes = vi.hoisted(() => ({ fixed: null as Buffer | null }));
vi.mock('crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('crypto')>();
  const randomBytes = (size: number) => bytes.fixed ?? actual.randomBytes(size);
  return { ...actual, default: { ...actual, randomBytes }, randomBytes };
});

import { shortCode } from '../lib/ids';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

afterEach(() => {
  bytes.fixed = null;
});

describe('shortCode carries five random bits in every symbol (review claim 11)', () => {
  it('takes each symbol from its own byte, so eight symbols need eight bytes', () => {
    bytes.fixed = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(shortCode(8)).toBe('ABCDEFGH');
    bytes.fixed = Buffer.from([31, 63, 95, 127, 159, 191, 223, 255]); // the low five bits are all ones
    expect(shortCode(8)).toBe('99999999');
    bytes.fixed = Buffer.from([32, 64, 96, 128, 160, 192, 224, 0]); // the low five bits are all zeros
    expect(shortCode(8)).toBe('AAAAAAAA');
  });

  it('uses all 32 symbols at every position, about equally often', () => {
    const samples = 32 * 400;
    const counts = Array.from({ length: 8 }, () => new Map<string, number>());
    for (let n = 0; n < samples; n++) {
      const code = shortCode(8);
      for (let i = 0; i < 8; i++) counts[i].set(code[i], (counts[i].get(code[i]) ?? 0) + 1);
    }
    counts.forEach((position, i) => {
      expect([...position.keys()].sort().join(''), 'position ' + i).toBe([...ALPHABET].sort().join(''));
      // 400 expected per symbol; the bounds are more than seven standard deviations away.
      for (const [symbol, count] of position) {
        expect(count, 'position ' + i + ' symbol ' + symbol).toBeGreaterThan(250);
        expect(count, 'position ' + i + ' symbol ' + symbol).toBeLessThan(550);
      }
    });
  });
});
