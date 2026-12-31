import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import type { Payout } from '@/api/funding.api';
import { confirmedPayout, GUEST_A, makePayout, TEST_SETTINGS } from '@/test/apiMocks';
import { shortAddress } from '@/lib/stellarAddress';
import { PayoutReceipt } from './PayoutReceipt';

// Components here read the shared public settings (the network name) through React Query.
const queryWrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: queryWrapper });

const receipt = (props: Partial<Parameters<typeof PayoutReceipt>[0]>) =>
  render(<PayoutReceipt payout={null} amount="3" assetCode="XLM" {...props} />);

// Review 6, S8: Activity lists a gift once its payment is confirmed, and showed the list read before it.
it('once the payment is confirmed, the list of received gifts is read again', () => {
  const client = new QueryClient();
  const RECEIVED = ['activity', 'received'];
  client.setQueryData(RECEIVED, []);
  const page = (payout: Payout) => (
    <QueryClientProvider client={client}>
      <PayoutReceipt payout={payout} amount="3" assetCode="XLM" />
    </QueryClientProvider>
  );
  const { rerender } = rtlRender(page(makePayout()));
  expect(client.getQueryState(RECEIVED)?.isInvalidated).toBe(false);
  rerender(page(confirmedPayout()));
  expect(client.getQueryState(RECEIVED)?.isInvalidated).toBe(true);
});

