import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import routes from '../routes/tickets.js';
import { newToken } from '../lib/tickets/credentials.js';
import { now } from '../lib/clock.js';
import { waitForAdmission } from '../lib/tickets/arrival.js';
import { sendEmail } from '../lib/email.js';

vi.mock('../config/env.js', () => ({
  env: { QR_BASE_URL: 'https://example.invalid', POSTER_SIGNING_KEY: 'fixture' },
}));
vi.mock('../db/client.js', () => ({
  get prisma() {
    return db;
  },
}));
vi.mock('../lib/clock.js', () => ({ now: vi.fn() }));
vi.mock('../lib/tickets/arrival.js', () => ({ waitForAdmission: vi.fn() }));
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock('../routes/ticketDoor.js', () => ({ default: express.Router() }));

// Exercise the guest router in memory. No listening socket, mailer or database.
function post(url: string, body: object, cookie?: string) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = {
      method: 'POST',
      url,
      body,
      auth: { wallet: 'host' },
      headers: { cookie },
      is: () => true,
      get: () => undefined,
    };
    let status = 200;
    const res = {
      status(code: number) {
        status = code;
        return this;
      },
      set() {
        return this;
      },
      json(data: unknown) {
        resolve({ status, body: data });
      },
    };
    routes(req as unknown as Request, res as unknown as Response, reject);
  });
}
const session = newToken();
const edition = '11111111-1111-4111-8111-111111111111';
const start = new Date('2036-12-29T01:00:00Z');
const entry = new Date('2036-12-29T01:00:15Z');
const expiresAt = new Date('2099-01-01T00:00:00Z');
function fixture() {
  return {
    id: 'guest',
    eventId: 'evening',
    edition,
    name: 'Maya',
    email: 'one@example.invalid',
    status: 'CONFIRMED',
    entrySalt: 'fixture',
    checkedInAt: null as Date | null,
    event: {
      id: 'evening',
      ownerWallet: 'host',
      capacity: 10,
      name: 'After Hours',
      venue: 'Hall',
      entrance: 'Advertised gate',
      timeZone: 'America/Toronto',
      status: 'OPEN',
      startsAt: start,
      endsAt: new Date('2036-12-29T04:00:00Z'),
      rsvpUntil: start,
      identityCheck: false,
    },
  };
}
let guest = fixture();
const db = {
  $transaction: async (run: (tx: unknown) => unknown) => run(db),
  $queryRaw: vi.fn(),
  ticketEvent: { findUnique: () => guest.event },
  ticketGuest: {
    findFirst: () => guest,
    findMany: () => [],
    createMany: vi.fn(),
    update: vi.fn(),
  },
  ticketSession: {
    findUnique: vi.fn(() => ({ guest, expiresAt, revokedAt: null as Date | null })),
    findMany: vi.fn(() => [] as { guest: ReturnType<typeof fixture> }[]),
    create: vi.fn(),
  },
  ticketInvite: {
    findUnique: vi.fn(() => ({ guest, guestId: guest.id, expiresAt })),
    findFirst: vi.fn(),
    count: () => 0,
    create: () => ({ id: 'invite' }),
    createMany: vi.fn(),
    updateMany: () => ({ count: 1 }),
  },
  ticketWalletPreference: { findUnique: vi.fn() },
  ticketAdmission: { findMany: vi.fn() },
  ticketAudit: { create: vi.fn() },
};
const admission = {
  guestId: 'guest',
  gate: 'West',
  checkedInAt: entry,
  operator: 'Staff',
  deviceId: 'device',
  keepsake: { version: 2 },
};

