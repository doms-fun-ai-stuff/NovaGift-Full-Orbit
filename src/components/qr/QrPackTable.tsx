import { useState } from 'react';
import type { QrCode } from '@/api/projects.api';
import type { HandedOutTicket, Payout } from '@/api/funding.api';
import { shortAddress } from '@/lib/stellarAddress';
import { deliveryNote } from '@/lib/payoutDelivery';
import { downloadDataUrl, TicketListUnavailable, ticketFileName, ticketPngDataUrl, ticketUrl } from '@/lib/qrTicket';
import type { TicketLock } from '@/lib/ticketLock';

interface QrPackTableProps {
  codes: QrCode[];
  eventName: string;
  /** Payouts of this event: used tickets show where their gift went and the transaction. */
  payouts?: Payout[];
  onGenerateMore?: () => void;
  /** May be async: it records its tickets as handed out first, and a failure is shown here. */
  onExportCsv?: () => void | Promise<void>;
  /**
   * Records tickets as handed out (all of them when codeIds is omitted) and answers with exactly
   * those that may go in a file. Every download asks it first and uses only what it returns.
   */
  handOut: (codeIds?: string[]) => Promise<HandedOutTicket[]>;
  /** Shared with the invite form: while one hands a ticket out, the other waits. */
  lock?: TicketLock;
  /** The event no longer accepts claims (ended, or past its end): unclaimed tickets read as closed. */
  claimsClosed?: boolean;
}

const STATUS: Record<QrCode['status'], { label: string; style: string }> = {
  ACTIVE: { label: 'Active', style: 'st-tone-ok' },
  RESERVED: { label: 'Reserved', style: 'st-tone-held' },
  USED: { label: 'Used', style: '' },
  EXPIRED: { label: 'Expired', style: 'st-tone-wait' },
};
const CLOSED = { label: 'Closed', style: '' };

// Browsers drop rapid back-to-back downloads, so "download all" spaces them out.
const DOWNLOAD_GAP_MS = 300;

/** Where a used ticket's gift went, with the transaction once Stellar has it. */
function PaidToCell({ payout }: { payout: Payout | undefined }) {
  if (!payout) return <td>—</td>;
  return (
    <td className="st-parts">
      <span className="font-mono text-xs">{shortAddress(payout.destination)}</span>{' '}
      {deliveryNote(payout) && <span className="st-breaks text-xs text-slate-600 dark:text-slate-400">{deliveryNote(payout)}</span>}{' '}
      {payout.txHash && payout.explorerUrl && (
        <a href={payout.explorerUrl} target="_blank" rel="noreferrer" className="font-mono text-xs text-sky-600 hover:underline">
          {shortAddress(payout.txHash, 6)}
        </a>
      )}
    </td>
  );
}

/** "Download all PNGs" found no ticket that may still be handed out. */
/** The server handed out nothing for this download: say why, nothing is downloaded. */
class HandOutRefused extends Error {}
const NOTHING_TO_HAND_OUT = 'No ticket is left to hand out: every ticket was emailed to a guest, used or is held for a saved spot.';
const NOT_HANDED_OUT = 'This ticket was emailed to a guest, used or is held for a saved spot, so it is not handed out as a file.';

// assignedContact holds an email for invited tickets, but a contact id for ASSIGNED events.
const invitedEmail = (code: QrCode) => (code.assignedContact?.includes('@') ? code.assignedContact : null);

