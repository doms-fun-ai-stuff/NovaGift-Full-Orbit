import { useEffect, useState } from 'react';
import type { Recipient } from '@/api/projects.api';
import { removeRecipient, updateRecipient } from '@/api/recipients.api';
import { errorText } from '@/api/http';
import { normalizeRecipient, recipientErrors, type RecipientDraft } from '@/lib/recipientsCsv';
import { shortAddress } from '@/lib/stellarAddress';
import { deliveryNote } from '@/lib/payoutDelivery';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { useStillHere } from '@/hooks/useStillHere';
import { WALLET_NOT_ENFORCED } from '@/components/projects/AddRecipientsModal';
import { BOUND_NOT_COLLECTED, boundGiftStatus, isBoundTo } from '@/lib/boundGift';
import { ApiError } from '@/lib/api/errors';
import { rowOf, useProjectWork, type Row } from './projectWork';

interface RecipientsTableProps {
  projectId: string;
  recipients: Recipient[];
  /** True once funding arrived or gifts were sent: the list can no longer change. */
  locked: boolean;
  onChanged: () => void;
  /** A change of an earlier visit that failed after the page was left. */
  refusal?: string;
  /** Told whenever a row is opened or closed for editing, so nothing is sent from a list about to change. */
  onEditing?: (editing: boolean) => void;
  /** For gifts to a wallet: each one's status as its record words it, by recipient id (the page reads the record once). */
  boundStatus?: Record<string, string>;
}

/** What happened to a recipient's gift, from the server's status and its payout. */
function statusLabel(r: Recipient, boundStatus?: Record<string, string>): string {
  if (isBoundTo(r) && r.status !== 'draft') {
    // A gift to a wallet reads as its record does, word for word; until the record is read, what the row alone can say.
    if (boundStatus?.[r.id]) return boundStatus[r.id];
    if (r.status === 'issued') return boundGiftStatus({ status: 'ISSUED' });
    if (r.status === 'opened') return boundGiftStatus({ status: 'REDEEMED', payout: r.gift?.payout });
    return BOUND_NOT_COLLECTED;
  }
  switch (r.status) {
    case 'draft':
      return 'Not sent yet';
    case 'issued':
      return 'Sent, waiting for claim';
    case 'opened': {
      const payout = r.gift?.payout?.status;
      if (payout === 'confirmed') return 'Paid';
      if (payout === 'failed') return 'Claimed, payment not confirmed';
      return 'Claimed, payment on its way';
    }
    case 'expired':
      return 'Expired, not claimed';
    default:
      return 'Canceled';
  }
}

/** The pill's colour: money that is not confirmed is never green. */
function statusTone(r: Recipient): string {
  if (r.status === 'opened') {
    const payout = r.gift?.payout?.status;
    return payout === 'confirmed' ? 'st-tone-ok' : payout === 'failed' ? 'st-tone-bad' : 'st-tone-info';
  }
  return r.status === 'issued' ? 'st-tone-info' : r.status === 'expired' ? 'st-tone-wait' : '';
}

const cellInput = 'st-input st-inline w-full';

/** The fields of `row` that do not read as they do in `from`. */
const changedFrom = (from: Row, row: Row): Partial<Row> =>
  Object.fromEntries((Object.keys(row) as (keyof Row)[]).filter((key) => row[key] !== from[key]).map((key) => [key, row[key]]));