beforeEach(() => {
  vi.stubEnv('TICKET_EVENTS', '1');
  guest = fixture();
  vi.mocked(now).mockReturnValue(start);
  db.ticketAdmission.findMany.mockReturnValue([]);
  db.ticketInvite.findFirst.mockResolvedValue({ id: 'invite' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

function calendarOffers() {
  return vi.mocked(sendEmail).mock.calls.map(([{ html, text }]) =>
    [html, text].every((body) => body?.includes('Add to Google Calendar'))
  );
}

it('checks each confirmed ticket at dispatch, including guests delayed behind earlier mail', async () => {
  // Simulate a cancellation after the first delivery. Only the first four
  // workers can see an eligible invite before the change.
  db.ticketInvite.findFirst.mockImplementation(async () =>
    vi.mocked(sendEmail).mock.calls.length ? null : { id: 'invite' }
  );
  const rows = Array.from({ length: 5 }, (_, i) => ({ name: 'Guest', email: i + '@example.invalid' }));
  const res = await post('/events/evening/invite', { rows, confirmed: true, preview: false });
  expect(res.status).toBe(200);
  expect(res.body.created).toBe(5);
  expect(calendarOffers()).toEqual([true, true, true, true, false]);
  expect(db.ticketInvite.findFirst).toHaveBeenCalledTimes(5);
  const { where } = db.ticketInvite.findFirst.mock.calls[0][0];
  expect(where).toMatchObject({
    guestId: expect.any(String),
    id: expect.any(String),
    revokedAt: null,
    usedAt: null,
    guest: {
      status: 'CONFIRMED',
      checkedInAt: null,
      eventId: guest.event.id,
      event: { status: 'OPEN' },
      entrySalt: { not: null },
    },
  });
});

it.each(['confirmed', 'invited', 'no longer eligible', 'ended during lookup', 'lookup failed'])(
  'preserves the ticket resend and offers the calendar only while eligible (%s)',
  async (state) => {
    if (state === 'invited') guest.status = 'INVITED';
    if (state === 'no longer eligible') db.ticketInvite.findFirst.mockResolvedValueOnce(null);
    if (state === 'lookup failed') db.ticketInvite.findFirst.mockRejectedValueOnce(new Error('offline'));
    if (state === 'ended during lookup') {
      db.ticketInvite.findFirst.mockImplementationOnce(async () => {
        vi.mocked(now).mockReturnValue(guest.event.endsAt);
        return { id: 'invite' };
      });
    }
    const res = await post('/events/evening/guests/guest/resend', {});
    expect(res.status).toBe(200);
    expect(res.body.delivery).toBe('SENT');
    expect(calendarOffers()).toEqual([state === 'confirmed']);
    if (state === 'invited') expect(db.ticketInvite.findFirst).not.toHaveBeenCalled();
  }
);

it.each(['open', 'view', 'rsvp', 'wallet'])(
  'returns business time and only guest-facing admission data on %s',
  async (path) => {
    guest.checkedInAt = entry;
    vi.mocked(now).mockReturnValue(entry);
    db.ticketAdmission.findMany.mockReturnValue([admission]);
    const res = await post('/guest/' + path, { session, invite: newToken(), accept: true });
    expect(res.status).toBe(200);
    expect(res.body.serverTime).toBe(entry.toISOString());
    const ticket = path === 'wallet' ? res.body.passes[0] : res.body;
    expect(ticket.guest).toEqual({
      name: 'Maya',
      status: 'CONFIRMED',
      checkedInAt: entry.toISOString(),
      gate: 'West',
      hasKeepsake: true,
      code: null,
    });
    expect(db.ticketAdmission.findMany).toHaveBeenCalledTimes(1);
    if (path === 'wallet') expect(ticket.keepsake.version).toBe(2);
  }
);

it.each(['view', 'wallet'])(
  'samples after the single wait and reports an admission without a keepsake on %s',
  async (path) => {
    vi.mocked(waitForAdmission).mockImplementationOnce(async () => {
      guest = { ...guest, checkedInAt: entry };
      db.ticketAdmission.findMany.mockReturnValue([{ ...admission, keepsake: null }]);
      vi.mocked(now).mockReturnValue(entry);
    });
    const res = await post('/guest/' + path, { session, waitForEntry: true, waitFor: edition });
    expect(waitForAdmission).toHaveBeenCalledTimes(1);
    expect(res.body.serverTime).toBe(entry.toISOString());
    const ticket = path === 'wallet' ? res.body.passes[0] : res.body;
    expect(ticket.guest).toMatchObject({
      checkedInAt: entry.toISOString(),
      hasKeepsake: false,
      gate: 'West',
      code: null,
    });
    if (path === 'wallet') expect(ticket.keepsake).toBeNull();
  }
);

it.each(['closed', 'event cancelled', 'place cancelled'])(
  'separates a selected %s ticket from usable passes and refuses style changes',
  async (reason) => {
    if (reason === 'place cancelled') guest.status = 'CANCELLED';
    else guest.event.status = reason === 'closed' ? 'CLOSED' : 'CANCELLED';
    const { body } = await post('/guest/wallet', { session });
    expect(body.passes).toEqual([]);
    expect(body.terminal).toMatchObject({
      edition,
      event: { status: guest.event.status },
      status: guest.status,
    });
    expect(Object.keys(body.terminal).sort()).toEqual(['edition', 'event', 'status']);
    for (const action of ['remember', 'style']) {
      expect((await post('/guest/wallet', { session, edition, action, artwork: 1 })).status).toBe(
        401
      );
    }
  }
);

it('restricts the selected result to the authorized holder and rechecks a revoked session', async () => {
  const other = {
    ...fixture(),
    edition: '22222222-2222-4222-8222-222222222222',
    email: 'other@example.invalid',
  };
  other.event.status = 'CLOSED';
  db.ticketSession.findMany.mockReturnValueOnce([{ guest: other }]);
  const res = await post(
    '/guest/wallet',
    { session, edition: other.edition },
    'ng.pass.device=' + newToken()
  );
  expect(res.body.terminal).toBeNull();
  db.ticketSession.findUnique.mockReturnValueOnce({ guest, expiresAt, revokedAt: new Date() });
  const denied = await post('/guest/wallet', { session, edition });
  expect(denied.status).toBe(401);
  expect(denied.body).not.toHaveProperty('terminal');
});

it('resolves all remembered admissions in one lookup and keys them by guest', async () => {
  guest.checkedInAt = entry;
  const other = {
    ...fixture(),
    id: 'second',
    checkedInAt: start,
    edition: '22222222-2222-4222-8222-222222222222',
  };
  db.ticketSession.findMany.mockReturnValueOnce([{ guest: other }]);
  db.ticketAdmission.findMany.mockReturnValueOnce([
    { ...admission, guestId: 'second', gate: 'East', checkedInAt: start, keepsake: null },
    admission,
  ]);
  const res = await post('/guest/wallet', { session }, 'ng.pass.device=' + newToken());
  expect(db.ticketAdmission.findMany).toHaveBeenCalledTimes(1);
  expect(res.body.passes[0].guest).toMatchObject({ gate: 'West', hasKeepsake: true });
  expect(res.body.passes[1].guest).toMatchObject({ gate: 'East', hasKeepsake: false });
});

it.each(['view', 'wallet'])(
  'returns no ticket when access is revoked during a %s wait',
  async (path) => {
    vi.mocked(waitForAdmission).mockImplementationOnce(async () => {
      db.ticketSession.findUnique.mockReturnValueOnce({ guest, expiresAt, revokedAt: new Date() });
    });
    const res = await post('/guest/' + path, { session, waitForEntry: true, waitFor: edition });
    expect(waitForAdmission).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(401);
    expect(Object.keys(res.body).sort()).toEqual(['error', 'message']);
  }
);

it('a link stays unused when the admission cannot be read at its first opening', async () => {
  guest.checkedInAt = entry;
  let committed = false;
  const run = vi.spyOn(db, '$transaction').mockImplementation(async (work) => {
    const result = await work(db);
    committed = true;
    return result;
  });
  try {
    db.ticketAdmission.findMany.mockImplementationOnce(() => {
      throw new Error('offline');
    });
    const refused = await post('/guest/open', { invite: newToken() });
    expect([refused.status, committed]).toEqual([500, false]);
    db.ticketAdmission.findMany.mockReturnValueOnce([admission]);
    const opened = await post('/guest/open', { invite: newToken() });
    expect([opened.status, committed]).toEqual([200, true]);
    expect(opened.body.guest).toMatchObject({ gate: 'West', hasKeepsake: true });
  } finally {
    run.mockRestore();
  }
});
