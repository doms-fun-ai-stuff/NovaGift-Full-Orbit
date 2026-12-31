import { describe, expect, it } from 'vitest';
import { GUEST_A, HOST } from '@/test/apiMocks';
import { shortAddress } from './stellarAddress';
import { BINDING_MESSAGES, boundGiftStatus, isBoundTo, newWalletCaution, recipientLabel, walletProblem } from './boundGift';

it('a collected gift whose payments were given up is not confirmed yet, never "did not go through"', () => {
  const status = (payout: object) => boundGiftStatus({ status: 'REDEEMED', payout: { status: 'failed', txHash: null, ...payout } });
  expect(status({})).toBe('Collected: payment did not go through');
  expect(status({ paymentsTried: { failed: 5, neverArrived: 0 } })).toBe('Collected: payment not confirmed yet');
});

describe('a gift to a wallet: what the form checks before the sender confirms', () => {
  it('asks for the address, refuses a malformed one and the sender\'s own wallet, in the server\'s reasons', () => {
    expect(walletProblem('', HOST)).toBe("Enter the recipient's Stellar address.");
    expect(walletProblem('   ', HOST)).toBe("Enter the recipient's Stellar address.");
    // Malformed: too short, a bad checksum, a secret key, a muxed address.
    for (const bad of ['GABC', GUEST_A.slice(0, 55) + 'A', 'S' + GUEST_A.slice(1), 'M' + GUEST_A.slice(1)]) {
      expect(walletProblem(bad, HOST), bad).toBe(BINDING_MESSAGES.wallet_required);
    }
    expect(walletProblem(HOST, HOST)).toBe(BINDING_MESSAGES.recipient_is_sender);
    expect(walletProblem(' ' + HOST.toLowerCase() + ' ', HOST)).toBe(BINDING_MESSAGES.recipient_is_sender);
    expect(walletProblem(GUEST_A, HOST)).toBeNull();
    expect(walletProblem(GUEST_A, null)).toBeNull();
  });

  it('words every refusal of the server in a full sentence', () => {
    for (const code of ['bound_gifts_disabled', 'wallet_required', 'network_mismatch', 'recipient_is_sender', 'recipient_is_distribution', 'duplicate_wallet', 'destination_requires_memo', 'horizon_unavailable']) {
      expect(BINDING_MESSAGES[code], code).toMatch(/^[A-Z].*\.$/);
    }
    expect(BINDING_MESSAGES.recipient_is_sender).toBe('A gift cannot be sent to your own wallet.');
    expect(BINDING_MESSAGES.network_mismatch).toContain('network');
  });

  it('warns before the sender confirms when the amount could not open a wallet that is not on the ledger yet, and only then', () => {
    const MIN = '30000000';
    expect(newWalletCaution(['2'], MIN, 'confirm')).toBe(
      '2 XLM is less than 3 XLM, the least that opens a new wallet on Stellar. If this wallet has never received XLM, the gift is refused when you confirm, before anything is paid. A wallet that already holds XLM can receive it.',
    );
    expect(newWalletCaution(['1.5'], MIN, 'add')).toContain('1.5 XLM is less than 3 XLM');
    expect(newWalletCaution(['1.5'], MIN, 'add')).toContain('the gift is refused when you add it, before anything is paid.');
    expect(newWalletCaution(['5', '1'], MIN, 'send')).toBe(
      'A gift under 3 XLM cannot open a new wallet on Stellar. If a wallet named here is not on Stellar when you send, its gift is refused and nothing is held for it: what you paid stays in this project.',
    );
    // Enough to open a wallet, or the minimum not known yet (nothing is guessed): no warning.
    for (const quiet of [newWalletCaution(['3'], MIN, 'confirm'), newWalletCaution(['5', '3'], MIN, 'send'), newWalletCaution(['2'], null, 'confirm'), newWalletCaution(['abc'], MIN, 'add')]) expect(quiet).toBeNull();
  });

  it('names the recipient of a draft: the email, or the name as given with the wallet, never an empty string', () => {
    expect(recipientLabel({ email: 'maya@inbox.test' })).toBe('maya@inbox.test');
    expect(recipientLabel({ email: '', wallet: GUEST_A })).toBe(`the wallet ${GUEST_A.slice(0, 4)}…${GUEST_A.slice(-4)}`);
    expect(recipientLabel({ email: '', wallet: GUEST_A, recipientName: 'Maya (test persona)' })).toBe(`Maya (test persona) (${GUEST_A.slice(0, 4)}…${GUEST_A.slice(-4)})`);
    // Without a name the row is stored under the shortened wallet: it is said once (walk round, 4.6).
    expect(recipientLabel({ wallet: GUEST_A, recipientName: shortAddress(GUEST_A) })).toBe(`the wallet ${shortAddress(GUEST_A)}`);
    expect(isBoundTo({ email: '', wallet: GUEST_A, network: 'Test SDF Network ; September 2015' })).toBe(true);
    // An ordinary recipient can carry a wallet for the sender's records: without a network it is not bound.
    expect(isBoundTo({ email: 'a@b.test', wallet: GUEST_A })).toBe(false);
    expect(isBoundTo({ email: 'a@b.test' })).toBe(false);
  });
});
