import { readPresentation, type Presentation } from '@/lib/presentation';
import { authenticatedFetch, type AuthError } from '@/lib/api/projects';
import { rememberNewWalletMinimum } from '@/lib/newWalletMinimum';
import { ApiError } from '@/lib/api/errors';
import type { Funding, Payout } from './funding.api';
import { errorFromResponse } from './http';
import { stroopsToXlm, trimDecimal } from '@/lib/stellarAmount';
import { paidGifts, qrProgress, standardProgress } from '@/lib/projectProgress';
import { shownStatus, type ShownStatus } from '@/lib/shownStatus';

export type Stats = { opened: number; pending: number; expired: number };

export type ProjectKind = 'STANDARD' | 'QR_EVENT';
export type ProjectStatus = 'DRAFT' | 'FUNDED' | 'ACTIVE' | 'ENDED';
export type QrEventType = 'POOL' | 'ASSIGNED' | 'CHECKIN';

export type ProjectRow = {
  id: string;
  name: string;
  kind: ProjectKind;
  recipientsCount: number;
  assetCode: string;
  budget: number;
  /** Dates as the server counts them, in UTC. `startsAt` is the instant itself, for a page to show in the host's zone. */
  schedule: { issueAt: string; expiresAt?: string; startsAt?: string };
  status: ProjectStatus;
  /** The word for the host: a project waiting to be sent or activated is funded while its money covers it. `status` is what is stored. */
  shown?: ShownStatus;
  /** Verified deposits less what went back, in stroops. */
  fundedAtomic?: string;
  /** Whose project it is: an administrator's list holds other hosts' projects too. */
  ownerWallet?: string | null;
  /** Lists, events: what one gift is worth, in stroops. */
  giftAtomic?: string;
  /** Events: the server's window ('upcoming', 'active', 'grace', 'redemption-only', 'ended'). */
  windowState?: string | null;
  stats: Stats;
  /** A gift project with every gift collected and every payment confirmed: a word for the host, not a status. */
  allCollected?: boolean;
};

export type QrCode = {
  id: string;
  code: string;
  /** RESERVED: held by exactly one Save My Spot pass until it is redeemed (USED) or expires. */
  status: 'ACTIVE' | 'RESERVED' | 'USED' | 'EXPIRED';
  /** Email of the invited guest (or a contact id for ASSIGNED events). */
  assignedContact?: string | null;
  claimedAt?: string | null;
  claimTxHash?: string | null;
  /** When Studio first handed this ticket out as a file (download or CSV); null if never. */
  exportedAt?: string | null;
};

export type RedemptionMode = 'AFTER_EVENT' | 'DURING_EVENT_AND_AFTER';

export type QrEvent = {
  id: string;
  startAt: string;
  endAt: string;
  eventType: QrEventType;
  poolSize: number;
  amount: string;
  /** Per-gift amount in stroops; `amount` is its display form. */
  amountAtomic: string;
  /** Committed by claims and redeemed passes, whether or not the payout has confirmed yet. */
  spentAtomic: string;
  generated: number;
  redeemed: number;
  codes: QrCode[];
  /** An emailed gift: the note the sender wrote to the recipient and the name it was signed with (null when none). */
  presentation?: Presentation;
  note?: string | null;
  senderName?: string | null;
  // Phase 1: Event window fields
  graceMinutes?: number | null;
  redemptionEndsAt?: string | null;
  redemptionMode?: RedemptionMode | null;
};


export type ClaimPassStats = {
  issued: number;
  redeemed: number;
  expired: number;
  total: number;
  reservedAmount: number;
};

export type WindowStatus = {
  status: 'upcoming' | 'active' | 'grace' | 'redemption-only' | 'ended';
  /** Plain words without a timestamp; show endsAt in the viewer's zone. */
  message: string;
  /** The instant the current state ends (the start time while upcoming); absent once ended. */
  endsAt?: string;
  /** True when the host pressed End, even inside the scheduled times. */
  endedByHost?: boolean;
};

/** A sent gift: its expiry, and where and how it was paid once claimed. */
export type RecipientGift = {
  expiresAt: string | null;
  redeemedAt: string | null;
  destination: string | null;
  payout: Payout | null;
};

