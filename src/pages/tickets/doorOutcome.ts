/**
 * How the door scanner presents each gate decision. Only a new committed
 * admission (ADMITTED from a live scan, seen while the screen was on) is green.
 * Recovered, repeated and background results never are.
 */
import type { GateDecision } from '@/api/ticketGate';
import { formatInZone } from './ticketPresentation';

export type DoorTone = 'admit' | 'hold' | 'deny' | 'stop' | 'info';

export type DoorView = {
  tone: DoorTone;
  /** The one decisive word or phrase: ADMIT, HOLD, DO NOT ADMIT, STOP. */
  title: string;
  /** What staff should do now. */
  action: string;
  name?: string;
  /** "Gate A · 7:42 PM" when the decision carries a gate or time. */
  where?: string;
};

// Only show known service copy. Never echo arbitrary QR data or transport errors.
const REASONS = new Set([
  'This is not a valid ticket for this event.',
  'This ticket was cancelled.',
  'This guest has not confirmed a place.',
  'This ticket has been replaced or withdrawn.',
  'This event was cancelled.',
  'Entry to this event has closed.',
  'Doors have not opened yet.',
  'Identity was not confirmed, so no one was admitted.',
]);

function reasonText(reason: string | undefined, fallback: string): string {
  return reason && REASONS.has(reason) ? reason : fallback;
}

export function whereText(d: { gate?: string; checkedInAt?: string }, timeZone: string): string | undefined {
  const parts: string[] = [];
  if (d.gate) parts.push(d.gate);
  if (d.checkedInAt) parts.push(formatInZone(d.checkedInAt, timeZone, 'h:mm a'));
  return parts.length ? parts.join(' · ') : undefined;
}

/**
 * The view for a final decision. `live` is true only for the reply to a scan
 * this screen sent and is showing now; anything else that says ADMITTED is
 * shown as an already recorded entry.
 */
export function viewForDecision(d: GateDecision, timeZone: string, live: boolean): DoorView {
  const where = whereText(d, timeZone);
  switch (d.outcome) {
    case 'ADMITTED':
      if (live) return { tone: 'admit', title: 'ADMIT', action: 'Let this guest in.', name: d.name, where };
      return {
        tone: 'hold',
        title: 'Entry already recorded',
        action: 'This is not a new scan. If you are unsure who went in, ask the lead.',
        name: d.name,
        where,
      };
    case 'RECORDED':
      return {
        tone: 'hold',
        title: 'Entry already recorded',
        action: 'Not a new admission. If you are unsure who went in, ask the lead.',
        name: d.name,
        where,
      };
    case 'DUPLICATE':
      return {
        tone: 'hold',
        title: 'HOLD · already in',
        action: 'Do not admit again. Send the guest to the lead.',
        name: d.name,
        where: where ? `Entered ${where}` : undefined,
      };
    case 'INVALID':
      return { tone: 'deny', title: 'DO NOT ADMIT', action: reasonText(d.reason, 'This ticket cannot be used.'), name: d.name };
    case 'CLOSED':
      return { tone: 'deny', title: 'DO NOT ADMIT', action: reasonText(d.reason, 'Entry is closed for this event.') };
    case 'FULL':
      return { tone: 'deny', title: 'DO NOT ADMIT', action: 'The event is at capacity. Ask the lead.' };
    case 'NO_ENTRY':
      if (!live) return { tone: 'hold', title: 'Not admitted', action: 'No entry was recorded. Scan the ticket again.' };
      return { tone: 'deny', title: 'DO NOT ADMIT', action: reasonText(d.reason, 'No entry was recorded.'), name: d.name };
    case 'CONFIRM_IDENTITY':
      // Only reachable when a confirmation came back without its challenge.
      return { tone: 'hold', title: 'HOLD', action: 'No entry was recorded. Scan the ticket again.' };
  }
}

export const NOT_A_TICKET: DoorView = {
  tone: 'deny',
  title: 'Not a ticket',
  action: 'This QR code is not a NovaGift ticket. Ask for the ticket QR.',
};

/**
 * Plausible opaque entry codes only. Links, text with spaces and very short or
 * long values are refused here and never sent or opened.
 */
export function looksLikeEntryCode(text: string): boolean {
  return /^NGT1[A-Za-z0-9_-]{43}$/.test(text);
}

/** The short attempt reference a lead can search the dashboard for. */
export function attemptRef(attemptId: string): string {
  return attemptId.replace(/-/g, '').slice(0, 8).toUpperCase();
}

/** "Gate A · Sam" for the header. */
export function gateLabel(gate: { gate: string; operator: string }): string {
  return [gate.gate, gate.operator].filter(Boolean).join(' · ');
}
