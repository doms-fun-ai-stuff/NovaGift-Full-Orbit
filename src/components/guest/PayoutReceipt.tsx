import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Payout } from '@/api/funding.api';
import { useAppSettings } from '@/hooks/useAppSettings';
import type { RequestedPayout } from '@/api/guest.api';
import { deliveredLine, mayHaveArrived, receiptDelivery } from '@/lib/payoutDelivery';
import { ledgerName, TESTNET_MONEY, type NamedLedger } from '@/lib/ledgerName';
import { giftsChanged } from '@/lib/projectLists';
import { formatAsset, formatXlm } from '@/lib/stellarAmount';
import { shortAddress } from '@/lib/stellarAddress';
import { ReceiptWallet } from './ReceiptWallet';
import './guest.css';

interface PayoutReceiptProps {
  payout: Payout | null | undefined;
  /** Display amount and destination for before the API reports the payout. */
  amount: string;
  assetCode: string;
  destination?: string | null;
  /** Set once the page has stopped checking: how the guest can look again later. */
  checkLater?: string | null;
  /** What the guest asked for at claim time (until the payout reports it). */
  requested?: RequestedPayout | null;
  network?: 'simulated' | 'testnet';
  /** A repeat scan does not identify the person who submitted the claim. */
  neutral?: boolean;
  /** Only a successful ticket claim or a verified match can offer this assurance. */
  securedTicket?: boolean;
  /** A personal gift (one sender, no event): a failed payment is put right by the person who sent it, not an event host. */
  personal?: boolean;
}

// Anyone with the link can open a receipt, so the wallet is shown shortened (the hash is public on Stellar anyway).
const Address = ({ value }: { value: string }) => (
  <span data-testid="receipt-address" className="font-mono">
    {shortAddress(value)}
  </span>
);

/**
 * What the API reports about a payout that has not been confirmed yet, without promising more. These pages have no header:
 * on the local simulation this sentence is what says so. It names no ledger before the server has.
 */
function pendingText(payout: Payout | null | undefined, sent: string, neutral: boolean, personal: boolean, ledger: NamedLedger): string {
  const where = ledgerName(ledger);
  // "submitted" means signed and stored, about to reach the ledger: it is not known to have arrived yet.
  if (payout?.status === 'submitted') return `The payment of ${sent} is signed and being sent${where ? ` to ${where}` : ''}.`;
  const queued = `is queued${where ? ` and has not reached ${where} yet` : ''}`;
  if (neutral) return `The payment of ${sent} for this ${personal ? 'gift' : 'ticket'} ${queued}.`;
  if (payout) return `Your claim was accepted. The payment of ${sent} ${queued}.`;
  return `Your claim was accepted. The payment of ${sent} is being prepared${ledger === 'simulated' ? ` on ${where}` : ''}.`;
}

/**
 * Once the receipt has shown the payment as queued for this long it says why that can take a while. Only this page's own
 * clock, which starts with the first answer that names the payment: it knows of no other payments.
 */
const LONG_WAIT_MS = 30_000;
function useLongWait(waiting: boolean): boolean {
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setLong(true), LONG_WAIT_MS);
    return () => {
      clearTimeout(timer);
      setLong(false);
    };
  }, [waiting]);
  return waiting && long;
}

/**
 * What the ledger says about this gift. A hash and explorer link appear only
 * once Stellar has confirmed the payment; until then it is "on its way".
 *
 * One status line tells a screen reader what changes. Its key keeps it the same element in every state: only a change
 * inside a line that is there already is sure to be said. While there is nothing to say it is there, and empty.
 */
