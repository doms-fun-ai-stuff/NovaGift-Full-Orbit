/**
 * What stays on the funding card of a payment from USDC once it is over, and the way to its transactions: links to the
 * public explorer on Stellar Testnet, none on the local simulation, which has no such page (as for deposits).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FundingConversion } from '@/api/conversion.api';
import type { Funding } from '@/api/funding.api';
import { formatDateTime } from '@/lib/formatTime';
import { HOST, makeFunding, mockApi, SETTINGS_KEY } from '@/test/apiMocks';
import { DEPOSIT_HASH, fundingWithConversion, makeAttempt, makeUsdcPayment, PASSPHRASE, SETTINGS_USDC_ON, SWAP_HASH } from '@/test/conversionMocks';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: { getState: () => ({ connected: true, publicKey: HOST, walletType: 'dev', connect: vi.fn(), liveAddress: async () => HOST, signXdr: vi.fn() }), subscribe: () => () => {} },
}));
vi.mock('@/lib/session', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/session')>()), storedSessionWallet: () => HOST }));

import { FundingPanel } from './FundingPanel';
import { forgetPaymentLocksForTest } from './paymentLock';

const ENDED = 'This event has ended, so it takes no more funding.';
const EXPLORER = 'https://stellar.expert/explorer/testnet/tx/';
const paidWith = (...usdcHistory: unknown[]) => ({ ...makeFunding({ funded: 6 }), usdcHistory }) as Funding;

type Props = { funding: Funding; closed?: string | null; usdcOption?: boolean };
const card = ({ usdcOption = true, ...props }: Props) => (
  <QueryClientProvider client={new QueryClient()}>
    <FundingPanel projectId="proj_1" ownerWallet={HOST} onRecorded={() => {}} usdcOption={usdcOption} {...props} />
  </QueryClientProvider>
);
function show(props: Props) {
  mockApi({
    [SETTINGS_KEY]: { body: SETTINGS_USDC_ON },
    ['GET /accounts/' + HOST]: { body: {} },
    ['GET /api/wallet/balances/' + HOST]: { body: { ok: true, xlm: '100', balances: [{ code: 'XLM', issuer: null, balance: '100' }] } },
  });
  return render(card(props));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  forgetPaymentLocksForTest();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the record of a payment from USDC', () => {
  it.each([['the open card', null], ['the card of an ended event', ENDED]])('on %s, with the switch off again: what was spent, bought and deposited, when, and both transactions', async (_card, closed) => {
    const payment = makeUsdcPayment();
    show({ funding: paidWith(payment), closed });
    const [row, ...others] = await screen.findAllByTestId('usdc-history-item');
    expect(others).toEqual([]);
    expect(screen.getByRole('list', { name: 'Paid from USDC' })).toBe(screen.getByTestId('usdc-history'));
    expect(row).toHaveTextContent('Paid from USDC: you spent 1.2 USDC (simulated) for 6 XLM, and deposited 6 XLM for this event.');
    expect(row).toHaveTextContent(formatDateTime(payment.completedAt));
    expect(row).toHaveTextContent('Conversion cccccc…cccccc');
    expect(row).toHaveTextContent('Deposit dddddd…dddddd');
    expect(within(row).queryAllByRole('link'), 'the simulation has no explorer').toEqual([]);
  });

  it('on Stellar Testnet both transactions are links to the public explorer, and nothing is called simulated', async () => {
    show({ funding: paidWith(makeUsdcPayment({ simulated: false, actualSourceAtomic: '8912345' })) });
    const row = await screen.findByTestId('usdc-history-item');
    expect(row).toHaveTextContent('you spent 0.8912345 USDC for 6 XLM');
    expect(row).not.toHaveTextContent('simulated');
    const links = within(row).getAllByRole('link');
    expect(links.map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('target'), a.getAttribute('rel')])).toEqual([
      ['cccccc…cccccc', EXPLORER + SWAP_HASH, '_blank', 'noreferrer'],
      ['dddddd…dddddd', EXPLORER + DEPOSIT_HASH, '_blank', 'noreferrer'],
    ]);
  });

  it('what was bought and what was deposited are each shown as they are; several payments are listed in the order sent', async () => {
    show({ funding: paidWith(makeUsdcPayment({ id: 'att_2', deposit: { amountAtomic: '40000000', txHash: DEPOSIT_HASH } }), makeUsdcPayment()) });
    const rows = await screen.findAllByTestId('usdc-history-item');
    expect(rows.map((row) => /for .* for this event/.exec(row.textContent ?? '')?.[0])).toEqual(['for 6 XLM, and deposited 4 XLM for this event', 'for 6 XLM, and deposited 6 XLM for this event']);
  });

  it('stays when an answer comes that does not speak of it (a deposit, a refund), until one that does', async () => {
    const view = show({ funding: paidWith(makeUsdcPayment()) });
    await screen.findByTestId('usdc-history');
    view.rerender(card({ funding: makeFunding({ funded: 6, refunded: 6 }) }));
    expect(screen.getAllByTestId('usdc-history-item')).toHaveLength(1);
    view.rerender(card({ funding: paidWith(makeUsdcPayment({ id: 'att_2' }), makeUsdcPayment()) }));
    expect(screen.getAllByTestId('usdc-history-item')).toHaveLength(2);
  });

  // Not that the event was paid from USDC: where the record cannot be read, nothing that can be read says so.
  it.each<[string, unknown]>([
    ['one entry of two', [makeUsdcPayment(), { ...makeUsdcPayment({ id: 'att_2' }), destAtomic: 'lots' }]],
    ['an entry that is nothing', [null]],
    ['no list', {}],
    ['a word', 'none'],
  ])('a record this page cannot read (%s) is said, not passed over and not shown in part, and not told as a payment', async (_what, usdcHistory) => {
    show({ funding: { ...makeFunding({ funded: 6 }), usdcHistory } as Funding });
    expect((await screen.findByTestId('usdc-history-unreadable')).textContent).toBe("NovaGift could not read this event's record of payments from USDC.");
    expect(document.body).not.toHaveTextContent(/paid from USDC/i);
    expect(screen.queryByTestId('usdc-history')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('nothing is said where nothing was paid from USDC, nor on a page that never offers it', async () => {
    for (const props of [{ funding: fundingWithConversion() }, { funding: makeFunding({ funded: 6 }), closed: ENDED }, { funding: paidWith(makeUsdcPayment()), usdcOption: false }]) {
      show(props);
      await screen.findByTestId('funding-status');
      expect([screen.queryByTestId('usdc-history'), screen.queryByTestId('usdc-history-unreadable')]).toEqual([null, null]);
      cleanup();
    }
  });
});

describe("the conversion's own receipt", () => {
  const receipt = (over: Partial<FundingConversion>) => fundingWithConversion({ attempt: makeAttempt('CONVERTED', { simulated: over.simulated ?? true }), reason: 'project_closed', ...over });

  it('on Stellar Testnet it has the way to its transaction, beside the full number', async () => {
    show({ funding: receipt({ simulated: false, network: { label: 'Stellar Testnet', passphrase: PASSPHRASE, horizonUrl: 'https://horizon-testnet.stellar.org' } }), closed: ENDED });
    const link = await screen.findByTestId('usdc-tx-link');
    expect(link).toHaveTextContent('View on Stellar Expert');
    expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual([EXPLORER + SWAP_HASH, '_blank', 'noreferrer']);
    // The number itself is one row with one value, as it was.
    const number = screen.getByTestId('usdc-tx');
    expect(number.querySelectorAll('dd')).toHaveLength(1);
    expect(number.querySelector('dd')).toHaveTextContent(SWAP_HASH);
    expect(number).not.toContainElement(link);
  });

  it('on the simulation it has none', async () => {
    show({ funding: receipt({}), closed: ENDED });
    await waitFor(() => expect(screen.getByTestId('usdc-tx')).toHaveTextContent(SWAP_HASH));
    expect(screen.queryByTestId('usdc-tx-link')).toBeNull();
  });
});
