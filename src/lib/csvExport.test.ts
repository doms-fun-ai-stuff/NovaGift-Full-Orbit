import { describe, it, expect } from 'vitest';
import type { QrCode, Recipient } from '@/api/projects.api';
import { confirmedPayout, GUEST_A } from '@/test/apiMocks';
import { parseCsv } from './recipientsCsv';
import { recipientsCsv, RECIPIENT_COLUMNS, ticketsCsv, TICKET_COLUMNS, toCsv } from './csvExport';

const url = (code: string) => `https://novagift.test/qr-claim?code=${code}`;
const HASH = 'b'.repeat(64);

describe('ticket export', () => {
  const codes: QrCode[] = [
    { id: 'c1', code: 'USED0001', status: 'USED', claimedAt: '2026-12-19T15:00:00Z', claimTxHash: null },
    { id: 'c2', code: 'MAILED01', status: 'ACTIVE', assignedContact: 'guest@example.test' },
    { id: 'c3', code: 'FREE0001', status: 'ACTIVE' },
    { id: 'c4', code: 'HELD0001', status: 'RESERVED' },
  ];
  // The server handed out (recorded as exported) only the free ticket for this file.
  const handed = new Set(['c3']);
  const rows = parseCsv(ticketsCsv(codes, [confirmedPayout({ codeId: 'c1' })], url, handed));

  it('has exactly the ticket columns, with destination and transaction for used tickets', () => {
    expect(rows[0]).toEqual(TICKET_COLUMNS);
    expect(rows[1]).toEqual(['QR-001', '', 'USED', '2026-12-19T15:00:00.000Z', GUEST_A, HASH, 'XLM', '3', '']);
  });

  it('gives a link only for unclaimed tickets that were not emailed', () => {
    expect(rows.map((r) => r[8])).toEqual(['Ticket URL', '', '', url('FREE0001'), '']);
  });

  it('leaves the code empty too for a used, emailed or held ticket: a bare code opens the claim page', () => {
    expect(rows.map((r) => r[1])).toEqual(['Code', '', '', 'FREE0001', '']);
    const csv = ticketsCsv(codes, [], url, handed);
    for (const personal of ['USED0001', 'MAILED01', 'HELD0001']) expect(csv).not.toContain(personal);
  });

  it('round 3: gives a code only for a ticket the server handed out for this file, never one it did not', () => {
    const none = ticketsCsv(codes, [], url, new Set());
    expect(parseCsv(none).map((r) => r[1])).toEqual(['Code', '', '', '', '']);
    expect(none).not.toContain('FREE0001');
    // Even if the server's answer named a ticket that the current list shows as emailed, its code stays out.
    const all = ticketsCsv(codes, [], url, new Set(['c1', 'c2', 'c3', 'c4']));
    expect(parseCsv(all).map((r) => r[1])).toEqual(['Code', '', '', 'FREE0001', '']);
  });
});

describe('recipient export', () => {
  const recipients: Recipient[] = [
    {
      id: 'r1', name: 'Alex', email: 'alex@example.test', amount: '3', asset: 'XLM', channel: 'email', status: 'opened',
      gift: { expiresAt: '2026-12-26T15:00:00Z', redeemedAt: '2026-12-19T16:00:00Z', destination: GUEST_A, payout: confirmedPayout({ kind: 'GIFT' }) },
    },
    { id: 'r2', name: '=HYPERLINK("x")', email: 'b@example.test', amount: '2.5', asset: 'XLM', channel: 'email', status: 'draft', gift: null },
  ];
  const csv = recipientsCsv(recipients);

  it('has exactly the recipient columns and each gift outcome', () => {
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual(RECIPIENT_COLUMNS);
    expect(rows[1]).toEqual(['Alex', 'alex@example.test', '3', 'OPENED', '2026-12-26T15:00:00.000Z', '2026-12-19T16:00:00.000Z', GUEST_A, HASH, 'XLM', '3']);
  });

  it('never contains a claim link or token, and defuses spreadsheet formulas', () => {
    expect(csv).not.toMatch(/claim-pass|token|https?:/i);
    expect(parseCsv(csv)[2][0]).toBe(`'=HYPERLINK("x")`);
  });

  it('keeps each name in one text cell after opening the CSV, including quoted line breaks', () => {
    const names = ['=1+1', '+2', '-3', '@SUM(1,2)', 'Maya, "Lee"\r\n=1+1'];
    const [header, ...rows] = parseCsv(recipientsCsv(names.map(name => ({ ...recipients[1], name }))));
    expect(rows.map(row => row[header.indexOf('Name')])).toEqual([
      "'=1+1", "'+2", "'-3", "'@SUM(1,2)", names[4],
    ]);
    expect(rows.every(row => row.length === header.length)).toBe(true);
  });

  it('quotes every cell', () => {
    expect(toCsv([['a,b', 'c"d']])).toBe('"a,b","c""d"');
  });
});
