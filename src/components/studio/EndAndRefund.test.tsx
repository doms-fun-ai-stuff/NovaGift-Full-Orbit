import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Payout } from '@/api/funding.api';
import { confirmedPayout, HOST, makeFunding, makePayout, mockApi, requestsOf } from '@/test/apiMocks';
import { EndEventButton } from './EndEventButton';
import { RefundPanel } from './RefundPanel';

describe('End event', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says what changes before ending, and ends only on confirm', async () => {
    const api = mockApi({ 'POST /api/qr/projects/proj_1/end': { body: { project: {} } } });
    const onEnded = vi.fn();
    const user = userEvent.setup();
    render(<EndEventButton projectId="proj_1" onEnded={onEnded} />);

    await user.click(screen.getByTestId('end-event'));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'New claims stop immediately. Guests who saved a spot can still claim until their pass expires.',
    );
    expect(api).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('end-event-confirm'));
    await waitFor(() => expect(onEnded).toHaveBeenCalled());
    expect(requestsOf(api).map((r) => r.key)).toEqual(['POST /api/qr/projects/proj_1/end']);
  });

  it('can be cancelled', async () => {
    const api = mockApi({});
    const user = userEvent.setup();
    render(<EndEventButton projectId="proj_1" onEnded={vi.fn()} />);
    await user.click(screen.getByTestId('end-event'));
    await user.click(screen.getByRole('button', { name: 'Keep it running' }));
    expect(screen.getByTestId('end-event')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });
});

describe('Take back unspent funds on a QR event', () => {
  afterEach(() => vi.unstubAllGlobals());
  const funding = makeFunding({ funded: 6, paid: 3 });
  const panel = (status: 'ACTIVE' | 'ENDED', payouts: Payout[] = [], network?: 'simulated' | 'testnet' | null) =>
    render(<RefundPanel projectId="proj_1" kind="QR_EVENT" status={status} funding={funding} ownerWallet={HOST} payouts={payouts} network={network} onRefunded={vi.fn()} />);

  it('is hidden while the event is active', () => {
    panel('ACTIVE');
    expect(screen.queryByTestId('refund-unspent')).not.toBeInTheDocument();
  });

  it('offers exactly the unspent amount once ended', () => {
    panel('ENDED');
    expect(screen.getByTestId('refund-unspent')).toHaveTextContent('Take back 3 XLM');
  });

  it('shows a confirmed refund with its transaction', () => {
    const refund = confirmedPayout({ kind: 'REFUND', codeId: null, destination: HOST, amountAtomic: '30000000' });
    panel('ENDED', [refund], 'testnet');
    expect(screen.getByTestId('refund-status')).toHaveTextContent(`Refund of 3 XLM: confirmed on Stellar. Transaction ${refund.txHash}`);
    expect(screen.getByRole('link')).toHaveAttribute('href', refund.explorerUrl);
  });

  it('on the simulated ledger, which has no public explorer page, the transaction stands there as text', () => {
    const refund = confirmedPayout({ kind: 'REFUND', codeId: null, destination: HOST, amountAtomic: '30000000', explorerUrl: null });
    panel('ENDED', [refund], 'simulated');
    expect(screen.getByTestId('refund-status')).toHaveTextContent(`Refund of 3 XLM: confirmed on the local simulation. Transaction ${refund.txHash}`);
    expect(screen.queryByRole('link')).toBeNull();
  });

  // Nothing simulated is presented as real: a refund on the local simulation was said to be "confirmed on Stellar".
  const HASH = 'd'.repeat(64);
  const signedAgain = (ledger: string) =>
    `could not be confirmed yet. It may already have reached your wallet; Try again asks ${ledger} first and sends it again only if ${ledger} says that it was not made.`;
  it.each<[string, 'simulated' | 'testnet' | null, Partial<Payout>, string]>([
    ['the simulation, queued', 'simulated', { status: 'queued' }, 'on its way, queued to be sent on the local simulation.'],
    ['the simulation, signed', 'simulated', { status: 'submitted', txHash: HASH }, `on its way, waiting for the local simulation to confirm. Transaction ${HASH}`],
    ['the simulation, confirmed', 'simulated', { status: 'confirmed', txHash: HASH }, `confirmed on the local simulation. Transaction ${HASH}`],
    ['the simulation, signed and failed', 'simulated', { status: 'failed', txHash: HASH }, signedAgain('the local simulation')],
    ['Testnet, queued', 'testnet', { status: 'queued' }, 'on its way, queued to be sent.'],
    ['Testnet, signed', 'testnet', { status: 'submitted', txHash: HASH }, `on its way, waiting for Stellar to confirm. Transaction ${HASH}`],
    ['Testnet, confirmed', 'testnet', { status: 'confirmed', txHash: HASH }, `confirmed on Stellar. Transaction ${HASH}`],
    ['Testnet, signed and failed', 'testnet', { status: 'failed', txHash: HASH }, signedAgain('Stellar')],
    ['a ledger not known yet, queued', null, { status: 'queued' }, 'on its way, queued to be sent.'],
    ['a ledger not known yet, signed', null, { status: 'submitted', txHash: HASH }, `on its way, waiting to be confirmed. Transaction ${HASH}`],
    ['a ledger not known yet, confirmed', null, { status: 'confirmed', txHash: HASH }, `confirmed. Transaction ${HASH}`],
    ['a ledger not known yet, signed and failed', null, { status: 'failed', txHash: HASH }, signedAgain('the ledger')],
  ])('names the ledger the refund is on, and none before it is known: %s', (_what, network, over, words) => {
    panel('ENDED', [makePayout({ kind: 'REFUND', codeId: null, destination: HOST, ...over })], network);
    const line = screen.getByTestId('refund-status');
    expect(line).toHaveAttribute('data-status', over.status);
    expect(line).toHaveTextContent(`Refund of 3 XLM: ${words}`);
    if (network !== 'testnet') expect(line).not.toHaveTextContent('Stellar');
    if (network !== 'simulated') expect(line).not.toHaveTextContent('simulation');
  });

  it.each([
    ['project_still_active', 'End the event first.'],
    ['owner_wallet_missing', 'no owner wallet on record'],
    ['owner_account_missing', "owner's account does not exist"],
    ['owner_wallet_requires_memo', 'only accepts payments with a memo'],
    ['horizon_unavailable', 'Nothing was refunded; try again in a minute.'],
  ])('explains %s', async (error, message) => {
    mockApi({ 'POST /api/qr/projects/proj_1/refund': { status: error === 'horizon_unavailable' ? 503 : 400, body: { error } } });
    const user = userEvent.setup();
    panel('ENDED');
    await user.click(screen.getByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
  });
});