describe('PayoutReceipt delivery', () => {
  it('says once what an XLM payout delivered, and to which wallet (walk 4.8)', () => {
    receipt({ payout: confirmedPayout({ requestedAsset: 'XLM', deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000', destination: GUEST_A }) });
    expect(screen.getByText('Paid: 3 XLM')).toBeVisible();
    expect(screen.getByTestId('claim-receipt').textContent!.match(/3 XLM/g)).toHaveLength(1);
    expect(screen.getByTestId('receipt-delivered')).toHaveTextContent(`Sent to ${shortAddress(GUEST_A)}`);
    expect(screen.getAllByText(/^Sent to/)).toHaveLength(1);
  });
  it('shows the exact USDC delivered, and names it in the title: not the XLM that it was paid from', () => {
    receipt({ payout: confirmedPayout({ requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '66123456' }) });
    expect(screen.getByRole('status')).toHaveTextContent(/^Paid: 6\.6123456 USDC$/);
    expect(screen.queryByText('Paid: 3 XLM')).toBeNull();
    expect(screen.getByTestId('receipt-delivered')).toHaveTextContent('3 XLM delivered as 6.6123456 USDC');
  });

  it('names the XLM in the title when USDC was asked for and XLM arrived', () => {
    receipt({ payout: confirmedPayout({ requestedAsset: 'USDC', deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000', fallbackReason: 'no_path' }) });
    expect(screen.getByRole('status')).toHaveTextContent(/^Paid: 3 XLM$/);
  });

  it.each([null, '', '0', 'invalid'])('does not turn the XLM debit into a USDC payout when the delivery is %s', (deliveredAmountAtomic) => {
    receipt({ payout: confirmedPayout({ requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic, minReceiveAtomic: '7000000' }) });
    expect(screen.getByRole('status')).toHaveTextContent('Delivery details unavailable');
    expect(screen.getByTestId('claim-receipt')).not.toHaveTextContent(/Paid:|delivered as/);
    expect(screen.getByText('Transaction hash')).toBeVisible();
  });

  it('does not infer XLM when a conversion has no reported asset', () => {
    receipt({ payout: confirmedPayout({ requestedAsset: 'USDC', deliveredAsset: null }) });
    expect(screen.getByRole('status')).toHaveTextContent('Delivery details unavailable');
    expect(screen.queryByText('Paid: 3 XLM')).toBeNull();
  });

  it('waits for confirmation with a hash before announcing the converted amount', () => {
    const conversion = { requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '7500000' } as const;
    const view = (payout: Payout) => <PayoutReceipt payout={payout} amount="3" assetCode="XLM" network="simulated" />;
    const { rerender } = render(view(makePayout({ ...conversion, status: 'submitted', txHash: 'a'.repeat(64) })));
    const status = screen.getByRole('status');
    expect(screen.getByTestId('claim-receipt')).not.toHaveTextContent(/Paid:|0\.75 USDC/);
    rerender(view(confirmedPayout({ ...conversion, txHash: null })));
    expect(screen.getByTestId('claim-receipt')).not.toHaveAttribute('data-status', 'confirmed');
    expect(screen.getByTestId('claim-receipt')).not.toHaveTextContent(/Paid:|0\.75 USDC/);
    rerender(view(confirmedPayout(conversion)));
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toHaveTextContent(/^Paid: 0\.75 USDC$/);
  });

  // Finding WRONG 2 of the price review of 29 December 2026: the minimum was gone from the page once the USDC had arrived.
  it('beside the USDC delivered, says the minimum that was promised; the claim gives it when the payout does not', () => {
    const delivered = { requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '66123456' } as const;
    receipt({ payout: confirmedPayout({ ...delivered, minReceiveAtomic: '65462221' }) });
    expect(screen.getByTestId('receipt-promised')).toHaveTextContent(/^You were promised at least 6\.5462221 USDC\.$/);
    expect(screen.getByTestId('receipt-delivered')).toHaveTextContent(/^3 XLM delivered as 6\.6123456 USDC$/);
    cleanup();
    receipt({ payout: confirmedPayout(delivered), requested: { asset: 'USDC', minReceiveAtomic: '65000000' } });
    expect(screen.getByTestId('receipt-promised')).toHaveTextContent('at least 6.5 USDC');
    cleanup();
    receipt({ neutral: true, payout: confirmedPayout({ ...delivered, minReceiveAtomic: '65462221' }) });
    expect(screen.getByTestId('receipt-promised')).toHaveTextContent(/^At least 6\.5462221 USDC was promised\.$/);
  });

  it.each([false, true])('a record of less than was promised is not passed off as kept (neutral: %s)', (neutral) => {
    const record = { requestedAsset: 'USDC', deliveredAsset: 'USDC', minReceiveAtomic: '65000000' } as const;
    receipt({ neutral, payout: confirmedPayout({ ...record, deliveredAmountAtomic: '60000000' }) });
    expect(screen.getByTestId('receipt-delivered')).toHaveTextContent('3 XLM delivered as 6 USDC');
    expect(screen.getByTestId('receipt-promised')).toHaveTextContent(
      /^This record says less than the 6\.5 USDC that was promised at least: please check it against the transaction below\.$/,
    );
    cleanup();
    receipt({ neutral, payout: confirmedPayout({ ...record, deliveredAmountAtomic: '65000000' }) }); // exactly the minimum is kept
    expect(screen.getByTestId('receipt-promised')).not.toHaveTextContent('less than');
  });

  it.each([
    ['it was paid in XLM after all', { requestedAsset: 'USDC', deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000', fallbackReason: 'under_minimum', minReceiveAtomic: '65462221' }],
    ['XLM was asked for', { requestedAsset: 'XLM', deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000' }],
    ['no minimum is known', { requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '66123456' }],
  ] as Array<[string, Partial<Payout>]>)('names no promised USDC when %s', (_when, over) => {
    receipt({ payout: confirmedPayout(over) });
    expect(screen.queryByTestId('receipt-promised')).toBeNull();
  });

  // A guest who pasted an address has no wallet here, so nothing else on the receipt named the ledger.
  it('on Stellar Testnet says that it is test money, after the transaction hash; the simulation keeps its own sentence', () => {
    receipt({ network: 'testnet', payout: confirmedPayout({ requestedAsset: 'XLM', deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000', destination: GUEST_A }) });
    const note = screen.getByTestId('receipt-test-money');
    expect(note).toHaveTextContent(/^This is Stellar Testnet: its XLM and USDC are test money, which has no real value\.$/);
    expect(screen.getByText('Transaction hash').compareDocumentPosition(note)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByTestId('receipt-local-ledger')).toBeNull();
    cleanup();
    receipt({ network: 'simulated', payout: confirmedPayout({ explorerUrl: null }) });
    expect(screen.queryByTestId('receipt-test-money')).toBeNull();
    expect(screen.getByTestId('receipt-local-ledger')).toBeVisible();
  });

  it('while the ledger is not known, no money is called test money', () => {
    receipt({ payout: confirmedPayout() });
    expect(screen.queryByTestId('receipt-test-money')).toBeNull();
  });

  // Every fallbackReason the payout worker records, plus one it might add later.
  it.each([
    ['under_minimum', 'Paid in XLM: at the last attempt, converting to USDC would have given less than the minimum promised.'],
    ['too_few_offers', 'Paid in XLM: the last attempt to convert this gift to USDC did not go through.'],
    ['no_path', 'Paid in XLM: at the last attempt, NovaGift found no way to convert XLM to USDC.'],
    ['no_trustline', 'Paid in XLM: the wallet had no USDC trustline when NovaGift tried the conversion.'],
    ['not_authorized', 'Paid in XLM: the wallet was not authorized to hold USDC when NovaGift tried the conversion.'],
    ['line_full', "Paid in XLM: the wallet's USDC limit did not leave enough room for this gift."],
    ['no_account', 'Paid in XLM: the wallet did not exist yet, and a new Stellar wallet can only be opened with XLM.'],
    ['unavailable', 'Paid in XLM: NovaGift could not get a USDC price at the last attempt.'],
    ['disabled', 'Paid in XLM: the conversion to USDC was not available.'],
    ['issuer_changed', 'Paid in XLM: the USDC this gift was quoted in is no longer the one NovaGift pays, and another is never substituted.'],
    ['something_new', 'Paid in XLM: USDC could not be delivered.'],
  ])('explains a fallback to XLM (%s)', (fallbackReason, sentence) => {
    receipt({ payout: confirmedPayout({ requestedAsset: 'USDC', deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000', fallbackReason }) });
    expect(screen.getByRole('status')).toHaveTextContent(/^Paid: 3 XLM$/);
    expect(screen.getByTestId('receipt-delivered')).toHaveTextContent(sentence);
  });

  it('while a USDC payout is queued, says the conversion happens when sent and gives the minimum', () => {
    receipt({ payout: makePayout({ requestedAsset: 'USDC', minReceiveAtomic: '65462221' }) });
    expect(screen.getByTestId('receipt-usdc-pending')).toHaveTextContent(
      'the conversion happens when the payment is sent, and if it goes through you get at least 6.5462221 USDC',
    );
  });

  it('once a fallback is recorded, a pending receipt speaks of XLM and no longer of the USDC promise', () => {
    receipt({ payout: makePayout({ status: 'submitted', txHash: 'a'.repeat(64), requestedAsset: 'USDC', minReceiveAtomic: '65462221', fallbackReason: 'under_minimum' }) });
    expect(screen.getByTestId('receipt-usdc-fallback')).toHaveTextContent(
      'USDC could not be delivered for this gift, so NovaGift is paying 3 XLM instead. The receipt gives the reason once the payment is confirmed.',
    );
    expect(screen.queryByTestId('receipt-usdc-pending')).not.toBeInTheDocument();
  });

  it('uses the claim response before the payout row exists', () => {
    receipt({ requested: { asset: 'USDC', minReceiveAtomic: '65000000' } });
    expect(screen.getByTestId('receipt-usdc-pending')).toHaveTextContent('at least 6.5 USDC');
  });

  it('says nothing about USDC for an XLM claim', () => {
    receipt({ payout: makePayout() });
    expect(screen.queryByTestId('receipt-usdc-pending')).not.toBeInTheDocument();
  });
});

describe('PayoutReceipt after a long wait in the queue', () => {
  afterEach(() => vi.useRealTimers());
  const WORDS = 'Payments go out one after the other, so this can take several minutes when many guests claim at once.';
  const page = (props: Partial<Parameters<typeof PayoutReceipt>[0]>) => <PayoutReceipt payout={makePayout({ status: 'queued' })} amount="3" assetCode="XLM" network="simulated" {...props} />;
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  it('says why it can take a while once this page has waited 30 seconds, and asks nobody', () => {
    vi.useFakeTimers();
    const asked = vi.spyOn(globalThis, 'fetch');
    const { rerender } = render(page({}));
    pass(29_999);
    expect(screen.queryByText(WORDS)).toBeNull();
    // The page looks at the payout again and again meanwhile: the same wait goes on.
    rerender(page({ payout: makePayout({ status: 'queued' }) }));
    pass(1);
    expect(screen.getByText(WORDS)).toBeVisible();
    expect(asked).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('says nothing about it while no payment is reported; the 30 seconds begin with the first answer that names it', () => {
    vi.useFakeTimers();
    // As the page of a saved spot has it: what is around the receipt is made anew when the payment is first named.
    const keyed = (payout: Payout | null) => <div key={payout?.id ?? 'unpaid'}>{page({ payout })}</div>;
    const { rerender } = render(keyed(null));
    pass(60_000);
    expect(screen.queryByText(WORDS)).toBeNull();
    rerender(keyed(makePayout({ status: 'queued' })));
    pass(29_999);
    expect(screen.queryByText(WORDS)).toBeNull();
    pass(1);
    expect(screen.getByText(WORDS)).toBeVisible();
  });

  it('a payment that is queued once more waits its own 30 seconds', () => {
    vi.useFakeTimers();
    const { rerender } = render(page({}));
    pass(30_000);
    rerender(page({ payout: makePayout({ status: 'failed' }) }));
    rerender(page({}));
    expect(screen.queryByText(WORDS)).toBeNull();
    pass(30_000);
    expect(screen.getByText(WORDS)).toBeVisible();
  });

  it.each<[string, Partial<Parameters<typeof PayoutReceipt>[0]>]>([
    ['the payment is being sent', { payout: makePayout({ status: 'submitted' }) }],
    ['the payment is confirmed', { payout: confirmedPayout() }],
    ['the payment failed', { payout: makePayout({ status: 'failed' }) }],
    ['the page has stopped checking', { checkLater: 'Open your ticket again later.' }],
  ])('and no longer once %s', (_when, next) => {
    vi.useFakeTimers();
    const { rerender } = render(page({}));
    pass(30_000);
    expect(screen.getByText(WORDS)).toBeVisible();
    rerender(page(next));
    expect(screen.queryByText(WORDS)).toBeNull();
  });
});

describe('PayoutReceipt wording: never more than the API knows', () => {
  const HASH = 'c'.repeat(64);

  it('a signed payment is "being sent", not "sent to Stellar"', () => {
    receipt({ network: 'testnet', payout: makePayout({ status: 'submitted', txHash: HASH }) });
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('The payment of 3 XLM is signed and being sent to Stellar.');
    expect(screen.getByTestId('claim-receipt')).not.toHaveTextContent(/was sent to Stellar/);
  });

  it('a signed payment that failed could not be confirmed yet, a retry asks the ledger first, and the guest is asked to tell the host if it arrived', () => {
    receipt({ network: 'testnet', payout: makePayout({ status: 'failed', txHash: HASH }) });
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Payment not confirmed yet');
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent(
      'The payment of 3 XLM could not be confirmed yet. The event host can retry it: a retry asks Stellar first and sends the payment again only if Stellar says that it was not made. That answer can be wrong. If the payment has reached your wallet, tell the host, so that it is not sent again.',
    );
    expect(screen.getByTestId('claim-receipt')).not.toHaveTextContent(/without any risk|never/);
    expect(screen.getByTestId('claim-receipt')).not.toHaveTextContent(/did not go through/);
  });

  it('after payments that were given up it is not said that nothing was paid: one of them may have arrived', () => {
    receipt({ network: 'testnet', payout: makePayout({ status: 'failed', txHash: null, paymentsTried: { failed: 5, neverArrived: 0 } }) });
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Payment not confirmed yet');
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('The payment of 3 XLM could not be confirmed yet. The event host can retry it');
    expect(screen.getByTestId('claim-receipt')).not.toHaveTextContent(/did not go through|nothing was paid|nothing reached/);
  });

  // Web review F7: nothing else pinned the hash half of this rule.
  it('says "Paid" only for a confirmed payout that has a transaction hash (F7)', () => {
    receipt({ payout: confirmedPayout({ txHash: null, explorerUrl: null }), destination: 'GAGDBQADRAQIMTQNAKTFBFCJ7PD2F4ELRBTACGN5BRHB4EWQDKGHQ2BS' });
    const shown = screen.getByTestId('claim-receipt');
    expect(shown).not.toHaveTextContent(/Paid/);
    expect(shown).not.toHaveTextContent(/delivered|Transaction hash|Sent to/);
    expect(shown).toHaveTextContent('Payment on its way');
  });

  // Review correction (a): the heading says what happened to the payment, and who can put it right.
  it('a payment that failed before it was ever signed did not go through', () => {
    receipt({ payout: makePayout({ status: 'failed', txHash: null }) });
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Payment did not go through');
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('The payment of 3 XLM did not go through. Please contact the event host.');
  });

  it('a personal gift has no event host: a failed payment says to contact the person who sent it', () => {
    receipt({ personal: true, payout: makePayout({ kind: 'GIFT', status: 'failed', txHash: null }) });
    const shown = screen.getByTestId('claim-receipt');
    expect(shown).toHaveTextContent('Payment did not go through');
    expect(shown).toHaveTextContent(
      'The payment of 3 XLM did not go through, so nothing reached your wallet. Please contact the person who sent you this gift: they can send the payment again from their NovaGift Studio.',
    );
    expect(shown).not.toHaveTextContent(/event host/);
  });

  it('to someone who did not make the claim, a queued personal gift is "this gift", never "this ticket" or "your claim"', () => {
    receipt({ network: 'testnet', personal: true, neutral: true, payout: makePayout({ kind: 'GIFT' }) });
    const shown = screen.getByTestId('claim-receipt');
    expect(shown).toHaveTextContent('The payment of 3 XLM for this gift is queued and has not reached Stellar yet.');
    expect(shown).not.toHaveTextContent(/ticket|Your claim was accepted/);
  });

  it('a personal gift whose signed payment is not confirmed yet names the sender as the one who can retry', () => {
    receipt({ network: 'testnet', personal: true, payout: makePayout({ kind: 'GIFT', status: 'failed', txHash: HASH }) });
    const shown = screen.getByTestId('claim-receipt');
    expect(shown).toHaveTextContent('Payment not confirmed yet');
    expect(shown).toHaveTextContent(
      'The payment of 3 XLM could not be confirmed yet. The person who sent you this gift can retry it from their NovaGift Studio: a retry asks Stellar first and sends the payment again only if Stellar says that it was not made. That answer can be wrong. If the payment has reached your wallet, tell the sender, so that it is not sent again.',
    );
    expect(shown).not.toHaveTextContent(/event host|did not go through/);
  });
});

// Outside review, finding 10: one status line in the receipt, for a screen reader. It says what changes, and nothing twice.
describe('PayoutReceipt says its result in one status line', () => {
  afterEach(() => vi.unstubAllGlobals());
  const line = () => screen.getByRole('status');

  it('on opening, a payment on its way says nothing there, also when the name of the ledger arrives a moment later', async () => {
    let answer!: (settings: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
    receipt({ payout: makePayout() });
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('This page checks for the confirmation.');
    expect(line()).toBeEmptyDOMElement();
    await act(async () => answer(new Response(JSON.stringify(TEST_SETTINGS))));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveTextContent('This page checks Stellar for the confirmation.'));
    expect(line(), 'the sentence with the name is not a new message').toBeEmptyDOMElement();
  });

  it('on opening, a payment that is confirmed already is said once', () => {
    receipt({ payout: confirmedPayout(), network: 'testnet' });
    expect(line()).toHaveTextContent(/^Paid: 3 XLM$/);
    expect(screen.getAllByText(/Paid: 3 XLM/)).toHaveLength(1);
  });

  it('is the same line from the claim to the result: secured, stopped, not gone through, on its way again, paid', () => {
    const page = (props: Partial<Parameters<typeof PayoutReceipt>[0]>) => <PayoutReceipt payout={makePayout()} amount="3" assetCode="XLM" network="testnet" {...props} />;
    const { rerender } = render(page({ payout: null, securedTicket: true }));
    const first = line();
    const moves = new MutationObserver(() => {});
    moves.observe(screen.getByTestId('claim-receipt'), { childList: true });
    /** Nor taken out and put back at that moment: a line that has just been put in may not be said. */
    const stayed = () => {
      expect(line()).toBe(first);
      expect(moves.takeRecords().flatMap((change) => [...change.addedNodes, ...change.removedNodes])).not.toContain(first);
    };
    expect(first).toHaveTextContent(/^Your gift is secured\./);
    rerender(page({ securedTicket: true, checkLater: 'Open the link again later.' }));
    expect(first).toHaveTextContent('this page has stopped checking. Open the link again later.');
    stayed();
    rerender(page({ payout: makePayout({ status: 'failed' }) }));
    expect(first).toHaveTextContent(/^Payment did not go through$/);
    stayed();
    rerender(page({})); // sent once more: nothing to say yet
    expect(line()).toBe(first);
    expect(first).toBeEmptyDOMElement();
    moves.takeRecords();
    rerender(page({ payout: confirmedPayout() }));
    expect(first).toHaveTextContent(/^Paid: 3 XLM$/);
    stayed();
    moves.disconnect();
  });
});

// The guest's pages have no header: while a payment is on its way, this text is all that says which ledger it is on.
// Nothing simulated is presented as real: on the local simulation it "had not reached Stellar yet".
describe('PayoutReceipt names the ledger the payment is on, and none before it is known', () => {
  afterEach(() => vi.unstubAllGlobals());
  type Props = Parameters<typeof receipt>[0];
  const QUEUED: Props = { payout: makePayout() };
  const SIGNED: Props = { payout: makePayout({ status: 'submitted', txHash: 'c'.repeat(64) }) };
  const FAILED: Props = { payout: makePayout({ status: 'failed', txHash: 'c'.repeat(64) }) };
  const SOMEONE_ELSE: Props = { ...QUEUED, neutral: true };
  const CASES: [what: string, props: Props, simulated: string, testnet: string, notKnown: string][] = [
    ['not reported yet', {},
      'Your claim was accepted. The payment of 3 XLM is being prepared on the local simulation.',
      'Your claim was accepted. The payment of 3 XLM is being prepared.',
      'Your claim was accepted. The payment of 3 XLM is being prepared.'],
    ['queued', QUEUED,
      'Your claim was accepted. The payment of 3 XLM is queued and has not reached the local simulation yet.',
      'Your claim was accepted. The payment of 3 XLM is queued and has not reached Stellar yet.',
      'Your claim was accepted. The payment of 3 XLM is queued.'],
    ['queued, to someone who did not make the claim', SOMEONE_ELSE,
      'The payment of 3 XLM for this ticket is queued and has not reached the local simulation yet.',
      'The payment of 3 XLM for this ticket is queued and has not reached Stellar yet.',
      'The payment of 3 XLM for this ticket is queued.'],
    ['signed', SIGNED,
      'The payment of 3 XLM is signed and being sent to the local simulation.',
      'The payment of 3 XLM is signed and being sent to Stellar.',
      'The payment of 3 XLM is signed and being sent.'],
    ['signed and failed', FAILED,
      'The event host can retry it: a retry asks the local simulation first and sends the payment again only if the local simulation says that it was not made.',
      'The event host can retry it: a retry asks Stellar first and sends the payment again only if Stellar says that it was not made.',
      'The event host can retry it: a retry asks the ledger first and sends the payment again only if the ledger says that it was not made.'],
    ['the page is still looking', QUEUED,
      'This page checks the local simulation for the confirmation.',
      'This page checks Stellar for the confirmation.',
      'This page checks for the confirmation.'],
  ];
  const shown = () => screen.getByTestId('claim-receipt');

  it.each(CASES)('%s: the page names the simulation', (_what, props, simulated) => {
    receipt({ ...props, network: 'simulated' });
    expect(shown()).toHaveTextContent(simulated);
    expect(shown()).not.toHaveTextContent('Stellar');
  });

  it.each(CASES)('%s: the page names Testnet, and the words are as before', (_what, props, _simulated, testnet) => {
    receipt({ ...props, network: 'testnet' });
    expect(shown()).toHaveTextContent(testnet);
    expect(shown()).not.toHaveTextContent('simulation');
  });

  it.each(CASES)('%s: the page names none, so it is the settings\' word, and until they answer neither is said', async (_what, props, simulated, _testnet, notKnown) => {
    let answer!: (settings: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
    receipt(props);
    expect(shown()).toHaveTextContent(notKnown);
    expect(shown()).not.toHaveTextContent(/Stellar|simulation/);
    await act(async () => answer(new Response(JSON.stringify({ ...TEST_SETTINGS, network: 'simulated' }))));
    await waitFor(() => expect(shown()).toHaveTextContent(simulated));
    expect(shown()).not.toHaveTextContent('Stellar');
  });
});
