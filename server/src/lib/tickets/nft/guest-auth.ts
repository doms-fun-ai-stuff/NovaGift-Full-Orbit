/**
 * Who is the guest behind a "Save as NFT" call.
 *
 * The rule for reading is the wallet list's own (POST /guest/wallet in
 * routes/tickets.ts), copied here because that file is not touched: the guest of
 * a valid session, plus the guests of unrevoked, unexpired sessions this browser
 * remembers with the same email as the holder. Doing anything needs more: the
 * guest's own live session. A remembered device alone never counts as one, and
 * neither does the QR entry code.
 */
import type { TicketEvent, TicketGuest } from '@prisma/client';
import { now } from '../../clock.js';
import { TicketRefused, eventStatus, type Db } from '../core.js';
import { binding, deviceToken, hashSecret, isTokenShape } from '../credentials.js';
import { nftDb } from './db.js';

export type GuestWithEvent = TicketGuest & { event: TicketEvent };

/** `live`: the request carried a valid session of this very guest; sessionId is that TicketSession's id, not its token. */
export type NftGuest = { guest: GuestWithEvent; live: true; sessionId: string } | { guest: GuestWithEvent; live: false; sessionId: null };

export const SESSION_ENDED = () =>
  new TicketRefused(
    401,
    'session_ended',
    'This ticket page is no longer signed in. Open the newest email link you received, or ask for a new link with your email address.'
  );
const SESSION_REQUIRED = () =>
  new TicketRefused(401, 'session_required', 'Open this ticket from your own link to save it as an NFT.');

async function sessionRow(db: Db, session: string) {
  if (!isTokenShape(session)) throw SESSION_ENDED();
  const row = await db.ticketSession.findUnique({
    where: { tokenHash: hashSecret(session) },
    include: { guest: { include: { event: true } } },
  });
  if (!row || row.revokedAt || row.expiresAt.getTime() <= Date.now()) throw SESSION_ENDED();
  return row;
}

/** The guest with this edition among those the caller may see, or session_ended. Reads only, in one snapshot. */
export async function guestForEdition(input: { session?: string; cookie?: string; edition: string }): Promise<NftGuest> {
  const edition = input.edition.toLowerCase();
  const device = deviceToken(input.cookie);
  return nftDb().$transaction(
    async (tx): Promise<NftGuest> => {
      const active = input.session !== undefined ? await sessionRow(tx, input.session) : null;
      const saved = device
        ? await tx.ticketSession.findMany({
            where: { walletHash: binding(device), revokedAt: null, expiresAt: { gt: new Date() } },
            select: { guest: { include: { event: true } } },
            orderBy: { createdAt: 'desc' },
          })
        : [];
      const holder = active?.guest.email ?? saved[0]?.guest.email;
      const members: GuestWithEvent[] = [
        ...(active ? [active.guest] : []),
        ...saved.map((row) => row.guest).filter((g) => g.email === holder),
      ];
      const at = now();
      const guest = members.find(
        (g) => g.edition === edition && g.status === 'CONFIRMED' && (g.checkedInAt !== null || eventStatus(g.event, at) === 'OPEN')
      );
      if (!guest) throw SESSION_ENDED();
      return active && active.guestId === guest.id
        ? { guest, live: true, sessionId: active.id }
        : { guest, live: false, sessionId: null };
    },
    { isolationLevel: 'RepeatableRead' }
  );
}

/** The guest's own live session, needed for everything beyond reading the stored status. */
export function liveSession(found: NftGuest): string {
  if (!found.live) throw SESSION_REQUIRED();
  return found.sessionId;
}
