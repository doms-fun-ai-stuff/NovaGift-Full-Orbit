// @vitest-environment node
import type { NextFunction, Request, Response } from 'express';
import { afterEach, expect, it, vi } from 'vitest';
import tickets from '../server/src/routes/tickets.js';

const state = vi.hoisted(() => ({
  locked: false,
  status: 'CONFIRMED',
  checkedIn: false,
  admission: false,
  recent: 0,
  actions: [] as string[],
}));

vi.mock('../server/src/config/env.js', () => ({ env: { QR_BASE_URL: 'http://localhost', POSTER_SIGNING_KEY: crypto.randomUUID() } }));
vi.mock('../server/src/lib/email.js', () => ({ sendEmail: async () => state.actions.push('mail') }));
vi.mock('../server/src/middlewares/requireAuth.js', () => ({
  requireAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock('../server/src/db/client.js', () => {
  const guest = { id: 'guest', name: 'Ada', email: 'ada@example.test', status: 'CONFIRMED', delivery: 'SENT' };
  const event = {
    id: 'event', ownerWallet: 'host', status: 'OPEN', name: 'Evening', venue: 'Hall', timeZone: 'America/Toronto',
    startsAt: new Date(), endsAt: new Date(Date.now() + 120_000), rsvpUntil: new Date(Date.now() + 60_000),
  };
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray) => {
      state.locked = sql.join('?').includes('FOR UPDATE');
      return [{ id: 'event' }];
    },
    ticketEvent: { findUnique: async () => event },
    ticketGuest: {
      // Only the read after taking the event lock sees the concurrent change.
      findFirst: async ({ include }: { include?: { admission?: unknown } }) => state.locked ? {
        ...guest,
        status: state.status,
        checkedInAt: state.checkedIn ? new Date() : null,
        admission: include?.admission && state.admission ? { id: 'entry' } : null,
      } : guest,
      update: async ({ data }: { data: { status?: string; delivery?: string; entrySalt?: string } }) => {
        state.actions.push(data.status ?? (data.delivery === 'PENDING' ? (data.entrySalt ? 'rotate, mail open' : 'mail open') : 'delivery'));
        return { ...guest, ...data };
      },
    },
    ticketSession: { updateMany: async () => state.actions.push('revoke sessions') },
    ticketInvite: {
      count: async () => state.recent,
      findFirst: async () => ({ id: 'link' }),
      updateMany: async () => state.actions.push('revoke links'),
      create: async () => {
        state.actions.push('create link');
        return { id: 'link' };
      },
    },
    ticketAudit: { create: async () => state.actions.push('audit') },
  };
  return { prisma: { ...tx, $transaction: async (work: (db: typeof tx) => unknown) => work(tx) } };
});

afterEach(() => {
  vi.unstubAllEnvs();
  state.actions.length = 0;
  state.locked = state.checkedIn = state.admission = false;
  state.recent = 0;
  state.status = 'CONFIRMED';
});

function post(action: 'reissue' | 'cancel') {
  vi.stubEnv('TICKET_EVENTS', '1');
  const req = { method: 'POST', url: '/events/event/guests/guest/' + action, auth: { wallet: 'host' }, body: {} } as Request;
  return new Promise<{ status: number; body: { message?: string } }>((resolve, reject) => {
    let status = 200;
    const res = {
      status(code: number) { status = code; return this; },
      json(body: { message?: string }) { resolve({ status, body }); },
    } as unknown as Response;
    tickets(req, res, reject);
  });
}

it.each([
  ['admitted', 'CONFIRMED', true, false, /admitted/i],
  ['recorded admission without a timestamp on the guest', 'CONFIRMED', false, true, /admitted/i],
  ['declined', 'DECLINED', false, false, /declined/i],
  ['cancelled', 'CANCELLED', false, false, /cancelled/i],
] as const)('refuses reissue under the event lock with no writes or mail when %s', async (_label, status, checkedIn, admission, reason) => {
  Object.assign(state, { status, checkedIn, admission });
  const result = await post('reissue');
  expect(state.locked).toBe(true);
  expect(result.status).toBe(409);
  expect(result.body.message).toMatch(reason);
  expect(result.body.message).toMatch(/^[^.!?\n]+\.$/);
  expect(state.actions).toEqual([]);
});

it('refuses reissue after admission even if the message allowance is used up', async () => {
  state.checkedIn = true;
  state.recent = 10;
  expect((await post('reissue')).status).toBe(409);
  expect(state.actions).toEqual([]);
});

it.each(['INVITED', 'CONFIRMED'])('still reissues to a current %s guest', async (status) => {
  state.status = status;
  expect(await post('reissue')).toEqual({ status: 200, body: { ok: true, delivery: 'SENT' } });
  expect(state.actions).toEqual([
    'revoke sessions', 'revoke links', status === 'CONFIRMED' ? 'rotate, mail open' : 'mail open', 'create link', 'audit', 'mail', 'delivery',
  ]);
});

it('still allows the host to cancel after a decline', async () => {
  state.status = 'DECLINED';
  expect((await post('cancel')).status).toBe(200);
  expect(state.actions).toContain('CANCELLED');
});
