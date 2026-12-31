import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { QrCode } from '@/api/projects.api';
import { confirmedPayout } from '@/test/apiMocks';
import { decodeQrDataUrl } from '@/test/qrDecode';
import { TicketListUnavailable } from '@/lib/qrTicket';
import { QrPackTable } from './QrPackTable';

const codes: QrCode[] = [
  { id: 'code_1', code: 'TICKET1', status: 'ACTIVE' },
  { id: 'code_2', code: 'TICKET2', status: 'RESERVED', assignedContact: 'b@example.com' },
  { id: 'code_3', code: 'TICKET3', status: 'USED', claimedAt: '2026-12-19T00:00:00Z' },
];

/** Captures what the table hands to the browser as downloads. */
function captureDownloads() {
  const downloads: { href: string; download: string }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ href: this.href, download: this.download });
  });
  return downloads;
}

/** The server's handouts answer: the free tickets among those asked for (all when none named), in list order. */
function handOutFrom(list: QrCode[]) {
  return vi.fn(async (codeIds?: string[]) =>
    list
      .filter((c) => c.status === 'ACTIVE' && !c.assignedContact && (!codeIds || codeIds.includes(c.id)))
      .map((c) => ({ id: c.id, code: c.code, exportedAt: '2026-12-20T10:00:00.000Z' })),
  );
}
const scanned = (code: string) => `${window.location.origin}/qr-claim?code=${code}`;

