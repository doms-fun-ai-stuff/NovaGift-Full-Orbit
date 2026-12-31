import { useEffect, useRef, useState } from 'react';
import { errorCode, errorText } from '@/api/http';
import { lookupName, saveNamedContact, validName, type BookContact, type NameMatch } from '@/api/names.api';
import { useRetrySeconds } from '@/components/guest/useTicketStatus';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { ApiError } from '@/lib/api/errors';
import { NameConfirmation } from './NameConfirmation';
import '../ui/modal.css';
import './names.css';

function message(error: unknown) {
  if (error instanceof ApiError && error.status === 403) return 'Lookup was refused. Sign in again and retry.';
  switch (errorCode(error)) {
    case 'no_match': return 'No match.';
    case 'name_mismatch': return 'This name no longer matches the displayed address. Look up the name again.';
    case 'not_checked': return 'We couldn’t check this name. Please try again.';
    default: return errorText(error);
  }
}

export function AddByName({ onClose, onSaved, retryAt, onRetryAt }: {
  onClose: () => void;
  onSaved: (contact: BookContact) => void;
  retryAt: number;
  onRetryAt: (deadline: number) => void;
}) {
  const wait = useRetrySeconds(retryAt);
  const [name, setName] = useState('');
  const [match, setMatch] = useState<NameMatch | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState('');
  const { busy, run } = useSingleFlight();
  const dialog = useRef<HTMLDialogElement>(null);
  const lookup = useRef<AbortController | null>(null);
  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal?.();
    return () => {
      modal?.close?.();
      lookup.current?.abort();
    };
  }, []);

  const find = () => run(async () => {
    if (wait || !validName(name)) return;
    const request = new AbortController();
    lookup.current = request;
    setError('');
    setMatch(null);
    try {
      const result = await lookupName(name, request.signal);
      if (request.signal.aborted) return;
      setMatch(result);
      setDisplayName(result.name);
    } catch (err) {
      if (request.signal.aborted) return;
      if (err instanceof ApiError && err.retryAt) onRetryAt(err.retryAt);
      setError(message(err));
    }
  });

  const save = () => run(async () => {
    if (!match || !displayName.trim()) return;
    setError('');
    try {
      onSaved(await saveNamedContact({ displayName: displayName.trim() }, match));
    } catch (err) {
      if (errorCode(err) === 'name_mismatch') setMatch(null);
      setError(message(err));
    }
  });

  return (
    <dialog ref={dialog} open={typeof HTMLDialogElement.prototype.showModal !== 'function'}
      onCancel={event => { event.preventDefault(); if (!busy || !match) onClose(); }}
      aria-labelledby="add-by-name-heading"
      className="np-modal nn-dialog">
      <div className="nn-dialog-body">
        <h2 className="nn-title" id="add-by-name-heading">Add by name</h2>
        <p className="nn-text">Use the full name. Capitals don’t matter. Digits and letters must match. Only names with lookup turned on can be found.</p>
        <form onSubmit={event => { event.preventDefault(); find(); }} className="nn-lookup-form">
          <label className="nn-field">Exact username
            <input className="nn-input" data-testid="contact-username" autoComplete="off"
              autoFocus autoCapitalize="none" spellCheck={false} value={name} disabled={busy}
              onChange={event => { setName(event.target.value); setMatch(null); setError(''); }} />
          </label>
          <button className="st-btn" data-testid="contact-lookup"
            disabled={busy || wait > 0 || !validName(name)}>
            {wait ? `Look up in ${wait}s` : 'Look up'}
          </button>
        </form>
        {name && !validName(name) && <p className="nn-problem">Use 2 to 24 letters A–Z or a–z, digits or underscores.</p>}
        {match && (
          <>
            <NameConfirmation match={match} />
            <label className="nn-field">Display name
              <input className="nn-input" value={displayName} disabled={busy} maxLength={80}
                onChange={event => setDisplayName(event.target.value)} />
            </label>
            <p className="nn-text">Check the network and full address before saving. Saving a contact moves no money.</p>
          </>
        )}
        {error && <p role="alert" className="nn-problem">{error}</p>}
        <div className="nn-dialog-actions">
          <button className="st-btn" onClick={onClose} disabled={busy && !!match}>Cancel</button>
          {match && (
            <button className="st-btn st-primary" data-testid="contact-save-name"
              disabled={busy || !displayName.trim()} onClick={save}>Save contact</button>
          )}
        </div>
      </div>
    </dialog>
  );
}
