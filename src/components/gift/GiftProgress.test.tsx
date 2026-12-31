/**
 * Review round 4 (front door): the progress panel never says more than is true. (A3) a gift sent after Pay again
 * says where an earlier payment that also left can be found; (B) step 1 never reads as done for more than was
 * paid; (C) a gift whose recipient was removed in Studio says so in its own sentence.
 */
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GUEST_A, makeFunding } from '@/test/apiMocks';
import { starter } from './useDesign';
import type { GiftDraft } from '@/lib/giftDraft';
import type { useSendGift } from '@/hooks/useSendGift';
import { GiftProgress } from './GiftProgress';

type Sender = ReturnType<typeof useSendGift>;
const draft = (over: Partial<GiftDraft> = {}): GiftDraft => ({
  amount: '5', email: 'bob@example.test', senderName: 'Alice', note: '', expiresInMinutes: 60,
  owner: 'GOWNER', idempotencyKey: 'k', presentation: starter, projectId: 'proj_gift', ...over,
});
function sender(over: Partial<Sender>): Sender {
  return {
    phase: 'resume', draft: null, funding: null, ownerWallet: null, step: null, error: null, autoPay: false, autoPayUsed: vi.fn(),
    changed: null, changedPaidAtomic: null, lastGift: null, paymentPending: false, moneyKnown: !!over.funding, designLocked: false,
    start: vi.fn(), paid: vi.fn(), reset: vi.fn(), startOver: vi.fn(), takeStudioVersion: vi.fn(), startNewGift: vi.fn(), markPaidAgain: vi.fn(),
    ...over,
  } as unknown as Sender;
}
const show = (s: Sender, d: GiftDraft) =>
  render(
    <MemoryRouter>
      <GiftProgress sender={s} draft={d} onContinue={vi.fn()} />
    </MemoryRouter>,
  );

