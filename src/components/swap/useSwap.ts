import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  SWAP_MESSAGES,
  SwapError,
  addTrustline,
  buildSwap,
  findOutcome,
  minimumOut,
  needsTrustline,
  parseAmount,
  quoteSwap,
  readHoldings,
  requestOf,
  signAndSubmitSwap,
  spendable,
  swapConfig,
  swapTokens,
  toSwapError,
  type SignXdr,
  type Submitted,
} from '@/lib/soroswap';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { useWalletStore } from '@/stores/useWalletStore';
import { formatAsset } from '@/lib/stellarAmount';
import { announceBalanceChange } from '@/lib/walletBalance';
import { accountState, isOpen, noteRequest, setLast, useAccountState, type SwapPurpose, type SwapStage } from './swapRecord';

// A live quote refreshes this often while the page is open; balances less often (they can change elsewhere).
const QUOTE_REFRESH_MS = 15_000;
const BALANCE_REFRESH_MS = 30_000;
// Balances from before a confirmed swap or new line are read again this soon.
const OLD_BALANCE_REFRESH_MS = 3_000;
// A transaction whose outcome is not known is looked up again this often.
const OUTCOME_REFRESH_MS = 10_000;
// Quotes wait for typing to pause, so each keystroke is not an RPC call.
const TYPING_PAUSE_MS = 400;

function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** Why balances or a quote are missing. A reading that failed says nothing about a swap, which may stand confirmed beside it. */
function readProblem(error: unknown, what: string): SwapError {
  const problem = toSwapError(error);
  if (problem.kind !== 'rpc_unavailable' && problem.kind !== 'unknown') return problem;
  return new SwapError(problem.kind, undefined, `${what} could not be read just now. This page tries again by itself.`);
}

