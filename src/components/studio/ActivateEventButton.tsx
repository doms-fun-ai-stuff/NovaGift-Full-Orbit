import { useState, type ReactNode } from 'react';
import { activateProject, refundableAtomic, type Funding } from '@/api/funding.api';
import type { ProjectStatus } from '@/api/projects.api';
import { errorCode, errorText } from '@/api/http';
import { messageForError } from '@/api/errorMessages';
import { formatXlm } from '@/lib/stellarAmount';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { contradictsPage } from '@/lib/moneyFreshness';
import type { WindowSummary } from '@/lib/eventWindow';
import { formatDateTime } from '@/lib/formatTime';

interface ActivateEventButtonProps {
  projectId: string;
  status: ProjectStatus;
  funding: Funding | null;
  onActivated: () => void;
  /** Where an ACTIVE event stands for guests right now, from its dates. */
  window?: { state: WindowSummary['state']; startAt?: string; endAt?: string; graceEnd?: string };
  /** The event's times are over, its grace period too: activating it would open nothing, so it is not offered. */
  over?: boolean;
}

function StepCard({ label = 'STEP 2 OF 2 · ACTIVATE', children }: { label?: string; children: ReactNode }) {
  return (
    <section className="st-panel st-card space-y-2">
      <div className="st-label">{label}</div>
      {children}
    </section>
  );
}

/**
 * Guests can claim only after activation, and the API activates only a fully
 * funded event; the button says so up front instead of failing on click.
 */
export function ActivateEventButton({ projectId, status, funding, onActivated, window, over }: ActivateEventButtonProps) {
  const { busy, run } = useSingleFlight();
  const [error, setError] = useState<string | null>(null);

  if (status === 'ENDED') {
    return (
      <StepCard label="CLAIMS">
        <p role="status" className="text-sm font-medium text-slate-700 dark:text-slate-300">
          Event ended: new claims are closed. Saved spots keep their own times.
        </p>
      </StepCard>
    );
  }

  if (status === 'ACTIVE') {
    const state = window?.state ?? 'open';
    const text =
      state === 'upcoming' && window?.startAt
        ? `Event active: guests can claim from ${formatDateTime(window.startAt)}.`
        : state === 'closed'
          ? `Closed for new claims: the event's end time${window?.endAt ? ` (${formatDateTime(window.endAt)})` : ''} has passed. Saved spots keep their own times.`
          : state === 'grace'
            ? `The event's end time has passed. Tickets already out can still be claimed${window?.graceEnd ? ` until ${formatDateTime(window.graceEnd)}` : ' for a short while'}.`
            : `Event active: guests can claim${window?.endAt ? ` until ${formatDateTime(window.endAt)}` : ''}.`;
    return (
      <StepCard>
        <p
          role="status"
          data-testid="event-window-state"
          data-state={state}
          className={`text-sm font-medium ${state === 'closed' || state === 'grace' ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300'}`}
        >
          {text}
        </p>
      </StepCard>
    );
  }

  if (over) {
    return (
      <StepCard label="CLAIMS">
        <p role="status" data-testid="activation-over" className="text-sm font-medium text-amber-700 dark:text-amber-300">
          The event's end time{window?.endAt ? ` (${formatDateTime(window.endAt)})` : ''} has passed, so nobody can claim
          {funding && refundableAtomic(funding) > 0n ? '; take the money back with End event, then Take back.' : '.'}
        </p>
      </StepCard>
    );
  }

  const blocked = funding !== null && !funding.isFullyFunded;

  const activate = () =>
    run(async () => {
      setError(null);
      try {
        await activateProject(projectId);
        onActivated();
      } catch (err) {
        setError(errorText(err));
        // The refusal carries fresh funding numbers, or says the page was behind (for example the event was already
        // activated or ended elsewhere): refresh so the panel matches.
        if (errorCode(err) === 'funding_required' || contradictsPage(err)) onActivated();
      }
    });

  return (
    <StepCard>
      <button
        type="button"
        data-testid="activate-project"
        onClick={activate}
        disabled={blocked || busy}
        aria-describedby={blocked ? 'activate-blocked' : undefined}
        className="st-btn st-primary"
      >
        {busy ? 'Activating…' : 'Activate event'}
      </button>
      {blocked && (
        <p id="activate-blocked" className="text-sm text-slate-600 dark:text-slate-400">
          Available once step 1 shows Funded. {messageForError('funding_required')} Still due:{' '}
          {formatXlm(funding.shortfallAtomic)}.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
    </StepCard>
  );
}
