import { useCallback, useEffect, useState } from 'react';
import { accountExists } from '@/lib/stellarAccount';
import { onBalanceChange } from '@/lib/walletBalance';

/**
 * Whether `address` exists on the network (null while unknown or unreachable),
 * with `recheck` for after the host funds it elsewhere (for example Friendbot).
 * An account that is missing is looked for again by itself when something in this tab
 * says it received money: the dev wallet asks its faucet when the page opens.
 */
export function useAccountExists(address: string | null | undefined) {
  const [result, setResult] = useState<{ address: string; exists: boolean | null } | null>(null);
  const [checks, setChecks] = useState(0);

  useEffect(() => {
    if (!address) return;
    let current = true;
    accountExists(address).then((exists) => current && setResult({ address, exists }));
    return () => {
      current = false;
    };
  }, [address, checks]);

  const exists = result && result.address === address ? result.exists : null;
  const recheck = useCallback(() => setChecks((n) => n + 1), []);
  // An account that is there stays there, so nothing is asked about it again.
  useEffect(() => (exists === true ? undefined : onBalanceChange(address, recheck)), [address, exists, recheck]);

  return { exists, recheck };
}
