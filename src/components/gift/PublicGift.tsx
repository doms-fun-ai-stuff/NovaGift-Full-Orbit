import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import type { Payout } from '@/api/funding.api';
import { receiptDelivery } from '@/lib/payoutDelivery';
import { Brand } from '@/components/layout/Brand';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { readPresentation, type Presentation } from '@/lib/presentation';
import { drawsOpenings, openedBefore, rememberOpened } from './arrival';
import { GiftExperience } from './GiftExperience';

export function PublicGift({ children }: { children: ReactNode }) {
  return (
    <div className="nv-public">
      <header>
        <Brand />
        <ThemeToggle />
      </header>
      <main>{children}</main>
    </div>
  );
}

/**
 * A claim made on this page puts its result where the claim step was. In a low window that lies below the picture, out of
 * sight, and a person who has just pressed "Claim" would not learn what became of the money. It is then brought into view,
 * once: never for a link that was opened after the claim, and never where the result can be seen already.
 */
function useResultInView(submitted: boolean) {
  const result = useRef<HTMLDivElement>(null);
  const before = useRef(submitted);
  useEffect(() => {
    const claimedHere = submitted && !before.current;
    before.current = submitted;
    if (!claimedHere || !result.current) return;
    const { top } = result.current.getBoundingClientRect();
    if (top < 0 || top > window.innerHeight - ROOM_FOR_RESULT) result.current.scrollIntoView?.({ block: 'start' });
  }, [submitted]);
  return result;
}
/** The receipt's title and its first sentences, in pixels: with less room than this below its top it counts as out of view. */
const ROOM_FOR_RESULT = 160;

// QR and pass payouts already expose their amount and choices: the recipient can
// always proceed directly to the existing action. Only the picture arrives sealed
// and opens by itself, the first time this browser shows the gift.
// Submitted views pass a payout receipt as children, which states what the
// ledger has confirmed so far. A gift's note shows above the claim step.
// Without a chosen look the default one is shown (readPresentation).
export function DirectGift({
  gift,
  sender,
  message,
  children,
  submitted,
  status = 'Claim submitted',
}: {
  gift: { amount: string; assetCode: string; presentation?: Presentation | null; payout?: Payout | null };
  sender: string;
  message?: string | null;
  children: ReactNode;
  submitted?: boolean;
  status?: string;
}) {
  const { pathname, search } = useLocation();
  const link = pathname + search;
  // Keep the large gift amount above the receipt consistent with what the wallet received.
  const shown = submitted && gift.payout?.status === 'confirmed'
    ? receiptDelivery(gift.payout)
    : { amount: gift.amount, asset: gift.assetCode };
  const [sealedFirst] = useState(() => !submitted && drawsOpenings() && !openedBefore(link));
  const result = useResultInView(!!submitted);
  return (
    <PublicGift>
      <GiftExperience
        design={readPresentation(gift)}
        initiallyOpen
        sealedFirst={sealedFirst}
        onOpened={() => rememberOpened(link)}
        amount={shown?.amount}
        asset={shown?.asset}
        senderName={sender}
        message={message ?? undefined}
        terminal={submitted}
        status={submitted ? status : undefined}
        claimRef={result}
      >
        {children}
      </GiftExperience>
    </PublicGift>
  );
}
