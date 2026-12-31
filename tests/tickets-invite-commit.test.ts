// @vitest-environment node
import type { NextFunction, Request, Response } from 'express';
import { afterEach, expect, it, vi } from 'vitest';
import tickets from '../server/src/routes/tickets.js';

const kept = vi.hoisted(() => ({ calls: [] as Array<{ inside: boolean; what: string; args: any }>, mails: [] as string[] }));

vi.mock('../server/src/config/env.js', () => ({ env: { QR_BASE_URL: 'http://localhost' } }));
vi.mock('../server/src/lib/email.js', () => ({ sendEmail: vi.fn(async ({ to }: { to: string }) => void kept.mails.push(to)) }));
vi.mock('../server/src/middlewares/requireAuth.js', () => ({
  requireAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock('../server/src/db/client.js', () => {
  const event = {
    id: 'event', ownerWallet: 'host', status: 'OPEN', name: 'Evening', venue: 'Hall', timeZone: 'America/Toronto', capacity: 10,
    startsAt: new Date(Date.now() + 60_000), endsAt: new Date(Date.now() + 120_000), rsvpUntil: new Date(Date.now() + 60_000),
  };
  const database = (inside: boolean): unknown =>
    new Proxy({}, {
      get: (_none, model: string) => {
        if (model === '$transaction') return (work: (tx: unknown) => unknown) => work(database(true));
        if (model.startsWith('$')) return async () => [{ id: 'event' }];
        return new Proxy({}, {
          get: (_same, method: string) => async (args: unknown) => {
            kept.calls.push({ inside, what: model + '.' + method, args });
            if (model === 'ticketEvent') return event;
            // Listed since the preview: only the look inside the transaction sees Ben.
            if (model === 'ticketGuest' && method === 'findMany')
              return [{ email: 'listed@example.test', status: 'INVITED' }, ...(inside ? [{ email: 'ben@example.test', status: 'INVITED' }] : [])];
            return { count: 1 };
          },
        });
      },
    });
  return { prisma: database(false) };
});

afterEach(() => {
  vi.unstubAllEnvs();
  kept.calls.length = 0;
  kept.mails.length = 0;
});

function invite(rows: { name: string; email: string }[], preview: boolean) {
  vi.stubEnv('TICKET_EVENTS', '1');
  const req = { method: 'POST', url: '/events/event/invite', auth: { wallet: 'host' }, body: { rows, confirmed: false, preview } } as unknown as Request;
  return new Promise<{ created: number; rows: { status: string }[] }>((resolve, reject) => {
    const res = { json: resolve, status() { return this; } } as unknown as Response;
    tickets(req, res, reject);
  });
}

it('a commit adds and emails only the valid rows, whatever the page sent, and answers for each one', async () => {
  const rows = [
    { name: 'Listed', email: 'listed@example.test' },
    { name: 'First', email: 'guest@example.test' },
    { name: 'Repeat', email: 'GUEST@example.test' },
    { name: '', email: 'nameless@example.test' },
    { name: 'Ben', email: 'ben@example.test' },
    { name: 'Last', email: 'last@example.test' },
  ];
  const response = await invite(rows, false);
  expect(response).toEqual({
    created: 2,
    rows: [
      { row: 1, status: 'duplicate', reason: 'This email is already on the guest list.' },
      { row: 2, status: 'valid' },
      { row: 3, status: 'duplicate', duplicateOfRow: 2, reason: 'Same email address as row 2.' },
      { row: 4, status: 'invalid', reason: 'Name is missing.' },
      { row: 5, status: 'duplicate', reason: 'This email is already on the guest list.' },
      { row: 6, status: 'valid' },
    ],
  });
  const added = kept.calls.filter((call) => call.what === 'ticketGuest.createMany');
  expect(added.map((call) => [call.inside, call.args.data.map((guest: { email: string }) => guest.email)])).toEqual([[true, ['guest@example.test', 'last@example.test']]]);
  expect([...kept.mails].sort()).toEqual(['guest@example.test', 'last@example.test']);
});

it.each([true, false])('requires a visible name but preserves joiners in names and emoji (preview: %s)', async (preview) => {
  const invisible = ['\u200B', '\u200C \u200D', '\u2060\u00AD', '\u061C\u200F', '\u034F\uFE0F', '\u0301', '\u3164', '\u2800', '\0'];
  const names = ['می\u200Cنا', 'क्\u200Dष', '👩\u200D💻', '李明', 'Jose\u0301'];
  const rows = [...invisible, ...names].map((name, i) => ({ name, email: 'guest' + i + '@example.test' }));
  const result = await invite(rows, preview);
  expect(result.rows.map((r) => r.status)).toEqual([...invisible.map(() => 'invalid'), ...names.map(() => 'valid')]);
  expect(result.created).toBe(preview ? 0 : names.length);
  const added = kept.calls.filter((call) => call.what === 'ticketGuest.createMany');
  expect(added.flatMap((call) => call.args.data.map((g: { name: string }) => g.name))).toEqual(preview ? [] : names);
  expect(kept.mails.sort()).toEqual(preview ? [] : rows.slice(invisible.length).map((r) => r.email).sort());
});

it.each([true, false])('rejects misleading addresses before duplicates, writes or mail (preview: %s)', async (preview) => {
  const invalid = [
    'a\0b@example.test', 'a\u0085b@example.test', '\tada@example.test', 'ada@example.test\n',
    'a\u200Fb@example.test', 'a@\u202Eexample.test', 'a\u2066b@example.test', 'a\u200Bb@example.test',
    'a@example.\u200Dtest', '\uFEFFada@example.test', 'a\u034Fb@example.test', 'a\uFE0Fb@example.test',
    'a..b@example.test', 'a@example..test', 'a@-example.test', 'a@example-.test', 'a@example.-sub.test', 'a@example.test-',
  ];
  const valid = [' Ada@Example.Test ', 'a.b+tag@one-two.example.test', 'zoë@café.test'];
  const result = await invite([...invalid, ...valid].map((email) => ({ name: 'Ada', email })), preview);
  expect(result.rows.map((r) => r.status)).toEqual([...invalid.map(() => 'invalid'), ...valid.map(() => 'valid')]);
  expect(result.created).toBe(preview ? 0 : valid.length);
  expect(kept.mails.sort()).toEqual(preview ? [] : valid.map((email) => email.trim().toLowerCase()).sort());
});
