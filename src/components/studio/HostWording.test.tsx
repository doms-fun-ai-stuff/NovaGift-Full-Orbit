import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Recipient } from '@/api/projects.api';
import { GUEST_A, makeFunding, makePayout } from '@/test/apiMocks';
import { FundingCounters } from './FundingCounters';
import { PayoutsList } from './PayoutsList';
import { RecipientsTable } from './RecipientsTable';
import { SavedSpotsTable } from './SavedSpotsTable';

// Host-side words must not claim more than the data shows (second review, round 1).
describe('host-side wording', () => {
  afterEach(cleanup);

  it('a payout that is only signed reads "Signed, being sent"; one that failed reads "Not confirmed", never "Submitted" or "Failed"', () => {
    render(
      <PayoutsList
        payouts={[makePayout({ id: 'j1', status: 'submitted', txHash: 'a'.repeat(64) }), makePayout({ id: 'j2', status: 'failed', txHash: null })]}
        onRetried={vi.fn()}
      />,
    );
    const [signed, failed] = screen.getAllByTestId('payout-row');
    expect(signed).toHaveTextContent('Signed, being sent');
    expect(failed).toHaveTextContent('Not confirmed');
    expect(signed).not.toHaveTextContent('Submitted');
    expect(failed).not.toHaveTextContent(/\bFailed\b/);
  });

  it('the saved-spots table names the wallet column for what it is: the wallet the claim named, paid or not', () => {
    const spot = { id: 'p1', email: 'b@example.test', status: 'REDEEMED' as const, reservedAmount: '3', issuedAt: '2026-12-19T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z', redeemedAt: '2026-12-20T00:00:00Z', walletAddress: GUEST_A };
    render(<SavedSpotsTable spots={[spot]} />);
    expect(screen.getByRole('columnheader', { name: 'Claimed to' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Paid to' })).not.toBeInTheDocument();
  });

  it('a claimed gift whose payout failed reads "payment not confirmed"', () => {
    const recipient: Recipient = {
      id: 'r1', name: 'Alex', email: 'alex@example.test', amount: '3', asset: 'XLM', channel: 'email', status: 'opened',
      gift: { expiresAt: null, redeemedAt: '2026-12-20T00:00:00Z', destination: GUEST_A, payout: makePayout({ status: 'failed', txHash: 'b'.repeat(64) }) },
    };
    render(<RecipientsTable projectId="proj_std" recipients={[recipient]} locked onChanged={vi.fn()} />);
    expect(screen.getByText('Claimed, payment not confirmed')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Claimed to' })).toBeInTheDocument();
  });

  // M3 (wording), as under the same field in Add recipients: the address is saved with the recipient and never
  // checked when the gift is collected.
  it('the row where a recipient is edited says under the Stellar address field that it is for the sender\'s records, and that the link decides the wallet', () => {
    const recipient: Recipient = { id: 'r1', name: 'Alex', email: 'alex@example.test', amount: '3', asset: 'XLM', channel: 'email', status: 'draft', gift: null };
    render(<RecipientsTable projectId="proj_std" recipients={[recipient]} locked={false} onChanged={vi.fn()} />);
    const note = 'For your records only. Anyone who opens the emailed link can collect the gift to a wallet they choose.';
    expect(screen.queryByText(note)).not.toBeInTheDocument(); // only where the address can be typed
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByText(note)).toBeVisible();
    const field = screen.getByRole('textbox', { name: 'Stellar address (optional)' });
    expect(field).toHaveAccessibleDescription(note);
    expect(screen.getAllByTestId('recipient-row')).toHaveLength(1);
  });

  it('the fee float says fees come from the same account, out of the operator\'s own XLM', () => {
    render(<FundingCounters funding={makeFunding({ funded: 6 })} />);
    expect(screen.getByText(/Operator float/)).toHaveTextContent("Operator float: network fees are paid from the same account as gifts, out of the operator's own XLM");
    expect(screen.queryByText(/kept apart/)).not.toBeInTheDocument();
  });
});
