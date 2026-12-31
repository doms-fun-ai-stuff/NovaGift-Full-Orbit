import { useSyncExternalStore } from 'react';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useBalances } from '@/hooks/useBalances';
import { formatDecimalAmount } from '@/lib/stellarAmount';
import { useWalletStore } from '@/stores/useWalletStore';

const watchWallet = (listener: () => void) => useWalletStore.subscribe?.(listener) ?? (() => {});
/** Not one this browser only remembers from an earlier visit: that may be somebody else's by now (as in Header.tsx). */
const connectedAccount = () => {
  const { connected, publicKey, accountUnconfirmed } = useWalletStore.getState();
  return connected && publicKey && !accountUnconfirmed ? publicKey : null;
};

type Ledger = 'simulated' | 'testnet' | null;
const WHERE: Record<NonNullable<Ledger>, string> = { simulated: ' (simulated)', testnet: ' on Stellar Testnet' };

function Holdings({ account, usdcIssuer, ledger }: { account: string; usdcIssuer: string | undefined; ledger: Ledger }) {
  const { balances, readFor, err } = useBalances(account);
  const xlm = balances.find(({ code, issuer }) => code === 'XLM' && !issuer);
  // Only what was read for this wallet: before the answer, or without one, the receipt says nothing about it.
  if (readFor !== account || err || !xlm) return null;
  // Many assets are called USDC: the one NovaGift pays, and no other.
  const usdc = usdcIssuer ? balances.find(({ code, issuer }) => code === 'USDC' && issuer === usdcIssuer) : undefined;
  return (
    <p data-testid="receipt-wallet" className="nv-guest-small">
      Your connected wallet now holds {formatDecimalAmount(xlm.balance, 'XLM')}
      {usdc && ` and ${formatDecimalAmount(usdc.balance, 'USDC')}`}
      {ledger && WHERE[ledger]}.
    </p>
  );
}

/**
 * What the wallet connected in this browser holds after it was paid, read from the ledger. Nothing for any other address:
 * a receipt can be opened by anyone with the link. And nothing with USDC payouts switched off, where receipts are as before.
 *
 * `network` is what the receipt was given; without it the server's settings name the ledger, as for the receipt's own line
 * about the simulation. The network the app was built for is only a guess (useNetworkName), so it is not said here.
 */
export function ReceiptWallet({ paidTo, network }: { paidTo: string | null | undefined; network?: 'simulated' | 'testnet' }) {
  const account = useSyncExternalStore(watchWallet, connectedAccount);
  const own = !!paidTo && account === paidTo;
  const { usdcPayouts, usdc, network: named } = useAppSettings(own);
  return own && usdcPayouts ? <Holdings account={account} usdcIssuer={usdc?.issuer} ledger={network ?? named} /> : null;
}
