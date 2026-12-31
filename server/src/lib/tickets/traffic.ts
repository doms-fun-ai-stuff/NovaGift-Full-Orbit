// Look up only the principal needed for quota accounting. This never grants
// access. The original owner check, session check and transactional device
// validation still run on every request, including after a concurrent revoke.
import type { Request } from 'express';
import type { TicketLane } from '../../middlewares/ticketTraffic.js';
import { prisma } from '../../db/client.js';
import { now } from '../clock.js';
import { verifySession } from '../jwt.js';
import { binding, deviceToken, hashSecret } from './credentials.js';

export async function ticketPrincipal(req: Request, lane: TicketLane): Promise<string | null> {
  if (lane === 'organizer' || lane === 'roster') {
    const id = req.path.split('/')[4];
    let sub: string;
    try {
      sub = verifySession(req.headers.authorization!.slice(7)).sub;
    } catch {
      return null;
    }
    if (!sub || !id) return null;
    const event = await prisma.ticketEvent.findUnique({ where: { id }, select: { ownerWallet: true } });
    return event?.ownerWallet === sub ? sub : null;
  }
  if (lane === 'guest' && req.body?.session === undefined) {
    const device = deviceToken(req.headers.cookie);
    if (!device) return null;
    const saved = await prisma.ticketSession.findFirst({
      where: { walletHash: binding(device), revokedAt: null, expiresAt: { gt: new Date() } },
      select: { guestId: true }, orderBy: { createdAt: 'desc' },
    });
    return saved?.guestId ?? null;
  }
  const hash = hashSecret(req.body.session);
  if (lane === 'guest') {
    const entry = await prisma.ticketSession.findUnique({
      where: { tokenHash: hash }, select: { guestId: true, revokedAt: true, expiresAt: true },
    });
    return entry && !entry.revokedAt && entry.expiresAt.getTime() > Date.now() ? entry.guestId : null;
  }
  const device = await prisma.ticketDevice.findUnique({
    where: { sessionHash: hash }, select: { id: true, pairedAt: true, revokedAt: true, expiresAt: true },
  });
  return device?.pairedAt && !device.revokedAt && device.expiresAt > now() ? device.id : null;
}
