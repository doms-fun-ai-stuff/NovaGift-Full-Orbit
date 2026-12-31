import { describe, it, expect } from 'vitest';
import { formatSenderName } from '../format.js';

describe('formatSenderName', () => {
  it('should return default name for null or undefined', () => {
    expect(formatSenderName(null)).toBe('NovaGift Sender');
    expect(formatSenderName(undefined)).toBe('NovaGift Sender');
    expect(formatSenderName('')).toBe('NovaGift Sender');
  });

  it('should truncate Stellar public keys', () => {
    const publicKey = 'GCKWUQGSVO5YMNRMWVQRTQHFKR3EXETCWHMSZ2JDLVRHYWGHKHGEZTK4';
    expect(formatSenderName(publicKey)).toBe('GCKW...ZTK4');
  });

  it('should handle short public keys', () => {
    const shortKey = 'GABC123XYZ';
    expect(formatSenderName(shortKey)).toBe('GABC...3XYZ');
  });

  it('should return display names as-is', () => {
    expect(formatSenderName('Alice')).toBe('Alice');
    expect(formatSenderName('Bob Smith')).toBe('Bob Smith');
    expect(formatSenderName('user@example.com')).toBe('user@example.com');
  });

  it('should not truncate non-G-prefixed strings', () => {
    expect(formatSenderName('ABCDEFGHIJKLMNOP')).toBe('ABCDEFGHIJKLMNOP');
  });
});
