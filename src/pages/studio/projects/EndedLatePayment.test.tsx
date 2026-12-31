/**
 * Review 6, the verifier's point: a host paid once more by hand, told nobody and ended the event. With many payouts of the shared
 * account in between, the look by the memo reaches only the recent payments and misses it. The server takes its hash at
 * any time, so the closed card has the field for it as well; nothing on that card may invite to pay.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { HOST, makeFunding, makeProjectResponse, mockApi, requestsOf } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import { FundingPanel } from '@/components/studio/FundingPanel';
import { shortAddress } from '@/lib/stellarAddress';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: true }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const LATE = 'd'.repeat(64);
const DEPOSITS = 'POST /api/qr/projects/proj_1/deposits';
/** Everything on the funding card that would lead to a payment. */
const WAYS_TO_PAY = ['fund-with-wallet', 'funding-destination', 'funding-memo', 'funding-amount-due', 'funding-source', 'usdc-convert', 'usdc-fund-event'];

describe('a payment nobody reported, on an ended event', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('the look finds only recent payments; its hash is taken on the page, and Take back offers the whole sum', async () => {
    let funding = makeFunding({ funded: 6 });
    const api = mockApi({
      'GET /api/qr/projects/proj_1': () => ({ body: makeProjectResponse({ status: 'ENDED', funding }) }),
      'GET /api/qr/projects/proj_1/funding': () => ({ body: { funding } }),
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
      'POST /api/qr/projects/proj_1/deposits/scan': () => ({ body: { recorded: 0, found: 0, refused: 0, complete: false, funding } }),
      [DEPOSITS]: () => {
        funding = makeFunding({ funded: 15 });
        return { body: { deposit: { ...funding.deposits[0], txHash: LATE, amountAtomic: '90000000' }, funding, alreadyRecorded: false } };
      },
    });
    const user = userEvent.setup();
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    const card = (await screen.findByTestId('funding-closed')).closest('section')!;
    expect(screen.getByTestId('refund-unspent')).toHaveTextContent('Take back 6 XLM');
    await user.click(screen.getByTestId('deposit-scan'));
    await waitFor(() => expect(card).toHaveTextContent('Only recent payments could be checked.'));

    const field = screen.getByLabelText(`Paid from another app? Paste the transaction hash. It must come from this event's wallet (${shortAddress(HOST)}).`);
    expect(screen.getByTestId('deposit-scan').compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING, 'below the look').toBeTruthy();
    await user.type(field, LATE);
    await user.click(screen.getByTestId('deposit-hash-submit'));
    await waitFor(() => expect(screen.getByTestId('refund-unspent')).toHaveTextContent('Take back 15 XLM'));
    expect(requestsOf(api).filter(({ key }) => key === DEPOSITS)).toEqual([{ key: DEPOSITS, body: { txHash: LATE } }]);
    expect(screen.getByTestId('funding-verified')).toHaveTextContent(LATE);
    expect(screen.getByTestId('funding-settled')).toHaveTextContent('15 XLM');
    expect(screen.getByTestId('funding-status')).toHaveTextContent('Funding closed');
    for (const id of WAYS_TO_PAY) expect(screen.queryByTestId(id), id).toBeNull();
  });

  it('the card of a project whose gifts were sent has it too, and keeps a hash the ledger does not show yet', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockApi({ [DEPOSITS]: { status: 404, body: { error: 'deposit_not_found' } } });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<FundingPanel projectId="proj_1" ownerWallet={HOST} onRecorded={() => {}} funding={makeFunding({ funded: 6 })} closed="Gifts were sent, so this project takes no more funding." />);
    await user.type(screen.getByTestId('deposit-hash-input'), LATE);
    await user.click(screen.getByTestId('deposit-hash-submit'));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await waitFor(() => expect(screen.getByTestId('funding-error')).toHaveTextContent(/The hash is still in the field above: press Verify again in a moment\.$/));
    expect(screen.getByTestId('deposit-hash-input')).toHaveValue(LATE);
    for (const id of WAYS_TO_PAY) expect(screen.queryByTestId(id), id).toBeNull();
  });
});
