import { useEffect, useRef, useState } from 'react';
import { fetchPayoutOptions, type PayoutGift, type PayoutOptions, type UsdcOption, type UsdcUnavailableReason } from '@/api/guest.api';
import { useAppSettings } from '@/hooks/useAppSettings';
import { ApiError } from '@/lib/api/errors';
import { isValidStellarAddress } from '@/lib/stellarAddress';

/**
 * What the page knows is about to change for the address, so an answer from before the change is asked for again:
 * the account of a throwaway wallet made a moment ago, or a USDC line the guest just opened here.
 */
export type ExpectedChange = 'account' | 'line';

/** What the USDC choice should show: nothing, a one-line trustline hint, or the chooser with a quote. */
export type UsdcChoice =
  | { state: 'hidden' }
  /** No trustline for the USDC the server pays, whose issuer and ledger the answer named. */
  | { state: 'hint'; issuer: string; network?: 'simulated' | 'testnet' }
  /** The expected change has not shown yet, and the question is asked again. */
  | { state: 'waiting'; for: ExpectedChange }
  /** The guest opened the line, and USDC is not on offer all the same. */
  | { state: 'no_offer' }
  | {
      state: 'available';
      estimateAtomic: string;
      minReceiveAtomic: string;
      /** The issuer of the USDC that was quoted, always a valid address: shown in full, and sent with the claim. */
      issuer: string;
      pricesAreTestnet: boolean;
      network?: 'simulated' | 'testnet';
    };

const HIDDEN: UsdcChoice = { state: 'hidden' };
const NO_OFFER: UsdcChoice = { state: 'no_offer' };
const WAITING: Record<ExpectedChange, UsdcChoice> = { account: { state: 'waiting', for: 'account' }, line: { state: 'waiting', for: 'line' } };
/** The answer from before each change. */
const BEFORE: Record<ExpectedChange, UsdcUnavailableReason> = { account: 'no_account', line: 'no_trustline' };
// Wait for the guest to stop typing before asking (each quote costs Horizon requests).
const DEBOUNCE_MS = 400;
// How long the page waits on a quote before it stops saying so. The request itself is left alone (the server may
// take longer on a slow network): the choice is hidden meanwhile, as for a failure, and a late answer still lands.
const QUOTE_TIMEOUT_MS = 10_000;
// Only while a change is expected: asked again this often, at most this many times.
const ASK_AGAIN_MS = 3_000;
const ASK_AGAIN_TIMES = 10;
// A request limit that lasts longer than this ends the asking: the guest is not kept waiting for a quote that long.
const LONGEST_WAIT_MS = 60_000;

const usdcOf = (result: PayoutOptions) => result.options.find((o): o is UsdcOption => o.asset === 'USDC');

/** How long to wait after a request that failed: until a request limit is over, or no longer than usual. */
function waitAfter(error: unknown): number {
  if (!(error instanceof ApiError) || error.status !== 429) return 0;
  return error.retryAt ? error.retryAt - Date.now() : Infinity;
}

function choiceFrom(result: PayoutOptions): UsdcChoice {
  const usdc = usdcOf(result);
  // An offer counts only with the issuer of the USDC it quotes. Many assets are called USDC: without a valid
  // issuer the page could not name the asset or have the server compare it, so such an answer is not an offer.
  const issuer = result.usdc?.issuer ?? '';
  if (usdc?.available && usdc.estimateAtomic && usdc.minReceiveAtomic && isValidStellarAddress(issuer)) {
    return {
      state: 'available',
      estimateAtomic: usdc.estimateAtomic,
      minReceiveAtomic: usdc.minReceiveAtomic,
      issuer,
      pricesAreTestnet: result.pricesAreTestnet,
      network: result.network,
    };
  }
  // Only a missing trustline is something the guest can act on; other reasons show nothing.
  return !usdc?.available && usdc?.reason === 'no_trustline' ? { state: 'hint', issuer, network: result.network } : HIDDEN;
}

/**
 * Asks whether `address` can take the gift as USDC once the address is valid.
 * A newer address (or `refreshKey`) cancels the pending request; any failure
 * simply hides the choice, because claiming in XLM never depends on it.
 *
 * The answer is asked for once. Only while `expected` names a change that is on its way is the answer from before it
 * asked for again, and only for this address. A new `again` asks once more too, and what is shown stays until the answer.
 */
