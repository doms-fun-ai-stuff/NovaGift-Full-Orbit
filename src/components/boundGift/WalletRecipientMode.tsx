import { useState } from 'react';
import { addBoundRecipients } from '@/api/boundGift.api';
import { errorText, errorCode } from '@/api/http';
import { NETWORK_PASSPHRASE } from '@/config/stellar';
import { useNetworkName } from '@/hooks/useNetworkName';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { newWalletCaution, walletProblem } from '@/lib/boundGift';
import { amountProblem } from '@/lib/giftForm';
import { useNewWalletMinimum } from '@/lib/newWalletMinimum';
import { normalizeAddress, shortAddress } from '@/lib/stellarAddress';
import { formatXlm, xlmToStroops } from '@/lib/stellarAmount';
import { useGiftUsername } from './useGiftUsername';
import { GiftUsername } from './GiftUsername';
import { BoundGiftConfirm } from './BoundGiftConfirm';
import '../contacts/names.css';

const field = 'nn-input';

interface WalletRecipientModeProps {
  projectId: string;
  /** The sender's own wallet: a gift cannot be bound to it. */
  ownerWallet?: string | null;
  savedWallet?: { wallet: string; name: string };
  suggestedAmount: string;
  /** The dialog's own request, so that it stays as it is while this recipient is being added. */
  flight?: ReturnType<typeof useSingleFlight>;
  onAdded: () => void;
}

/**
 * Add recipients, "To a wallet": one recipient whose gift only that wallet can open and collect (feature 04). The
 * recipient is added only after the sender has seen the network and the whole address. The gift's expiry is chosen
 * later, at Send gifts, where the wallet is confirmed once more before any money is held.
 */
export function WalletRecipientMode({ projectId, ownerWallet, savedWallet, suggestedAmount, flight, onAdded }: WalletRecipientModeProps) {
  const [name, setName] = useState(savedWallet?.name ?? '');
  const [amount, setAmount] = useState(suggestedAmount);
  const [address, setAddress] = useState(savedWallet?.wallet ?? '');
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const own = useSingleFlight();
  const { busy, run } = flight ?? own;
  // One reviewed recipient, added once: a second press after the answer arrived (a double click on a fast
  // connection) adds nothing more.
  const [added, setAdded] = useState(false);
  const network = useNetworkName();
  const minimum = useNewWalletMinimum();
  const picker = useGiftUsername();
  const wallet = picker.current ? picker.match?.wallet ?? '' : normalizeAddress(address);
  const username = picker.match?.name;

  const review = () => {
    if (picker.current && !picker.match) return;
    const problem = amountProblem(amount.trim()) ?? walletProblem(wallet, ownerWallet ?? null);
    setError(problem);
    if (!problem) setReviewing(username ?? '');
  };

  const add = () =>
    run(async () => {
      if (added) return;
      setError(null);
      try {
        await addBoundRecipients(projectId, [{ name: name.trim() || shortAddress(wallet), amount: amount.trim(), wallet, network: NETWORK_PASSPHRASE, ...(username ? { username } : {}) }]);
        setAdded(true);
        onAdded();
      } catch (err) {
        if (username && ['username_changed', 'username_not_verified', 'sole_signer_required', 'checked_session_required', 'usernames_disabled', 'lookup_limit', 'username_wallet_limit', 'not_checked'].includes(errorCode(err) ?? '')) {
          picker.refuse(err);
          setReviewing(null);
        } else setError(errorText(err));
      }
    });

  if (reviewing === (username ?? '') && wallet) {
    return (
      <BoundGiftConfirm
        recipients={[{ wallet, verifiedName: username, name: name.trim() || null, amount: formatXlm(xlmToStroops(amount.trim())) }]}
        networkLabel={network.label}
        expiry="when the time you choose at step 2, Send gifts, runs out (7 days unless you change it)"
        caution={newWalletCaution([amount], minimum, 'add')}
        busy={busy || added}
        error={error}
        confirmLabel="Add this recipient"
        onConfirm={add}
        onBack={() => {
          setError(null);
          setReviewing(null);
        }}
        primaryClass="st-btn st-primary"
        secondaryClass="st-btn"
      />
    );
  }

  return (
    <div className="space-y-3">
      <p className="nn-text">
        This recipient gets no email. After you send, you share a link with them, and only the wallet you name here can open it and collect the gift.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <input data-testid="wallet-recipient-name" aria-label="Name (optional)" placeholder="Name (optional, for your own record)" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} className={field} />
        <input data-testid="wallet-recipient-amount" aria-label="Amount (XLM)" inputMode="decimal" placeholder="Amount (XLM, at least 1)" value={amount} onChange={(e) => setAmount(e.target.value)} className={field} />
        <GiftUsername picker={picker}>
          <input
            data-testid="wallet-recipient-address"
            aria-label="Recipient's Stellar address"
            placeholder="Recipient's Stellar address (G…, 56 characters)"
            value={address}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setAddress(e.target.value.trim())}
            className={`${field} font-mono sm:col-span-2`}
          />
        </GiftUsername>
      </div>
      {error && (
        <p role="alert" className="nn-problem">
          {error}
        </p>
      )}
      <button type="button" data-testid="wallet-recipient-review" disabled={!!picker.current && !picker.match} onClick={review} className="st-btn">
        Review this recipient
      </button>
    </div>
  );
}
