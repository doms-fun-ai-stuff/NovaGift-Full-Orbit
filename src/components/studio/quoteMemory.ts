/**
 * This tab's note of the live USDC quote it was given for an event, so that a reload can show that quote again.
 *
 * The funding answer does not name a quote (a quote is not yet an attempt), so after a reload the page would
 * not know there is one. The note holds what is needed to ask the server for the same answer again
 * (the same Idempotency-Key returns the same answer, without another price lookup) and to
 * decide, before asking, that asking is still right: whose quote it is, for which amount, and until when.
 *
 * It holds no price, no amount of USDC, no transaction and nothing a wallet signed. It lives in sessionStorage:
 * this tab only, gone with the tab. It is removed when the quote is given up, used, expired or refused, and on
 * any account change; with USDC funding off it is neither written nor read.
 */
export type QuoteNote = {
  /** The Idempotency-Key the quote was asked with. */
  key: string;
  /** The account the quote was given to (the event's owner). */
  owner: string;
  dueAtomic: string;
  issuer: string;
  attemptId: string;
  /** The server's expiry of the quote (ISO). */
  expiresAt: string;
};

const PREFIX = 'novagift.usdcQuote.';
const slot = (projectId: string) => `${PREFIX}${projectId}`;
const KEY = /^[A-Za-z0-9._:-]{8,128}$/;
const ACCOUNT = /^G[A-Z2-7]{55}$/;
const STROOPS = /^[0-9]{1,19}$/;

export function noteQuote(projectId: string, note: QuoteNote): void {
  try {
    sessionStorage.setItem(slot(projectId), JSON.stringify(note));
  } catch {
    // No storage: a reload simply opens the panel without the quote, as before.
  }
}

/** The note for this event, or null when there is none or it is not one (then it is removed). */
export function readQuoteNote(projectId: string): QuoteNote | null {
  let raw: string | null;
  try {
    raw = sessionStorage.getItem(slot(projectId));
  } catch {
    return null;
  }
  if (raw === null) return null;
  try {
    const n = JSON.parse(raw) as Partial<QuoteNote> | null;
    if (
      n &&
      typeof n.key === 'string' && KEY.test(n.key) &&
      typeof n.owner === 'string' && ACCOUNT.test(n.owner) &&
      typeof n.issuer === 'string' && ACCOUNT.test(n.issuer) &&
      typeof n.dueAtomic === 'string' && STROOPS.test(n.dueAtomic) &&
      typeof n.attemptId === 'string' && n.attemptId.length > 0 && n.attemptId.length <= 128 &&
      typeof n.expiresAt === 'string' && Number.isFinite(Date.parse(n.expiresAt))
    ) {
      return { key: n.key, owner: n.owner, dueAtomic: n.dueAtomic, issuer: n.issuer, attemptId: n.attemptId, expiresAt: n.expiresAt };
    }
  } catch {
    // Not a note.
  }
  forgetQuote(projectId);
  return null;
}

export function forgetQuote(projectId: string): void {
  try {
    sessionStorage.removeItem(slot(projectId));
  } catch {
    // No storage: nothing was kept.
  }
}
