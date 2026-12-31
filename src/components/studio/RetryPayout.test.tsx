import { useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { confirmedPayout, HOST, makeFunding, makePayout, mockApi, requestsOf } from '@/test/apiMocks';
import { RETRY_MESSAGES } from '@/api/errorMessages';
import { PayoutsList } from './PayoutsList';
import { RefundPanel } from './RefundPanel';

const failedRefund = makePayout({ id: 'job_r', kind: 'REFUND', codeId: null, destination: HOST, status: 'failed' });
const failedGift = makePayout({ id: 'job_g', kind: 'GIFT', codeId: null, recipientId: 'rec_2', status: 'failed' });
const RETRY_REFUND = 'POST /api/outbox/job_r/retry';
const RETRY_GIFT = 'POST /api/outbox/job_g/retry';
const queued = { body: { success: true, outcome: 'requeued', message: 'Job queued for retry' } };

/** A STANDARD project whose 6 XLM refund was counted (so nothing is left to take back) and then failed. */
function renderFailedRefund(onRefunded = vi.fn(), network: 'simulated' | 'testnet' | null = 'testnet') {
  render(
    <RefundPanel
      projectId="proj_std"
      kind="STANDARD"
      status="ACTIVE"
      funding={makeFunding({ required: 9, funded: 9, paid: 3, refunded: 6 })}
      ownerWallet={HOST}
      payouts={[failedRefund]}
      network={network}
      onRefunded={onRefunded}
    />,
  );
  return onRefunded;
}

describe('a payout that failed for good', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows a failed refund plainly and Try again sends it again', async () => {
    const api = mockApi({ [RETRY_REFUND]: queued });
    const onRefunded = renderFailedRefund();
    expect(screen.getByTestId('refund-status')).toHaveAttribute('data-status', 'failed');
    expect(screen.getByTestId('refund-status')).toHaveTextContent('Refund of 3 XLM: did not go through. The XLM is still held for you');
    expect(screen.queryByTestId('refund-unspent')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('refund-retry'));
    expect(await screen.findByTestId('refund-retry-result')).toHaveTextContent('Sending it again');
    expect(onRefunded).toHaveBeenCalledTimes(1);
    expect(requestsOf(api).map((r) => r.key)).toEqual([RETRY_REFUND]);
  });

  it('says that the earlier payment is only being checked when the server looks once more before it sends', async () => {
    mockApi({ [RETRY_REFUND]: { body: { success: true, outcome: 'checking', message: 'Checking' } } });
    const onRefunded = renderFailedRefund();
    await userEvent.click(screen.getByTestId('refund-retry'));
    const said = await screen.findByTestId('refund-retry-result');
    expect(said).toHaveTextContent('Checking once more whether the earlier payment went through on Stellar. It is sent again only if Stellar says that it did not.');
    expect(said).not.toHaveTextContent('Sending');
    expect(onRefunded).toHaveBeenCalledTimes(1);
  });

  it('records a refund that had in fact reached the ledger instead of paying twice', async () => {
    mockApi({ [RETRY_REFUND]: { body: { success: true, outcome: 'already_paid', message: 'Recorded' } } });
    const onRefunded = renderFailedRefund();
    await userEvent.click(screen.getByTestId('refund-retry'));
    expect(await screen.findByTestId('refund-retry-result')).toHaveTextContent(
      'It had already reached Stellar, so nothing was sent again; it is now recorded as paid.',
    );
    expect(onRefunded).toHaveBeenCalledTimes(1);
  });

  it('refuses to resend when Stellar cannot be checked, and says why', async () => {
    mockApi({ [RETRY_REFUND]: { status: 502, body: { error: 'horizon_unavailable', message: 'Could not check the payout' } } });
    const onRefunded = renderFailedRefund();
    await userEvent.click(screen.getByTestId('refund-retry'));
    expect(await screen.findByRole('alert')).toHaveTextContent(RETRY_MESSAGES.horizon_unavailable);
    expect(onRefunded).not.toHaveBeenCalled();
    expect(screen.getByTestId('refund-retry')).toBeEnabled();
  });

  it('offers Try again on a failed gift payout in the payouts list, and only there', async () => {
    const api = mockApi({ [RETRY_GIFT]: queued });
    const onRetried = vi.fn();
    render(<PayoutsList payouts={[failedGift, confirmedPayout({ id: 'job_ok' })]} onRetried={onRetried} />);
    const [failedRow, paidRow] = screen.getAllByTestId('payout-row');
    expect(failedRow).toHaveTextContent('The payment did not go through; the XLM is still held for it.');
    expect(within(paidRow).queryByTestId('payout-retry')).not.toBeInTheDocument();

    await userEvent.click(within(failedRow).getByTestId('payout-retry'));
    await waitFor(() => expect(onRetried).toHaveBeenCalledTimes(1));
    expect(requestsOf(api)).toEqual([{ key: RETRY_GIFT, body: {} }]);
  });

  it('after payments that were given up, says how many and how, and to look at the ledger before Try again', () => {
    const gift = { ...failedGift, paymentsTried: { failed: 4, neverArrived: 1 } };
    render(<PayoutsList payouts={[gift, { ...failedGift, id: 'job_1x', paymentsTried: { failed: 0, neverArrived: 1 } }]} network="testnet" onRetried={vi.fn()} />);
    const [row, single] = screen.getAllByTestId('payout-row');
    expect(row).toHaveTextContent(`5 payments were signed and none is confirmed: 4 were reported as failed and 1 never arrived in time. Before you press Try again, look on Stellar for payments to ${gift.destination}. Each press can send one more payment. If one arrived or you are unsure, do not press it.`);
    expect(single).toHaveTextContent('1 payment was signed and none is confirmed: 1 never arrived in time.');
    expect(single).toHaveTextContent('One press can send up to 4 more payments.'); // what is left of the five the app signs by itself
    render(
      <RefundPanel projectId="proj_std" kind="STANDARD" status="ACTIVE" funding={makeFunding({ required: 9, funded: 9, paid: 3, refunded: 6 })} ownerWallet={HOST}
        payouts={[{ ...failedRefund, paymentsTried: { failed: 5, neverArrived: 0 } }]} network="simulated" onRefunded={vi.fn()} />,
    );
    expect(screen.getByTestId('refund-status')).toHaveTextContent('Refund of 3 XLM: not confirmed. 5 payments were signed and none is confirmed: 5 were reported as failed. Before you press Try again, look on the local simulation for payments to your wallet. Each press can send one more payment. If one arrived or you are unsure, do not press it.');
    for (const said of [row, single, screen.getByTestId('refund-status')]) expect(said).not.toHaveTextContent(/still held|did not go through/);
  });

  it('a failed payout or refund that was signed reads as not confirmed yet, never as "did not go through"', () => {
    const signedGift = makePayout({ id: 'job_s', kind: 'GIFT', codeId: null, status: 'failed', txHash: 'd'.repeat(64) });
    const signedRefundRow = { ...failedRefund, id: 'job_sr', txHash: 'f'.repeat(64) };
    render(<PayoutsList payouts={[signedGift, signedRefundRow]} network="testnet" onRetried={vi.fn()} />);
    const [row, refundRow] = screen.getAllByTestId('payout-row');
    // Round 6, O1: a signed payment may already have reached the wallet, so it is never "still held".
    expect(row).toHaveTextContent(
      "This payment could not be confirmed yet. It may already have reached the guest's wallet; Try again asks Stellar first and sends it again only if Stellar says that it was not made. That answer can be wrong. Check the guest's wallet first: if the payment arrived or you are unsure, do not press Try again.",
    );
    expect(refundRow).toHaveTextContent(
      'This payment could not be confirmed yet. It may already have reached your wallet; Try again asks Stellar first and sends it again only if Stellar says that it was not made. That answer can be wrong. Check your wallet first: if the payment arrived or you are unsure, do not press Try again.',
    );
    for (const signed of [row, refundRow]) {
      expect(signed).toHaveTextContent('Not confirmed');
      expect(signed).not.toHaveTextContent(/still held/);
      expect(signed).not.toHaveTextContent(/never pays twice|Failed/);
      expect(signed).not.toHaveTextContent(/did not go through/);
    }
    render(
      <RefundPanel projectId="proj_std" kind="STANDARD" status="ACTIVE" funding={makeFunding({ required: 9, funded: 9, paid: 3, refunded: 6 })} ownerWallet={HOST}
        payouts={[{ ...failedRefund, txHash: 'e'.repeat(64) }]} network="testnet" onRefunded={vi.fn()} />,
    );
    // Review follow-up: a signed refund may already have reached the wallet, so it is never "still held for you".
    expect(screen.getByTestId('refund-status')).toHaveTextContent(
      'Refund of 3 XLM: could not be confirmed yet. It may already have reached your wallet; Try again asks Stellar first and sends it again only if Stellar says that it was not made. That answer can be wrong. Check your wallet first: if the payment arrived or you are unsure, do not press Try again. Transaction',
    );
    expect(screen.getByTestId('refund-status')).not.toHaveTextContent(/still held/);
    expect(screen.getByTestId('refund-status')).not.toHaveTextContent(/did not go through/);
  });

  it('treats a payout someone already retried as moving again', async () => {
    mockApi({ [RETRY_GIFT]: { status: 400, body: { error: 'job_not_failed', outcome: 'already_retrying', message: 'Can only retry failed jobs' } } });
    const onRetried = vi.fn();
    render(<PayoutsList payouts={[failedGift]} onRetried={onRetried} />);
    await userEvent.click(screen.getByTestId('payout-retry'));
    expect(await screen.findByTestId('payout-retry-result')).toHaveTextContent(RETRY_MESSAGES.job_not_failed);
    expect(onRetried).toHaveBeenCalledTimes(1);
  });

  it('says that it failed again meanwhile, and reads the newer failure', async () => {
    const api = mockApi({ [RETRY_GIFT]: [{ status: 409, body: { error: 'payout_changed', outcome: 'failed_again', message: 'It failed again' } }, queued] });
    // The host's page as it is: it reads its payouts again when it is asked to. The newer attempt was signed.
    function Page() {
      const [payouts, setPayouts] = useState([failedGift]);
      return <PayoutsList payouts={payouts} network="testnet" onRetried={() => setPayouts([{ ...failedGift, txHash: 'e'.repeat(64) }])} />;
    }
    render(<Page />);
    expect(screen.getByTestId('payout-row')).toHaveTextContent('The payment did not go through');
    await userEvent.click(screen.getByTestId('payout-retry'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This payment was already tried again in the meantime and could not be confirmed. This press sent nothing: press Try again once more.',
    );
    expect(screen.getByTestId('payout-row')).toHaveTextContent('This payment could not be confirmed yet.');
    expect(screen.getByTestId('payout-row')).not.toHaveTextContent('did not go through');
    expect(requestsOf(api)).toHaveLength(1); // nothing is sent until the host presses once more
    await userEvent.click(screen.getByTestId('payout-retry'));
    expect(await screen.findByRole('status')).toHaveTextContent('Sending it again');
    expect(requestsOf(api)).toHaveLength(2);
  });

  it('says a payout that turned out to be paid already is recorded, from the structured outcome', async () => {
    mockApi({ [RETRY_GIFT]: { status: 400, body: { error: 'job_not_failed', outcome: 'already_paid', message: 'Already paid' } } });
    const onRetried = vi.fn();
    render(<PayoutsList payouts={[failedGift]} network="testnet" onRetried={onRetried} />);
    await userEvent.click(screen.getByTestId('payout-retry'));
    expect(await screen.findByTestId('payout-retry-result')).toHaveTextContent('It had already reached Stellar');
    expect(onRetried).toHaveBeenCalledTimes(1);
  });

  // Nothing simulated is presented as real: a payment on the local simulation is never said to be on Stellar.
  it.each([
    ['simulated', 'the local simulation'],
    ['testnet', 'Stellar'],
    [null, 'the ledger'],
  ] as const)('names the ledger that is asked and that confirms, and none before it is known (%s)', async (network, ledger) => {
    mockApi({
      [RETRY_GIFT]: [queued, { status: 400, body: { error: 'job_not_failed', outcome: 'already_paid', message: 'Already paid' } }],
      [RETRY_REFUND]: { body: { success: true, outcome: 'already_paid', message: 'Recorded' } },
    });
    const signed = { ...failedGift, txHash: 'd'.repeat(64) };
    const { container } = render(<PayoutsList payouts={[signed]} network={network} onRetried={vi.fn()} />);
    expect(screen.getByTestId('payout-row')).toHaveTextContent(`Try again asks ${ledger} first and sends it again only if ${ledger} says that it was not made.`);
    await userEvent.click(screen.getByTestId('payout-retry'));
    expect(await screen.findByTestId('payout-retry-result')).toHaveTextContent(`Sending it again. The status updates when ${ledger} confirms.`);
    await userEvent.click(screen.getByTestId('payout-retry'));
    const already = `It had already reached ${ledger}, so nothing was sent again; it is now recorded as paid.`;
    await waitFor(() => expect(screen.getByTestId('payout-retry-result')).toHaveTextContent(already));
    if (network !== 'testnet') expect(container).not.toHaveTextContent('Stellar');
    // The refund's own Try again says the same.
    renderFailedRefund(vi.fn(), network);
    await userEvent.click(screen.getByTestId('refund-retry'));
    expect(await screen.findByTestId('refund-retry-result')).toHaveTextContent(already);
  });

  it('a double click on Try again sends one retry', async () => {
    const api = mockApi({ [RETRY_GIFT]: queued });
    const onRetried = vi.fn();
    render(<PayoutsList payouts={[failedGift]} onRetried={onRetried} />);
    const button = screen.getByTestId('payout-retry');
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(onRetried).toHaveBeenCalled());
    expect(requestsOf(api)).toHaveLength(1);
  });
});
