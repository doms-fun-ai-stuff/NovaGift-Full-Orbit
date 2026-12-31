/**
 * Create a gift in the new look (S13b): the banner carries the page's name while the form is blank, and a started
 * gift keeps its plain title. What Send does with the money stands above Send, on the page itself and not only to
 * the eye (the started gift's sentences: components/gift/moneySentences.test.tsx).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@/test-utils';
import { HOST, mockApi } from '@/test/apiMocks';
import { makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import type { GiftDraft } from '@/lib/giftDraft';
import { starter } from '@/components/gift/useDesign';
import { Create } from './Create';

const page = vi.hoisted(() => ({ sender: {} as Record<string, unknown>, signedOutElsewhere: false }));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({ useStudioAuthBootstrap: () => ({}) }));
vi.mock('@/hooks/useSendGift', async (original) => ({
  ...(await original<typeof import('@/hooks/useSendGift')>()),
  useSendGift: () => page.sender,
}));
vi.mock('@/lib/walletScope', async (original) => ({
  ...(await original<typeof import('@/lib/walletScope')>()),
  useSignedOutElsewhere: () => page.signedOutElsewhere,
}));

const draft: GiftDraft = {
  amount: '3', email: 'bob@example.test', senderName: 'Jules', note: '', expiresInMinutes: 60,
  owner: HOST, idempotencyKey: 'k', presentation: starter, projectId: 'proj_1',
};
function show(sender: Record<string, unknown>) {
  page.sender = { phase: 'idle', draft: null, step: null, error: null, funding: null, changed: null, changedPaidAtomic: null, ownerWallet: HOST, paymentPending: false, ...sender };
  render(<Create />);
}

beforeEach(() => {
  page.signedOutElsewhere = false;
  mockApi({ 'GET /api/aura': { body: makeAura(0) } });
});
afterEach(signOutHost);

describe('Create a gift: the banner', () => {
  it('carries the page name while the form is blank', () => {
    show({});
    expect(screen.getByRole('heading', { level: 1, name: 'Create a gift' }).closest('header')).toHaveClass('nv-create-banner');
  });

  it('is not shown over a gift that was started: that page keeps its plain title', () => {
    show({ phase: 'resume', draft });
    expect(screen.getByRole('heading', { level: 1, name: 'Your gift' }).closest('.nv-title')).not.toBeNull();
    expect(document.querySelector('.nv-create-banner')).toBeNull();
  });
});

describe('Create a gift: a sentence stands above the button it is about', () => {
  /** Every one of these parts is on the page, in this order. */
  function inOrder(...parts: HTMLElement[]) {
    for (let i = 1; i < parts.length; i += 1) {
      const follows = !!(parts[i - 1].compareDocumentPosition(parts[i]) & Node.DOCUMENT_POSITION_FOLLOWING);
      expect(follows, `"${parts[i - 1].textContent}" stands above "${parts[i].textContent}"`).toBe(true);
    }
  }

  it('why the last try failed, then what Send does with the money, then Send', () => {
    signInHost();
    show({ error: 'Could not reach NovaGift.' });
    inOrder(screen.getByTestId('gift-note'), screen.getByText('Could not reach NovaGift.'), screen.getByText(/You approve one payment in your wallet/), screen.getByTestId('gift-send'));
  });

  it('why the form was cleared, then what is asked of the wallet, then Connect', () => {
    page.signedOutElsewhere = true;
    show({ ownerWallet: null });
    inOrder(screen.getByTestId('gift-note'), screen.getByTestId('gift-signed-out-why'), screen.getByText(/You approve one payment in your wallet/), screen.getByTestId('gift-connect'));
  });
});
