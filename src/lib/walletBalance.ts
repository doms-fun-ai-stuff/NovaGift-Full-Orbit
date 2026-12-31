/**
 * Says, inside this tab, that a wallet's balance may have changed: after a payment, a conversion, a swap, a refund or a new
 * trustline that Stellar has confirmed. Whoever shows that wallet's balance reads it again (hooks/useBalances.ts).
 *
 * It carries no amount and proves nothing: the balance shown is always read from the ledger again. Nothing is stored and
 * nothing leaves the tab.
 */
type Listener = () => void;

const listeners = new Map<string, Set<Listener>>();

/**
 * Call it once the change is confirmed on Stellar, with the account whose balance it touched. It never throws: a listener
 * that fails is a balance not read again, and must not make a confirmed payment look failed or keep the others from hearing.
 */
export function announceBalanceChange(account: string | null | undefined): void {
  if (!account) return;
  // A copy: a listener may stop listening, or start, while it is being told.
  for (const listener of [...(listeners.get(account) ?? [])]) {
    try {
      listener();
    } catch (error) {
      console.warn('A wallet balance could not be read again:', error instanceof Error ? error.message : 'unknown reason');
    }
  }
}

/** Listens for one account until the returned function is called. */
export function onBalanceChange(account: string | null | undefined, listener: Listener): () => void {
  if (!account) return () => {};
  const own = listeners.get(account) ?? new Set<Listener>();
  own.add(listener);
  listeners.set(account, own);
  return () => {
    own.delete(listener);
    if (own.size === 0 && listeners.get(account) === own) listeners.delete(account);
  };
}
