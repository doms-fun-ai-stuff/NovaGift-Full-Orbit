/**
 * The gift a sender is sending from the front page, kept in this browser until
 * it has been emailed, so a reload or a retry resumes it instead of creating a
 * second project or paying twice. It holds no secrets: the form, the project id
 * and the key that makes creating the project idempotent.
 */
import { storedPresentationSchema, type Presentation } from './presentation';

export type GiftForm = {
  amount: string;
  email: string;
  senderName: string;
  note: string;
  expiresInMinutes: number;
  /**
   * A gift to a wallet (feature 04) names the recipient's Stellar address and the network it is bound on in place
   * of an email (`email` is then empty), with the name as the sender gave it. Absent for an emailed gift.
   */
  wallet?: string;
  network?: string;
  recipientName?: string;
  /** The exact public spelling the sender confirmed, and their original input for a refused add. */
  username?: string;
  usernameInput?: string;
};

export type GiftDraft = GiftForm & {
  /** The wallet that started it; a draft is only resumed by the same wallet. */
  owner: string;
  idempotencyKey: string;
  presentation: Presentation;
  projectId?: string;
  /** This form has added its recipient to the project: a project without one had them removed. */
  recipientAdded?: true;
  /** A send was started. Until we learn its outcome only a status check is safe. */
  sendPending?: true;
  usernameRefused?: 'add' | 'limit' | 'disabled' | 'send';
  /** Persist the second confirmation before sending so a lost answer is safe to retry. */
  walletOnly?: true;
  /** Set once the gift was emailed. */
  sent?: { expiresAt: string | null; status?: 'expired' | 'opened' | 'canceled' };
  /**
   * Set when the server emailed other recipients than this draft's one (the gift was changed and sent from
   * Studio): those it emailed, by email and amount. Empty when the server's list could not be read.
   */
  sentTo?: Array<{ email: string; amount: string; wallet?: string; recipientName?: string }>;
  /** The sender chose Pay again: an earlier payment was set aside, and may still have left their wallet. */
  paidAgain?: boolean;
};

const keyFor = (owner: string) => `novagift.giftDraft.${owner}`;

export function readGiftDraft(owner: string): GiftDraft | null {
  try {
    const saved = JSON.parse(localStorage.getItem(keyFor(owner)) ?? 'null') as GiftDraft | null;
    if (!saved || saved.owner !== owner || typeof saved.idempotencyKey !== 'string') return null;
    if (!storedPresentationSchema.safeParse(saved.presentation).success) return null;
    return saved;
  } catch {
    return null; // storage unavailable or corrupt: start afresh
  }
}

export function saveGiftDraft(draft: GiftDraft): void {
  try {
    localStorage.setItem(keyFor(draft.owner), JSON.stringify(draft));
  } catch {
    // Storage unavailable: the draft lives for this page only.
  }
}

/** The last gift this wallet emailed from the front door, for a small link back to it. */
export type LastGift = { projectId: string; email: string; amount: string; designName?: string };

const lastKeyFor = (owner: string) => `novagift.lastGift.${owner}`;

export function rememberLastGift(owner: string, gift: LastGift): void {
  try {
    localStorage.setItem(lastKeyFor(owner), JSON.stringify(gift));
  } catch {
    // Storage unavailable: no link next time.
  }
}

export function readLastGift(owner: string): LastGift | null {
  try {
    const saved = JSON.parse(localStorage.getItem(lastKeyFor(owner)) ?? 'null') as Partial<LastGift> | null;
    return saved && typeof saved.projectId === 'string' && typeof saved.email === 'string' && typeof saved.amount === 'string'
      ? { projectId: saved.projectId, email: saved.email, amount: saved.amount, designName: typeof saved.designName === 'string' ? saved.designName : undefined }
      : null;
  } catch {
    return null;
  }
}

export function clearGiftDraft(owner: string): void {
  try {
    localStorage.removeItem(keyFor(owner));
  } catch {
    // Nothing stored.
  }
}