export type Recipient = {
  id: string;
  name: string;
  /** Decimal XLM string, kept exact (never parsed as a float). */
  amount: string;
  asset: string;
  channel: 'email' | 'qr' | 'link' | null;
  status: 'draft' | 'issued' | 'opened' | 'expired' | 'canceled';
  email?: string;
  wallet?: string;
  /** Set for a recipient bound to its wallet (a gift only that wallet can open and collect): the network it is bound on. */
  boundNetwork?: string;
  /** The gift's own id once it is sent: what the existing release route takes to cancel a gift that is not collected. */
  passId?: string;
  /** null until the gift is sent. */
  gift: RecipientGift | null;
};

export type ProjectDetail = ProjectRow & {
  recipients: Recipient[];
  /** A draft made by Run it again: what it starts from, as stored (src/lib/runAgain.ts reads it). Null on every other project. */
  startsFrom?: unknown;
  qrEvent?: QrEvent;
  /** Verified money for QR events; null for standard projects. */
  funding: Funding | null;
  // Phase 1: ClaimPass and window status
  claimPassStats?: ClaimPassStats;
  windowStatus?: WindowStatus;
};

/*
 * Fetch the list of projects for the current user.
 * Throws on all errors (no mock fallback).
 */
interface BackendProject {
  id: string;
  ownerWallet?: string | null;
  name: string;
  kind: ProjectKind;
  assetCode: string;
  budget: string;
  status: ProjectStatus;
  issueAt?: string | null;
  _count?: { recipients?: number };
  qrEvent?: {
    startAt: string;
    endAt: string;
    codes?: unknown[];
    _count?: { codes?: number };
    generated?: number;
    redeemed?: number;
    poolSize?: number;
    fundedAtomic?: string;
    refundedAtomic?: string;
    /** Per-gift amount and confirmed payouts, in stroops (QR events). */
    amountAtomic?: string;
    paidAtomic?: string;
  };
  /** Not sent or activated yet: whether its verified money covers its gifts as they are now. */
  paidFor?: boolean;
  /** STANDARD projects: emailed gifts that have expired, counted by the server the way the project page shows them. */
  expiredGifts?: number;
  /** STANDARD projects: gifts whose payout is confirmed (the project page's "opened"). */
  paidGifts?: number;
  /** QR events: tickets held by a saved spot that has not expired. */
  savedSpots?: number;
  /** QR events: the server's window status, so the list never decides "ended" from the browser's clock. */
  windowStatus?: string | null;
}

// Backend response types
interface BackendRecipient {
  id: string;
  name?: string | null;
  email?: string | null;
  wallet?: string | null;
  amount: string | number;
  assetCode: string;
  channel?: string | null;
  status: string;
  claimPassId?: string | null;
  metadata?: unknown;
  pass?: {
    status: string;
    expiresAt: string | null;
    redeemedAt: string | null;
    walletAddress: string | null;
    payout: Payout | null;
  } | null;
}


/** An event's budget is what its gifts cost, as its funding card says; before the event is set up, the figure typed in the wizard. */
function budgetOf(p: Pick<BackendProject, 'kind' | 'budget'> & { qrEvent?: { poolSize?: number; amountAtomic?: string } | null }): number {
  const { poolSize, amountAtomic } = p.qrEvent ?? {};
  return p.kind === 'QR_EVENT' && poolSize && amountAtomic ? Number(stroopsToXlm(BigInt(poolSize) * BigInt(amountAtomic))) : parseFloat(p.budget);
}

