import { describe, expect, it } from 'vitest';
import { amountProblem, emailProblem, giftStroops, newWalletWarning, senderNameProblem } from './giftForm';

describe('gift form rules', () => {
  it('accepts exact amounts of at least 1 XLM with up to 7 decimals, like the server', () => {
    expect(giftStroops('1')).toBe(10_000_000n);
    expect(giftStroops('2.5000001')).toBe(25_000_001n);
    for (const bad of ['', '0.9999999', '0', '1.12345678', 'abc', '-3', '1e3']) {
      expect(giftStroops(bad)).toBeNull();
      expect(amountProblem(bad)).toBe('Enter an amount of at least 1 XLM, such as 5 or 2.5, with up to 7 decimals.');
    }
    expect(amountProblem('5')).toBeNull();
  });

  it('requires a recipient email and the sender name', () => {
    expect(emailProblem('')).toMatch(/email/);
    expect(emailProblem('bob@')).toMatch(/email/);
    expect(emailProblem(' bob@example.test ')).toBeNull();
    expect(senderNameProblem('  ')).toMatch(/your name/i);
    expect(senderNameProblem('Alice')).toBeNull();
  });

  it('warns, without refusing, when a brand-new wallet could not collect the amount', () => {
    const min = 30_000_000n;
    expect(newWalletWarning('2', min)).toBe(
      'Gifts under 3 XLM cannot reach a brand-new wallet: opening one on Stellar takes 3 XLM. A recipient who already has a Stellar wallet can collect it.',
    );
    expect(newWalletWarning('3', min)).toBeNull();
    expect(newWalletWarning('0.5', min)).toBeNull(); // not a valid gift at all: the amount rule speaks instead
    expect(newWalletWarning('2', '50000000')).toMatch(/^Gifts under 5 XLM/); // the server's value, as a stroop string
  });

  it('assumes no minimum before the server has reported one', () => {
    expect(newWalletWarning('1', null)).toBeNull();
    expect(newWalletWarning('1', undefined)).toBeNull();
  });
});
