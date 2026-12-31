import { ArrowDownUp, ExternalLink } from 'lucide-react';
import { Link } from 'react-router-dom';
import { MAX_SWAP_FEE, explorerTxUrl, isUsdc, type Holdings, type SwapToken } from '@/lib/soroswap';
import { formatAsset, formatXlm } from '@/lib/stellarAmount';
import type { SwapStage } from './swapRecord';
import { useSwap } from './useSwap';

const STAGE_TEXT: Record<Exclude<SwapStage, 'idle'>, string> = {
  adding: 'Getting the request for your wallet ready…',
  preparing: 'Checking the swap against the pool…',
  approve: 'Approve the request in your wallet…',
  confirming: 'Waiting for the network to confirm…',
};

type Balances = Holdings['balances'] | undefined;

function balanceText(token: SwapToken, balances: Balances): string {
  if (!balances) return '—';
  const units = balances[token.id];
  if (units === undefined) return 'unknown';
  return units === null ? `No ${token.code} in your wallet yet` : formatAsset(units, token.code);
}

function TokenField(props: {
  label: string;
  token: SwapToken;
  tokens: SwapToken[];
  onChoose: (id: string) => void;
  balances: Balances;
  testId: string;
  balanceTestId: string;
  disabled: boolean;
}) {
  return (
    <label>
      {props.label}
      <select
        data-testid={props.testId}
        value={props.token.id}
        disabled={props.disabled}
        onChange={(e) => props.onChoose(e.target.value)}
      >
        {props.tokens.map((t) => (
          <option key={t.id} value={t.id}>
            {t.code} · {t.name}
          </option>
        ))}
      </select>
      <small className="nv-muted" data-testid={props.balanceTestId}>
        Balance: {balanceText(props.token, props.balances)}
      </small>
    </label>
  );
}

/**
 * What is swapped for what: the newest quote or, while a swap is on its way or not known yet, the terms of that swap. Beside the
 * receipt or the failure of a swap the newest quote is called what it is: that swap had another minimum.
 */
function Terms({ swap }: { swap: ReturnType<typeof useSwap> }) {
  if (!swap.terms) {
    const missing = swap.quoting ? 'Getting a quote…' : swap.unquoted ? 'No quote for this amount right now.' : 'Enter an amount, such as 5 or 2.5, to see a quote.';
    return <p className="nv-muted">{missing}</p>;
  }
  const { from, to, amountIn, amountOut, path, minimum } = swap.terms;
  const routeCodes = path?.map((id) => swap.tokens.find((t) => t.id === id)?.code ?? id).join(' → ');
  return (
    <>
      {swap.asked && (
        <p>
          You asked to swap <b>{formatAsset(amountIn, from.code)}</b>
        </p>
      )}
      {swap.anew && <b>Quote for a new swap</b>}
      {amountOut !== undefined && (
        <p>
          You receive about <b>{formatAsset(amountOut, to.code)}</b>
        </p>
      )}
      <p data-testid="swap-min-received">
        {amountOut === undefined ? (
          <>Guaranteed minimum {formatAsset(minimum, to.code)}</> // after a reload the page knows the minimum, not what it was taken from
        ) : (
          <>Guaranteed minimum {formatAsset(minimum, to.code)} (1% slippage allowed)</>
        )}
      </p>
      {routeCodes && <p className="nv-muted">Route: {routeCodes} on Soroswap</p>}
      <p className="nv-muted" data-testid="swap-network-fee">
        Your wallet also pays a network fee in XLM, at most {formatXlm(MAX_SWAP_FEE)}.
      </p>
    </>
  );
}

