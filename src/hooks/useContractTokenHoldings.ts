import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Asset } from '@stellar/stellar-sdk';
import { readHoldings, swapBlocker, swapConfig, swapEnabled, swapTokens, type SwapEnv } from '@/lib/soroswap';
import { stroopsToXlm } from '@/lib/stellarAmount';
import { PRICE_REFRESH_MS } from '@/api/prices.api';

/** A Soroban token the wallet holds (Horizon's balances cannot see these), identified by its contract id. */
export type ContractHolding = { contractId: string; code: string; name: string; balance: string };

/** Only with the swap feature on, against real Testnet: in the simulator or with swaps off, nothing is asked. */
const contractTokensVisible = (env: SwapEnv = import.meta.env): boolean => swapEnabled(env) && swapBlocker(swapConfig(env)) === null;

/**
 * The connected wallet's balances of the known Soroswap tokens that are contract
 * tokens (XTAR), read through the Soroban RPC with the swap page's balance
 * helper. Classic assets (XLM, Circle's USDC) come from the regular balances.
 * The query shares the swap page's key prefix, so a finished swap refreshes it.
 */
export function useContractTokenHoldings(owner: string | null, { live }: { live: boolean }): ContractHolding[] {
  const enabled = !!owner && contractTokensVisible();
  const { config, tokens } = useMemo(() => {
    const config = swapConfig();
    const native = Asset.native().contractId(config.networkPassphrase);
    return { config, tokens: swapTokens(config.networkPassphrase).filter((token) => !token.trustline && token.id !== native) };
  }, []);
  const query = useQuery({
    queryKey: ['swap', 'holdings', 'contract-tokens', owner],
    queryFn: async () => {
      const { balances } = await readHoldings(config, owner as string, tokens);
      return tokens.flatMap((token) => {
        const units = balances[token.id];
        // Unknown is not zero: a reading that failed leaves the last one in place.
        if (units === undefined) throw new Error(`The ${token.code} balance could not be read`);
        return units && units > 0n ? [{ contractId: token.id, code: token.code, name: token.name, balance: stroopsToXlm(units) }] : [];
      });
    },
    enabled,
    staleTime: PRICE_REFRESH_MS - 5_000,
    refetchInterval: live ? PRICE_REFRESH_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: live,
    retry: false,
  });
  return enabled ? (query.data ?? []) : [];
}