describe('QrPackTable', () => {
  afterEach(() => vi.restoreAllMocks());

  it('marks every ticket with its status', () => {
    render(<QrPackTable codes={codes} eventName="Volunteer Night" handOut={vi.fn()} />);
    const rows = screen.getAllByTestId('ticket-row');
    expect(rows.map((r) => r.getAttribute('data-status'))).toEqual(['active', 'reserved', 'used']);
    expect(within(rows[1]).getByText('b@example.com')).toBeInTheDocument();
  });

  it('downloads a real PNG that scans to that ticket URL, after the server handed that one ticket out', async () => {
    const downloads = captureDownloads();
    const handOut = handOutFrom(codes);
    render(<QrPackTable codes={codes} eventName="Volunteer Night" handOut={handOut} />);
    await userEvent.click(within(screen.getAllByTestId('ticket-row')[0]).getByTestId('qr-download-png'));

    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(handOut).toHaveBeenCalledWith(['code_1']);
    expect(downloads[0].download).toBe('volunteer-night-ticket-001-TICKET1.png');
    expect(downloads[0].href).toMatch(/^data:image\/png;base64,/);
    expect(decodeQrDataUrl(downloads[0].href)).toBe(scanned('TICKET1'));
  });

  it('round 3: a single ticket the server does not hand out (emailed in another tab) gives no file, and says why', async () => {
    const downloads = captureDownloads();
    const shown: QrCode[] = [{ id: 'code_1', code: 'TICKET1', status: 'ACTIVE' }];
    const handOut = vi.fn().mockResolvedValue([]); // the server has it as emailed now
    render(<QrPackTable codes={shown} eventName="Volunteer Night" handOut={handOut} />);
    await userEvent.click(screen.getByTestId('qr-download-png'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This ticket was emailed to a guest, used or is held for a saved spot, so it is not handed out as a file.',
    );
    expect(downloads).toHaveLength(0);
  });

  it('Download all gives exactly the tickets the server handed out, not emailed, held or used ones', async () => {
    const downloads = captureDownloads();
    const more: QrCode[] = [...codes, { id: 'code_4', code: 'TICKET4', status: 'ACTIVE' }, { id: 'code_5', code: 'TICKET5', status: 'ACTIVE', assignedContact: 'e@example.com' }];
    const handOut = handOutFrom(more);
    render(<QrPackTable codes={more} eventName="Volunteer Night" handOut={handOut} />);
    await userEvent.click(screen.getByTestId('qr-download-all'));

    await waitFor(() => expect(downloads).toHaveLength(2), { timeout: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 700)); // no late third file
    expect(handOut).toHaveBeenCalledTimes(1);
    expect(handOut).toHaveBeenCalledWith();
    expect(downloads.map((d) => decodeQrDataUrl(d.href))).toEqual(['TICKET1', 'TICKET4'].map(scanned));
    expect(downloads.map((d) => d.download)).toEqual(['volunteer-night-ticket-001-TICKET1.png', 'volunteer-night-ticket-004-TICKET4.png']);
  });

  it('Download all uses only the server\'s answer: a ticket the page still shows as free but the server left out gets no file', async () => {
    const downloads = captureDownloads();
    const shown: QrCode[] = [{ id: 'code_1', code: 'TICKET1', status: 'ACTIVE' }, { id: 'code_4', code: 'TICKET4', status: 'ACTIVE' }];
    const handOut = vi.fn().mockResolvedValue([{ id: 'code_4', code: 'TICKET4', exportedAt: '2026-12-20T10:00:00.000Z' }]);
    render(<QrPackTable codes={shown} eventName="Volunteer Night" handOut={handOut} />);
    await userEvent.click(screen.getByTestId('qr-download-all'));
    await waitFor(() => expect(downloads).toHaveLength(1), { timeout: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(downloads.map((d) => decodeQrDataUrl(d.href))).toEqual([scanned('TICKET4')]);
  });

  it('Download all, a ticket PNG and Export CSV hand out nothing when the server cannot record the handout, and say so', async () => {
    const downloads = captureDownloads();
    const handOut = vi.fn().mockRejectedValue(new TicketListUnavailable());
    const onExportCsv = vi.fn().mockRejectedValue(new TicketListUnavailable());
    render(<QrPackTable codes={codes} eventName="Volunteer Night" handOut={handOut} onExportCsv={onExportCsv} />);
    const message = 'Could not check which tickets are still free to hand out, so nothing was exported. Please try again.';
    await userEvent.click(screen.getByTestId('qr-download-all'));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    await userEvent.click(within(screen.getAllByTestId('ticket-row')[0]).getByTestId('qr-download-png'));
    await waitFor(() => expect(handOut).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(onExportCsv).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(downloads).toHaveLength(0);
  });

  it('Download all says so when no ticket is left to hand out', async () => {
    const downloads = captureDownloads();
    render(<QrPackTable codes={codes.slice(1)} eventName="Volunteer Night" handOut={handOutFrom(codes.slice(1))} />);
    await userEvent.click(screen.getByTestId('qr-download-all'));
    expect(await screen.findByRole('alert')).toHaveTextContent('No ticket is left to hand out: every ticket was emailed to a guest, used or is held for a saved spot.');
    expect(downloads).toHaveLength(0);
  });

  it('round 3: marks a ticket already exported with a small Exported label', () => {
    const list: QrCode[] = [
      { id: 'code_1', code: 'TICKET1', status: 'ACTIVE', exportedAt: '2026-12-20T10:00:00.000Z' },
      { id: 'code_2', code: 'TICKET2', status: 'ACTIVE', exportedAt: null },
    ];
    render(<QrPackTable codes={list} eventName="Volunteer Night" handOut={vi.fn()} />);
    const rows = screen.getAllByTestId('ticket-row');
    expect(within(rows[0]).getByTestId('ticket-exported')).toHaveTextContent('Exported');
    expect(rows[0]).toHaveAttribute('data-exported', 'true');
    expect(within(rows[1]).queryByTestId('ticket-exported')).not.toBeInTheDocument();
  });

  // jsdom has no layout: this holds the words of the cell and the rules that make room for it. That the column is whole
  // beside the poster at 1440 wide is seen only in a real browser.
  it('leaves room for "Claimed to": its short transaction number is whole, the columns stand closer, and the frame scrolls', () => {
    const txHash = `0a1b2c${'d'.repeat(52)}3e4f5a`;
    const payout = confirmedPayout({ codeId: 'code_3', txHash, requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '66123456' });
    render(<QrPackTable codes={codes} eventName="Volunteer Night" payouts={[payout]} handOut={vi.fn()} />);
    const column = screen.getAllByRole('columnheader').findIndex((header) => header.textContent === 'Claimed to');
    const cell = within(screen.getAllByTestId('ticket-row')[2]).getAllByRole('cell')[column];
    expect(within(cell).getByRole('link')).toHaveTextContent(/^0a1b2c…3e4f5a$/);

    const table = screen.getByRole('table');
    expect(table).toHaveClass('st-table', 'st-tickets');
    expect(table.parentElement).toHaveClass('overflow-x-auto'); // a narrower screen scrolls the table inside its frame
    const css = readFileSync(resolve(__dirname, '../studio/dashboard.css'), 'utf8');
    const general = css.indexOf('.nv-project .st-table td.st-wrap {');
    const beside = css.search(/@container dashboard \(min-width: 921px\) \{\s*\.st-tickets :is\(th, td\) \{\s*padding-inline: 8px;\s*\}\s*\.nv-project \.st-tickets td\.st-wrap \{\s*min-width: 130px;/);
    expect(general).toBeGreaterThan(-1);
    expect(beside, 'equally strong rules: the later one counts').toBeGreaterThan(general);
    // The page is about 1051 px wide in a window of 1440 and 997 in one of 1366: there the poster leaves the table the row.
    const poster = [...css.matchAll(/@container dashboard \(min-width: (\d+)px\) \{\s*\.st-qr \{/g)].map((rule) => Number(rule[1]));
    expect(poster).toEqual([1040]);
  });
});
