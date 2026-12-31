import { useEffect, useRef } from 'react';
import { STUDIO_USDC_ISSUER } from '@/config/studioUsdc';
import { useBalances } from '@/hooks/useBalances';
import { shortAddress } from '@/lib/stellarAddress';
import { trimDecimal } from '@/lib/stellarAmount';
import { walletNeverAsks } from '@/lib/wallet/walletNeverAsks';

const LINK = 'underline font-medium text-left disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-600';

/** The Swap page opens with XLM to USDC chosen, and adds the USDC line on the way (when to offer it: testUsdc.ts). */
export function GetTestUsdc() {
  return (
    <a data-testid="usdc-get-test-usdc" href="/swap" className={LINK}>
      Get test USDC
    </a>
  );
}

interface FundingWalletProps {
  /** The event's own wallet: the one that pays and is paid back. */
  account: string;
  /** The ledger it is on: the local simulation, or else Stellar Testnet. There is no other. null: not known yet, and then no amount is shown. */
  simulated: boolean | null;
  /** Offer the way to test USDC when the wallet has none (testUsdcToBuy, and nothing else on the card offers it now). */
  offerTestUsdc: boolean;
  /** How often the page's Refresh was pressed. */
  refreshes: number;
  /** The account is there after all: whoever says beside this line that it is not should look again. */
  onAccountFound: () => void;
}

/**
 * What the event's wallet holds in the two assets this card can pay with, so that a person sees USDC go down and XLM
 * arrive. Read when the card opens, after every change this page has seen confirmed (useBalanceSignal), and when somebody comes
 * back to the page or presses Refresh, perhaps after a swap in another tab (then at most twice a minute). Never in a loop.
 * It decides nothing: what can be paid is the server's and the wallet's to say, and a balance that cannot be read stops nothing.
 */
export function FundingWallet({ account, simulated, offerTestUsdc, refreshes, onAccountFound }: FundingWalletProps) {
  const { xlm, balances, unfunded, loading, err, readFor, reload, readAgain } = useBalances(account);
  // Anybody can issue a token named USDC: only the line of the issuer this build pins counts.
  const usdc = STUDIO_USDC_ISSUER ? balances.find(({ code, issuer }) => code === 'USDC' && issuer === STUDIO_USDC_ISSUER) : undefined;
  const known = readFor === account && !err;
  const without = known && !unfunded && (!usdc || /^0(\.0*)?$/.test(usdc.balance));
  const found = known && !unfunded;
  const now = useRef({ readAgain, onAccountFound });
  useEffect(() => {
    now.current = { readAgain, onAccountFound };
  });
  useEffect(() => {
    const back = () => now.current.readAgain();
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, []);
  useEffect(() => now.current.readAgain(), [refreshes]); // as the line opens it has just been read: then this asks nothing
  useEffect(() => {
    if (found) now.current.onAccountFound();
  }, [found]);
  const wallet = <>Your wallet (<span className="font-mono">{shortAddress(account)}</span>)</>;
  const ledger = simulated ? '(simulated)' : 'on Stellar Testnet';
  return (
    <div data-testid="funding-wallet" className="space-y-1 text-sm text-slate-700 dark:text-slate-300">
      <p role="status">
        {known && simulated === null ? (
          'What your wallet holds is shown here once NovaGift has read which network this is.'
        ) : known && unfunded ? (
          <>
            {wallet} has no account on {simulated ? 'the local simulation' : 'Stellar Testnet'} yet, so it holds nothing.
          </>
        ) : known ? (
          <>
            {wallet} holds{' '}
            <span data-testid="funding-wallet-xlm" className="font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
              {trimDecimal(xlm)} XLM
            </span>{' '}
            {usdc ? (
              <>
                and{' '}
                <span data-testid="funding-wallet-usdc" className="font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  {trimDecimal(usdc.balance)} USDC
                </span>{' '}
                {ledger}.
              </>
            ) : (
              // In the words of the refusal (no_trustline): the wallet may well hold another issuer's USDC, which the header lists.
              <>
                {ledger} and has <span data-testid="funding-wallet-usdc">no USDC line for the USDC NovaGift accepts</span>.
              </>
            )}
          </>
        ) : err && !loading ? (
          'What your wallet holds could not be read just now.'
        ) : (
          'Reading what your wallet holds…'
        )}
      </p>
      {err && !loading && (
        <button type="button" data-testid="funding-wallet-retry" onClick={() => void reload()} className={LINK}>
          Read it again
        </button>
      )}
      {without && offerTestUsdc && <GetTestUsdc />}
      {walletNeverAsks() && (
        <p data-testid="funding-wallet-never-asks" className="text-xs text-slate-500">
          It is a throwaway test wallet that approves by itself what you press here: no wallet window opens.
        </p>
      )}
    </div>
  );
}
