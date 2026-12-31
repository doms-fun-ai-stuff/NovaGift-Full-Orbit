/** Ticket mail can complete after another host commits a change. Route handlers only, in memory. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import express, { type NextFunction, type Request, type Response } from 'express';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import tickets from '../routes/tickets.js';

const sim = vi.hoisted(() => ({
  db: {},
  serial: 0,
  commit: vi.fn(async () => {}),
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
  newToken: () => 'fixture-' + String(++sim.serial).padStart(35, '0'),
  isTokenShape: (token: string) => token.startsWith('fixture-'),
  hashSecret: (s: string) => 'fixture-ref-' + s,
  entryCode: () => 'fixture-entry',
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
  startsAt: new Date('2032-03-10T22:00:00Z'),
  endsAt: new Date('2032-03-10T23:00:00Z'),
  rsvpUntil: new Date('2032-03-10T21:55:00Z'),
};
const guest = (i = 1, status = 'CONFIRMED', here = false) => ({
  id: 'g' + i,
  eventId: event.id,
  name: 'Reader ' + i,
  email: 'reader' + i + '@example.test',
  status,
  delivery: 'SENT',
  entrySalt: status === 'CONFIRMED' ? 'fixture' : null,
  checkedInAt: here ? new Date('2032-03-10T21:40:00Z') : null,
  createdAt: new Date('2032-02-01T12:30:00Z'),
});

type Guest = ReturnType<typeof guest>;
type Link = {
  id: string;
  guestId: string;
  tokenHash: string;
  purpose: string;
  revokedAt: Date | null;
  usedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
};
const ref = (s: string) => 'fixture-ref-' + s;
let roster: Guest[],
  links: Link[],
  eventStatus: string,
  writes: string[],
  sent: string[],
  sessions: Map<string, string>,
  rejectNext: boolean;
const withEvent = (g: Guest) => ({ ...g, event: { ...event, status: eventStatus } });
function insert(data: Pick<Link, 'guestId' | 'tokenHash' | 'purpose' | 'expiresAt'> & { id?: string }) {
  const row = { revokedAt: null, usedAt: null, createdAt: new Date(), id: 'row-' + (links.length + 1), ...data };
  links.push(row);
  return { ...row };
}
const db = {
  ticketEvent: {
    findUnique: async () => ({ ...event, status: eventStatus }),
    update: async ({ data }: { data: { status: string } }) => {
      eventStatus = data.status;
      return { ...event, ...data };
    },
  },
  ticketGuest: {
    findUnique: async ({ where }: { where: { id?: string; eventId_email?: { eventId: string; email: string } } }) => {
      const g = roster.find(
        (p) => p.id === where.id || (p.eventId === where.eventId_email?.eventId && p.email === where.eventId_email.email)
      );
      return g ? withEvent(g) : null;
    },
    createMany: async ({ data }: { data: Guest[] }) => {
      for (const g of data) roster.push({ ...guest(), ...g });
      return { count: data.length };
    },
    findFirst: async ({ where }: { where: { id: string } }) => roster.find((p) => p.id === where.id),
    count: async () => roster.filter((g) => g.status === 'CONFIRMED').length,
    findMany: async () => roster.map((g) => ({ ...g })),
    groupBy: async () =>
      [...new Set(roster.map((g) => g.status))].map((status) => ({
        eventId: event.id,
        status,
        _count: { _all: roster.filter((g) => g.status === status).length },
      })),
    update: async ({ where, data }: { where: { id: string }; data: Partial<Guest> }) => {
      const i = roster.findIndex((row) => row.id === where.id);
      if (i < 0) throw Error('no guest');
      if (data.delivery) writes.push(data.delivery);
      roster[i] = { ...roster[i], ...data };
      return withEvent(roster[i]);
    },
    updateMany: async ({ data }: { data: Partial<Guest> }) => {
      roster = roster.map((g) => ({ ...g, ...data }));
      return { count: roster.length };
    },
  },
  ticketInvite: {
    create: async ({ data }: { data: Link }) => insert(data),
    createMany: async ({ data }: { data: Link[] }) => {
      for (const g of data) insert(g);
      return { count: data.length };
    },
    findMany: async () => links.filter((g) => g.purpose === 'RECOVERY'),
    count: async () => links.filter((g) => g.purpose === 'RESEND' || g.purpose === 'REISSUE').length,
    findFirst: async ({ where }: { where: { id: string; guestId: string } }) => {
      await sim.look();
      const g = roster.find((r) => r.id === where.guestId);
      return eventStatus === 'OPEN' && g?.status === 'CONFIRMED' && g.entrySalt && !g.checkedInAt
        ? (links.find((r) => r.id === where.id && r.guestId === g.id && !r.usedAt && !r.revokedAt) ?? null)
        : null;
    },
    findUnique: async ({ where }: { where: { id?: string; tokenHash?: string } }) => {
      const row = links.find((r) => (where.id ? r.id === where.id : r.tokenHash === where.tokenHash));
      if (!row) return null;
      return { ...row, guest: withEvent(roster.find((r) => r.id === row.guestId)!) };
    },
    updateMany: async ({ where, data }: { where: Partial<Link>; data: Partial<Link> }) => {
      let count = 0;
      for (const row of links) {
        if (Object.entries(where).every(([k, v]) => row[k as keyof Link] === v)) {
          Object.assign(row, data);
          count++;
        }
      }
      return { count };
    },
  },
  ticketSession: {
    create: async ({ data }: { data: { tokenHash: string; guestId: string } }) => {
      sessions.set(data.tokenHash, data.guestId);
      return data;
    },
    updateMany: async () => {
      const count = sessions.size;
      sessions.clear();
      return { count };
    },
    findUnique: async ({ where }: { where: { tokenHash: string } }) => {
      const g = roster.find((r) => r.id === sessions.get(where.tokenHash));
      return g ? { guest: withEvent(g), revokedAt: null, expiresAt: new Date(Date.now() + 60000) } : null;
    },
  },
  ticketAdmission: { groupBy: async () => [], findMany: async () => [] },
  ticketAudit: { create: async () => ({}) },
  $queryRaw: async () => [{ id: event.id }],
  // Tasks are manually ordered so that transaction bodies never run together.
  // The optional pause is after commit and release of the event lock, before its answer reaches the route.
  $transaction: async (fn: (tx: typeof sim.db) => Promise<unknown>) => {
    const result = await fn(sim.db);
    await sim.commit();
    return result;
  },
};
Object.assign(sim.db, db);
const app = express().use('/api/tickets', tickets);
const path = '/api/tickets/events/evt-a';
type Result = {
  status: number;
  retry: number;
  body: {
    session?: string;
    guest?: { status: string; code?: string | null };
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
  sim.look.mockReset();
  sim.commit.mockReset();
  sim.mail.mockReset();
  sim.serial = 0;
  roster = [guest()];
  eventStatus = 'OPEN';
  links = [];
  writes = [];
  sent = [];
  sessions = new Map();
  rejectNext = false;
  sim.mail.mockImplementation(async ({ text }: { text: string }) => {
    if (rejectNext) {
      rejectNext = false;
      throw Error('fixture refused');
    }
    const marker = text.match(/#(fixture-\d+)/)?.[1];
    if (marker) sent.push(marker);
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
});
function gate() {
  let notify!: () => void, release!: () => void;
  const started = new Promise<void>((r) => {
    notify = r;
  });
  const hold = new Promise<void>((r) => {
    release = r;
  });
  return {
    started,
    release,
    stop: () => {
      notify();
      return hold;
    },
  };
}
const act = (action: string) =>
  request(
    path + '/guests/' + roster[0].id + '/' + action,
    action === 'resend' ? {} : { seen: { status: roster[0].status, checkedIn: false } }
  );
const redeem = (marker: string) => request('/api/tickets/guest/open', { invite: marker });
const add = () =>
  request(path + '/invite', { rows: [{ name: 'Reader 1', email: 'reader1@example.test' }], confirmed: true, preview: false });
async function recover() {
  const r = await request('/api/tickets/guest/recover', { eventId: event.id, email: roster[0].email });
  expect(r.status).toBe(200);
  await new Promise<void>((r) => setImmediate(r));
}
async function report(label: string) {
  const list = await request();
  expect(list.status).toBe(200);
  const person = list.body.guests?.[0];
  const statuses = [];
  for (const marker of sent) {
    const answer = await redeem(marker);
    statuses.push([answer.status, answer.body.error || answer.body.guest?.status, !!answer.body.guest?.code]);
  }
  const result = {
    guest: person?.status,
    event: list.body.event?.status,
    list: person?.delivery,
    linkStates: links.map((l) => l.purpose + ':' + (l.revokedAt ? 'revoked' : l.usedAt ? 'used' : 'ready')),
    writes,
    opens: statuses,
    working: statuses.some((s) => s[0] === 200),
  };
  console.log('LINK058', label, JSON.stringify(result));
  return result;
}

// This is the same cancellation and reissue behavior observed from two real route calls.
// The database commits first, then its reply can wait behind another connection's reply.
it.each(['resend', 'invite', 'recover'] as const)(
  'a delayed %s commit reply cannot suppress the only valid replacement',
  async (kind) => {
    const older = gate(),
      replacement = gate();
    sim.commit.mockImplementationOnce(older.stop);
    if (kind === 'invite') roster = [];
    const a = kind === 'invite' ? add() : kind === 'resend' ? act('resend') : recover();
    await older.started;
    expect(links.map((l) => l.purpose)).toEqual([kind === 'recover' ? 'RECOVERY' : kind.toUpperCase()]);
    sim.look.mockImplementationOnce(replacement.stop);
    const b = act('reissue');
    await replacement.started;
    expect(links[0].revokedAt).toBeTruthy();
    older.release();
    await a;
    await new Promise<void>((r) => setImmediate(r));
    replacement.release();
    const answer = await b;
    expect(answer.status).toBe(200);
    console.log('REPLACEMENT058', kind, answer.body.delivery);
    const result = await report('delayed ' + kind);
    expect(result.guest).toBe('CONFIRMED');
    expect(result.list === 'SENT' && !result.working).toBe(false);
  }
);
it('one current reissue produces a link that opens once and returns a ticket', async () => {
  expect((await act('reissue')).body.delivery).toBe('SENT');
  const value = await report('control');
  expect(value.opens).toEqual([[200, 'CONFIRMED', true]]);
  expect((await redeem(sent[0])).status).toBe(410);
});
it.each(['both delivered', 'second failed'] as const)('two overlapping resends when the first has not gone, %s', async (mode) => {
  const held = gate();
  sim.look.mockImplementationOnce(held.stop);
  const old = act('resend');
  await held.started;
  rejectNext = mode === 'second failed';
  const fresh = await act('resend');
  held.release();
  await old;
  expect(fresh.status).toBe(200);
  const result = await report('resends ' + mode);
  // The first link is still good, so it goes out also when the second one's mail fails.
  expect(result.working).toBe(true);
  expect(result.list).toBe(mode === 'both delivered' ? 'SENT' : 'FAILED');
});
it.each([true, false])('recovery beside a confirmed invitation, recovery failure %s', async (refused) => {
  roster = [];
  const held = gate();
  sim.look.mockImplementationOnce(held.stop);
  const invitation = add();
  await held.started;
  rejectNext = refused;
  await recover();
  held.release();
  expect((await invitation).status).toBe(200);
  expect(links.map((l) => l.purpose)).toEqual(['INVITE', 'RECOVERY']);
  const result = await report('invitation-recovery ' + refused);
  expect(result.working).toBe(true);
  expect(result.list).toBe(refused ? 'FAILED' : 'SENT');
});
it.each(['guest', 'event'] as const)('cancel %s with its mail refused beside a resend', async (mode) => {
  const held = gate();
  sim.look.mockImplementationOnce(held.stop);
  const old = act('resend');
  await held.started;
  rejectNext = true;
  const action = mode === 'event' ? await request(path + '/cancel', { reason: 'snow' }) : await act('cancel');
  held.release();
  await old;
  expect(action.status).toBe(200);
  const r = await report('failed cancellation ' + mode);
  expect([r.list, r.working]).toEqual(['FAILED', false]);
});
it.each([true, false])('a reply of %s while resend is at the provider', async (accept) => {
  roster[0].status = 'INVITED';
  roster[0].entrySalt = null;
  const key = 'fixture-test-session';
  sessions.set(ref(key), roster[0].id);
  const held = gate(),
    normal = sim.mail.getMockImplementation()!;
  sim.mail.mockImplementationOnce(async (m) => {
    await held.stop();
    await normal(m);
  });
  const old = act('resend');
  await held.started;
  const r = await request('/api/tickets/guest/rsvp', { session: key, accept });
  held.release();
  await old;
  expect(r.status).toBe(200);
  const result = await report('reply ' + accept);
  expect(result.opens).toEqual([[200, accept ? 'CONFIRMED' : 'DECLINED', accept]]);
});
