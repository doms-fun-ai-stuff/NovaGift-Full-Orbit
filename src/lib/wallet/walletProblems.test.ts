import { describe, it, expect } from 'vitest';
import { accountChangedProblem, classifyWalletError, WalletProblemError, wrongNetworkProblem } from './walletProblems';

describe('classifyWalletError', () => {
  it.each([
    ['User declined access', 'rejected'], // Freighter throws bare strings
    [new Error('Request rejected from the wallet'), 'rejected'], // xBull
    [Object.assign(new Error('no elements in sequence'), { name: 'EmptyError' }), 'session_expired'], // xBull
    [new Error('Decrypted message is null'), 'session_expired'], // stale xBull session
    [{ code: -4, message: 'Action request was rejected by the user' }, 'rejected'], // Albedo
    [new Error('Freighter is not connected'), 'no_wallet'],
  ])('reads %o as %s', (error, kind) => {
    expect(classifyWalletError(error)?.kind).toBe(kind);
  });

  // The answers as the real wallets gave them to our page on 30 December 2026.
  it.each([
    ['Rabet 1.8.0', { error: 'user-rejected' }],
    ['Albedo', { error: { message: 'Action request was rejected by the user.', code: -4 } }],
    ['a code without words', { code: -4 }],
  ])("reads %s's no to a signature as declined", (_, answer) => {
    expect(classifyWalletError(answer)).toEqual({ kind: 'rejected', message: 'You declined in your wallet, so nothing was signed.' });
  });

  it.each([
    ["Rabet's other words", { error: 'not-connected' }],
    ["Rabet's word inside a longer one", { error: 'user-rejected-by-policy' }],
    ["Albedo's other codes", { error: { message: 'External error occurred.', code: -1 } }],
    ['the code as text', { error: { code: '-4' } }],
    ['no error in it', { error: null }],
    ['an empty answer', {}],
    ['nothing', null],
  ])('does not take %s for a no', (_, answer) => {
    expect(classifyWalletError(answer)).toBeNull();
  });

  it('passes classified problems through and ignores unrelated errors', () => {
    const problem = wrongNetworkProblem('PUBLIC');
    expect(classifyWalletError(new WalletProblemError(problem))).toBe(problem);
    expect(classifyWalletError(new Error('HTTP 500'))).toBeNull();
  });

  it('names the network to switch to and the accounts involved', () => {
    expect(wrongNetworkProblem('PUBLIC').message).toMatch(/set to PUBLIC\. Switch it to Testnet.*Nothing was signed/);
    // The same sentence, but a wallet that did sign is not said to have signed nothing.
    expect(wrongNetworkProblem('PUBLIC', true).message).toMatch(/set to PUBLIC\. Switch it to Testnet.*try again\. NovaGift did not send this signature\.$/);
    expect(accountChangedProblem('GAAAAAAAAAAAAAAAAAAA1111', 'GBBBBBBBBBBBBBBBBBBB2222').message).toMatch(
      /using account GAAA…1111, but this event belongs to GBBB…2222/,
    );
  });
});
