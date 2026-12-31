/**
 * The receipt of one paid gift, as an email. Everything in it comes from the confirmed payout: what the ledger
 * delivered, to which wallet, when, and in which transaction. jobs/gift-receipts.ts decides who gets one.
 */
import { giftTimeZone, giftWords } from './gift-design.js';
import { explorerTxUrl, parseStroops } from './funding.js';
import { fromAtomic } from './ids.js';
import type { FallbackReason } from './payout-assets.js';
import type { PayoutPayload } from './payout-reconcile.js';
import { renderReceiptEmail, type StudioEmail } from './studio-emails.js';

/** EMAIL_SEND payload.template of a receipt. */
export const RECEIPT_TEMPLATE = 'gift_receipt';
export const RECEIPT_KEY_PREFIX = 'receipt:';

/** Outbox.dedupeKey of a payout's receipt: unique, so a payout can never have two. */
export const receiptKey = (payoutId: string) => RECEIPT_KEY_PREFIX + payoutId;

/** A confirmed payout of an emailed gift or a saved spot, with the names its receipt shows. */
export interface PaidGift {
  payload: unknown;
  txHash: string;
  confirmedAt: Date;
  passId: string;
  projectName: string | null;
  /** QrEvent.metadata: the sender's name and time zone of an emailed gift. */
  metadata: unknown;
  /** QrEvent.timeZone: the zone of an event. */
  eventTimeZone: string | null;
}

/** Why a gift asked for in USDC was paid in XLM: the sentences of the receipt page (src/lib/payoutDelivery.ts). */
export const FALLBACK_SENTENCES: Record<FallbackReason, string> = {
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
const fallbackText = (reason: string | undefined) => (reason && FALLBACK_SENTENCES[reason as FallbackReason]) || 'Paid in XLM: USDC could not be delivered.';

/** GABC…WXYZ, as every page shortens a wallet (src/lib/stellarAddress.ts). */
const shortAddress = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;

/** An exact amount for a mail. Anything that is not a whole number of stroops is refused, never shown or rounded. */
function amountOf(stroops: string | bigint): string {
  if (!/^[1-9]\d*$/.test(String(stroops))) throw new Error('receipt_amount_unreadable');
  return fromAtomic(BigInt(stroops));
}

/** Throws when the payout does not say what was paid or to whom: then there is no receipt rather than a wrong one. */
export function receiptEmailOf(paid: PaidGift): StudioEmail {
  const payload = paid.payload as PayoutPayload;
  if (!payload.recipient) throw new Error('receipt_wallet_missing');
  const gift = amountOf(payload.amountAtomic ?? parseStroops(payload.amount));
  const assetCode = payload.deliveredAsset ?? 'XLM';
  const isSpot = payload.sponsorType === 'CLAIM_PASS';
  return renderReceiptEmail({
    passKind: isSpot ? 'SPOT' : 'GIFT',
    projectName: paid.projectName ?? '',
    senderName: giftWords(paid.metadata).senderName,
    amount: payload.deliveredAmountAtomic === undefined ? gift : amountOf(payload.deliveredAmountAtomic),
    assetCode,
    convertedFrom: assetCode === 'XLM' ? null : gift + ' XLM',
    fallback: payload.requestedAsset === 'USDC' && assetCode === 'XLM' ? fallbackText(payload.fallbackReason) : null,
    wallet: shortAddress(payload.recipient),
    confirmedAt: paid.confirmedAt,
    timeZone: isSpot ? paid.eventTimeZone : giftTimeZone(paid.metadata),
    txHash: paid.txHash,
    explorerUrl: explorerTxUrl(paid.txHash, process.env.NETWORK_PASSPHRASE ?? ''),
    referenceId: paid.passId,
  });
}
