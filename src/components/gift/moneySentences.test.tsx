/**
 * A started gift (S13b): a sentence about the sender's money stands above the button it is about, on the page
 * itself and not only to the eye. Whoever reads down the panel, or listens to it, has the sentence before the choice.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { GUEST_A, HOST, makeFunding, mockApi, TX_HASH } from '@/test/apiMocks';
import { makeAura } from '@/test/auraFixture';
import type { GiftDraft } from '@/lib/giftDraft';
import type { useSendGift } from '@/hooks/useSendGift';
import { PAY_AGAIN_NOTE } from '@/components/studio/useEventDeposit';
import { GiftProgress } from './GiftProgress';
import { starter } from './useDesign';

const page = vi.hoisted(() => ({ deposit: {} as Record<string, unknown>, signIn: vi.fn() }));
vi.mock('@/components/studio/useEventDeposit', async (original) => ({
  ...(await original<typeof import('@/components/studio/useEventDeposit')>()),
  useEventDeposit: () => ({ stage: 'idle', error: null, notice: null, pending: null, unresolved: false, ended: false, signInEnded: false, earlierPaymentUnknown: false, ...page.deposit }),
}));
vi.mock('@/hooks/useAura', async (original) => {
  const real = await original<typeof import('@/hooks/useAura')>();
  return { ...real, useAura: () => ({ ...real.useAura(), signIn: page.signIn }) };
});

const gift = (over: Partial<GiftDraft> = {}): GiftDraft => ({
  amount: '3', email: 'bob@example.test', senderName: 'Jules', note: '', expiresInMinutes: 60,
  owner: HOST, idempotencyKey: 'k', presentation: starter, projectId: 'proj_1', ...over,
});
function show(sender: Record<string, unknown>, draft = gift()) {
  const whole = { phase: 'resume', draft, step: null, error: null, funding: null, changed: null, changedPaidAtomic: null, ownerWallet: HOST, paymentPending: false, ...sender };
  return render(<GiftProgress sender={whole as unknown as ReturnType<typeof useSendGift>} draft={draft} onContinue={vi.fn()} />);
}
const paying = (deposit: Record<string, unknown>) => {
  page.deposit = deposit;
  return show({ phase: 'paying', funding: makeFunding({ required: 3 }) });
};
/** Every one of these parts is on the page, in this order. */
function inOrder(...parts: HTMLElement[]) {
  for (let i = 1; i < parts.length; i += 1) {
    const follows = !!(parts[i - 1].compareDocumentPosition(parts[i]) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows, `"${parts[i - 1].textContent}" stands above "${parts[i].textContent}"`).toBe(true);
  }
}
const at = (id: string) => screen.getByTestId(id);

beforeEach(() => {
  page.deposit = {};
  page.signIn.mockReset();
  mockApi({ 'GET /api/aura': { body: makeAura(0) } });
});

describe('a sentence about money stands above the button it is about', () => {
  it('the payment: an error before Approve and Check again', () => {
    paying({ error: 'NovaGift could not check Stellar for an earlier payment.', earlierPaymentUnknown: true });
    inOrder(at('gift-pay-error'), at('gift-pay'), at('gift-pay-recheck'));
  });

  it('the payment: a notice before Approve', () => {
    paying({ notice: { text: 'You declined the payment in your wallet, so nothing was sent.' } });
    inOrder(at('gift-pay-notice'), at('gift-pay'));
  });

  it('the payment: one that is still being confirmed is explained before Check again', () => {
    paying({ pending: { hash: TX_HASH }, error: 'The payment is still not found on Stellar.' });
    inOrder(at('gift-pay-error'), at('gift-pay-pending'), at('gift-pay-check'));
  });

  it('the payment: one that was not found is explained before Check again, and Pay again before it can be pressed', () => {
    paying({ pending: { hash: TX_HASH }, unresolved: true, error: 'The payment is still not found on Stellar.' });
    inOrder(at('gift-pay-error'), at('gift-pay-unresolved'), at('gift-pay-check'), screen.getByText(PAY_AGAIN_NOTE), at('gift-pay-again'));
  });

  it('the payment: when the sign-in ended, the reason, then Sign in again, then Approve', async () => {
    page.signIn.mockRejectedValue(new Error('no'));
    paying({ signInEnded: true, error: 'Your sign-in ended, so the payment you approved was not sent.' });
    inOrder(at('gift-pay-error'), at('gift-pay-sign-in'), at('gift-pay'));
    await userEvent.setup().click(at('gift-pay-sign-in'));
    inOrder(at('gift-pay-error'), await screen.findByTestId('gift-pay-sign-in-error'), at('gift-pay-sign-in'), at('gift-pay'));
  });

  it('a gift to a wallet that is paid and not sent: where the money is, before Try again', () => {
    show(
      { funding: makeFunding({ required: 3, funded: 3 }), error: 'This wallet cannot take the payment.' },
      gift({ email: '', wallet: GUEST_A, network: 'Test SDF Network ; September 2015', recipientName: 'Maya' }),
    );
    inOrder(at('gift-error'), at('gift-paid-unsent'), at('gift-continue'), at('gift-paid-studio'), at('gift-start-new'));
  });

  it('a gift that may have been sent: that it can go out only once, before Send this gift again', () => {
    show({ phase: 'unknown', error: 'Could not reach NovaGift.' }, gift({ sendPending: true }));
    inOrder(at('gift-error'), at('gift-check-send'), screen.getByText(/^It can go out only once/), at('gift-send-again'), at('gift-paid-studio'));
  });

  it('a gift changed in Studio: where it is now, before the two choices', () => {
    show({ phase: 'changed', changed: [{ email: 'theo@example.test', amount: '4.5' }] });
    inOrder(at('gift-changed-notice'), at('gift-changed-studio'), at('gift-use-studio-version'), at('gift-start-new'));
  });
});