function EditRow({ recipient, accepted, onSave, onDone }: {
  recipient: Recipient;
  /** What the server last accepted for this row, which the list may not show yet: the editor starts from it. */
  accepted: Row;
  onSave: (row: Row, changed: Partial<Row>) => Promise<void>;
  onDone: () => void;
}) {
  // As it was when the editor opened: only what the host changes from there is sent, so that nothing another window
  // changed since is put back.
  const [opened] = useState({ row: rowOf(recipient), accepted });
  const [draft, setDraft] = useState<Row>(accepted);
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useSingleFlight();
  const recorded = opened.accepted.wallet;
  const set = (key: keyof RecipientDraft) => (e: React.ChangeEvent<HTMLInputElement>) => setDraft({ ...draft, [key]: e.target.value });

  const save = () =>
    run(async () => {
      const clean = { wallet: '', ...normalizeRecipient(draft) };
      const problems = recipientErrors(clean);
      if (problems.length) return setError(problems.join(' '));
      if (recorded && !clean.wallet) {
        // The server reads a blank address as "not given" and keeps the one it has: saved, it would come back unexplained.
        setDraft({ ...draft, wallet: recorded });
        return setError('A recorded address can be replaced, but not removed. It is back in its field: press Save again to go on with it.');
      }
      const typed = changedFrom(opened.accepted, clean);
      // Nothing typed, over a list that does not show the last change: Save says once more what this row must read.
      const changed = Object.keys(typed).length ? typed : changedFrom(opened.row, clean);
      try {
        if (Object.keys(changed).length) await onSave(clean, changed);
        onDone();
      } catch (err) {
        setError(errorText(err));
      }
    });

  return (
    <tr data-testid="recipient-row" data-status={recipient.status} className="st-editing">
      <td data-label="Name"><input aria-label="Name" value={draft.name} onChange={set('name')} className={cellInput} /></td>
      <td data-label="Email"><input aria-label="Email" value={draft.email} onChange={set('email')} className={cellInput} /></td>
      <td data-label="Amount (XLM)"><input aria-label="Amount (XLM)" value={draft.amount} onChange={set('amount')} className={cellInput} /></td>
      <td colSpan={2} data-label="Stellar address (optional)">
        <input aria-label="Stellar address (optional)" aria-describedby={`wallet-note-${recipient.id}`} placeholder="Stellar address (optional)" value={draft.wallet} onChange={set('wallet')} className={`${cellInput} font-mono`} />
        <p id={`wallet-note-${recipient.id}`} className="mt-1 text-xs text-slate-500 dark:text-slate-400">{`For your records only. ${WALLET_NOT_ENFORCED}${recorded && ' This address can be replaced, but not removed.'}`}</p>
        {error && <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300">{error}</p>}
      </td>
      <td className="text-right whitespace-nowrap">
        <button type="button" onClick={save} disabled={busy} className="underline text-sm mr-2 disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" onClick={() => onDone()} disabled={busy} className="underline text-sm disabled:opacity-50">Cancel</button>
      </td>
    </tr>
  );
}

/** A STANDARD project's recipients, with each gift's outcome and, while unlocked, edit and remove. */
export function RecipientsTable({ projectId, recipients, locked, onChanged, refusal, onEditing, boundStatus }: RecipientsTableProps) {
  // Each row has an editor of its own: saving one leaves what is typed in the others, and a refusal is said in its row.
  const [opened, setOpened] = useState<string[]>([]);
  const work = useProjectWork(projectId);
  const here = useStillHere();
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { busy: removeBusy, run } = useSingleFlight();
  // A locked list can no longer be saved to, so an open editor closes.
  const editing = (r: Recipient) => !locked && opened.includes(r.id);
  const isEditing = recipients.some(editing);
  useEffect(() => {
    onEditing?.(isEditing);
    return () => onEditing?.(false);
  }, [isEditing, onEditing]);

  /** The page that asked tells a failure where it was asked. Once it was left, the next visit tells it, over a list read again. */
  const change = async (r: Recipient, after: Row | null, request: () => Promise<unknown>) => {
    try {
      await work.change(r.id, rowOf(r), after, request);
    } catch (err) {
      if (here.current) throw err;
      // A refusal of the server is an answer. Anything else leaves open whether the change was made; the list is read again.
      const answered = err instanceof ApiError && !!err.status && err.status < 500;
      const what = after ? `The change to ${r.name}` : `Removing ${r.name}`;
      work.refuse(r.id, answered
        ? `${after ? `${what} was not saved` : `${r.name} was not removed`}. ${errorText(err)}`
        : `${what} was not confirmed. ${errorText(err)} Check the list before you send.`);
    }
    onChanged();
  };
  const remove = (r: Recipient) =>
    run(async () => {
      setError(null);
      try {
        await change(r, null, () => removeRecipient(r.id));
      } catch (err) {
        setError(errorText(err));
      } finally {
        setRemoving(null);
      }
    });

  return (
    <div className="space-y-2">
      {(error || refusal) && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error ?? refusal}</p>}
      <div className="st-panel overflow-x-auto">
        <table className="st-table st-people">
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Amount</th>
              <th>Status</th>
              <th>Claimed to</th>
              <th className="text-right">{locked ? '' : 'Actions'}</th>
            </tr>
          </thead>
          <tbody>
            {recipients.map((r) =>
              editing(r) ? (
                <EditRow
                  key={r.id}
                  recipient={r}
                  accepted={work.accepted(r)}
                  onSave={(row, changed) => change(r, row, () => updateRecipient(r.id, changed))}
                  onDone={() => setOpened((ids) => ids.filter((id) => id !== r.id))}
                />
              ) : (
                <tr key={r.id} data-testid="recipient-row" data-status={r.status}>
                  <td>{r.name}</td>
                  <td className="st-wrap" data-label={r.email || isBoundTo(r) ? undefined : 'Email'}>
                    {r.email ?? (isBoundTo(r) ? '' : '—')}
                    {/* A gift to a wallet (feature 04): the server pays that wallet only. */}
                    {isBoundTo(r) && (
                      <span data-testid="recipient-bound" className="block text-xs text-slate-600 dark:text-slate-400">
                        Wallet <span className="font-mono">{shortAddress(r.wallet as string)}</span>: only this wallet can open and collect it
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap">{r.amount} {r.asset}</td>
                  <td data-testid="recipient-status">
                    <span className={`st-status ${statusTone(r)}`}>{statusLabel(r, boundStatus)}</span>
                  </td>
                  <td data-label="Claimed to">
                    {r.gift?.destination && <span className="font-mono text-xs">{shortAddress(r.gift.destination)}</span>}
                    {r.gift?.payout && deliveryNote(r.gift.payout) && (
                      <span data-testid="recipient-delivered" className="ml-2 text-xs text-slate-600 dark:text-slate-400">
                        {deliveryNote(r.gift.payout)}
                      </span>
                    )}
                    {r.gift?.payout?.txHash && r.gift.payout.explorerUrl && (
                      <a data-testid="recipient-tx" href={r.gift.payout.explorerUrl} target="_blank" rel="noreferrer" className="ml-2 font-mono text-xs text-sky-600 hover:underline">
                        {shortAddress(r.gift.payout.txHash, 6)}
                      </a>
                    )}
                  </td>
                  <td className="text-right whitespace-nowrap">
                    {!locked && removing !== r.id && !work.saving(r.id) && (
                      <>
                        {/* A wallet is confirmed where it is entered: a bound recipient is removed and added again, not edited. */}
                        {!isBoundTo(r) && <button type="button" onClick={() => setOpened((ids) => [...ids, r.id])} className="underline mr-2">Edit</button>}
                        <button type="button" onClick={() => setRemoving(r.id)} className="underline">Remove</button>
                      </>
                    )}
                    {!locked && removing === r.id && (
                      <>
                        <button type="button" onClick={() => remove(r)} disabled={removeBusy} className="underline text-red-700 dark:text-red-300 mr-2 disabled:opacity-50">
                          {removeBusy ? 'Removing…' : `Remove ${r.name}?`}
                        </button>
                        <button type="button" onClick={() => setRemoving(null)} disabled={removeBusy} className="underline disabled:opacity-50">Keep</button>
                      </>
                    )}
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
