import { SwapPanel } from '@/components/swap/SwapPanel';
import { TESTNET_PRICES } from '@/lib/ledgerName';
import { SWAP_MESSAGES, swapBlocker, swapConfig } from '@/lib/soroswap';
import '@/components/swap/swap.css';

/** Swap tokens with your own wallet through Soroswap. Only routed when VITE_SOROSWAP_SWAP is true. */
export default function SwapPage() {
  const blocker = swapBlocker(swapConfig());
  return (
    <section className="nv-swap" data-testid="swap-page">
      <header>
        <h1>Swap</h1>
        <p className="nv-muted">
          Trade between tokens with your own wallet through Soroswap, an exchange that runs on Stellar.
          You approve each step in your wallet; NovaGift never holds your tokens.
        </p>
      </header>
      {blocker ? (
        <p className="nv-panel" role="status" data-testid="swap-status">
          {SWAP_MESSAGES[blocker]}
        </p>
      ) : (
        <SwapPanel />
      )}
      <p className="nv-muted" data-testid="swap-testnet-note">
        {TESTNET_PRICES}
      </p>
    </section>
  );
}
