import { useEffect, useRef } from 'react';
import { readConversion, readUsdcHistory } from '@/api/conversion.api';
import type { Funding, Payout } from '@/api/funding.api';
import { announceBalanceChange } from '@/lib/walletBalance';

/** What a funding answer says of money that has moved in the owner's wallet: conversions from USDC, and deposits to the event. */
function movesOf(funding: Funding): string[] {
  const attempt = readConversion(funding).conversion?.attempt;
  return [
    ...(attempt?.state === 'CONVERTED' ? ['conversion:' + attempt.id] : []),
    // The same purchase once it has paid the event: under the same name, so it is no second change.
    ...readUsdcHistory(funding).payments.map((payment) => 'conversion:' + payment.id),
    ...funding.deposits.map((deposit) => 'deposit:' + deposit.txHash),
  ];
}
const refundsOf = (payouts: Payout[]) => payouts.filter((payout) => payout.kind === 'REFUND' && payout.status === 'confirmed').map((payout) => 'refund:' + payout.id);

/**
 * Says that the owner's wallet may hold something else than before (lib/walletBalance.ts), once for each change that this
 * page has seen confirmed on Stellar: a conversion from USDC, a deposit, a refund. Whoever shows that wallet's balance then
 * reads it again: the funding card's own line and the header's. What had already happened when the page was opened is no
 * news. It asks the server nothing: it only looks at what the page has read anyway.
 *
 * The function it returns is for an answer about one conversion that says what it spent. Where the event has ended or was
 * paid another way meanwhile, the server closes that conversion at once, and no funding answer ever names it.
 */
export function useBalanceSignal(ownerWallet: string | null | undefined, funding: Funding | null, payouts: Payout[] | undefined): (conversionId: string) => void {
  // The money and the payouts are first known at different moments, so each has its own beginning.
  const seen = useRef<{ money: Set<string> | null; refunds: Set<string> | null }>({ money: null, refunds: null });
  useEffect(() => {
    let news = false;
    const look = (which: 'money' | 'refunds', now: string[]) => {
      const before = seen.current[which];
      if (before && now.some((one) => !before.has(one))) news = true;
      // Added to, never replaced: a deposit's answer does not name the conversion that came before it.
      seen.current[which] = new Set([...(before ?? []), ...now]);
    };
    if (funding) look('money', movesOf(funding));
    if (payouts) look('refunds', refundsOf(payouts));
    if (news) announceBalanceChange(ownerWallet);
  }, [ownerWallet, funding, payouts]);
  return (conversionId) => {
    const name = 'conversion:' + conversionId; // as in movesOf, so that whichever comes first is the only one that is news
    if (seen.current.money?.has(name)) return;
    seen.current.money?.add(name);
    announceBalanceChange(ownerWallet);
  };
}
