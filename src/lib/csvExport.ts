import type { Payout } from '@/api/funding.api';
import { isShareableTicket } from './qrTicket';
import type { QrCode, Recipient } from '@/api/projects.api';
import { deliveredCells } from './payoutDelivery';
import { spreadsheetText } from '../../server/src/shared/csv';

function cell(value: string): string {
  const safe = spreadsheetText(value);
  return `"${safe.replace(/"/g, '""')}"`;
}

export function toCsv(rows: string[][]): string {
  return rows.map((row) => row.map(cell).join(',')).join('\n');
}

export function downloadCsv(fileName: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const isoOrBlank = (value: string | null | undefined) => (value ? new Date(value).toISOString() : '');

export const TICKET_COLUMNS = ['Name', 'Code', 'Status', 'Claimed At', 'Destination', 'Transaction', 'Delivered Asset', 'Delivered Amount', 'Ticket URL'];

/**
 * The ticket list for printing or follow-up. A ticket's code and URL appear only for the
 * tickets the server just handed out for this file (`handedOut`, from handouts): an emailed,
 * used or held ticket keeps its row without them (a bare code opens the claim page too),
 * so a shared sheet never lets anyone else claim a gift that is already someone's.
 */
export function ticketsCsv(codes: QrCode[], payouts: Payout[], urlFor: (code: string) => string, handedOut: ReadonlySet<string>): string {
  const payoutByCode = new Map(payouts.filter((p) => p.codeId).map((p) => [p.codeId!, p]));
  const rows = codes.map((code, i) => {
    const payout = payoutByCode.get(code.id);
    const shareable = handedOut.has(code.id) && isShareableTicket(code);
    return [
      `QR-${String(i + 1).padStart(3, '0')}`,
      shareable ? code.code : '',
      code.status,
      isoOrBlank(code.claimedAt),
      payout?.destination ?? '',
      payout?.txHash ?? code.claimTxHash ?? '',
      ...deliveredCells(payout),
      shareable ? urlFor(code.code) : '',
    ];
  });
  return toCsv([TICKET_COLUMNS, ...rows]);
}

export const RECIPIENT_COLUMNS = [
  'Name',
  'Email',
  'Amount (XLM)',
  'Status',
  'Expires At',
  'Claimed At',
  'Destination',
  'Transaction',
  'Delivered Asset',
  'Delivered Amount',
];

/** A STANDARD project's recipients and what happened to each gift. Never contains a claim link or token. */
export function recipientsCsv(recipients: Recipient[]): string {
  const rows = recipients.map((r) => [
    r.name,
    r.email ?? '',
    r.amount,
    r.status.toUpperCase(),
    isoOrBlank(r.gift?.expiresAt),
    isoOrBlank(r.gift?.redeemedAt),
    r.gift?.payout?.destination ?? r.gift?.destination ?? '',
    r.gift?.payout?.txHash ?? '',
    ...deliveredCells(r.gift?.payout),
  ]);
  return toCsv([RECIPIENT_COLUMNS, ...rows]);
}