/** Pick two tokens and an amount, see a live quote, then swap with one wallet approval. */
export function SwapPanel() {
  const swap = useSwap();
  const { from, to, problem, failure, result } = swap;
  // The fields can stand on another pair by the time the outcome is known: then these balances are not the ones above.
  const above = !!result && [result.from, result.to].every(({ id }) => id === from.id || id === to.id);
  return (
    <form
      className="nv-panel nv-form nv-swap-panel"
      onSubmit={(e) => {
        e.preventDefault();
        if (swap.canSwap) swap.submit();
      }}
    >
      <div className="nv-swap-tokens">
        <TokenField
          label="From"
          token={from}
          tokens={swap.tokens}
          onChoose={(id) => swap.choose('from', id)}
          balances={swap.balances}
          testId="swap-from-token"
          balanceTestId="swap-balance-from"
          disabled={swap.busy}
        />
        <button
          type="button"
          className="nova-icon"
          aria-label="Switch tokens"
          disabled={swap.busy}
          onClick={() => swap.choose('from', to.id)}
        >
          <ArrowDownUp size={17} />
        </button>
        <TokenField
          label="To"
          token={to}
          tokens={swap.tokens}
          onChoose={(id) => swap.choose('to', id)}
          balances={swap.balances}
          testId="swap-to-token"
          balanceTestId="swap-balance-to"
          disabled={swap.busy}
        />
      </div>
      <label>
        Amount of {from.code}
        <input
          data-testid="swap-amount"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.0"
          value={swap.amount}
          disabled={swap.busy}
          onChange={(e) => swap.setAmount(e.target.value.trim())}
        />
      </label>
      <div className="nv-swap-quote" data-testid="swap-quote" aria-live="polite">
        <Terms swap={swap} />
      </div>
      {swap.mustTrust && (
        <div className="nv-lock">
          <b>Add {to.code} to your wallet first</b>
          <p>Your account needs a trustline to hold {to.code}. Stellar keeps 0.5 XLM of your balance in reserve for it.</p>
          <button type="button" data-testid="swap-add-trustline" disabled={swap.busy || swap.unknown} onClick={swap.addTrustline}>
            Add {to.code} to my wallet
          </button>
        </div>
      )}
      <button type="submit" className="nv-button" data-testid="swap-submit" disabled={!swap.canSwap}>
        Swap {from.code} for {to.code}
      </button>
      {swap.stage !== 'idle' && (
        <p role="status" data-testid="swap-status">
          {STAGE_TEXT[swap.stage]}
        </p>
      )}
      {(failure ?? problem) && (
        <div role="alert" data-testid="swap-error" className="nv-swap-error">
          <p>{(failure ?? problem)?.message}</p>
          {(failure ?? problem)?.kind === 'not_connected' && (
            <button type="button" className="nv-button secondary" onClick={() => void swap.connect()}>
              Connect wallet
            </button>
          )}
          {failure?.hash && (
            <a data-testid="swap-error-hash" href={explorerTxUrl(failure.hash)} target="_blank" rel="noopener noreferrer">
              See the transaction {failure.hash} <ExternalLink size={13} />
            </a>
          )}
          {swap.unknown && (
            <>
              <p>This page keeps looking. Nothing more can be swapped or added here until Stellar has answered or the transaction&apos;s time limit has passed.</p>
              <button type="button" className="nv-button secondary" data-testid="swap-check-again" disabled={swap.checking} onClick={swap.checkAgain}>
                {swap.checking ? 'Checking…' : 'Check again'}
              </button>
            </>
          )}
        </div>
      )}
      {swap.added && (
        <div className="nv-swap-result" role="status" data-testid="swap-line-added">
          <b>{swap.added.code} was added to your wallet. Reading your new balances…</b>
          <a href={explorerTxUrl(swap.added.hash)} target="_blank" rel="noopener noreferrer">
            {swap.added.hash} <ExternalLink size={13} />
          </a>
        </div>
      )}
      {result && (
        <div className="nv-swap-result" role="status">
          <b>
            Swapped {formatAsset(result.amountIn, result.from.code)} for{' '}
            {result.received === undefined
              ? `at least ${formatAsset(result.amountOutMin, result.to.code)}`
              : formatAsset(result.received, result.to.code)}
          </b>
          <a data-testid="swap-result-hash" href={explorerTxUrl(result.hash)} target="_blank" rel="noopener noreferrer">
            {result.hash} <ExternalLink size={13} />
          </a>
          <p className="nv-muted" data-testid="swap-result-balances">
            {!swap.balancesIncludeResult ? 'Reading your new balances…' : above ? 'Your balances above now include this swap.' : 'Your balances now include this swap.'}
          </p>
          {isUsdc(result.to) && (
            <Link className="nv-link" data-testid="swap-back-to-projects" to="/studio/projects">
              Back to Projects
            </Link>
          )}
        </div>
      )}
    </form>
  );
}
