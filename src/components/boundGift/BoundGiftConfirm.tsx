import './bound-gift.css';

/** One wallet a gift is about to be bound to, as the sender is shown it before confirming. */
export type ConfirmRecipient = {
  wallet: string;
  /** The name as the sender gave it, if any. It is the sender's own word: nothing checks it against the wallet. */
  name?: string | null;
  /** Spelling stored when the wallet was added, without a lookup at this step. */
  username?: string;
  /** A name resolved and verified for this wallet in the current step. */
  verifiedName?: string | null;
  /** The amount with its asset, ready to read ("3 XLM"). */
  amount: string;
};

interface BoundGiftConfirmProps {
  recipients: ConfirmRecipient[];
  /** The network as the app names it ("Stellar Testnet", "Local simulation"). */
  networkLabel: string;
  /** When the gift stops being collectible, to finish the sentence "This gift expires …". */
  expiry: string;
  /** Something the sender should weigh before confirming (an amount that cannot open a new wallet). It blocks nothing. */
  caution?: string | null;
  busy?: boolean;
  disabled?: boolean;
  error?: string | null;
  confirmLabel?: string;
  onConfirm: () => void;
  onBack: () => void;
  /** Button classes of the page it stands on (the gift form's by default). */
  primaryClass?: string;
  secondaryClass?: string;
}

/**
 * What a sender confirms before a gift is bound to a wallet (rules G1, G9 and G13): the network, each address in
 * full, the name as given, the expiry, that only that wallet can open and collect the gift, and that a recipient
 * who loses the wallet cannot. It commits nothing itself: the caller sends only on Confirm.
 */
export function BoundGiftConfirm({
  recipients, networkLabel, expiry, caution, busy = false, disabled = false, error, confirmLabel = 'Confirm and send', onConfirm, onBack,
  primaryClass = 'nv-button', secondaryClass = 'nv-link',
}: BoundGiftConfirmProps) {
  const single = recipients.length === 1;
  return (
    <div data-testid="bound-confirm" role="group" aria-label="Check the wallet before you send" className="nv-bound-confirm">
      <h2 className="nv-bound-title">Check the wallet before you send</h2>
      <p className="nv-bound-text">
        Network: <strong data-testid="bound-confirm-network">{networkLabel}</strong>
      </p>
      <ul className="nv-bound-list">
        {recipients.map((r) => (
          <li key={r.wallet} data-testid="bound-confirm-recipient" className="nv-bound-recipient">
            {r.verifiedName && (
              <p>
                Verified name: <strong data-testid="bound-confirm-verified-name">{r.verifiedName}</strong>
              </p>
            )}
            {!r.verifiedName && r.username && (
              <p>
                Username: <strong data-testid="bound-confirm-username">{r.username}</strong>
              </p>
            )}
            {r.name && (
              <p>
                Name, as you gave it: <strong data-testid="bound-confirm-name">{r.name}</strong>
              </p>
            )}
            <p>Recipient&apos;s wallet, in full:</p>
            <p data-testid="bound-confirm-wallet" className="nv-bound-address break-all font-mono">{r.wallet}</p>
            <p>
              Amount: <strong>{r.amount}</strong>
            </p>
          </li>
        ))}
      </ul>
      <p data-testid="bound-confirm-expiry" className="nv-bound-text">
        {single ? 'This gift' : 'Each gift'} expires {expiry}.
      </p>
      <p data-testid="bound-confirm-only" className="nv-bound-text nv-bound-strong">
        {single ? 'Only this wallet can open and collect the gift.' : 'Only the wallet named for a gift can open and collect it.'}
      </p>
      <p data-testid="bound-confirm-lost" className="nv-bound-text">
        A recipient who loses access to {single ? 'this' : 'their'} wallet cannot collect the gift. If it is not collected before it expires, you can take it
        back in Studio.
      </p>
      {caution && (
        <p data-testid="bound-confirm-caution" role="note" className="nv-bound-caution">
          {caution}
        </p>
      )}
      {error && (
        <p role="alert" className="nv-bound-problem">
          {error}
        </p>
      )}
      <div className="nv-actions nv-bound-confirm-actions">
        <button type="button" data-testid="bound-confirm-send" className={primaryClass} disabled={busy || disabled} onClick={onConfirm}>
          {busy ? 'Sending…' : confirmLabel}
        </button>
        <button type="button" data-testid="bound-confirm-back" className={secondaryClass} disabled={busy} onClick={onBack}>
          Back
        </button>
      </div>
    </div>
  );
}
