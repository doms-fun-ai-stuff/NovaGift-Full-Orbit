/**
 * One sentence that the funding card could not show because it was gone: the organizer approved a conversion in the
 * wallet, and NovaGift did not send it, because the sign-in had ended (the event page then shows the connect panel in
 * the card's place) or because the panel had been left. The next card of the same project and wallet says it, once.
 *
 * It is the deposit's note (reservationKey.ts, leaveDepositNote) for the first approval, under a name of its own, so
 * that neither approval's note is read as the other's. The name begins with the deposit note's prefix and ends with the
 * wallet on purpose: that is what makes reservationKey.ts clear it with the wallet (on a sign-out, and when another
 * wallet connects). sessionStorage: this tab only. It holds no amount, no hash and nothing a wallet signed.
 */
const PREFIX = 'novagift.reservationNote.conversion.';
/** It is about a sign-in that just ended or a panel just left: sign-ins last fifteen minutes. */
const LIFETIME_MS = 15 * 60_000;
const NOTES = ['sign_in_ended', 'panel_left'] as const;
export type ConversionNote = (typeof NOTES)[number];

const slot = (projectId: string, wallet: string) => `${PREFIX}${projectId}.${wallet}`;
/** Cards already on screen: the wallet of a panel that was left can answer after the next one is there. */
const listeners = new Map<string, Set<() => void>>();

/** attemptId: the conversion the approval was for. The sentence is about that one and no other. */
export function leaveConversionNote(projectId: string, wallet: string, note: ConversionNote, attemptId: string): void {
  if (!projectId || !wallet) return;
  try {
    sessionStorage.setItem(slot(projectId, wallet), JSON.stringify({ note, attemptId, at: Date.now() }));
  } catch {
    return; // Storage unavailable: the conversion itself is still shown as being checked.
  }
  listeners.get(projectId)?.forEach((notify) => notify());
}

/** Takes the note, if there is one: it is removed whatever it says, and returned only while it is fresh and about this conversion. */
export function takeConversionNote(projectId: string, wallet: string, attemptId: string): ConversionNote | null {
  if (!projectId || !wallet) return null;
  try {
    const raw = sessionStorage.getItem(slot(projectId, wallet));
    if (raw === null) return null;
    sessionStorage.removeItem(slot(projectId, wallet));
    const kept = JSON.parse(raw) as { note?: unknown; attemptId?: unknown; at?: unknown } | null;
    if (kept?.attemptId !== attemptId) return null;
    const age = typeof kept?.at === 'number' ? Date.now() - kept.at : Infinity;
    return age >= 0 && age <= LIFETIME_MS ? (NOTES.find((note) => note === kept?.note) ?? null) : null;
  } catch {
    return null;
  }
}

export function subscribeConversionNote(projectId: string, notify: () => void): () => void {
  const heard = listeners.get(projectId) ?? new Set<() => void>();
  listeners.set(projectId, heard);
  heard.add(notify);
  return () => {
    heard.delete(notify);
    if (heard.size === 0) listeners.delete(projectId);
  };
}
