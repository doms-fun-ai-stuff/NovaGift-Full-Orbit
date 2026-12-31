/**
 * Pass expiry.
 *
 * A Save My Spot pass or a STANDARD gift holds money (and a pass may hold a
 * ticket) until it is redeemed or expires. Expiry must not wait for someone to
 * open Studio, so the scheduler sweeps every pass on each tick, and the routes
 * sweep the project they are about to read or spend from with the same code.
 * Ending a pass returns its money to available (it no longer counts as held),
 * hands its ticket back, and marks a linked recipient EXPIRED.
 */
import { prisma } from '../db/client.js';
import type { Db } from './funding.js';

type Scope = { projectId?: string };

/** Hands back every ticket still held by an ended pass, and unbinds the pass so the ticket can be saved again. */
async function releaseEndedPassTickets(tx: Db, scope: Scope): Promise<void> {
  await tx.qrCode.updateMany({
    where: { status: 'RESERVED', claimPass: { is: { ...scope, status: 'EXPIRED' } } },
    data: { status: 'ACTIVE' },
  });
  await tx.claimPass.updateMany({
    where: { ...scope, status: 'EXPIRED', qrCodeId: { not: null } },
    data: { qrCodeId: null },
  });
}

/** A gift whose pass has ended is shown, and stored, as expired. */
async function expireRecipientsOfEndedPasses(tx: Db, scope: Scope): Promise<void> {
  await tx.recipient.updateMany({
    where: { status: 'ISSUED', claimPass: { is: { ...scope, status: 'EXPIRED' } } },
    data: { status: 'EXPIRED' },
  });
}

/**
 * Expires ISSUED passes whose time is up, in the caller's transaction, for one
 * project or (without projectId) for all. Returns how many expired. Released
 * tickets are healed on every call, so one left behind earlier is fixed too.
 */
export async function expirePasses(tx: Db, at: Date, projectId?: string): Promise<number> {
  const scope: Scope = projectId ? { projectId } : {};
  const expired = await tx.claimPass.updateMany({
    where: { ...scope, status: 'ISSUED', expiresAt: { lt: at } },
    data: { status: 'EXPIRED' },
  });
  if (expired.count > 0) await expireRecipientsOfEndedPasses(tx, scope);
  await releaseEndedPassTickets(tx, scope);
  return expired.count;
}

/**
 * Ends one pass now (a host revoke), with the same effects as expiry. Returns
 * false, changing nothing, when the pass was no longer ISSUED (for example a
 * redeem committed between the caller's read and this update).
 */
export async function endPass(tx: Db, passId: string, projectId: string): Promise<boolean> {
  // Only a pass still waiting to be collected ends. Postgres re-checks the status on the
  // latest committed row, so a redeem that committed first wins and nothing changes.
  const ended = await tx.claimPass.updateMany({ where: { id: passId, status: 'ISSUED' }, data: { status: 'EXPIRED' } });
  if (ended.count === 0) return false;
  await expireRecipientsOfEndedPasses(tx, { projectId });
  await releaseEndedPassTickets(tx, { projectId });
  return true;
}

/** The scheduler's sweep over every project, in one transaction. */
export async function expireStalePasses(now: Date): Promise<number> {
  return prisma.$transaction((tx) => expirePasses(tx, now));
}
