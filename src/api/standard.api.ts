/**
 * STANDARD projects: a host emails one gift per recipient. Prepare totals the
 * recipients into the same funding ledger a QR event uses; send creates one
 * Claim Pass per recipient and emails its link.
 */
import type { Presentation } from '@/lib/presentation';
import type { Funding } from './funding.api';
import { requestJson } from './http';
import { rememberNewWalletMinimum } from '@/lib/newWalletMinimum';
import { xlmToStroops } from '@/lib/stellarAmount';

/**
 * The personal touch a gift carries to its recipient. An omitted field keeps
 * what was stored; the look must be unlocked by the owner's Aura Points
 * (403 skin_locked otherwise).
 */
export type GiftDesign = {
  presentation?: Presentation;
  note?: string;
  senderName?: string;
  /** A personal gift's sender zone (IANA), so its email gives times as the sender saw them. */
  timeZone?: string;
};

export type PrepareResult = {
  funding: Funding;
  totalAtomic: string;
  recipients: number;
  presentation?: Presentation | null;
  note?: string | null;
  senderName?: string | null;
  /** The least a gift must be for a brand-new wallet to collect it. */
  newWalletMinAtomic?: string;
};
/** expiresAt: the latest expiry of the project's gifts (null only if none was ever sent). */
export type SendResult = { sent: number; expiresAt: string; funding: Funding };

export const DEFAULT_EXPIRY_MINUTES = 7 * 24 * 60;

export async function prepareStandardFunding(projectId: string, design: GiftDesign = {}): Promise<PrepareResult> {
  const result = await requestJson<PrepareResult & { newWalletMinAtomic?: string }>(`/api/qr/projects/${projectId}/standard/prepare`, {
    method: 'POST',
    body: design,
    auth: true,
  });
  rememberNewWalletMinimum(result.newWalletMinAtomic);
  return result;
}

/** One recipient as the sender sees it on screen: send is refused (409 recipients_changed) if the project no longer matches. */
export type ExpectedDesign = { note: string; senderName: string; presentation: Presentation };
export type ExpectedRecipient = { email: string; amountAtomic: string };

/** The recipients a page displays, in the form send compares (email and amount in stroops). */
export function expectedRecipients(shown: Array<{ email?: string | null; amount: string }>): ExpectedRecipient[] {
  return shown.map((r) => ({ email: r.email ?? '', amountAtomic: xlmToStroops(r.amount).toString() }));
}

/**
 * Emails every unsent gift. `expected` is what the sender is looking at (every recipient, sent or not):
 * if the project's recipients changed since (another tab, Studio), the server refuses with
 * 409 recipients_changed and sends nothing.
 */
export function sendStandardGifts(projectId: string, expected: ExpectedRecipient[], expectedDesign: ExpectedDesign, expiresInMinutes = DEFAULT_EXPIRY_MINUTES): Promise<SendResult> {
  return requestJson(`/api/qr/projects/${projectId}/standard/send`, {
    method: 'POST',
    body: { expiresInMinutes, expected, expectedDesign },
    auth: true,
  });
}