export async function fetchProjects(): Promise<ProjectRow[]> {
  let r: Response;
  try {
    r = await authenticatedFetch('/api/qr/projects');
  } catch (err) {
    // authenticatedFetch throws AuthError on 401/403 after login prompt
    if ((err as AuthError)?.code === 'AUTH_REQUIRED') {
      throw new ApiError({
        message: (err as AuthError).message,
        status: 401,
        code: 'AUTH_REQUIRED',
      });
    }
    // Network failure (fetch itself threw)
    throw new ApiError({
      message: err instanceof Error ? err.message : 'Network request failed',
      isNetworkError: true,
    });
  }

  if (!r.ok) {
    throw await errorFromResponse(r);
  }

  const j = await r.json();
  rememberNewWalletMinimum(j.newWalletMinAtomic);
  return j.projects.map((p: BackendProject) => ({
    id: p.id,
    name: p.name,
    kind: p.kind,
    // List responses carry counts only: _count.codes for QR events, _count.recipients otherwise
    recipientsCount:
      p.kind === 'QR_EVENT'
        ? (p.qrEvent?._count?.codes ?? p.qrEvent?.codes?.length ?? 0)
        : (p._count?.recipients ?? 0),
    assetCode: p.assetCode,
    budget: budgetOf(p),
    schedule: {
      issueAt: p.qrEvent?.startAt
        ? new Date(p.qrEvent.startAt).toISOString().slice(0, 10)
        : p.issueAt
          ? new Date(p.issueAt).toISOString().slice(0, 10)
          : 'Not scheduled',
      expiresAt: p.qrEvent?.endAt
        ? new Date(p.qrEvent.endAt).toISOString().slice(0, 10)
        : undefined,
      // A gift project's ledger starts when its payment was prepared; issueAt is set when its gifts are sent.
      startsAt: (p.kind === 'STANDARD' && p.issueAt) || (p.qrEvent?.startAt ?? p.issueAt ?? undefined),
    },
    status: p.status,
    shown: shownStatus({ kind: p.kind, status: p.status, paidFor: p.paidFor, stats: listStats(p), windowStatus: p.windowStatus }),
    fundedAtomic: String(BigInt(p.qrEvent?.fundedAtomic ?? 0) - BigInt(p.qrEvent?.refundedAtomic ?? 0)),
    ownerWallet: p.ownerWallet ?? null,
    giftAtomic: p.kind === 'QR_EVENT' ? p.qrEvent?.amountAtomic : undefined,
    windowState: p.windowStatus ?? null,
    stats: listStats(p),
    // Only from the server's count of confirmed payments: what was claimed is not yet paid.
    allCollected: p.kind === 'STANDARD' && !!p.paidGifts && p.paidGifts === p._count?.recipients,
  })) as ProjectRow[];
}

/**
 * Progress from a list row, with the project page's rules (src/lib/projectProgress.ts):
 * a gift is opened once its payout is confirmed, a ticket held by a valid saved spot is
 * pending, and whether a QR event still takes claims comes from the server's window status.
 */
function listStats(p: BackendProject): Stats {
  const claimed = p.qrEvent?.redeemed || 0;
  if (p.kind !== 'QR_EVENT') {
    return standardProgress({ recipients: p._count?.recipients ?? 0, paid: p.paidGifts ?? claimed, expired: p.expiredGifts ?? 0 });
  }
  return qrProgress({
    generated: p.qrEvent?.generated || 0,
    gifts: p.qrEvent?.poolSize,
    claimed,
    paid: paidGifts(p.qrEvent?.paidAtomic, p.qrEvent?.amountAtomic, claimed),
    savedSpots: p.savedSpots ?? 0,
    windowStatus: p.windowStatus,
  });
}

/** A STANDARD project's progress: a gift counts as delivered once its payout is confirmed. */
function recipientStats(recipients: Recipient[]): Stats {
  const paid = recipients.filter((r) => r.gift?.payout?.status === 'confirmed').length;
  const expired = recipients.filter((r) => r.status === 'expired').length;
  return standardProgress({ recipients: recipients.length, paid, expired });
}

type QrEventCounts = { amountAtomic: string; poolSize?: number; generated?: number; redeemed?: number };

/**
 * Progress for a QR event on its own page: confirmed payouts from the funding ledger,
 * valid saved spots from the server's Save My Spot counts, and the server's window
 * status (never the browser's clock) for whether unclaimed tickets have expired.
 */
export function qrEventStats(qrEvent: QrEventCounts, funding: Funding | null, savedSpots: number, windowStatus: string | null | undefined): Stats {
  const claimed = qrEvent.redeemed || 0;
  return qrProgress({
    generated: qrEvent.generated || 0,
    gifts: qrEvent.poolSize,
    claimed,
    // Older APIs without funding data can only report claims.
    paid: paidGifts(funding?.paidAtomic, qrEvent.amountAtomic, claimed),
    savedSpots,
    windowStatus,
  });
}

/*
 * Fetch detailed information for a single project.
 * Throws on all errors (no mock fallback).
 */
/** The sender's own words stored with an emailed gift. The project's answer carries them with the event; nothing else of what is stored there is kept. */
function giftWords(stored: unknown): { note: string | null; senderName: string | null } {
  const m = (stored && typeof stored === 'object' ? stored : {}) as { note?: unknown; senderName?: unknown };
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null);
  return { note: text(m.note), senderName: text(m.senderName) };
}

