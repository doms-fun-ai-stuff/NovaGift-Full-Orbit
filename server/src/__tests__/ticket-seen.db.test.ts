import './setup';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

// Cancel and Reissue act on the guest that the host saw, or on nobody: through the real route on a real PostgreSQL database.
// Gate: RUN_DB_TESTS=true with DATABASE_URL pointing at a disposable, migrated database.
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
const OWNER = 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG';

vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});
vi.mock('../config/env.js', () => ({ env: { APP_BASE_URL: 'http://localhost:5173', QR_BASE_URL: 'http://localhost:5173', POSTER_SIGNING_KEY: 'ticket-seen-db-test' } }));
const mail = vi.hoisted(() => ({ sendEmail: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/email.js', () => mail);
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: any, _res: unknown, next: () => void) => {
    req.auth = { wallet: 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG' };
    next();
  },
}));

vi.stubEnv('TICKET_EVENTS', '1');

const HOUR = 3_600_000;
let prisma: PrismaClient;
let app: express.Express;

type State = { status: 'INVITED' | 'CONFIRMED' | 'DECLINED' | 'CANCELLED'; checkedInAt?: Date };

async function guestWho(now: State) {
  const event = await prisma.ticketEvent.create({
    data: {
      ownerWallet: OWNER, requestId: randomUUID(), fingerprint: 'x', name: 'Seen', venue: 'Hall', timeZone: 'America/Toronto', capacity: 5,
      startsAt: new Date(Date.now() - HOUR), endsAt: new Date(Date.now() + 5 * HOUR), rsvpUntil: new Date(Date.now() + HOUR),
      guests: { create: { name: 'Ana', email: 'ana@example.com', ...now } },
    },
    include: { guests: true },
  });
  const [guest] = event.guests;
  const invite = await prisma.ticketInvite.count({ where: { guestId: guest.id } });
  mail.sendEmail.mockClear();
  return {
    press: (action: string, body: object) => request(app).post(`/api/tickets/events/${event.id}/guests/${guest.id}/${action}`).send(body),
    untouched: async () => {
      expect(await prisma.ticketGuest.findUniqueOrThrow({ where: { id: guest.id } })).toEqual(guest);
      expect(await prisma.ticketInvite.count({ where: { guestId: guest.id } })).toBe(invite);
      expect(await prisma.ticketAudit.count({ where: { eventId: event.id } })).toBe(0);
      expect(mail.sendEmail).not.toHaveBeenCalled();
    },
    now: () => prisma.ticketGuest.findUniqueOrThrow({ where: { id: guest.id } }),
  };
}

describe.skipIf(!RUN_DB_TESTS)('a press on the guest list acts on the guest that the host saw', () => {
  beforeAll(async () => {
    ({ prisma } = await import('../db/client.js'));
    app = express().use(express.json()).use('/api/tickets', (await import('../routes/tickets.js')).default);
  });
  afterAll(() => prisma.$disconnect());

  const confirmed = { status: 'CONFIRMED', checkedIn: false };
  it.each([
    ['cancel', confirmed, { status: 'DECLINED' }],
    ['cancel', { status: 'INVITED', checkedIn: false }, { status: 'CONFIRMED' }],
    ['cancel', confirmed, { status: 'CONFIRMED', checkedInAt: new Date() }],
    ['reissue', confirmed, { status: 'DECLINED' }],
    ['reissue', confirmed, { status: 'CONFIRMED', checkedInAt: new Date() }],
    ['reissue', confirmed, { status: 'CANCELLED' }],
  ] as [string, object, State][])('%s, seen as %o, and the guest is %o: refused, and nothing is changed or sent', async (action, seen, now) => {
    const guest = await guestWho(now);
    const answer = await guest.press(action, { seen });
    expect([answer.status, answer.body.error]).toEqual([409, 'roster_changed']);
    await guest.untouched();
  });

  it('goes through when the guest is as the host saw them', async () => {
    const one = await guestWho({ status: 'CONFIRMED' });
    expect((await one.press('reissue', { seen: confirmed })).status).toBe(200);
    expect((await one.press('cancel', { seen: confirmed })).status).toBe(200);
    expect((await one.now()).status).toBe('CANCELLED');
    expect(mail.sendEmail).toHaveBeenCalledTimes(2);
  });

  it('a second cancel stays an answer and no error, whatever the list showed', async () => {
    const guest = await guestWho({ status: 'CANCELLED' });
    expect((await guest.press('cancel', { seen: confirmed })).status).toBe(200);
    await guest.untouched();
  });

  it('a caller that sends nothing is answered as before, also about a guest who was admitted', async () => {
    expect((await (await guestWho({ status: 'DECLINED' })).press('cancel', {})).status).toBe(200);
    const inside = await guestWho({ status: 'CONFIRMED', checkedInAt: new Date() });
    expect((await inside.press('cancel', {})).body.error).toBe('already_checked_in');
  });

  it.each([{ seen: { status: 'CONFIRMED' } }, { seen: null }, { seen: { status: 'confirmed', checkedIn: false } }])('refuses %o, which protects nobody', async (body) => {
    const guest = await guestWho({ status: 'CONFIRMED' });
    expect((await guest.press('cancel', body)).status).toBe(400);
    await guest.untouched();
  });
});