export function QrPackTable({ codes, eventName, payouts = [], onGenerateMore, onExportCsv, handOut, lock, claimsClosed = false }: QrPackTableProps) {
  const shown = (code: QrCode) => (claimsClosed && code.status === 'ACTIVE' ? { key: 'closed', ...CLOSED } : { key: code.status.toLowerCase(), ...STATUS[code.status] });
  const payoutByCode = new Map(payouts.filter((p) => p.codeId).map((p) => [p.codeId!, p]));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const saveTicket = async (code: string, index: number) => {
    const png = await ticketPngDataUrl(ticketUrl(code), { eventName, code });
    downloadDataUrl(png, ticketFileName(eventName, index, code));
  };
  // While an export or an invite runs, every action that hands a ticket out waits.
  const blocked = busy !== null || (lock?.holder ?? null) !== null;

  const run = async (key: string, task: () => Promise<void>, failure = 'Could not create the ticket image. Please try again.') => {
    if (lock && !lock.acquire('export')) return;
    setBusy(key);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(err instanceof HandOutRefused || err instanceof TicketListUnavailable ? err.message : failure);
    } finally {
      setBusy(null);
      lock?.release();
    }
  };

  // Only the tickets the server handed out (and recorded as exported) for this download, in its order.
  const downloadAll = () =>
    run('all', async () => {
      const handed = await handOut();
      if (!handed.length) throw new HandOutRefused(NOTHING_TO_HAND_OUT);
      for (const [n, ticket] of handed.entries()) {
        if (n > 0) await new Promise((resolve) => setTimeout(resolve, DOWNLOAD_GAP_MS));
        const index = codes.findIndex((code) => code.id === ticket.id);
        await saveTicket(ticket.code, index >= 0 ? index : n);
      }
    });

  const downloadOne = (code: QrCode, index: number) =>
    run(code.id, async () => {
      const [ticket] = await handOut([code.id]);
      if (!ticket) throw new HandOutRefused(NOT_HANDED_OUT);
      await saveTicket(ticket.code, index);
    });

  if (!codes.length) {
    return (
      <div className="st-panel st-empty">
        <p className="text-zinc-600 dark:text-zinc-400 mb-4">No QR codes generated yet</p>
        {onGenerateMore && (
          <button
            onClick={onGenerateMore}
            className="st-btn st-primary"
          >
            Generate Codes
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Tickets ({codes.length})</h3>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={downloadAll}
            disabled={blocked}
            data-testid="qr-download-all"
            className="st-btn"
          >
            {busy === 'all' ? 'Preparing…' : 'Download all PNGs'}
          </button>
          {onExportCsv && (
            <button
              onClick={() => run('csv', async () => onExportCsv(), 'Could not export the tickets. Please try again.')}
              disabled={blocked}
              className="st-btn"
            >
              Export CSV
            </button>
          )}
          {onGenerateMore && (
            <button
              onClick={onGenerateMore}
              className="st-btn st-primary"
            >
              Generate More
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      )}

      <div className="st-panel overflow-x-auto">
        <table className="st-table st-tickets">
          <thead>
            <tr>
              <th>Name</th>
              <th>Code</th>
              <th className="text-center">Status</th>
              <th>Invited</th>
              <th className="text-center">Claimed</th>
              <th>Claimed to</th>
              <th className="st-stay text-right">Ticket</th>
            </tr>
          </thead>
          <tbody>
            {codes.map((code, i) => (
              <tr
                key={code.id}
                data-testid="ticket-row"
                data-status={shown(code).key}
                data-code={code.code}
                data-exported={code.exportedAt ? 'true' : undefined}
              >
                <td className="whitespace-nowrap">QR-{String(i + 1).padStart(3, '0')}</td>
                <td className="font-mono">{code.code}</td>
                <td className="text-center">
                  <span className={`st-status ${shown(code).style}`}>
                    {shown(code).label}
                  </span>
                  {code.exportedAt && (
                    <span
                      data-testid="ticket-exported"
                      title="Handed out as a file (a PNG download or a CSV export)"
                      className="st-status st-tone-info ml-1"
                    >
                      Exported
                    </span>
                  )}
                </td>
                <td className={invitedEmail(code) ? 'st-wrap' : undefined}>{invitedEmail(code) ?? '—'}</td>
                <td className="text-center">
                  {code.claimedAt ? new Date(code.claimedAt).toLocaleDateString() : '—'}
                </td>
                <PaidToCell payout={payoutByCode.get(code.id)} />
                <td className="st-stay text-right">
                  <button
                    onClick={() => downloadOne(code, i)}
                    disabled={blocked}
                    data-testid="qr-download-png"
                    aria-label={`Download ticket ${code.code} as PNG`}
                    className="st-btn st-small"
                  >
                    {busy === code.id ? 'Preparing…' : 'PNG'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
