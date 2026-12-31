import type { NextFunction, Request, Response } from 'express';
import { afterEach, expect, it, vi } from 'vitest';
import tickets from './tickets.js';

vi.mock('../config/env.js', () => ({ env: { QR_BASE_URL: 'http://localhost' } }));
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock('../lib/clock.js', () => ({ now: () => new Date('2030-01-01T00:42:10Z') }));

const { transaction, outside } = vi.hoisted(() => {
  // An admission just after the snapshot can be seen only outside it.
  function database(admitted: boolean) {
    return {
      ticketEvent: {
        findUnique: vi.fn(async () => ({
          id: 'hall', ownerWallet: 'host', status: 'OPEN', startsAt: new Date('2030-01-01'),
          endsAt: new Date('2030-01-01T01:00:00Z'), rsvpUntil: new Date('2030-01-01'),
        })),
      },
      ticketGuest: {
        findMany: vi.fn(async () => [{ id: 'maya', status: 'CONFIRMED', checkedInAt: null }]),
        groupBy: vi.fn(async () => [{ eventId: 'hall', status: 'CONFIRMED', _count: { _all: 1 } }]),
      },
      ticketAdmission: { groupBy: vi.fn(async () => admitted ? [{ eventId: 'hall', _count: { _all: 1 } }] : []) },
    };
  }
  const tx = database(false);
  return { transaction: vi.fn((read: (db: typeof tx) => unknown) => read(tx)), outside: database(true) };
});
vi.mock('../db/client.js', () => ({ prisma: { ...outside, $transaction: transaction } }));

afterEach(() => vi.unstubAllEnvs());

function read() {
  vi.stubEnv('TICKET_EVENTS', '1');
  const req = { method: 'GET', url: '/events/hall', auth: { wallet: 'host' } } as Request;
  return new Promise((resolve, reject) => {
    const res = { json: resolve, status() { return this; } } as unknown as Response;
    tickets(req, res, reject);
  });
}

it('dates the list and determines event status with the server event clock', async () => {
  expect(await read()).toMatchObject({ serverTime: '2030-01-01T00:42:10.000Z', event: { status: 'OPEN' } });
});

it('reads ownership, rows, registrations and admissions in one repeatable-read snapshot', async () => {
  vi.clearAllMocks();
  const body = await read();
  expect(transaction).toHaveBeenCalledTimes(1);
  expect(transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: 'RepeatableRead' }));
  for (const model of Object.values(outside)) {
    for (const query of Object.values(model)) expect(query).not.toHaveBeenCalled();
  }
  expect(body).toMatchObject({
    event: { invited: 1, registered: 1, checkedIn: 0 },
    guests: [{ id: 'maya', status: 'CONFIRMED', checkedInAt: null }],
  });
});
