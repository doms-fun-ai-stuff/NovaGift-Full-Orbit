import { useId, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { errorText } from '@/api/http';
import { runProjectAgain } from '@/api/runAgain.api';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { useStillHere } from '@/hooks/useStillHere';
import { newIdempotencyKey } from '@/lib/idempotency';
import { walletScopeNow } from '@/lib/walletScope';
import { Modal } from '@/components/ui/Modal';

interface RunAgainButtonProps {
  projectId: string;
  /** The classes of the header buttons beside it, so it looks like them. */
  className?: string;
  labelClassName?: string;
}

/**
 * "Run it again" on a project page: asks for the new project's name, makes a
 * draft from this project and opens it. The draft carries the design, a
 * reusable message and suggested amounts, stored with it on the server;
 * nothing is sent or paid by this, and nothing is kept in this browser.
 */
export function RunAgainButton({ projectId, className, labelClassName }: RunAgainButtonProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { busy, run } = useSingleFlight();
  const here = useStillHere();
  // One key for each time the dialog is opened: a retry inside it can never make a second draft,
  // and pressing Run it again another time is a new draft.
  const [press, setPress] = useState<{ key: string } | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const formId = useId();

  const open = () => {
    setPress({ key: newIdempotencyKey('again') });
    setName('');
    setError(null);
  };
  const close = () => {
    if (!busy) setPress(null);
  };

  const create = (event: FormEvent) => {
    event.preventDefault();
    const typed = name.trim();
    if (!press || !typed) return;
    void run(async () => {
      setError(null);
      const pressedBy = walletScopeNow();
      try {
        const made = await runProjectAgain(projectId, typed, press.key);
        // Another wallet took over the tab while the request was on its way: the draft belongs to the wallet
        // that pressed. It is not opened for this one, and nothing about it is said here.
        if (walletScopeNow() !== pressedBy) return setPress(null);
        void queryClient.invalidateQueries({ queryKey: ['studio', 'projects'] });
        // The host went on to another page meanwhile: the draft is in the list of projects, and that page stays.
        if (!here.current) return;
        setPress(null);
        navigate(`/studio/projects/${made.project.id}`);
      } catch (err) {
        setError(errorText(err));
      }
    });
  };

  return (
    <>
      <button
        type="button"
        data-testid="run-again"
        onClick={open}
        className={className ?? 'st-btn'}
      >
        <span className={labelClassName}>Run it again</span>
      </button>
      {/* Closed by Cancel, Close and Escape, and by none of them while the draft is being made. A press outside closes nothing. */}
      {press && (
        <Modal
          title="Run it again"
          testId="run-again-dialog"
          onClose={close}
          busy={busy}
          error={error ?? undefined}
          footer={
            <>
              <button type="button" data-testid="run-again-cancel" onClick={close} disabled={busy} className="np-cancel">
                Cancel
              </button>
              <button type="submit" form={formId} data-testid="run-again-create" disabled={busy || !name.trim()} className="st-btn st-primary">
                {busy ? 'Creating...' : 'Create draft'}
              </button>
            </>
          }
        >
          <form id={formId} onSubmit={create} className="space-y-4">
            <p>
              This makes a new draft that starts from this project: its design, its message when it was not written to one
              person, and the gift amount and count as suggestions for you to review.
            </p>
            <p>
              Recipients, dates, tickets, links, payments and history are not copied, and this project stays as it is. Nothing
              is sent or paid: the new draft needs its own recipients or schedule, and its own funding.
            </p>
            <div className="u-field">
              <label htmlFor="run-again-name">Name of the new project</label>
              <div className="u-control">
                <input
                  id="run-again-name"
                  data-testid="run-again-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={100}
                  data-autofocus
                  placeholder="Enter project name"
                />
              </div>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
