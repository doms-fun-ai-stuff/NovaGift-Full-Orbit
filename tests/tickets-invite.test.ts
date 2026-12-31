// @vitest-environment node
import type { NextFunction, Request, Response } from 'express';
import { afterEach, expect, it, vi } from 'vitest';
import tickets from '../server/src/routes/tickets.js';

vi.mock('../server/src/config/env.js', () => ({ env: { QR_BASE_URL: 'http://localhost' } }));
vi.mock('../server/src/lib/email.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../server/src/middlewares/requireAuth.js', () => ({
  requireAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock('../server/src/db/client.js', () => ({
  prisma: {
    ticketEvent: {
      findUnique: async () => ({
        id: 'event',
        ownerWallet: 'host',
        status: 'OPEN',
        endsAt: new Date(Date.now() + 60000),
        rsvpUntil: new Date(Date.now() + 60000),
      }),
    },
    ticketGuest: { findMany: async () => [{ email: 'listed@example.test', status: 'INVITED' }] },
  },
}));

afterEach(() => vi.unstubAllEnvs());

it('invite preview identifies the first matching batch row only for repeats within the batch', async () => {
  vi.stubEnv('TICKET_EVENTS', '1');
  const rows = [
    { name: 'Listed', email: 'listed@example.test' },
    { name: 'First', email: 'guest@example.test' },
    { name: 'Repeat', email: 'GUEST@example.test' },
    { name: 'Again', email: 'guest@example.test' },
  ];
  const req = {
    method: 'POST',
    url: '/events/event/invite',
    auth: { wallet: 'host' },
    body: { rows, confirmed: false, preview: true },
  } as Request;
  // Dispatch in process so this preview needs neither a listening socket nor a database.
  const response = await new Promise((resolve, reject) => {
    const res = { json: resolve, status() { return this; } } as unknown as Response;
    tickets(req, res, reject);
  });
  expect(response).toEqual({
    created: 0,
    rows: [
      { row: 1, status: 'duplicate', reason: 'This email is already on the guest list.' },
      { row: 2, status: 'valid' },
      { row: 3, status: 'duplicate', duplicateOfRow: 2, reason: 'Same email address as row 2.' },
      { row: 4, status: 'duplicate', duplicateOfRow: 2, reason: 'Same email address as row 2.' },
    ],
  });
});