/** The network a recipient row is bound on (the server keeps it with the row, under `bound`), or undefined for an ordinary recipient. */
function boundNetworkOf(stored: unknown): string | undefined {
  const network = (stored as { bound?: { network?: unknown } } | null | undefined)?.bound?.network;
  return typeof network === 'string' && network ? network : undefined;
}

export async function fetchProject(id: string): Promise<ProjectDetail> {
  try {
    const r = await authenticatedFetch(`/api/qr/projects/${id}`);
    if (!r.ok) throw await errorFromResponse(r);
    const j = await r.json();
    rememberNewWalletMinimum(j.newWalletMinAtomic);
    const p = j.project;
    // Phase 1: ClaimPass stats and window status from backend
    const claimPassStats = j.claimPassStats as ClaimPassStats | undefined;
    const windowStatus = j.windowStatus as WindowStatus | undefined;
    const funding = (j.funding ?? null) as Funding | null;

    // Map backend recipients to frontend format
    const recipients: Recipient[] = (p.recipients || []).map((r: BackendRecipient) => ({
      id: r.id,
      name: r.name ?? '',
      email: r.email ?? undefined,
      wallet: r.wallet ?? undefined,
      boundNetwork: boundNetworkOf(r.metadata),
      passId: r.claimPassId ?? undefined,
      amount: trimDecimal(String(r.amount)),
      asset: r.assetCode,
      channel: (r.channel?.toLowerCase() as Recipient['channel']) || null,
      status: r.status.toLowerCase() as Recipient['status'],
      gift: r.pass
        ? {
            expiresAt: r.pass.expiresAt,
            redeemedAt: r.pass.redeemedAt,
            destination: r.pass.walletAddress,
            payout: r.pass.payout,
          }
        : null,
    }));

    return {
      id: p.id,
      name: p.name,
      kind: p.kind,
      recipientsCount: p.kind === 'QR_EVENT' ? p.qrEvent?.codes?.length || 0 : recipients.length,
      assetCode: p.assetCode,
      budget: budgetOf(p),
      schedule: {
        issueAt: p.qrEvent?.startAt
          ? new Date(p.qrEvent.startAt).toISOString().slice(0, 10)
          : p.issueAt
            ? new Date(p.issueAt).toISOString().slice(0, 10)
            : 'Not scheduled',
        expiresAt: p.qrEvent?.endAt
          ? new Date(p.qrEvent.endAt).toISOString().slice(0, 10)
          : undefined,
      },
      status: p.status,
      // Valid saved spots: the server expires stale passes before it counts the ISSUED ones.
      stats:
        p.kind === 'QR_EVENT' && p.qrEvent
          ? qrEventStats(p.qrEvent, funding, claimPassStats?.issued ?? 0, windowStatus?.status)
          : recipientStats(recipients),
      allCollected: p.kind === 'STANDARD' && recipients.length > 0 && recipients.every((r) => r.gift?.payout?.status === 'confirmed'),
      recipients,
      qrEvent: p.qrEvent
        ? {
            id: p.qrEvent.id,
            startAt: p.qrEvent.startAt,
            endAt: p.qrEvent.endAt,
            eventType: p.qrEvent.eventType,
            poolSize: p.qrEvent.poolSize,
            amount: stroopsToXlm(p.qrEvent.amountAtomic),
            amountAtomic: String(p.qrEvent.amountAtomic),
            spentAtomic: String(p.qrEvent.spentAtomic ?? '0'),
            generated: p.qrEvent.generated,
            redeemed: p.qrEvent.redeemed,
            codes: p.qrEvent.codes || [],
            // Phase 1: Event window fields
            graceMinutes: p.qrEvent.graceMinutes ?? null,
            redemptionEndsAt: p.qrEvent.redemptionEndsAt ?? null,
            redemptionMode: p.qrEvent.redemptionMode ?? 'AFTER_EVENT',
            ...(p.qrEvent.eventType === 'DIRECT' ? { presentation: readPresentation(p.qrEvent.metadata) } : {}),
            ...giftWords(p.qrEvent.metadata),
          }
        : undefined,
      // Phase 1: ClaimPass stats and window status
      claimPassStats,
      windowStatus,
      ownerWallet: p.ownerWallet ?? null,
      startsFrom: p.startsFrom ?? null,
      funding,
    };
  } catch (err) {
    // Rethrow auth errors - no mock fallback for auth failures
    if ((err as AuthError)?.code === 'AUTH_REQUIRED') {
      throw err;
    }

    // Throw all other errors to surface to UI (no mock fallback)
    throw err;
  }
}
