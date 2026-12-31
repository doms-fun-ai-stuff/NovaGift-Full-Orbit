import type { ReactNode } from 'react';
import { validName } from '@/api/names.api';
import { NameConfirmation } from '@/components/contacts/NameConfirmation';
import type { useGiftUsername } from './useGiftUsername';
import '../contacts/names.css';

export function GiftUsername({ picker, children }: { picker: ReturnType<typeof useGiftUsername>; children?: ReactNode }) {
  if (!picker.enabled) return <>{children}</>;
  const { current, checked, refused, busy, wait, match, edit, find } = picker;
  return (
    <div className="nn-picker">
      {children && <button type="button" className="nn-link" disabled={busy}
        data-testid={current ? 'gift-use-address' : 'gift-use-username'} onClick={() => edit(current ? undefined : '')}>
        {current ? 'Use a wallet address' : 'Use a username'}
      </button>}
      {current ? (
        <>
          <label className="nn-field">Exact username
            <input data-testid="gift-username" className="nn-input" value={current.text} autoComplete="off"
              autoCapitalize="none" spellCheck={false} maxLength={24} onChange={e => edit(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void find(); } }} />
          </label>
          {current.text && !validName(current.text) && <p className="nn-problem">Use 2 to 24 letters A–Z or a–z, digits or underscores.</p>}
          <button type="button" data-testid="gift-lookup" className="st-btn"
            disabled={busy || !checked || !!wait || !validName(current.text)} onClick={() => void find()}>
            {busy ? 'Checking…' : wait ? `Try again in ${wait}s` : 'Look up username'}
          </button>
          {(refused || current.error) && <p role="alert" className="nn-problem">{refused ?? current.error}</p>}
          {match && <NameConfirmation match={match} />}
        </>
      ) : children}
    </div>
  );
}
