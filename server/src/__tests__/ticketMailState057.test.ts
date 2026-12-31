/** Ticket mail can complete after another host commits a change. Route handlers only, in memory. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import express, { type NextFunction, type Request, type Response } from 'express';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import tickets from '../routes/tickets.js';

const sim = vi.hoisted(() => ({
  db: {},
  host: 'fixture-owner',
  mail: vi.fn(),
  look: vi.fn(async () => {}),
  at: '2032-03-10T21:42:00.000Z',
}));
vi.mock('../db/client.js', () => ({ prisma: sim.db }));
vi.mock('../lib/clock.js', () => ({ now: () => new Date(sim.at) }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    Object.assign(req, { auth: { wallet: sim.host } });
    next();
  },
}));
vi.mock('../config/env.js', () => ({ env: { QR_BASE_URL: 'https://example.test' } }));
vi.mock('../lib/log.js', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('../lib/email.js', () => ({ sendEmail: sim.mail }));
vi.mock('../lib/tickets/credentials.js', () => ({
  REVOKED_ENTRY: { entrySalt: null, entryCodeHash: null },
  newToken: () => 'fixture',
  hashSecret: () => 'fixture',
  issueEntry: () => ({ entrySalt: 'next-fixture', entryCodeHash: 'next-fixture' }),
  WALLET_COOKIE: 'fixture',
}));
vi.mock('../routes/ticketDoor.js', () => ({ default: (_req: Request, _res: Response, next: NextFunction) => next() }));

const event = {
  id: 'evt-a',
  ownerWallet: 'fixture-owner',
  name: 'Book Night',
  venue: 'Hall',
  timeZone: 'UTC',
  capacity: 500,
  identityCheck: false,
  status: 'OPEN',
  startsAt: new Date('2032-03-10T21:00:00Z'),
  endsAt: new Date('2032-03-10T23:00:00Z'),
  rsvpUntil: new Date('2032-03-10T20:00:00Z'),
};
const guest = (i = 1, status = 'CONFIRMED', here = false) => ({
  id: 'g' + i,
  eventId: event.id,
  name: 'Reader ' + i,
  email: 'reader' + i + '@example.test',
  status,
  delivery: 'SENT',
  checkedInAt: here ? new Date('2032-03-10T21:40:00Z') : null,
  createdAt: new Date('2032-02-01T12:30:00Z'),
});
type Guest = ReturnType<typeof guest>;
let roster: Guest[];
let eventStatus: string;
let actions: string[];
let save = async (_delivery: string) => {};
const db = {
  ticketEvent: {
    findUnique: async () => ({ ...event, status: eventStatus }),
    update: async ({ data }: { data: { status: string } }) => {
      eventStatus = data.status;
      return { ...event, ...data };
    },
  },
  ticketGuest: {
    findMany: async () => roster.map((g) => ({ ...g })),
    updateMany: async () => ({ count: roster.length }),
    findFirst: async () => roster[0],
    count: async () => roster.length,
    groupBy: async () =>
      [...new Set(roster.map((g) => g.status))].map((status) => ({
        eventId: event.id,
        status,
        _count: { _all: roster.filter((g) => g.status === status).length },
      })),
    update: async ({ data }: { data: Partial<Guest> }) => {
      if (data.delivery) await save(data.delivery);
      if (data.status) actions.push(data.status);
      roster[0] = { ...roster[0], ...data };
      return roster[0];
    },
  },
  ticketAdmission: {
    groupBy: async () => [{ eventId: event.id, _count: { _all: roster.filter((g) => !!g.checkedInAt).length } }],
  },
  ticketSession: {
    updateMany: async () => {
      actions.push('revoke');
      return { count: 1 };
    },
  },
  ticketInvite: {
    // A link's number is the count of actions at its making: a later 'revoke' ends it.
    findUnique: async ({ where }: { where: { id: string } }) => ({ revokedAt: actions.slice(Number(where.id.replace(/\D/g, ''))).includes('revoke') ? new Date() : null, guest: { status: roster[0].status, event: { status: eventStatus } } }),
    create: async () => {
      actions.push('invite');
      return { id: 'fixture' + actions.length };
    },
    count: async () => 0,
    findFirst: async () => {
      await sim.look();
      return eventStatus === 'OPEN' && roster[0].status === 'CONFIRMED' && !roster[0].checkedInAt && !actions.includes('revoke')
        ? { id: 'fixture' }
        : null;
    },
    updateMany: async () => ({ count: 1 }),
  },
  ticketAudit: { create: async () => ({}) },
  $queryRaw: async () => [{ id: event.id }],
  $transaction: async (fn: (tx: typeof sim.db) => Promise<unknown>) => fn(sim.db),
};
Object.assign(sim.db, db);
const app = express().use('/api/tickets', tickets);
const path = '/api/tickets/events/evt-a';
type Result = {
  status: number;
  retry: number;
  body: {
    error?: string;
    delivery?: string;
    created?: number;
    serverTime?: string;
    asOf?: string;
    event?: { status?: string; checkedIn: number; registered: number; invited: number };
    guests?: Guest[];
    rows?: Array<{ status: string; reason?: string }>;
  };
};
function request(url = path, payload?: object, handler = app): Promise<Result> {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    Object.defineProperty(socket, 'remoteAddress', { value: '192.0.2.52' });
    const req = new IncomingMessage(socket);
    Object.assign(req, {
      method: payload ? 'POST' : 'GET',
      url,
      body: payload,
      headers: { host: 'localhost', authorization: 'Bearer fixture' },
    });
    req.push(null);
    const res = new ServerResponse(req);
    res.end = ((part?: Buffer | string) => {
      try {
        const text = part?.toString() ?? '';
        resolve({
          status: res.statusCode,
          retry: Number(res.getHeader('retry-after') ?? 0),
          body: text.startsWith('{') ? JSON.parse(text) : {},
        });
      } catch (err) {
        reject(err);
      }
      return res;
    }) as typeof res.end;
    handler(req, res);
  });
}
beforeEach(() => {
  vi.stubEnv('TICKET_EVENTS', '1');
  sim.host = event.ownerWallet;
  save = async () => {};
  sim.mail.mockReset();
  sim.look.mockReset();
  roster = [guest()];
  actions = [];
  eventStatus = 'OPEN';
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const seen = { seen: { status: 'CONFIRMED', checkedIn: false } };
const cancel = () => request(path + '/guests/g1/cancel', seen);

// No timing race is needed for these. The clock is after RSVP, during the event.
it.each(['admitted', 'invited', 'declined'] as const)(
  'a resend to %s makes no promise about unavailable actions',
  async (mode) => {
    roster = [guest(1, mode === 'admitted' ? 'CONFIRMED' : mode.toUpperCase(), mode === 'admitted')];
    const result = await request(path + '/guests/g1/resend', {});
    expect(result.status).toBe(200);
    expect(sim.mail).toHaveBeenCalledTimes(1);
    const { text, html } = sim.mail.mock.calls[0][0];
    const claims = {
      qr: text.includes('see your entry QR code'),
      reply: text.includes('to accept or decline'),
      preview: html.includes('Reply from this email.'),
      calendar: text.includes('calendar.google.com'),
    };
    console.log(
      'READY057',
      mode,
      JSON.stringify({
        status: roster[0].status,
        checkedInAt: roster[0].checkedInAt,
        at: sim.at,
        cutoff: event.rsvpUntil,
        ...claims,
      })
    );
    expect(claims).toEqual({ qr: false, reply: false, preview: false, calendar: false });
  }
);

// Distinguish delaying the delivery write from delaying the mail provider.
it('a persistence failure cannot turn a failed cancellation into a successful repeat', async () => {
  roster[0].delivery = 'SENT';
  sim.mail.mockRejectedValueOnce(Error('fixture cancellation delivery failure'));
  save = async (state) => {
    if (state !== 'PENDING') throw Error('fixture delivery write failed');
  };
  const first = await cancel();
  const second = await cancel();
  console.log(
    'SAVE057 write refused',
    JSON.stringify({ first: first.body, second: second.body, mails: sim.mail.mock.calls.length })
  );
  expect(first.body.delivery).toBe('FAILED');
  expect(sim.mail).toHaveBeenCalledTimes(1);
  expect(second.body.delivery).not.toBe('SENT');
});
