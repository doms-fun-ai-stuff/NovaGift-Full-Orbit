import type { Funding } from '@/api/funding.api';
import type { ProjectStatus, QrEvent } from '@/api/projects.api';

/** How many gifts of an active event a guest can still collect, from the money that is left; null when it is not known. */
export function giftsFree(status: ProjectStatus, event: Pick<QrEvent, 'amountAtomic'>, funding: Funding | null): number | null {
  const gift = BigInt(event.amountAtomic || 0);
  return status === 'ACTIVE' && funding && gift > 0n ? Number(BigInt(funding.availableAtomic) / gift) : null;
}

/**
 * What a host reads when no gift is free: more tickets than gifts are allowed, but not in silence.
 * `held`: a saved spot holds a gift, which is free again when the host releases the spot or it runs out. That helps a new
 * ticket only while tickets can still be claimed (a spot can be kept for days after that), and only the first one used.
 */
export function noGiftWords(held: boolean): { now: string; newTicket: string; invitation: string } {
  return held
    ? {
        now: 'No gift is free now: every gift of this event is claimed or held.',
        newTicket: 'A new ticket gets a gift only if a held spot is released or runs out while tickets can still be claimed, and only the first guest gets it.',
        invitation: 'A ticket you email now gets a gift only if a held spot is released or runs out while tickets can still be claimed, and only the first guest gets it.',
      }
    : {
        now: 'No gift is free now: every gift of this event is claimed.',
        newTicket: 'A new ticket could not be used.',
        invitation: 'A ticket you email now could not be used.',
      };
}
