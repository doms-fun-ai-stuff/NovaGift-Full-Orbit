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
vi.mock('../lib/tickets/emails.js', () => ({
  renderEventCancelledEmail: () => ({ subject: 'event cancelled', html: '', text: '' }),
  renderGuestCancelledEmail: () => ({ subject: 'guest cancelled', html: '', text: '' }),
  renderLinkEmail: () => ({ subject: 'link', html: '', text: '' }),
}));
vi.mock('../lib/studio-emails.js', () => ({ formatEventTime: () => '21:42 UTC' }));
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
      return { id: 'fixture' };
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
  roster = [guest()];
  actions = [];
  eventStatus = 'OPEN';
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const cancel = () => request(path + '/guests/g1/cancel', {});
function holdFirstMail() {
  let started!: () => void, finish!: (ok: boolean) => void;
  const began = new Promise<void>((resolve) => {
    started = resolve;
  });
  const held = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  sim.mail.mockImplementationOnce(async () => {
    started();
    if (!(await held)) throw Error('fixture delivery refused');
  });
  return { began, finish };
}
it.each(['SENT', 'FAILED'])(
  'repeating a cancellation while its mail is pending does not report the previous %s',
  async (previous) => {
    roster[0].delivery = previous;
    const { began, finish } = holdFirstMail();
    const first = cancel();
    await began;
    const repeated = await cancel();
    finish(previous === 'FAILED');
    const actual = await first;
    expect(sim.mail.mock.calls.map(([msg]) => msg.subject)).toEqual(['guest cancelled']);
    expect(actions).toEqual(['CANCELLED']);
    expect(actual.body.delivery).toBe(previous === 'SENT' ? 'FAILED' : 'SENT');
    expect(['SENT', 'FAILED']).not.toContain(repeated.body.delivery);
  }
);
it.each(['guest', 'event', 'reissue'] as const)(
  'a late success for an earlier resend must not hide a failed %s message',
  async (target) => {
    const { began, finish } = holdFirstMail();
    sim.mail.mockRejectedValueOnce(Error('second message refused'));
    const old = request(path + '/guests/g1/resend', {});
    await began;
    const newer =
      target === 'event'
        ? await request(path + '/cancel', { reason: 'weather' })
        : target === 'guest'
          ? await cancel()
          : await request(path + '/guests/g1/reissue', {});
    const before = await request();
    finish(true);
    const sent = await old;
    const after = await request();
    const repeated = target === 'guest' ? await cancel() : undefined;
    expect([newer.status, before.status, sent.status, after.status]).toEqual([200, 200, 200, 200]);
    expect(sim.mail.mock.calls.map(([m]) => m.subject)).toEqual(['link', target === 'reissue' ? 'link' : target + ' cancelled']);
    expect(before.body.guests?.[0].delivery).toBe('FAILED');
    expect(sent.body.delivery).toBe('SENT');
    expect(after.body.guests?.[0].delivery).toBe('FAILED');
    if (repeated) expect(repeated.body.delivery).not.toBe('SENT');
  }
);
it('the invitation commit checks a newly duplicated row again before writing or sending', async () => {
  const rows = [{ name: 'Reader 1', email: 'READER1@example.test' }];
  roster = [];
  const preview = await request(path + '/invite', { rows, confirmed: true, preview: true });
  roster = [guest()];
  const commit = await request(path + '/invite', { rows, confirmed: true, preview: false });
  const result = {
    preview: preview.body.rows?.[0].status,
    commit: commit.body.rows?.[0].status,
    created: commit.body.created,
    mails: sim.mail.mock.calls.length,
  };
  expect([preview.status, commit.status]).toEqual([200, 200]);
  expect(result).toEqual({ preview: 'valid', commit: 'duplicate', created: 0, mails: 0 });
});
it('a single confirmed ticket is cancelled once and its actual mail outcome is reported', async () => {
  sim.mail.mockRejectedValueOnce(Error('fixture delivery refused'));
  const one = await cancel(),
    two = await cancel();
  expect(actions).toEqual(['CANCELLED']);
  expect([one.body.delivery, two.body.delivery]).toEqual(['FAILED', 'FAILED']);
  expect(sim.mail).toHaveBeenCalledTimes(1);
});

it('a resend that is still looking up its calendar link when the guest is cancelled is not sent any more', async () => {
  let go!: () => void;
  let looking!: () => void;
  const began = new Promise<void>((resolve) => (looking = resolve));
  sim.look.mockImplementationOnce(() => {
    looking();
    return new Promise<void>((resolve) => (go = resolve));
  });
  const old = request(path + '/guests/g1/resend', {});
  await began;
  sim.mail.mockRejectedValueOnce(Error('fixture delivery refused'));
  expect((await cancel()).body.delivery).toBe('FAILED');
  go();
  expect((await old).body.delivery).toBe('FAILED');
  expect((await request()).body.guests?.[0].delivery).toBe('FAILED');
});
