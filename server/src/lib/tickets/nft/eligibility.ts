/**
 * Whether this guest may save this keepsake as an NFT.
 *
 * Every read is a plain select without a lock: the door orders its work by a
 * lock on the event row, and nothing here may wait on it or make it wait. The
 * event is identified by its id only, never by its name or artwork.
 */
import type { TicketNftDeployment, TicketNftMint } from '@prisma/client';
import { TicketRefused, type Db } from '../core.js';
import { artworkVerified } from './artwork.js';
import { nftConfig, type NftConfig, type NftConfigOn } from './config.js';
import { nftDb } from './db.js';
import { currentDeployment, isConfigured } from './deployment.js';
import type { GuestWithEvent } from './guest-auth.js';
import { nftLog } from './log.js';

/** The pilot is one row (SQL check: id = 1). */
export const PILOT_ID = 1;

export type NftReason =
  | 'not_enabled'
  | 'misconfigured'
  | 'not_admitted'
  | 'keepsake_missing'
  | 'under_review'
  | 'other_design'
  | 'ledger_unavailable'
  | 'artwork_unverified'
  | 'deployment_lost'
  | 'out_of_step'
  | 'editions_exhausted';

/** No new request can be made now. Answered with the guest's current view, whose message the page shows. */
export class NftUnavailable extends TicketRefused {
  constructor(readonly reason: NftReason) {
    const unreadable = reason === 'ledger_unavailable';
    super(unreadable ? 503 : 409, unreadable ? 'ledger_unavailable' : 'nft_unavailable', 'Save as NFT is not available right now.');
  }
}

export type Eligibility =
  | { ok: true; config: NftConfigOn; admissionId: string; deployment: TicketNftDeployment }
  | { ok: false; reason: NftReason };

type StoredCheck = { ok: true; admissionId: string } | { ok: false; reason: NftReason; admissionId?: string };

const refuse = (reason: NftReason, admissionId?: string) => ({ ok: false as const, reason, admissionId });

/** The pilot row names this event and this guest, and the event still exists with the same organizer. */
async function pilotEvent(db: Db, eventId: string, guestId: string): Promise<{ passArtwork: number | null } | null> {
  const pilot = await db.ticketNftPilot.findUnique({ where: { id: PILOT_ID } });
  if (!pilot || pilot.eventId !== eventId || pilot.guestId !== guestId) return null;
  const event = await db.ticketEvent.findUnique({
    where: { id: pilot.eventId },
    select: { ownerWallet: true, passArtwork: true },
  });
  return event && event.ownerWallet === pilot.enabledBy ? { passArtwork: event.passArtwork } : null;
}

/** Everything the database alone can answer, read again on every call: pilot, design, admission, keepsake, dispute. */
async function storedChecks(db: Db, guest: Pick<GuestWithEvent, 'id' | 'eventId'>): Promise<StoredCheck> {
  const event = await pilotEvent(db, guest.eventId, guest.id);
  if (!event) return refuse('not_enabled');

  const chosen = await db.ticketGuest.findUnique({ where: { id: guest.id }, select: { passArtOverride: true } });
  if ((chosen?.passArtOverride ?? event.passArtwork ?? 0) !== 0) return refuse('other_design');

  const admission = await db.ticketAdmission.findUnique({
    where: { guestId: guest.id },
    select: { id: true, eventId: true, keepsake: { select: { version: true } }, dispute: { select: { state: true } } },
  });
  if (!admission || admission.eventId !== guest.eventId) return refuse('not_admitted');
  if (!admission.keepsake) return refuse('keepsake_missing', admission.id);
  if (admission.dispute && admission.dispute.state !== 'HONOR') return refuse('under_review');
  return { ok: true, admissionId: admission.id };
}

/**
 * All checks, in order. `live`: the guest's own session asks. A remembered
 * device alone gets the stored answer: no ledger call and no write at all.
 */
export async function eligibility(config: NftConfig, guest: GuestWithEvent, { live }: { live: boolean }): Promise<Eligibility> {
  if (!config.on) return refuse(config.reason === 'off' ? 'not_enabled' : 'misconfigured');
  if (!config.canSign) return refuse('misconfigured');

  const stored = await storedChecks(nftDb(), guest);
  if (!stored.ok) {
    if (live && stored.reason === 'keepsake_missing') {
      await nftLog(nftDb(), 'KEEPSAKE_MISSING', { admissionId: stored.admissionId }, { once: true });
    }
    return refuse(stored.reason);
  }
  if (!(await artworkVerified(config))) return refuse('artwork_unverified');
  const current = await currentDeployment(config, { storedOnly: !live });
  if (!current.ok) return refuse(current.reason);
  return { ok: true, config, admissionId: stored.admissionId, deployment: current.deployment };
}

/** The database's checks once more, inside the transaction that creates the request. */
export async function stillEligibleInside(
  tx: Db,
  guest: Pick<GuestWithEvent, 'id' | 'eventId'>,
  admissionId: string
): Promise<{ ok: true } | { ok: false; reason: NftReason }> {
  const stored = await storedChecks(tx, guest);
  if (!stored.ok) return refuse(stored.reason);
  return stored.admissionId === admissionId ? { ok: true } : refuse('not_admitted');
}

/**
 * `pause`: nothing is reserved, signed or sent now, outcomes are still read.
 * `denied`: the organizer refused the admission.
 */
export type Permission = 'yes' | 'pause' | 'denied';

/**
 * Read before a transaction is prepared, again in the transaction that reserves
 * it, and again in the last gate before every signature. The last two pass
 * their own transaction as `db`, so that all of this is read after the request's
 * row is locked and on the same connection.
 *
 * In this order: admission, pilot row, event, dispute, and then the settings
 * (the switch and the keys), which can change while the reads run. The request
 * brings its deployment along instead of having it read here: in those two
 * transactions it was loaded after the lock, and whoever retires a deployment
 * has to lock its open requests as well before that can be committed.
 */
export async function maySign(
  mint: Pick<TicketNftMint, 'admissionId' | 'eventId'> & { deployment: TicketNftDeployment },
  db: Db = nftDb()
): Promise<Permission> {
  const admission = await db.ticketAdmission.findUnique({
    where: { id: mint.admissionId },
    select: { guestId: true, eventId: true },
  });
  if (!admission || admission.eventId !== mint.eventId) return 'pause';
  if (!(await pilotEvent(db, mint.eventId, admission.guestId))) return 'pause';
  const dispute = await db.ticketDispute.findUnique({ where: { admissionId: mint.admissionId }, select: { state: true } });
  if (dispute?.state === 'HOLD') return 'pause';

  const { deployment } = mint;
  const config = nftConfig();
  if (!config.on || !config.canSign || deployment.state !== 'ACTIVE' || !isConfigured(config, deployment)) return 'pause';
  return dispute?.state === 'DENY' ? 'denied' : 'yes';
}
