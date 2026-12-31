import { isUsable, type MarketPrice } from '@/api/prices.api';
import { formatPrice, formatUsd } from '@/lib/decimal';
import { CIRCLE_TESTNET_USDC_ISSUER, holdingsOf, marketRows, pricedTotal, priceNote, sourceText, type Balance } from '@/lib/marketHoldings';
import { trimDecimal } from '@/lib/stellarAmount';
import type { ContractHolding } from '@/hooks/useContractTokenHoldings';
import { shortAddress } from '@/lib/stellarAddress';

export type MarketData = {
  isLoading: boolean;
  isError: boolean;
  network: 'testnet' | 'simulated' | null;
  note: string | null;
  priceOf: (symbol: string) => MarketPrice | undefined;
};

interface MarketPricesProps {
  market: MarketData;
  /** null when no wallet is connected. */
  wallet: { publicKey: string } | null;
  xlm: string;
  balances: Balance[];
  /** Soroban tokens the wallet holds, by contract id (none when swaps are off or in the simulator). */
  contractTokens?: ContractHolding[];
  /** The USDC issuer the server names (the simulator's own); priced as USDC alongside Circle's. */
  usdcIssuer?: string | null;
  balanceLoading: boolean;
  balanceError: string | null;
  connecting?: boolean;
  onConnect: () => void;
}

/** "USDC · Circle", or the issuer (or contract) for any other asset so look-alikes can be told apart. */
function assetLabel(code: string, issuer: string | null, contractId?: string): string {
  if (contractId) return `${code} · token ${shortAddress(contractId)}`;
  if (issuer === null) return code === 'XLM' ? 'XLM' : 'Pool shares';
  return issuer === CIRCLE_TESTNET_USDC_ISSUER ? `${code} · Circle` : `${code} · issuer ${shortAddress(issuer)}`;
}

function PriceCell({ price, symbol, loading }: { price: MarketPrice | undefined; symbol: string | null; loading: boolean }) {
  return <span data-testid="market-price">{loading && symbol ? '…' : isUsable(price) ? formatPrice(price.priceUsd) : '—'}</span>;
}

/**
 * The header pill's Market prices: what the connected wallet holds, each with
 * its balance, reference price, value and where the price came from, and the
 * total of what could be priced. Signed out, only the XLM reference price.
 */
export function MarketPrices({
  market,
  wallet,
  xlm,
  balances,
  contractTokens = [],
  usdcIssuer = null,
  balanceLoading,
  balanceError,
  connecting,
  onConnect,
}: MarketPricesProps) {
  const now = Date.now();
  const note = priceNote(market);
  const loadingPrices = market.isLoading;
  const xlmPrice = market.priceOf('XLM');
  const xlmOnly = (
    <ul className="space-y-2">
      <li data-testid="market-row" data-symbol="XLM" className="nova-market-row flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="font-semibold">XLM</span>
        <PriceCell price={xlmPrice} symbol="XLM" loading={loadingPrices} />
        <span data-testid="market-source" className="w-full text-xs opacity-70">
          {loadingPrices ? 'Checking…' : sourceText('XLM', xlmPrice, now)}
        </span>
      </li>
    </ul>
  );

  if (!wallet || balanceError) {
    return (
      <section data-testid="market-prices" aria-label="Market prices" className="space-y-3">
        {xlmOnly}
        {wallet ? (
          <p role="alert" className="text-sm">Balances are unavailable right now, so only the XLM reference price is shown.</p>
        ) : (
          <div className="space-y-2">
            <p className="text-sm">Connect your wallet to see the value of what you hold.</p>
            <button className="nova-copy" type="button" disabled={connecting} onClick={onConnect}>
              {connecting ? 'Connecting…' : 'Connect wallet'}
            </button>
          </div>
        )}
        <p data-testid="market-note" className="text-xs opacity-70">{note}</p>
      </section>
    );
  }

  const rows = marketRows(holdingsOf(xlm, balances, contractTokens, usdcIssuer), market.priceOf);
  const total = pricedTotal(rows);
  const someUnpriced = rows.some((r) => r.valueUsd === null);

  return (
    <section data-testid="market-prices" aria-label="Market prices" className="space-y-3">
      {balanceLoading ? (
        <p className="text-sm">Loading balances…</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row) => (
            <li
              key={row.contractId ? `contract:${row.contractId}` : `${row.code}:${row.issuer ?? 'native'}`}
              data-testid="market-row"
              data-symbol={row.code}
              data-issuer={row.issuer ?? undefined}
              data-contract-id={row.contractId}
              className="nova-market-row grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-sm"
            >
              <span className="font-semibold">{assetLabel(row.code, row.issuer, row.contractId)}</span>
              <span data-testid="market-value" className="text-right font-mono font-bold">
                {row.valueUsd !== null ? formatUsd(row.valueUsd) : '—'}
              </span>
              <span className="text-xs opacity-80">
                <span data-testid="market-balance" className="font-mono">{trimDecimal(row.balance)} {row.code === 'UNKNOWN' ? '' : row.code}</span>
                {' at '}
                <PriceCell price={row.price} symbol={row.priceSymbol} loading={loadingPrices} />
              </span>
              <span data-testid="market-source" className="text-right text-xs opacity-70">
                {loadingPrices && row.priceSymbol ? 'Checking…' : sourceText(row.priceSymbol, row.price, now)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {/* Above the total: whoever reads a sum in dollars has read first that it is no real money. */}
      <p data-testid="market-note" className="text-xs opacity-70">{note}</p>
      <p data-testid="market-total" className="text-sm font-semibold">
        {total !== null
          ? `Total of priced holdings: ${formatUsd(total)}${someUnpriced ? ' (assets without a price are not included)' : ''}`
          : loadingPrices || balanceLoading
            ? 'Total of priced holdings: checking…'
            : 'No holdings with a price right now.'}
      </p>
    </section>
  );
}
