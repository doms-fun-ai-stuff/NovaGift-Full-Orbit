import { stroopsToXlm } from '@/lib/stellarAmount';
import { belowNewWalletMinimum } from '@/lib/newWalletMinimum';
import './guest.css';

/**
 * On the ticket and pass pages: a gift below the new-wallet minimum cannot open a
 * brand-new Stellar wallet, so the guest is told before choosing an address.
 */
export function NewWalletNote({ amount, assetCode, minAtomic }: { amount: string; assetCode: string; minAtomic?: string | null }) {
  if (assetCode !== 'XLM' || !minAtomic || !belowNewWalletMinimum(amount, minAtomic)) return null;
  return (
    <p
      data-testid="claim-new-wallet-note"
      className="nv-guest-box is-warn"
    >
      This gift is {amount} XLM. A brand-new Stellar wallet needs at least {stroopsToXlm(minAtomic)} XLM to open, so use a
      wallet that has already received XLM.
    </p>
  );
}
