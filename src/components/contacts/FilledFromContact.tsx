import type { GiftContact } from '@/hooks/useGiftContact';

/** Beside the gift form that a contact filled in: the whole address to check, or why there is none. */
export function FilledFromContact({ contact, wallet }: { contact: GiftContact; wallet?: string }) {
  if (contact.nameMoved)
    return (
      <p role="status" data-testid="gift-contact-moved" className="nv-create-note">
        The username you saved for {contact.name} now belongs to another wallet, so no wallet address is filled in. Ask{' '}
        {contact.name} for the right one.
      </p>
    );
  if (!contact.wallet || wallet !== contact.wallet) return null;
  return (
    <p data-testid="gift-contact-address" className="nv-create-note">
      From your contact {contact.name}. Check the whole address: <span className="font-mono break-all">{wallet}</span>
    </p>
  );
}