export function PayoutReceipt({
  payout, amount, assetCode, destination, checkLater, requested, network: hint, neutral = false, securedTicket = false, personal = false,
}: PayoutReceiptProps) {
  const wantsUsdc = (payout?.requestedAsset ?? requested?.asset) === 'USDC';
  // The worker records a fallback with the payout before it sends the XLM payment: from then on the receipt
  // speaks of XLM, not of the USDC that was promised.
  const fellBack = wantsUsdc && !!payout?.fallbackReason;
  const minUsdc = payout?.minReceiveAtomic ?? requested?.minReceiveAtomic;
  const to = payout?.destination ?? destination;
  const sent = payout ? formatXlm(payout.amountAtomic) : `${amount} ${assetCode}`;
  const status = payout?.status ?? 'queued';
  const longWait = useLongWait(payout?.status === 'queued' && !checkLater);
  const box = 'nv-guest-box';
  // The page's own word for the ledger, else the settings': null until they have answered.
  const { network: named } = useAppSettings(!hint);
  const ledger = hint ?? named;
  // Activity lists a gift once its payment is confirmed, so what it read before is old now.
  const queryClient = useQueryClient();
  useEffect(() => {
    if (status === 'confirmed' && payout?.txHash) giftsChanged(queryClient);
  }, [status, payout?.txHash, queryClient]);

  if (status === 'confirmed' && payout?.txHash) {
    // The title names what reached the wallet: after a conversion that is the USDC, as the ledger reported it, or that nothing is known.
    const delivered = receiptDelivery(payout);
    const detail = delivered ? deliveredLine(payout) : 'Check the transaction below for the amount and currency received.';
    // Paid as it was given: the title has said the amount. A conversion, or USDC that could not be had, has its own sentence.
    const inFull = detail === `${sent} delivered.`;
    // Stellar pays a conversion out at its minimum or not at all. Should a record say otherwise, it is not passed off as kept.
    const underMinimum = delivered?.asset === 'USDC' && !!minUsdc && !!payout.deliveredAmountAtomic &&
      BigInt(payout.deliveredAmountAtomic) < BigInt(minUsdc);
    return (
      <div data-testid="claim-receipt" data-status="confirmed" className={`${box} ${delivered && !underMinimum ? 'is-ok' : 'is-warn'}`}>
        <p key="said" role="status" className="nv-guest-box-title">
          {delivered ? `Paid: ${delivered.amount} ${delivered.asset}` : 'Delivery details unavailable'}
        </p>
        {!inFull && (
          <p data-testid="receipt-delivered" className="nv-guest-text">
            {detail}
          </p>
        )}
        {/* What was promised stays beside what arrived. Paid in XLM after all: the sentence above gives the reason, and no USDC was owed. */}
        {delivered?.asset === 'USDC' && minUsdc && (
          <p data-testid="receipt-promised" className="nv-guest-text">
            {underMinimum
              ? `This record says less than the ${formatAsset(minUsdc, 'USDC')} that was promised at least: please check it against the transaction below.`
              : neutral
                ? `At least ${formatAsset(minUsdc, 'USDC')} was promised.`
                : `You were promised at least ${formatAsset(minUsdc, 'USDC')}.`}
          </p>
        )}
        {to && (
          <p data-testid={inFull ? 'receipt-delivered' : undefined} className="nv-guest-text">
            Sent to <Address value={to} />
          </p>
        )}
        <ReceiptWallet paidTo={to} network={hint} />
        <p className="nv-guest-small">Transaction hash</p>
        <p className="font-mono break-all">{payout.txHash}</p>
        {!payout.explorerUrl && ledger === 'simulated' && (
          <p data-testid="receipt-local-ledger" className="nv-guest-small">
            Recorded on the local simulation, so there is no public explorer page for it.
          </p>
        )}
        {ledger === 'testnet' && (
          <p data-testid="receipt-test-money" className="nv-guest-small">
            {TESTNET_MONEY}
          </p>
        )}
        {payout.explorerUrl && (
          <a
            href={payout.explorerUrl}
            target="_blank"
            rel="noreferrer"
            className="nv-guest-link"
          >
            View on Stellar Expert
          </a>
        )}
      </div>
    );
  }

  if (status === 'failed') {
    // A payment that was signed may still reach the ledger, so it is "not confirmed", never "did not go through".
    const signed = !!payout && mayHaveArrived(payout);
    const where = ledgerName(ledger) ?? 'the ledger';
    return (
      <div data-testid="claim-receipt" data-status="failed" className={`${box} is-bad`}>
        <p key="said" role="status" className="nv-guest-box-title">{signed ? 'Payment not confirmed yet' : 'Payment did not go through'}</p>
        <p className="nv-guest-text">
          {/* `neutral`: the page does not know that the person looking is the one who claimed (review W2). */}
          {signed
            ? `The payment of ${sent} could not be confirmed yet. ${personal ? `The person who sent ${neutral ? 'this gift' : 'you this gift'} can retry it from their NovaGift Studio` : 'The event host can retry it'}: a retry asks ${where} first and sends the payment again only if ${where} says that it was not made. That answer can be wrong. If the payment has reached ${neutral ? 'the' : 'your'} wallet, tell ${personal ? 'the sender' : 'the host'}, so that it is not sent again.`
            : personal
              ? neutral
                ? `The payment of ${sent} did not go through, so nothing was paid. The person who sent this gift can send the payment again from their NovaGift Studio.`
                : `The payment of ${sent} did not go through, so nothing reached your wallet. Please contact the person who sent you this gift: they can send the payment again from their NovaGift Studio.`
              : neutral
                ? `The payment of ${sent} did not go through. The event host can send it again.`
                : `The payment of ${sent} did not go through. Please contact the event host.`}
        </p>
        {checkLater && <p role="status" className="nv-guest-hint">This page has stopped checking. {checkLater}</p>}
      </div>
    );
  }

  return (
    <div data-testid="claim-receipt" data-status={status === 'confirmed' ? 'unverified' : status} className={`${box} is-info`}>
      <p className="nv-guest-box-title">Payment on its way</p>
      <p className="nv-guest-text">{pendingText(payout, sent, neutral, personal, ledger)}</p>
      {longWait && (
        <p data-testid="receipt-long-wait" className="nv-guest-text">
          Payments go out one after the other, so this can take several minutes when many guests claim at once.
        </p>
      )}
      {fellBack && (
        <p data-testid="receipt-usdc-fallback" className="nv-guest-text">
          USDC could not be delivered for this gift, so NovaGift is paying {sent} instead. The receipt gives the reason once the payment is confirmed.
        </p>
      )}
      {wantsUsdc && !fellBack && (
        <p data-testid="receipt-usdc-pending" className="nv-guest-text">
          {neutral ? (
            <>USDC was requested{minUsdc ? ` with a minimum of ${formatAsset(minUsdc, 'USDC')}` : ''}. If the conversion is unavailable or cannot meet that minimum, NovaGift will try to pay this gift in XLM instead.</>
          ) : (
            <>You chose USDC: the conversion happens when the payment is sent
              {minUsdc ? `, and if it goes through you get at least ${formatAsset(minUsdc, 'USDC')}` : ''}. If USDC cannot be
              delivered or the exchange cannot give that much, NovaGift will try to pay the gift in XLM instead.</>
          )}
        </p>
      )}
      {to && (
        <p className="nv-guest-text">
          To <Address value={to} />
        </p>
      )}
      {!checkLater && !securedTicket && (
        <p className="nv-guest-hint">This page checks {ledger && `${ledgerName(ledger)} `}for the confirmation.</p>
      )}
      <p key="said" role="status" className={checkLater || securedTicket ? 'nv-guest-hint' : 'sr-only'}>
        {checkLater ? (
          `The payment is still being processed, so this page has stopped checking. ${checkLater}`
        ) : securedTicket && (
          // A reopened ticket may be in someone else's hands (a shared phone): word it for whoever holds it.
          <>
            <strong className="nv-guest-strong block">{neutral ? 'This ticket’s gift is secured.' : 'Your gift is secured.'}</strong>
            {neutral
              ? 'You can safely close this page and reopen the ticket to check the receipt.'
              : 'You can safely close this page and reopen your ticket to check the receipt.'}
          </>
        )}
      </p>
    </div>
  );
}
