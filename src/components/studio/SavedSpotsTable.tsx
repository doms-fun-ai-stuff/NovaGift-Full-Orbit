import { Fragment, useId, useRef, useState } from 'react';
import { releaseSavedSpot, type SavedSpot } from '@/api/funding.api';
import { errorText } from '@/api/http';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { shortAddress } from '@/lib/stellarAddress';
import { trimDecimal } from '@/lib/stellarAmount';
import type { MoneyFreshness as Freshness } from '@/lib/moneyFreshness';
import { MoneyFreshness } from './MoneyFreshness';

const STATUS: Record<SavedSpot['status'], string> = {
  ISSUED: 'Waiting for claim',
  REDEEMED: 'Claimed',
  EXPIRED: 'Expired',
};

const date = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—');

/**
 * A spot that ended while its expiry time is still ahead, by the server's clock (endedEarly), was released by the
 * host: never "Expired" next to a future date. This device's clock is not asked.
 */
const statusLabel = (s: SavedSpot) => (s.status === 'EXPIRED' && s.endedEarly === true ? 'Released' : (STATUS[s.status] ?? s.status));

/** Only a spot still waiting, before its expiry, holds anything a release could give back. */
const releasable = (s: SavedSpot) => s.status === 'ISSUED' && new Date(s.expiresAt).getTime() > Date.now();

/**
 * Guests who saved a spot with Save My Spot: who they are, whether they claimed, and where the gift went.
 * With `projectId` and `onReleased`, a spot still waiting can be released (after a confirmation).
 */
export function SavedSpotsTable({
  spots,
  failed = false,
  projectId,
  onReleased,
  freshness,
}: {
  spots: SavedSpot[] | undefined;
  failed?: boolean;
  /** When the list was read, and whether it may be out of date. */
  freshness?: Freshness;
  projectId?: string;
  /** A release was answered (done or refused): the page reloads its funding figures and this list. */
  onReleased?: () => void;
}) {
  const canRelease = !!projectId && !!onReleased;
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useSingleFlight();
  const questionId = useId();
  /** The spot whose question was answered with Keep it: its button takes the keyboard again when it is back. */
  const backTo = useRef<string | null>(null);

  const release = (s: SavedSpot) =>
    run(async () => {
      setError(null);
      try {
        await releaseSavedSpot(projectId as string, s.id);
        setConfirming(null);
        onReleased?.();
      } catch (err) {
        // Refused (for example the guest claimed meanwhile): say why, close the question and read the truth again.
        setError(errorText(err));
        setConfirming(null);
        onReleased?.();
      }
    });

  return (
    <section className="st-panel st-card space-y-3">
      <div className="st-label">SAVED SPOTS</div>
      <MoneyFreshness freshness={freshness} />
      {error && (
        <p role="alert" data-testid="saved-spot-release-error" className="text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
      {!spots?.length ? (
        <p className="text-sm text-slate-600 dark:text-slate-400">
          {spots ? 'No one has saved a spot yet.' : failed ? 'Saved spots could not be loaded. Refresh to try again.' : 'Loading saved spots…'}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="st-table st-table-flush st-people">
            <thead>
              <tr>
                <th>Email</th>
                <th>Status</th>
                <th>Amount</th>
                <th>Expires</th>
                <th>Claimed to</th>
                {canRelease && <th><span className="sr-only">Actions</span></th>}
              </tr>
            </thead>
            <tbody>
              {spots.map((s) => (
                <Fragment key={s.id}>
                  <tr data-testid="saved-spot-row" data-status={s.status.toLowerCase()} className="align-top">
                    <td className="st-wrap">{s.email}</td>
                    <td>{statusLabel(s)}</td>
                    <td className="whitespace-nowrap">{trimDecimal(String(s.reservedAmount))} XLM</td>
                    {/* In a narrow table the time goes under the date: with both on one line the table was wider than its frame at 1280. */}
                    <td data-label="Expires">{date(s.expiresAt)}</td>
                    <td data-label="Claimed to" className="font-mono text-xs">{s.walletAddress ? shortAddress(s.walletAddress) : '—'}</td>
                    {canRelease && (
                      // The button stays in sight when the table still has to scroll. A row without one keeps its cell in place,
                      // so that nothing lies over the wallet that claimed the spot.
                      <td className={releasable(s) ? 'st-stay' : undefined}>
                        {releasable(s) && confirming !== s.id && (
                          <button
                            type="button"
                            ref={(button) => {
                              if (!button || backTo.current !== s.id) return;
                              backTo.current = null;
                              button.focus();
                            }}
                            data-testid="saved-spot-release"
                            onClick={() => {
                              setError(null);
                              setConfirming(s.id);
                            }}
                            disabled={busy}
                            className="whitespace-nowrap text-sm underline text-slate-700 dark:text-slate-300 disabled:opacity-50"
                          >
                            Release spot
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                  {/* The question has a row of its own: in the last cell it stood outside the window. */}
                  {canRelease && releasable(s) && confirming === s.id && (
                    <tr className="st-asking">
                      <td colSpan={6}>
                        <div role="alertdialog" aria-label="Release this saved spot?" aria-describedby={`${questionId}-text`} className="st-note-box st-caution space-y-2">
                          <p id={`${questionId}-text`} data-testid="saved-spot-release-confirm-text" className="text-amber-900 dark:text-amber-100">
                            Release the spot saved for {s.email}? The guest&apos;s link stops working, and the guest is not told. The{' '}
                            {trimDecimal(String(s.reservedAmount))} XLM held for them returns to the event&apos;s available budget.
                          </p>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              data-testid="saved-spot-release-confirm"
                              onClick={() => release(s)}
                              disabled={busy}
                              className="st-btn st-danger"
                            >
                              {busy ? 'Releasing…' : 'Release spot'}
                            </button>
                            <button
                              type="button"
                              autoFocus
                              onClick={() => {
                                backTo.current = s.id;
                                setConfirming(null);
                                setError(null);
                              }}
                              disabled={busy}
                              className="st-btn"
                            >
                              Keep it
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
