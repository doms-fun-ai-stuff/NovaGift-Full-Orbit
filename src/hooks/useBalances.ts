import { useEffect, useRef, useState } from 'react';
import { onBalanceChange } from '@/lib/walletBalance';

/** Where somebody may come back with more in the wallet, the balance is read again, but not more often than this. */
const READ_AGAIN_MS = 30_000;

/** After a confirmed change: Horizon's public server can still answer from the ledger before the one that confirmed it. */
const ONCE_MORE_MS = 6_000;

type Bal = { code: string; issuer: string | null; balance: string };
const NONE: Bal[] = [];

/**
 * Asked twice in the same moment, answered once: the header and the page's own line hear of a change together, and in
 * development React runs the effects of a new component twice. Whoever asks later may be asking after a change, and gets an
 * answer of its own.
 */
const asking = new Map<string, ReturnType<Response['json']>>();
function ask(url: string): ReturnType<Response['json']> {
  const shared = asking.get(url);
  if (shared) return shared;
  const answer = fetch(url).then((r) => r.json());
  asking.set(url, answer);
  queueMicrotask(() => asking.delete(url));
  return answer;
}

/** Who shows an account's balance now, and the one timer that has them all read it once more after a change. */
const showing = new Map<string, { readers: Set<() => void>; timer?: ReturnType<typeof setTimeout> }>();
/**
 * Reads at once after each change to the wallet that was confirmed (lib/walletBalance.ts), and once more a little later. A
 * newer change starts that wait again; it ends when nobody shows this account any more. It is one timer and never a loop.
 */
function readAfterChanges(account: string | null, read: () => void): () => void {
  if (!account) return () => {};
  const own = showing.get(account) ?? { readers: new Set() };
  showing.set(account, own);
  own.readers.add(read);
  const stop = onBalanceChange(account, () => {
    read();
    clearTimeout(own.timer);
    own.timer = setTimeout(() => [...own.readers].forEach((again) => again()), ONCE_MORE_MS);
  });
  return () => {
    stop();
    own.readers.delete(read);
    if (own.readers.size > 0) return;
    clearTimeout(own.timer);
    showing.delete(account);
  };
}

export function useBalances(
  account: string | null,
  apiBase = import.meta.env.VITE_API_BASE || 'http://localhost:4000'
) {
  const [xlm, setXlm] = useState<string>('0');
  const [balances, setBalances] = useState<Bal[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<{ account: string; message: string } | null>(null);
  /** True when account exists on-chain but has no funding yet */
  const [unfunded, setUnfunded] = useState(false);
  /** The account the figures belong to: after a change of wallet, or until the first answer, not the one asked for. */
  const [readFor, setReadFor] = useState<string | null>(null);
  const turn = useRef(0);
  const askedAt = useRef(-Infinity);

  async function load() {
    const mine = ++turn.current;
    if (!account) return setLoading(false);
    askedAt.current = Date.now();
    setLoading(true);
    try {
      const j = await ask(`${apiBase}/api/wallet/balances/${account}`);
      if (mine !== turn.current) return; // another wallet, or a later reading

      // The server looked and there is no such account: unfunded, not a hard error. Any other 404 says nothing about it.
      if ((j.code ?? j.error?.code ?? j.error) === 'ACCOUNT_NOT_FOUND') {
        setXlm('0');
        setBalances([]);
        setReadFor(account);
        setUnfunded(true);
        setFailed(null);
        return;
      }

      if (!j.ok) throw new Error(j.error || 'failed');
      // Anybody can issue a token named XLM; the native one has no issuer.
      setXlm((j.balances as Bal[]).find(({ code, issuer }) => code === 'XLM' && !issuer)?.balance ?? j.xlm);
      setBalances(j.balances);
      setReadFor(account);
      setUnfunded(false);
      setFailed(null);
    } catch (e: unknown) {
      if (mine === turn.current) setFailed({ account, message: e instanceof Error ? e.message : 'error' });
    } finally {
      if (mine === turn.current) setLoading(false);
    }
  }

  // Read when the wallet changes, and after each change to it that was confirmed: the pause of readAgain is for somebody who
  // comes back to the page, not for that.
  useEffect(() => {
    void load();
    return readAfterChanges(account, () => void load()); /* eslint-disable-next-line */
  }, [account]);
  const readAgain = () => {
    if (account && Date.now() - askedAt.current >= READ_AGAIN_MS) void load();
  };
  // Nobody is shown another account's figures, or its failure: between a change of wallet and the first answer there are none.
  const known = account !== null && readFor === account;
  const err = failed && failed.account === account ? failed.message : null;
  return {
    xlm: known ? xlm : '0',
    balances: known ? balances : NONE,
    loading: loading || (account !== null && !known && !err),
    err,
    unfunded: known && unfunded,
    readFor,
    reload: load,
    readAgain,
  };
}
