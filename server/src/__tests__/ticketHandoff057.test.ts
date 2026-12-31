/** Ticket mail can complete after another host commits a change. Route handlers only, in memory. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import express, { type NextFunction, type Request, type Response } from 'express';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import tickets from '../routes/tickets.js';

const sim = vi.hoisted(() => ({ db: {}, host: 'fixture-owner', mail: vi.fn(), look: vi.fn(async () => {}), at: '2032-03-10T21:42:00.000Z' }));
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
      return eventStatus==='OPEN'&&roster[0].status==='CONFIRMED'&&!actions.includes('revoke') ? { id:'fixture' } : null;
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
  sim.mail.mockReset();
  sim.look.mockReset();
  roster = [guest()];
  actions = [];
  eventStatus = 'OPEN';
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const seen = { seen: { status: 'CONFIRMED',checkedIn:false } };
const cancel = () => request(path + '/guests/g1/cancel', seen);

// The optional calendar read actually returns null here, correctly seeing that the ticket is gone.
it.each(['cancelled guest','cancelled event','replacement'] as const)('a superseded resend must not be handed to mail after %s',async target=>{
  let go!:()=>void,looking!:()=>void;
  const began=new Promise<void>(resolve=>{looking=resolve});
  sim.look.mockImplementationOnce(()=>{looking();return new Promise<void>(resolve=>{go=resolve})});
  const resend = request(path+'/guests/g1/resend',{});
  await began;
  const change=target==='cancelled guest'?await cancel():target==='cancelled event'?await request(path+'/cancel',{reason:'snow'}):await request(path+'/guests/g1/reissue',seen);
  expect(change.status).toBe(200);
  expect(sim.mail).toHaveBeenCalledTimes(1);
  go();
  const old=await resend;
  const messages=sim.mail.mock.calls.map(([m])=>({subject:m.subject,ready:m.text.includes('Your ticket is ready'),claimsQR:m.text.includes('Open your ticket to see your entry QR code'),calendar:m.text.includes('calendar.google.com')}));
  console.log('HANDOFF057',target,JSON.stringify({eventStatus,guest:roster[0].status,change:change.status,old:old.body,messages}));
  expect(messages).toHaveLength(1);
});
it('a live current resend still sends a real ticket with the calendar link',async()=>{
 const sent=await request(path+'/guests/g1/resend',{});
 expect(sent.body.delivery).toBe('SENT');
 expect(sim.mail.mock.calls).toHaveLength(1);
 expect(sim.mail.mock.calls[0][0].text).toContain('calendar.google.com');
});
