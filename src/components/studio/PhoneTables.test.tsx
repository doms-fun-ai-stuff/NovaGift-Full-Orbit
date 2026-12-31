/**
 * Review 4, N6: on a phone these tables have no column names (dashboard.css, .st-people), so a cell whose words do not
 * say what they are carries its label, which the style prints before them.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SavedSpot } from '@/api/funding.api';
import type { Recipient } from '@/api/projects.api';
import { RecipientsTable } from './RecipientsTable';
import { SavedSpotsTable } from './SavedSpotsTable';

afterEach(cleanup);
const labels = (testId: string) => [...screen.getByTestId(testId).children].map((cell) => cell.getAttribute('data-label'));

it('a saved spot: the date is the one it expires on, the wallet the one that claimed it', () => {
  const spot: SavedSpot = {
    id: 'pass_1', email: 'maya@example.test', status: 'ISSUED', reservedAmount: '3', issuedAt: '2026-12-19T00:00:00Z',
    expiresAt: '2099-12-31T00:00:00Z', redeemedAt: null, walletAddress: null,
  };
  render(<SavedSpotsTable projectId="proj_1" onReleased={vi.fn()} spots={[spot]} />);
  // Email, status, "3 XLM" and the button say it themselves.
  expect(labels('saved-spot-row')).toEqual([null, null, null, 'Expires', 'Claimed to', null]);
});

const recipient: Recipient = { id: 'r1', name: 'Maya', email: 'maya@example.test', amount: '3', asset: 'XLM', channel: 'email', status: 'draft', gift: null };

it('a recipient: a dash for a missing address says what is missing', () => {
  const { rerender } = render(<RecipientsTable projectId="proj_std" recipients={[recipient]} locked onChanged={vi.fn()} />);
  expect(labels('recipient-row')).toEqual([null, null, null, null, 'Claimed to', null]);
  rerender(<RecipientsTable projectId="proj_std" recipients={[{ ...recipient, email: undefined }]} locked onChanged={vi.fn()} />);
  expect(labels('recipient-row')).toEqual([null, 'Email', null, null, 'Claimed to', null]);
});

it('a recipient being edited: a bare "3" in a field says that it is the amount', async () => {
  render(<RecipientsTable projectId="proj_std" recipients={[recipient]} locked={false} onChanged={vi.fn()} />);
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(labels('recipient-row')).toEqual(['Name', 'Email', 'Amount (XLM)', 'Stellar address (optional)', null]);
});
