import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { QrCode, Recipient } from '@/api/projects.api';
import { confirmedPayout, GUEST_A, makeFunding } from '@/test/apiMocks';
import { parseCsv } from '@/lib/recipientsCsv';
import { recipientsCsv, ticketsCsv } from '@/lib/csvExport';
import { QrPackTable } from '@/components/qr/QrPackTable';
import { FundingCounters } from './FundingCounters';
import { PayoutsList } from './PayoutsList';
import { RecipientsTable } from './RecipientsTable';

const usdc = confirmedPayout({ id: 'j_usdc', codeId: 'c1', requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '66123456' });
const fellBack = confirmedPayout({ id: 'j_fb', codeId: 'c2', requestedAsset: 'USDC', deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000', fallbackReason: 'under_minimum' });
const xlm = confirmedPayout({ id: 'j_xlm', codeId: 'c3', requestedAsset: 'XLM', deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000' });
const codes: QrCode[] = [
  { id: 'c1', code: 'USED0001', status: 'USED' },
  { id: 'c2', code: 'USED0002', status: 'USED' },
  { id: 'c3', code: 'USED0003', status: 'USED' },
];

describe('Studio shows what each payout delivered', () => {
  it('notes USDC and fallbacks in the payouts list, but not plain XLM', () => {
    render(<PayoutsList payouts={[usdc, fellBack, xlm]} onRetried={() => {}} />);
    const rows = screen.getAllByTestId('payout-row');
    expect(within(rows[0]).getByTestId('payout-delivered')).toHaveTextContent('delivered 6.6123456 USDC');
    expect(within(rows[1]).getByTestId('payout-delivered')).toHaveTextContent('paid in XLM instead of USDC');
    expect(within(rows[1]).getByTestId('payout-delivered')).toHaveAttribute('title', 'Paid in XLM: at the last attempt, converting to USDC would have given less than the minimum promised.');
    expect(within(rows[2]).queryByTestId('payout-delivered')).not.toBeInTheDocument();
  });

  it('shows the delivered USDC in the ticket table', () => {
    render(<QrPackTable codes={codes} eventName="Volunteer Night" payouts={[usdc, fellBack, xlm]} handOut={vi.fn()} />);
    const rows = screen.getAllByTestId('ticket-row');
    expect(rows[0]).toHaveTextContent('delivered 6.6123456 USDC');
    expect(rows[1]).toHaveTextContent('paid in XLM instead of USDC');
  });

  it('shows the delivered USDC in the recipients table', () => {
    const recipients: Recipient[] = [
      { id: 'r1', name: 'Alex', email: 'a@example.test', amount: '3', asset: 'XLM', channel: 'email', status: 'opened', gift: { expiresAt: null, redeemedAt: null, destination: GUEST_A, payout: { ...usdc, kind: 'GIFT' } } },
    ];
    render(<RecipientsTable projectId="proj_std" recipients={recipients} locked onChanged={vi.fn()} />);
    expect(screen.getByTestId('recipient-delivered')).toHaveTextContent('delivered 6.6123456 USDC');
  });

  it('exports Delivered Asset and Delivered Amount, titled like the other columns', () => {
    const tickets = parseCsv(ticketsCsv(codes, [usdc, fellBack, xlm], (c) => c, new Set()));
    const columns = tickets[0];
    const at = (row: string[], name: string) => row[columns.indexOf(name)];
    expect(tickets.slice(1).map((r) => [at(r, 'Delivered Asset'), at(r, 'Delivered Amount')])).toEqual([
      ['USDC', '6.6123456'],
      ['XLM', '3'],
      ['XLM', '3'],
    ]);
    const recipients = parseCsv(
      recipientsCsv([{ id: 'r1', name: 'Alex', email: 'a@example.test', amount: '3', asset: 'XLM', channel: 'email', status: 'opened', gift: { expiresAt: null, redeemedAt: null, destination: GUEST_A, payout: usdc } }]),
    );
    expect(recipients[0].slice(-2)).toEqual(['Delivered Asset', 'Delivered Amount']);
    expect(recipients[1].slice(-2)).toEqual(['USDC', '6.6123456']);
  });

  it('keeps the counters in XLM and says so', () => {
    render(<FundingCounters funding={makeFunding({ funded: 6, paid: 3 })} />);
    expect(screen.getByTestId('studio-paid')).toHaveTextContent('3 XLM');
    expect(screen.getByTestId('studio-xlm-note')).toHaveTextContent('funded and accounted in XLM, even when a guest chooses to receive USDC');
  });
});
