import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { deleteDraftProject, deleteRefusal } from '@/api/drafts.api';
import type { ProjectKind } from '@/api/projects.api';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { forgetUnfinishedDraft } from '@/lib/projectDraft';
import { walletScopeNow } from '@/lib/walletScope';
import { readPendingDeposit } from './pendingDeposit';
import { PAYMENT_IN_PROGRESS, paymentInProgress } from './paymentLock';

interface UnfinishedDraftPanelProps {
  projectId: string;
  kind: ProjectKind;
  onFinish: () => void;
  /** Offered for a draft that is still a STANDARD project: it can simply be used as one. */
  onUseAsStandard: () => void;
  /** The check before deleting found and recorded a deposit: reload the project, which is now funded. */
  onFunded?: () => void;
  /** The draft is deleted: it leaves the lists of projects before Projects opens. */
  onDeleted?: () => void;
  /** A draft made by Run it again: no creation stopped, its event is simply not set up yet. The actions are the same. */
  startedFromEarlier?: boolean;
}

/**
 * A project whose event was never set up: creating it stopped after the project
 * was saved. The host finishes it here or deletes it (nothing was funded).
 */
export function UnfinishedDraftPanel({ projectId, kind, onFinish, onUseAsStandard, onFunded, onDeleted, startedFromEarlier }: UnfinishedDraftPanelProps) {
  const navigate = useNavigate();
  const { busy, run } = useSingleFlight();
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);

  const remove = () =>
    run(async () => {
      setError(null);
      const pressedBy = walletScopeNow();
      if (readPendingDeposit(projectId)) {
        setError('A payment for this project is being confirmed, so it cannot be deleted. Check the payment first.');
        return;
      }
      const paying = await paymentInProgress(projectId);
      // The browser took a moment to answer. Another wallet may have taken over the tab meanwhile: this draft is
      // not deleted with that wallet's session, and nothing about it is said to it (review R4F B2).
      if (walletScopeNow() !== pressedBy) return;
      if (paying) {
        setError(PAYMENT_IN_PROGRESS.project);
        return;
      }
      try {
        await deleteDraftProject(projectId);
        forgetUnfinishedDraft(projectId);
        onDeleted?.();
        navigate('/studio/projects');
      } catch (err) {
        const refusal = deleteRefusal(err);
        setError(`The draft was not deleted. ${refusal.message}`);
        if (refusal.funded) onFunded?.();
      }
    });

  return (
    <section
      data-testid="draft-unfinished"
      className="st-panel st-card st-caution space-y-3"
    >
      <div className="text-sm font-medium text-amber-800 dark:text-amber-200">{startedFromEarlier ? 'NEW DRAFT · EVENT NOT SET UP' : 'UNFINISHED DRAFT'}</div>
      <p className="text-sm text-amber-900 dark:text-amber-100">
        {startedFromEarlier
          ? 'This draft was started from an earlier project. Its event is not set up yet: it has no schedule and no tickets. Nothing was funded. Set it up here: '
          : 'Creating this QR event stopped before its schedule and tickets were set up. Nothing was funded. Finish it here: '}
        this draft is completed, no second project is created. Or delete it.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" data-testid="draft-finish" onClick={onFinish} className="st-btn st-primary">
          Finish setting up the event
        </button>
        {kind === 'STANDARD' && (
          <button
            type="button"
            data-testid="draft-use-standard"
            onClick={onUseAsStandard}
            className="st-btn"
          >
            Use it as a Standard gift project instead
          </button>
        )}
        <button
          type="button"
          ref={deleteButton}
          data-testid="draft-delete"
          onClick={() => {
            setError(null);
            setAsking(true);
          }}
          disabled={busy || asking}
          className="st-btn st-danger"
        >
          Delete draft
        </button>
      </div>
      {asking && (
        <div role="alertdialog" aria-label="Delete this draft?" className="st-note-box st-caution space-y-2">
          <p className="text-amber-900 dark:text-amber-100">Delete this draft? This cannot be undone.</p>
          <div className="flex gap-2">
            <button
              type="button"
              data-testid="draft-delete-confirm"
              onClick={() => void remove().finally(() => setAsking(false))}
              disabled={busy}
              className="st-btn st-danger"
            >
              {busy ? 'Deleting…' : 'Delete draft'}
            </button>
            <button
              type="button"
              autoFocus
              onClick={() => {
                setAsking(false);
                // Its own button can take the keyboard again only once it is enabled.
                setTimeout(() => deleteButton.current?.focus(), 0);
              }}
              disabled={busy}
              className="st-btn"
            >
              Keep it
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
    </section>
  );
}
