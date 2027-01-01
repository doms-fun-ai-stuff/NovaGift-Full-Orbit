import { useNavigate } from 'react-router-dom';
import type { BookContact } from '@/api/names.api';
import { useAppSettings } from '@/hooks/useAppSettings';
import type { GiftContact } from '@/hooks/useGiftContact';

/**
 * Opens the gift form with this contact filled in, and does no more: the form's checks and the confirmation of the
 * whole address stay as they are. A contact with nothing a gift can go to today has no such
 * button, and the row says what is missing.
 */
export function SendToContact({ contact, disabled, readAgain }: {
  contact: BookContact;
  disabled: boolean;
  /** Reads the contact afresh, whose address or email may have been changed, and looks its username up again. */
  readAgain: (then: (now: BookContact) => void) => void;
}) {
  const navigate = useNavigate();
  const { boundGifts, loaded } = useAppSettings();
  if (!contact.email && !(boundGifts && contact.wallet))
    return loaded ? <span className="nn-text">To send a gift, add an email address.</span> : null;
  const open = ({ displayName: name, email, wallet, nameMoved }: BookContact) => {
    const filled: GiftContact = { name, email, ...(boundGifts && (nameMoved ? { nameMoved } : { wallet })) };
    navigate('/create', { state: { contact: filled } });
  };
  return (
    <button
      type="button"
      className="nn-link"
      aria-label={`Send a gift to ${contact.displayName}`}
      disabled={disabled}
      onClick={() => readAgain(open)}
    >
      Send a gift
    </button>
  );
}
