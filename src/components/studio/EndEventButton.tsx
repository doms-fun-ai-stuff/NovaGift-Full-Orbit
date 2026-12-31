import { useState } from 'react';
import { endProject } from '@/api/funding.api';
import { errorText } from '@/api/http';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { contradictsPage } from '@/lib/moneyFreshness';
import type { WindowState } from '@/lib/eventWindow';

/** What End changes in each state, in one sentence (the button's description and the confirm step). */
const EFFECT: Partial<Record<WindowState, string>> = {
  draft: 'Ending a draft closes it before it opens; you can then take back anything you funded.',
  upcoming: 'End cancels the event before it opens: no guest will be able to claim.',
  open: 'End stops new claims now.',
  closed: "Claims already closed at the event's end time; End marks it finished so you can take back the unspent funds now.",
};

/** Ends a QR event after a confirm step that says exactly what changes in its current state. */
export function EndEventButton({ projectId, onEnded, windowState = 'open' }: { projectId: string; onEnded: () => void; windowState?: WindowState }) {
  const [confirming, setConfirming] = useState(false);
  const { busy, run } = useSingleFlight();
  const [error, setError] = useState<string | null>(null);

  const end = () =>
    run(async () => {
      setError(null);
      try {
        await endProject(projectId);
        setConfirming(false);
        onEnded();
      } catch (err) {
        setError(errorText(err));
        // Refused for a reason in the data (for example it was already ended on another device): read again at once.
        if (contradictsPage(err)) {
          setConfirming(false);
          onEnded();
        }
      }
    });

  return (
    <div className="space-y-2">
      {!confirming && (
        <p data-testid="end-event-effect" className="text-xs text-slate-500 dark:text-slate-400">
          {EFFECT[windowState] ?? EFFECT.open}
        </p>
      )}
      {!confirming ? (
        <button
          type="button"
          data-testid="end-event"
          onClick={() => setConfirming(true)}
          className="st-btn"
        >
          End event
        </button>
      ) : (
        <div role="alertdialog" aria-label="End this event?" className="st-note-box st-caution space-y-2 text-sm">
          <p className="text-amber-900 dark:text-amber-100">
            {windowState === 'closed'
              ? "End the event now? Claims already closed at its end time. Guests who saved a spot can still claim until their pass expires. Afterwards you can take back the unspent funds."
              : 'End the event now? New claims stop immediately. Guests who saved a spot can still claim until their pass expires. Afterwards you can take back the unspent funds.'}
          </p>
          <div className="flex gap-2">
            <button type="button" data-testid="end-event-confirm" onClick={end} disabled={busy} className="st-btn st-danger">
              {busy ? 'Ending…' : 'End event'}
            </button>
            <button type="button" onClick={() => setConfirming(false)} disabled={busy} className="st-btn">
              Keep it running
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}
