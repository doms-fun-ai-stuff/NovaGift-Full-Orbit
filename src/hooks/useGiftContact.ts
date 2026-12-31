import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/** What "Send a gift" on a contact fills into the gift form. */
export type GiftContact = {
  name: string;
  email?: string | null;
  wallet?: string | null;
  /** The username saved with this contact now belongs to another wallet: neither address is filled in. */
  nameMoved?: true;
};

/**
 * The contact the gift form was opened for. It arrives in the router's state, never in the page's address, and leaves
 * the browser's history at once: after a reload, and on the way back, the form is empty.
 */
export function useGiftContact() {
  const { pathname, state } = useLocation();
  const navigate = useNavigate();
  const kept = useState<GiftContact | undefined>(state?.contact);
  const arrived = !!state?.contact;
  useEffect(() => {
    if (arrived) navigate(pathname, { replace: true, state: { ...state, contact: undefined } });
  }, [arrived]); // eslint-disable-line react-hooks/exhaustive-deps -- once, for the state it arrived with
  return kept;
}
