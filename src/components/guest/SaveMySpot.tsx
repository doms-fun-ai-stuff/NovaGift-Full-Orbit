import { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { errorText } from '@/api/http';
import { ApiError } from '@/lib/api/errors';
import { useRetrySeconds } from './useTicketStatus';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { incompleteEmailHint, isEmail } from '@/lib/email';
import './guest.css';

interface SaveMySpotProps {
  amount: string;
  assetCode: string;
  onOpen: () => void;
  /** Rejects with a displayable error when the spot could not be saved. */
  onSave: (email: string) => Promise<void>;
}


/**
 * For guests without a wallet: holds this ticket for them and emails a Claim Pass.
 * The Radix dialog traps focus, closes on Escape and returns focus to the button.
 */
export function SaveMySpot({ amount, assetCode, onOpen, onSave }: SaveMySpotProps) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const { busy: saving, run } = useSingleFlight();
  const [error, setError] = useState<string | null>(null);
  // Too many tries: a time that runs out, not a sentence that stays.
  const [retryAt, setRetryAt] = useState(0);
  const wait = useRetrySeconds(retryAt);
  const problem = wait > 0 ? 'Too many attempts. Please wait. This attempt saved nothing.' : error;
  const emailHint = incompleteEmailHint(email, 'you@example.com');

  const changeOpen = (next: boolean) => {
    if (saving) return; // the request decides; closing mid-save would hide its outcome
    if (next) onOpen();
    else setError(null);
    setOpen(next);
  };

  const save = () =>
    run(async () => {
      setError(null);
      try {
        await onSave(email.trim());
      } catch (err) {
        if (err instanceof ApiError && err.status === 429) setRetryAt(err.retryAt ?? Date.now() + 60_000);
        else setError(errorText(err));
      }
    });

  return (
    <div className="nv-guest-spot">
      <p className="nv-guest-hint">No wallet right now?</p>
      <Dialog.Root open={open} onOpenChange={changeOpen}>
        <Dialog.Trigger asChild>
          <button
            type="button"
            data-testid="save-my-spot"
            className="nv-guest-spot-btn"
          >
            <span className="nv-guest-option-name">Save My Spot</span>
            <span className="nv-guest-option-hint">
              Hold this ticket and get a claim link by email
            </span>
          </button>
        </Dialog.Trigger>
        <Dialog.Portal>
          {/* The overlay scrolls, so the form stays reachable above a phone keyboard. */}
          <Dialog.Overlay className="np-overlay nv-guest-overlay fixed">
            <Dialog.Content className="np-modal nv-guest-dialog">
              <div className="nv-guest-dialog-head">
                <div className="nv-guest-tag is-pass">PASS</div>
                <Dialog.Title className="nv-guest-title">Save My Spot</Dialog.Title>
                <Dialog.Description className="nv-guest-text">
                  We will hold this ticket for you and email a link to claim your{' '}
                  <strong>
                    {amount} {assetCode}
                  </strong>{' '}
                  later.
                </Dialog.Description>
              </div>

              {problem && (
                <div
                  data-testid="claim-error"
                  role="alert"
                  className="nv-guest-box is-bad"
                >
                  {problem}
                </div>
              )}

              <form
                className="nv-guest-stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (isEmail(email) && !saving && !wait) save();
                }}
              >
                <div className="nv-guest-field">
                  <label htmlFor="save-my-spot-email" className="nv-guest-label">
                    Email address
                  </label>
                  <input
                    id="save-my-spot-email"
                    data-testid="save-my-spot-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    autoComplete="email"
                    aria-invalid={emailHint ? true : undefined}
                    aria-describedby={`save-my-spot-email-host${emailHint ? ' save-my-spot-email-hint' : ''}`}
                    className="nv-guest-input"
                  />
                  <p id="save-my-spot-email-host" className="nv-guest-hint">
                    The host of this event can see this address.
                  </p>
                  {emailHint && (
                    <p id="save-my-spot-email-hint" data-testid="save-my-spot-email-hint" className="nv-guest-note is-bad">
                      {emailHint}
                    </p>
                  )}
                </div>
                <div className="nv-guest-actions">
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      disabled={saving}
                      className="nv-button secondary"
                    >
                      Cancel
                    </button>
                  </Dialog.Close>
                  <button
                    type="submit"
                    data-testid="save-my-spot-submit"
                    disabled={!isEmail(email) || saving || wait > 0}
                    className="nv-button"
                  >
                    {saving ? 'Sending…' : wait > 0 ? `Try again in ${wait} ${wait === 1 ? 'second' : 'seconds'}` : 'Send me the link'}
                  </button>
                </div>
              </form>

              <p className="nv-guest-small">
                One pass per email. You will enter your wallet address when you claim.
              </p>
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