export function usePayoutOptions(
  address: string | null,
  gift: PayoutGift | null,
  refreshKey = 0,
  paused = false,
  { expected = null, again = 0 }: { expected?: ExpectedChange | null; again?: number } = {},
) {
  const [result, setResult] = useState<{ key: string; choice: UsdcChoice } | null>(null);
  // With USDC payouts switched off on the server (or not yet known), there is nothing to offer or ask.
  const hint = gift && 'code' in gift ? gift.usdcPayouts : undefined;
  const settings = useAppSettings(hint === undefined && !!address && !!gift);
  const usdcPayouts = hint ?? settings.usdcPayouts;
  const giftId = gift ? ('code' in gift ? `code:${gift.code}` : `token:${gift.token}`) : null;
  // After the line was opened, what was answered before it no longer counts.
  const key = usdcPayouts && address && giftId ? `${address}:${giftId}:${refreshKey}${expected === 'line' ? ':line' : ''}` : null;
  // Kept in a ref so a new object for the same gift does not ask again.
  const giftRef = useRef(gift);
  useEffect(() => {
    giftRef.current = gift;
  });
  // A request limit the server set on this very question: until it is over, asking again would only be refused again.
  const limit = useRef<{ key: string; until: number } | null>(null);

  useEffect(() => {
    const current = giftRef.current;
    if (!address || !current || !key || paused) return;
    const controller = new AbortController();
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    let repeats = 0;
    // A failed request says nothing about the change. It counts as "not yet" once the change is known to be on its way:
    // from the start for a line opened here, and for an account once the server has said that there is none.
    const underWay = () => expected === 'line' || repeats > 0;
    /** `choice` null: there was no answer about this wallet. */
    const show = (choice: UsdcChoice | null) =>
      setResult((shown) => {
        // Asked again when the guest came back to the tab, perhaps before the connection did: the hint still holds.
        if (!choice && shown?.key === key && shown.choice.state === 'hint') return shown;
        // A wallet whose line was opened here is not told to open one: whatever is not an offer is "no offer" then.
        return { key, choice: expected === 'line' && choice?.state !== 'available' ? NO_OFFER : (choice ?? HIDDEN) };
      });
    /** `wait`: ask again after so long, but never sooner than ASK_AGAIN_MS. null: the answer stands. */
    const settle = (choice: UsdcChoice | null, wait: number | null) => {
      if (controller.signal.aborted) return;
      if (!expected || wait === null || wait > LONGEST_WAIT_MS || repeats >= ASK_AGAIN_TIMES) return show(choice);
      repeats += 1;
      setResult({ key, choice: WAITING[expected] });
      timer = setTimeout(ask, Math.max(wait, ASK_AGAIN_MS));
    };
    function ask() {
      if (!address || !current || !key) return;
      giveUp = setTimeout(() => show(null), QUOTE_TIMEOUT_MS);
      fetchPayoutOptions(address, current, controller.signal)
        .then((options) => {
          const reason = usdcOf(options)?.reason;
          const silent = reason === 'unavailable'; // the server could not ask Stellar either
          const old = !!expected && (reason === BEFORE[expected] || (silent && underWay()));
          settle(silent ? null : choiceFrom(options), old ? 0 : null);
        })
        .catch((error) => {
          if (error instanceof ApiError && error.status === 429 && error.retryAt) limit.current = { key, until: error.retryAt };
          settle(null, underWay() ? waitAfter(error) : null);
        })
        .finally(() => clearTimeout(giveUp));
    }
    let timer = setTimeout(ask, Math.max(DEBOUNCE_MS, limit.current?.key === key ? limit.current.until - Date.now() : 0));
    return () => {
      clearTimeout(timer);
      clearTimeout(giveUp);
      controller.abort();
    };
  }, [address, key, paused, expected, again]);

  const current = key && result?.key === key ? result.choice : null;
  return { usdc: current ?? (key && expected === 'line' ? WAITING.line : HIDDEN), loading: !!key && !current };
}