describe('the gift progress panel (review round 4)', () => {
  it('A3: a gift sent after Pay again says that an earlier payment which also left can be found in Studio and taken back', () => {
    const d = draft({ sent: { expiresAt: null }, paidAgain: true });
    show(sender({ phase: 'sent', draft: d }), d);
    expect(screen.getByTestId('gift-sent-paid-again')).toHaveTextContent(
      "If your wallet shows that the earlier payment also left your account, you can find it from this gift's page in Studio and take it back.",
    );
  });

  it('on the local simulation an emailed gift says that its email reaches nobody; anywhere else it does not', () => {
    const d = draft({ sent: { expiresAt: null } });
    const props = { sender: sender({ phase: 'sent', draft: d }), draft: d, onContinue: vi.fn() };
    const { rerender } = render(<GiftProgress {...props} localMail />, { wrapper: MemoryRouter });
    expect(screen.getByTestId('gift-sent-local')).toHaveTextContent('This is the local simulation: its emails stay in an inbox on the computer that runs it.');
    rerender(<GiftProgress {...props} />);
    expect(screen.queryByTestId('gift-sent-local')).not.toBeInTheDocument();
  });

  it('A3: without Pay again, the sent state has no such sentence', () => {
    const d = draft({ sent: { expiresAt: null } });
    show(sender({ phase: 'sent', draft: d }), d);
    expect(screen.queryByTestId('gift-sent-paid-again')).not.toBeInTheDocument();
  });

  it.each([[3_000, 5_000], [60_000, 31_000]])('an emailed gift is "on its way" until its link expires, and for half a minute at most (link lives %i ms; review 4, S11)', (lives, later) => {
    vi.useFakeTimers();
    try {
      const d = draft({ sent: { expiresAt: new Date(Date.now() + lives).toISOString() } });
      show(sender({ phase: 'sent', draft: d }), d);
      expect(screen.getByTestId('gift-sent')).toHaveTextContent(/is on its way to bob@example.test.*They open the link/);
      act(() => vi.advanceTimersByTime(later));
      expect(screen.getByTestId('gift-sent')).toHaveTextContent('was emailed to bob@example.test. Check the latest status in Studio.');
      expect(screen.getByTestId('gift-sent')).not.toHaveTextContent(/is on its way|The link expires|They open the link/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('B: 5 XLM paid for a gift that now reads 7 XLM: step 1 is not done', () => {
    // The ledger still says fully funded (prepared for 5 XLM before the amount changed in Studio).
    const d = draft({ amount: '7' });
    show(sender({ phase: 'resume', draft: d, funding: makeFunding({ required: 5, funded: 5 }) }), d);
    expect(screen.getByTestId('gift-step-1')).not.toHaveAttribute('data-state', 'done');
  });

  it('B: step 1 names the rest still due, never the whole gift again, once part of it is paid', () => {
    const d = draft({ amount: '7' });
    // Before funding is prepared again the ledger still reads 5 of 5; afterwards it reads 5 of 7 with 2 due.
    const { unmount } = show(sender({ phase: 'resume', draft: d, funding: makeFunding({ required: 5, funded: 5 }) }), d);
    expect(screen.getByTestId('gift-step-1')).toHaveTextContent('approve the remaining 2 XLM in your wallet');
    unmount();
    show(sender({ phase: 'resume', draft: d, funding: makeFunding({ required: 7, funded: 5 }) }), d);
    expect(screen.getByTestId('gift-step-1')).toHaveTextContent('approve the remaining 2 XLM in your wallet');
    expect(screen.getByTestId('gift-step-1')).not.toHaveTextContent('approve 7 XLM');
  });

  it('B: with nothing paid yet, step 1 names the whole gift', () => {
    const d = draft({ amount: '7' });
    show(sender({ phase: 'resume', draft: d, funding: makeFunding({ required: 7, funded: 0 }) }), d);
    expect(screen.getByTestId('gift-step-1')).toHaveTextContent('approve 7 XLM in your wallet');
  });

  it('before the gift has been read, step 1 does not say that a payment is still to be approved', () => {
    const d = draft();
    show(sender({ phase: 'resume', draft: d, funding: null }), d);
    expect(screen.getByTestId('gift-step-1')).toHaveTextContent('1. Pay for the gift: 5 XLM, unless it is already paid');
  });

  it('B: paid in full for what it reads, step 1 is done', () => {
    const d = draft({ amount: '5' });
    show(sender({ phase: 'resume', draft: d, funding: makeFunding({ required: 5, funded: 5 }) }), d);
    expect(screen.getByTestId('gift-step-1')).toHaveAttribute('data-state', 'done');
  });

  it('review B2: 5 XLM paid for a gift that now reads 5 XLM is paid, although the project was prepared for 10', () => {
    const d = draft({ amount: '5' });
    show(sender({ phase: 'resume', draft: d, funding: makeFunding({ required: 10, funded: 5 }) }), d);
    expect(screen.getByTestId('gift-step-1')).toHaveAttribute('data-state', 'done');
    expect(screen.getByTestId('gift-step-1')).not.toHaveTextContent('remaining');
  });

  it('review B2: with an old total on the project, the rest is counted from the gift as it reads, never from that total', () => {
    const d = draft({ amount: '7' });
    show(sender({ phase: 'resume', draft: d, funding: makeFunding({ required: 10, funded: 5 }) }), d);
    expect(screen.getByTestId('gift-step-1')).toHaveTextContent('approve the remaining 2 XLM in your wallet');
  });

  it('C: the recipient removed in Studio has its own sentence, never "0 recipients"', () => {
    const d = draft();
    show(sender({ phase: 'changed', draft: d, changed: [] }), d);
    const notice = screen.getByTestId('gift-changed-notice');
    expect(notice).toHaveTextContent('The recipient was removed from this gift in Studio. No payment is recorded for this gift, and nothing was sent. Finish it in Studio, or start a new gift.');
    expect(notice).not.toHaveTextContent('0 recipients');
    expect(screen.queryByTestId('gift-use-studio-version')).not.toBeInTheDocument();
  });

  it('a Pay again click does not establish that NovaGift withheld a signed payment', () => {
    const d = draft({ paidAgain: true });
    show(sender({ phase: 'changed', draft: d, changed: [], funding: makeFunding({ required: 5, funded: 0 }) }), d);
    const notice = screen.getByTestId('gift-changed-notice');
    expect(notice).toHaveTextContent('No payment is recorded for this gift, and nothing was sent.');
    expect(notice).not.toHaveTextContent(/nothing was paid|nothing left|payment you approved/i);
  });
});

describe('what the page knows about the money of a saved gift', () => {
  const step = () => screen.getByTestId('gift-step-1');

  it('while a retry reads the gift, step 1 says that the payment is being checked and asks for no approval', () => {
    const d = draft();
    show(sender({ phase: 'working', step: 'Signing in with your wallet…', draft: d, funding: null }), d);
    expect(step()).toHaveTextContent('1. Pay for the gift: checking whether 5 XLM is already paid');
    expect(screen.getByTestId('gift-progress')).not.toHaveTextContent(/approve/i);
  });

  it('while a payment for it is still being checked, it asks for no approval either', () => {
    const d = draft();
    show(sender({ phase: 'paying', draft: d, funding: null, paymentPending: true }), d);
    expect(step()).toHaveTextContent('checking whether 5 XLM is already paid');
    expect(step()).not.toHaveTextContent(/approve/i);
  });

  it('asks to approve the whole amount only once it is known that nothing was paid, or before anything was saved', () => {
    const d = draft();
    const { unmount } = show(sender({ phase: 'working', draft: d, funding: null, moneyKnown: true }), d);
    expect(step()).toHaveTextContent('Pay for the gift: approve 5 XLM in your wallet');
    unmount();
    const fresh = draft({ projectId: undefined });
    show(sender({ phase: 'working', draft: fresh, funding: null, moneyKnown: true }), fresh);
    expect(step()).toHaveTextContent('Pay for the gift: approve 5 XLM in your wallet');
  });

  it('covered, it says so', () => {
    const d = draft();
    show(sender({ phase: 'resume', draft: d, funding: makeFunding({ required: 5, funded: 5 }), moneyKnown: true }), d);
    expect(step()).toHaveTextContent('1. Pay for the gift: 5 XLM is covered');
    expect(step()).not.toHaveTextContent(/approve/i);
  });

  it.each(['resume', 'working'] as const)('the money was taken back: nothing is being sent, and the heading does not say so (%s)', (phase) => {
    const d = draft();
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GiftProgress sender={sender({ phase, draft: d, funding: makeFunding({ required: 5, funded: 5, refunded: 5 }), moneyKnown: true })} draft={d} onContinue={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/^Gift of 5 XLM for bob@example\.test$/);
    expect(screen.getByTestId('gift-progress')).not.toHaveTextContent(/sending/i);
  });

  it('more was paid than the gift costs: what was paid is named, and the extra by itself', () => {
    const d = draft({ email: '', wallet: GUEST_A, network: 'Test SDF Network ; September 2015' });
    const { unmount } = show(sender({ phase: 'resume', draft: d, funding: makeFunding({ required: 5, funded: 7 }), moneyKnown: true }), d);
    expect(screen.getByTestId('gift-paid-unsent')).toHaveTextContent(
      /^The 7 XLM you paid is with this gift in Studio, 2 XLM more than its amount\. It was not sent and is not held for anyone\./,
    );
    unmount();
    show(sender({ phase: 'resume', draft: d, funding: makeFunding({ required: 5, funded: 5 }), moneyKnown: true }), d);
    expect(screen.getByTestId('gift-paid-unsent')).toHaveTextContent(/^The 5 XLM you paid is with this gift in Studio\. It was not sent/);
  });
});

describe('review round 5, item 6: a gift sent with more paid than its amount', () => {
  it('says the extra stays with the gift in Studio and can be taken back', () => {
    const d = draft({ amount: '3', sent: { expiresAt: null } });
    show(sender({ phase: 'sent', draft: d, funding: makeFunding({ required: 3, funded: 5 }) }), d);
    expect(screen.getByTestId('gift-sent-extra')).toHaveTextContent(
      "You paid 2 XLM more than this gift's amount. The extra stays with this gift in Studio, where you can take it back.",
    );
  });

  it('says nothing of the kind when exactly the amount was paid', () => {
    const d = draft({ amount: '5', sent: { expiresAt: null } });
    show(sender({ phase: 'sent', draft: d, funding: makeFunding({ required: 5, funded: 5 }) }), d);
    expect(screen.queryByTestId('gift-sent-extra')).not.toBeInTheDocument();
  });
});
