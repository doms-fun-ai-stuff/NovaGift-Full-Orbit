import type { Payout, PayoutAsset } from '@/api/funding.api';
import { formatAsset, formatXlm, stroopsToXlm } from './stellarAmount';

/** What a confirmed payout delivered: USDC when converted, otherwise the gift's XLM. */
function deliveredOf(payout: Payout): { asset: PayoutAsset; atomic: string } | null {
  if (payout.status !== 'confirmed') return null;
  const asset = payout.deliveredAsset ?? 'XLM';
  return { asset, atomic: payout.deliveredAmountAtomic ?? payout.amountAtomic };
}

/**
 * The guest's headline amount. Only a confirmed payment with its hash can supply it.
 * Older XLM receipts omit both delivery fields. A conversion needs the actual currency
 * and USDC amount because the gift's original XLM debit is in different units.
 */
export function receiptDelivery(payout: Payout): { amount: string; asset: PayoutAsset } | null {
  if (!payout.txHash || payout.status !== 'confirmed') return null;
  if (payout.requestedAsset === 'USDC' && !payout.deliveredAsset) return null;
  if (payout.deliveredAsset === 'USDC' && !payout.deliveredAmountAtomic) return null;
  const delivered = deliveredOf(payout);
  if (!delivered || !/^\d+$/.test(delivered.atomic) || BigInt(delivered.atomic) <= 0n) return null;
  return { amount: stroopsToXlm(delivered.atomic), asset: delivered.asset };
}

/**
 * Beside every Try again whose earlier payment may have arrived. The ledger service can wrongly say that a payment failed
 * or was never made, and the app then pays a second time (docs/known-limits.md): only a look at the wallet rules that out.
 * Without its full stop: the refund line ends the sentence itself.
 */
export function lookFirst(kind: string): string {
  return `That answer can be wrong. Check ${kind === 'REFUND' ? 'your wallet' : "the guest's wallet"} first: if the payment arrived or you are unsure, do not press Try again`;
}

/** What became of the payments that were given up, and that a person looks at the ledger before another is sent; null when there were none. */
export function givenUpText({ paymentsTried, kind, destination }: Payout, ledger: string | null): string | null {
  if (!paymentsTried) return null;
  const { failed, neverArrived } = paymentsTried;
  const tried = failed + neverArrived;
  const how = [
    failed && `${failed} ${failed === 1 ? 'was' : 'were'} reported as failed`,
    neverArrived && `${neverArrived} never arrived in time`,
  ].filter(Boolean).join(' and ');
  const left = 5 - tried; // the app signs up to five by itself (the server's MAX_PAYMENTS), then one for each press
  const next = left > 1 ? `One press can send up to ${left} more payments.` : 'Each press can send one more payment.';
  return `${tried} ${tried === 1 ? 'payment was' : 'payments were'} signed and none is confirmed: ${how}. Before you press Try again, look on ${ledger ?? 'the ledger'} for payments to ${kind === 'REFUND' ? 'your wallet' : destination}. ${next} If one arrived or you are unsure, do not press it.`;
}

/**
 * A failed payout whose payment may have reached the wallet all the same: it was signed, or payments of it were given up
 * on the word of a service that can be wrong. Such a one is "not confirmed", never "did not go through".
 */
export function mayHaveArrived(payout: { txHash?: string | null; paymentsTried?: Payout['paymentsTried'] }): boolean {
  return !!payout.txHash || !!payout.paymentsTried;
}

/** The guest asked for USDC but was paid the gift's XLM instead. */
export function fellBackToXlm(payout: Payout): boolean {
  return payout.requestedAsset === 'USDC' && payout.deliveredAsset === 'XLM';
}

/**
 * Why a USDC payout was paid in XLM, one sentence per fallbackReason the payout
 * worker records (server/src/lib/payout-reconcile.ts and the outbox worker).
 */
const FALLBACK_SENTENCES: Record<string, string> = {
  under_minimum: 'Paid in XLM: at the last attempt, converting to USDC would have given less than the minimum promised.',
  too_few_offers: 'Paid in XLM: the last attempt to convert this gift to USDC did not go through.',
  no_path: 'Paid in XLM: at the last attempt, NovaGift found no way to convert XLM to USDC.',
  no_trustline: 'Paid in XLM: the wallet had no USDC trustline when NovaGift tried the conversion.',
  not_authorized: 'Paid in XLM: the wallet was not authorized to hold USDC when NovaGift tried the conversion.',
  line_full: "Paid in XLM: the wallet's USDC limit did not leave enough room for this gift.",
  no_account: 'Paid in XLM: the wallet did not exist yet, and a new Stellar wallet can only be opened with XLM.',
  unavailable: 'Paid in XLM: NovaGift could not get a USDC price at the last attempt.',
  disabled: 'Paid in XLM: the conversion to USDC was not available.',
  issuer_changed: 'Paid in XLM: the USDC this gift was quoted in is no longer the one NovaGift pays, and another is never substituted.',
};

/** The sentence explaining a fallback to XLM; a reason this page does not know still gets a plain sentence. */
export function fallbackText(reason: string | null | undefined): string {
  return (reason && FALLBACK_SENTENCES[reason]) || 'Paid in XLM: USDC could not be delivered.';
}

/** A short Studio note when a payout was not plain XLM, or null when it was. */
export function deliveryNote(payout: Payout): string | null {
  const delivered = deliveredOf(payout);
  if (delivered?.asset === 'USDC') return `delivered ${formatAsset(delivered.atomic, 'USDC')}`;
  if (fellBackToXlm(payout)) return 'paid in XLM instead of USDC';
  // A failed payout is not under way. With a hash it was signed and may still land; without one nothing was sent.
  if (payout.requestedAsset === 'USDC' && payout.status === 'failed') {
    if (payout.paymentsTried) return 'USDC asked for: payment not confirmed'; // the payments given up may have been in either
    const asset = payout.fallbackReason ? 'XLM instead of USDC' : 'USDC';
    return payout.txHash ? `${asset}: payment not confirmed` : `${asset}: payment did not go through`;
  }
  // A fallback is recorded before the XLM payment is sent: from then on nothing is being converted.
  if (payout.requestedAsset === 'USDC' && !delivered && payout.fallbackReason) return 'paying in XLM instead of USDC';
  if (payout.requestedAsset === 'USDC' && !delivered) return 'converting to USDC when sent';
  return null;
}

/** The receipt line for a confirmed payout: "3 XLM delivered as 6.61 USDC". */
export function deliveredLine(payout: Payout): string {
  const delivered = deliveredOf(payout);
  if (fellBackToXlm(payout)) return fallbackText(payout.fallbackReason);
  if (delivered?.asset === 'USDC') return `${formatXlm(payout.amountAtomic)} delivered as ${formatAsset(delivered.atomic, 'USDC')}`;
  return `${formatXlm(payout.amountAtomic)} delivered.`;
}

/** Export cells: the delivered asset and its exact amount, blank until confirmed. */
export function deliveredCells(payout: Payout | null | undefined): [string, string] {
  const delivered = payout ? deliveredOf(payout) : null;
  return delivered ? [delivered.asset, stroopsToXlm(delivered.atomic)] : ['', ''];
}