/** Everything the Swap panel shows and does, for the connected wallet. */
export function useSwap() {
  const config = useMemo(() => swapConfig(), []);
  const tokens = useMemo(() => swapTokens(config.networkPassphrase), [config]);
  const owner = useWalletStore((s) => (s.connected && s.publicKey) || '');
  const signXdr = useWalletStore((s) => s.signXdr);
  const connect = useWalletStore((s) => s.connect);
  const queryClient = useQueryClient();
  const [ids, setIds] = useState({ from: tokens[0].id, to: tokens[1].id });
  const [amount, setAmountText] = useState('');
  const [checking, setChecking] = useState(false);
  // What this account last did here: it outlives this page, and so does the lock while its outcome is open.
  const { last, changedAt } = useAccountState(owner);
  const { run } = useSingleFlight();
  const from = tokens.find((t) => t.id === ids.from) ?? tokens[0];
  const to = tokens.find((t) => t.id === ids.to) ?? tokens[1];
  const amountIn = parseAmount(amount);
  const quotedAmount = useSettled(amountIn, TYPING_PAUSE_MS);

  const holdings = useQuery({
    queryKey: ['swap', 'holdings', owner],
    queryFn: () => readHoldings(config, owner, tokens),
    enabled: !!owner,
    refetchInterval: ({ state }) => (state.data && state.data.ledger < changedAt ? OLD_BALANCE_REFRESH_MS : BALANCE_REFRESH_MS),
    refetchOnWindowFocus: true,
    retry: false,
  });
  const quote = useQuery({
    queryKey: ['swap', 'quote', from.id, to.id, String(quotedAmount)],
    queryFn: () => quoteSwap(config, from, to, quotedAmount as bigint),
    enabled: quotedAmount !== null,
    refetchInterval: QUOTE_REFRESH_MS,
    retry: false,
  });

  /** The outcome of what this account did last. Told to whoever shows its balance once it stands, so that nobody who listens can change it. */
  const settle = (purpose: SwapPurpose, outcome: Submitted | SwapError) => {
    setLast(owner, outcome instanceof SwapError ? { purpose, error: outcome } : { purpose, result: outcome });
    void queryClient.invalidateQueries({ queryKey: ['swap', 'holdings'] });
    if (!(outcome instanceof SwapError)) announceBalanceChange(owner);
  };
  // One press at a time, from the press itself (the request is still to be prepared then) until its outcome is known,
  // also for a page opened meanwhile. Everything here is about the account that pressed, whoever is connected by then.
  const press = (stage: 'adding' | 'preparing', purpose: SwapPurpose, action: (sign: SignXdr) => Promise<Submitted>) => {
    if (isOpen(accountState(owner).last)) return;
    // The wallet signs; the stage tells the user when they are being asked and when the network takes over.
    const sign: SignXdr = async (envelope) => {
      setLast(owner, { purpose, stage: 'approve' });
      const signed = await signXdr(envelope, owner);
      const request = requestOf(config, envelope);
      if (request) noteRequest(owner, request, purpose);
      setLast(owner, { purpose, stage: 'confirming' });
      return signed;
    };
    void run(async () => {
      setLast(owner, { purpose, stage });
      settle(purpose, await action(sign).catch(toSwapError));
    });
  };

  // Not known yet: looked up again, never sent again.
  const open = last?.error?.kind === 'pending' ? last.error : undefined;
  const look = useQuery({
    queryKey: ['swap', 'outcome', open?.hash],
    queryFn: async () => {
      const outcome = await findOutcome(config, open?.hash ?? '', open?.validUntil);
      // Only while it is still the open question: an answer that comes late changes nothing else.
      if (last && outcome && accountState(owner).last?.error === open) settle(last.purpose, outcome);
      return outcome !== null;
    },
    enabled: !!open?.hash,
    staleTime: 0,
    refetchInterval: OUTCOME_REFRESH_MS,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const checkAgain = () => {
    setChecking(true);
    void look.refetch({ cancelRefetch: false }).finally(() => setChecking(false));
  };

  /** An edit puts away what is over and done with, never something whose outcome is not known. */
  const edited = (alsoFailedLine: boolean) => {
    const { last } = accountState(owner);
    if (!last || isOpen(last)) return;
    if (last.purpose.kind === 'swap' || (alsoFailedLine && last.error)) setLast(owner, undefined);
  };
  const choose = (side: 'from' | 'to', id: string) => {
    edited(true);
    // Picking the token already on the other side switches the two.
    setIds((current) => {
      const other = side === 'from' ? 'to' : 'from';
      return id === current[other] ? { from: current.to, to: current.from } : { ...current, [side]: id };
    });
  };
  const setAmount = (text: string) => {
    edited(false);
    setAmountText(text);
  };

  // Balances from before the last confirmed change are still shown, but nothing is decided on them.
  const owned = holdings.data && holdings.data.ledger >= changedAt ? holdings.data : undefined;
  const mustTrust = !!owned && needsTrustline(to, owned);
  const unread = !!owned && owned.balances[from.id] === undefined;
  const max = owned && !unread ? spendable(from, owned, config, mustTrust) : null;
  const current = quote.data && quote.data.amountIn === amountIn ? quote.data : undefined;
  let problem: SwapError | null = null;
  if (!owner) problem = new SwapError('not_connected');
  else if (holdings.error) problem = readProblem(holdings.error, 'Your balances');
  else if (unread)
    problem = new SwapError('rpc_unavailable', undefined, `Your ${from.code} balance could not be read, so it cannot be swapped right now. This page tries again by itself.`);
  else if (amountIn !== null && max !== null && amountIn > max)
    problem = new SwapError('insufficient_balance', undefined, `You can swap up to ${formatAsset(max, from.code)}. ${SWAP_MESSAGES.insufficient_balance}`);
  else if (quote.error) problem = readProblem(quote.error, 'The quote');

  const purpose = last?.purpose;
  const stage: SwapStage = last?.stage ?? 'idle';
  // Once the balances show the new line, whatever was unknown or wrong about adding it no longer matters.
  const lineIsThere = purpose?.kind === 'line' && !!last?.error && !!owned && !needsTrustline(purpose.token, owned);
  const lineAnswered = lineIsThere && !!open;
  useEffect(() => {
    if (!lineAnswered) return;
    setLast(owner, undefined);
    announceBalanceChange(owner);
  }, [lineAnswered, owner]);
  const failure = lineIsThere ? undefined : last?.error;
  // From the press until its outcome is known, the terms on the page are those of that swap, which the wallet is asked to
  // sign: the quote goes on being refreshed, and a newer one says nothing about it.
  const asked = purpose?.kind === 'swap' && isOpen(last) ? { ...purpose, minimum: purpose.amountOutMin } : undefined;
  const result = purpose?.kind === 'swap' && last?.result ? { ...purpose, ...last.result } : undefined;
  return {
    tokens,
    from,
    to,
    choose,
    amount,
    setAmount,
    /** What is swapped for what, about and at least; undefined without a quote. */
    terms: asked ?? (current && { ...current, minimum: minimumOut(current.amountOut) }),
    /** The terms are those of a swap that is on its way or not known yet, whatever the fields say by now. */
    asked: !!asked,
    /** A swap of this account is over and still on the page, as a receipt or as a failure: the terms are not that one's. */
    anew: purpose?.kind === 'swap' && !asked,
    quoting: amountIn !== null && !current && !quote.error,
    /** An amount stands in the field, and there is no quote for it: `problem` says why, unless something else comes first. */
    unquoted: amountIn !== null && !current && !!quote.error,
    balances: holdings.data?.balances,
    mustTrust,
    problem,
    failure: failure ?? null,
    stage,
    busy: stage !== 'idle',
    /** The last transaction can still go either way: nothing more is signed until it cannot. */
    unknown: failure?.kind === 'pending',
    checkAgain,
    checking,
    canSwap: !!current && !!owned && !problem && !mustTrust && !isOpen(last),
    connect,
    addTrustline: () => {
      const line: SwapPurpose = { kind: 'line', token: to };
      press('adding', line, (sign) => addTrustline(config, owner, to, sign));
    },
    /** A confirmed new line that the balances shown do not have yet. */
    added: purpose?.kind === 'line' && last?.result && !owned ? { code: purpose.token.code, hash: last.result.hash } : null,
    submit: () => {
      if (!current) return;
      const swap = { kind: 'swap' as const, ...current, amountOutMin: minimumOut(current.amountOut) };
      press('preparing', swap, async (sign) => {
        const plan = await buildSwap(config, current, owner);
        swap.amountOutMin = plan.amountOutMin;
        return signAndSubmitSwap(config, plan, sign);
      });
    },
    result,
    /** The balances shown were read after this result, for both of its tokens. */
    balancesIncludeResult: !!result && !!owned && [result.from, result.to].every(({ id }) => owned.balances[id] !== undefined),
  };
}
