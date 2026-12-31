import { useLayoutEffect, useReducer } from 'react';
import type { ContactSnapshot } from '@/api/names.api';
import './names.css';

const MAX_AGE_SECONDS = 15 * 60;

function checkedAgo(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  if (!minutes) return 'Checked just now';
  return minutes === 1 ? 'Checked 1 minute ago' : `Checked ${minutes} minutes ago`;
}

// Age the server's snapshot locally. A timer never triggers a ledger request.
export function ContactLabel({ contact, busy, onCheck, onExpire }: {
  contact: ContactSnapshot; busy: boolean; onCheck: () => void; onExpire: () => void;
}) {
  const { checkedAt } = contact;
  const [, redraw] = useReducer(n => n + 1, 0);
  const age = checkedAt == null ? null : Math.max(0, (Date.now() - checkedAt) / 1000);
  const expired = age != null && age >= MAX_AGE_SECONDS;
  useLayoutEffect(() => {
    if (expired) onExpire();
  }, [expired, onExpire]);
  useLayoutEffect(() => {
    if (checkedAt == null || expired) return;
    const timer = setInterval(redraw, 1000);
    document.addEventListener('visibilitychange', redraw);
    window.addEventListener('pageshow', redraw);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', redraw);
      window.removeEventListener('pageshow', redraw);
    };
  }, [checkedAt, expired]);

  const label = expired || (age == null && contact.label !== 'email only') ? 'not checked' : contact.label;
  return (
    <div className="nn-label">
      <span data-testid="contact-label" className={label === 'verified' ? 'nn-tag is-verified' : label === 'active' ? 'nn-tag is-active' : 'nn-tag is-other'}>{label}</span>
      {label === 'verified' && <span className="break-all">{contact.name}</span>}
      {age != null && !expired && (
        <span>
          {label === 'not checked' && 'Previous result · '}<span>{checkedAgo(age)}</span>
        </span>
      )}
      {contact.wallet && label !== 'email only' && (
        <button className="nn-link" disabled={busy}
          data-testid="contact-check-again" onClick={onCheck}>Check again</button>
      )}
    </div>
  );
}
