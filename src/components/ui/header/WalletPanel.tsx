import type { Ref } from 'react';
import { ChevronRight, Copy, History, Unplug } from 'lucide-react';
import { Link } from 'react-router-dom';
import { isUsable } from '@/api/prices.api';
import { formatPrice } from '@/lib/decimal';
import { priceNote, priceSymbolOf, sourceText, type Balance } from '@/lib/marketHoldings';
import { useNewWalletMinimum } from '@/lib/newWalletMinimum';
import { shortAddress } from '@/lib/stellarAddress';
import { stroopsToXlm, trimDecimal } from '@/lib/stellarAmount';
import { formatAddress } from '@/lib/utils/address';
import type { MarketData } from '../MarketPrices';
import './wallet-panel.css';

interface WalletPanelProps {
  ref?: Ref<HTMLElement>;
  address: string;
  xlm: string;
  balances: Balance[];
  loading: boolean;
  /** The balances could not be read. */
  failed: boolean;
  /** The network has no account for this address yet. */
  unfunded: boolean;
  market: MarketData;
  usdcIssuer: string | null;
  onRetry: () => void;
  onCopy: () => void;
  onClose: () => void;
  onDisconnect: () => void;
}

/**
 * "My wallet", opened by the header's Balance: each asset the wallet holds, with the reference price of one of it.
 * Values, their total and Soroban tokens are in Market prices. The header's own button disconnects in one press; the one in
 * here is for whoever looks for it in a menu, and has a shorter name so that the page never has two of the same.
 */
export function WalletPanel(props: WalletPanelProps) {
  const { ref, address, xlm, loading, failed, unfunded, market, usdcIssuer } = props;
  const now = Date.now();
  const minimum = useNewWalletMinimum();
  const assets = [{ code: 'XLM', issuer: null, balance: xlm || '0' }, ...props.balances.filter(({ code, issuer }) => !(code === 'XLM' && issuer === null))];
  const priceOf = ({ code, issuer }: Balance) => {
    const symbol = priceSymbolOf(code, issuer, usdcIssuer);
    if (!symbol) return 'No reference price';
    if (market.isLoading) return 'Checking the price…';
    const price = market.priceOf(symbol);
    return isUsable(price) ? `1 ${code} = ${formatPrice(price.priceUsd)} · ${sourceText(symbol, price, now)}` : 'Price unavailable right now';
  };
  return (
    <section ref={ref} className="nh-my-wallet" aria-labelledby="nh-my-wallet" tabIndex={-1}>
      <h3 id="nh-my-wallet">My wallet</h3>
      <button className="nh-copy" type="button" onClick={props.onCopy}>
        <Copy size={15} aria-hidden="true" /> Copy wallet address · {formatAddress(address)}
      </button>
      {loading && (failed || unfunded) ? (
        <p role="status">Checking your balances…</p>
      ) : failed ? (
        <div className="nh-failed">
          <p role="alert">Balances unavailable</p>
          <button type="button" onClick={props.onRetry}>
            Retry
          </button>
        </div>
      ) : unfunded ? (
        <>
          <p className="nh-lead">Not funded yet</p>
          <p>
            This address has no account on Stellar yet. A brand-new Stellar wallet needs {minimum ? `at least ${stroopsToXlm(minimum)}` : 'enough'} XLM to open.
          </p>
        </>
      ) : (
        <>
          <ul aria-label="Balances">
            {assets.map((asset) => (
              <li key={asset.code + ':' + asset.issuer}>
                <span>
                  {asset.code}
                  {asset.issuer && <small>{shortAddress(asset.issuer)}</small>}
                </span>
                <b>{loading ? '…' : trimDecimal(asset.balance)}</b>
                <small>{priceOf(asset)}</small>
              </li>
            ))}
          </ul>
          <p className="nh-note">{loading ? 'Checking your balances…' : priceNote(market)}</p>
        </>
      )}
      <div className="nh-actions">
        <Link to="/activity" onClick={props.onClose}>
          <History size={18} aria-hidden="true" /> Recent activity <ChevronRight size={16} aria-hidden="true" />
        </Link>
        <button type="button" className="nh-leave" onClick={props.onDisconnect}>
          <Unplug size={18} aria-hidden="true" /> Disconnect
        </button>
      </div>
    </section>
  );
}
