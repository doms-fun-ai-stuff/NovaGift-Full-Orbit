import type { Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { afterEach, expect, it, vi } from 'vitest';
import { ticketTraffic } from './ticketTraffic.js';

vi.mock('../config/env.js', () => ({ env: {} }));
vi.mock('../lib/jwt.js', () => ({
  verifySession: (name: string) => {
    if (name === 'expired') throw new Error();
    return { sub: name };
  },
}));
vi.mock('../db/client.js', () => ({
  prisma: { ticketEvent: { findUnique: async ({ where }: { where: { id: string } }) => ({ ownerWallet: where.id.split('-')[0] }) } },
}));

afterEach(() => vi.unstubAllEnvs());

// Run the real fixed windows and principal lookup in process. Count general
// traffic explicitly so the test is independent of the rig's higher limit.
function makeDoor() {
  vi.stubEnv('TICKET_EVENTS', '1');
  const general = vi.fn(rateLimit({ windowMs: 60_000, limit: 100 }));
  const traffic = ticketTraffic(general);
  const send = (path: string, host = 'ada', method = 'GET', ip = '127.0.0.1') =>
    new Promise<{ status: number; lane?: string; retry?: string }>((resolve, reject) => {
      const req = {
        method, path: '/api/tickets/' + path, ip, headers: host ? { authorization: 'Bearer ' + host } : {},
        app: { get: () => false },
      } as unknown as Request;
      const headers = new Map<string, string>();
      let status = 200;
      const finish = () => resolve({ status, lane: headers.get('X-Ticket-Lane'), retry: headers.get('Retry-After') });
      const set = (key: string, value: string) => headers.set(key, value);
      const res = { set, setHeader: set, status(code: number) { status = code; return this; }, send: finish, json: finish } as unknown as Response;
      traffic(req, res, (error?: unknown) => error ? reject(error) : finish());
    });
  return { send, general };
}

it('caps one owner across events and addresses, then the whole address, leaving lookup and Event Mode available', async () => {
  const { send, general } = makeDoor();
  for (const host of ['ada', 'ben']) {
    for (let n = 0; n < 60; n++) {
      expect(await send(`events/${host}-hall`, host)).toMatchObject({ lane: 'roster', status: 200 });
    }
    expect(await send(`events/${host}-park`, host, 'GET', '127.0.0.2')).toMatchObject({ status: 429, retry: expect.any(String) });
  }
  expect(await send('events/cam-hall', 'cam')).toMatchObject({ status: 429, lane: 'roster' });
  expect(await send('events/ada-hall/summary')).toMatchObject({ lane: 'organizer', status: 200 });
  expect(general).not.toHaveBeenCalled();
  expect(await send('gate/lookup', '', 'POST')).toMatchObject({ status: 200 });
  expect(general).toHaveBeenCalledTimes(1);
});

it('reserves only the exact owner GET, keeping other reads, HEAD and presses in general traffic', async () => {
  const { send, general } = makeDoor();
  const list = 'events/ada-hall';
  for (const host of ['', 'expired', 'ben']) await send(list, host);
  for (const path of ['events', list + '/other', list + '/guests/maya/cancel']) await send(path);
  await send(list, 'ada', 'HEAD');
  for (const suffix of ['', '/cancel', '/invite', '/guests/maya/cancel', '/guests/maya/reissue', '/guests/maya/resend']) {
    await send(list + suffix, 'ada', 'POST');
  }
  expect(general).toHaveBeenCalledTimes(13);
  expect(await send(list)).toMatchObject({ lane: 'roster', status: 200 });
});
