import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

// The lines of routes/qr.ts that funding from USDC touches, and nothing else of that file: the two
// authenticated project reads take their funding summary from ownerFunding (which adds the conversion
// block for the owner), mark an answer that carries one as private, and the public settings say whether
// the route is switched on. ownerFunding itself is substituted here; studio-conversion.test.ts is about it.

const { db, caller, settings, ownerFunding } = vi.hoisted(() => ({
  db: {} as Record<string, any>,
  caller: { wallet: 'GOWNER', role: undefined as string | undefined },
  settings: { QR_BASE_URL: 'http://127.0.0.1:5173', STUDIO_USDC_FUNDING: 'false' as string },
  ownerFunding: vi.fn(),
}));
vi.mock('../db/client.js', () => ({ prisma: db }));
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../config/env.js', () => ({ env: settings }));
vi.mock('../lib/studio-conversion.js', () => ({ ownerFunding }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: { auth: unknown }, _res: unknown, next: () => void) => {
    req.auth = { wallet: caller.wallet, role: caller.role };
    next();
  },
}));

import qrRoutes from '../routes/qr.js';

const app = express().use(express.json()).use('/api/qr', qrRoutes);
const PROJECT = 'cproject0000000000000001';
const event = {
  id: 'cevent000000000000000001', projectId: PROJECT, eventType: 'POOL', poolSize: 2, amountAtomic: 30_000_000n, startAt: new Date(Date.now() - 60_000),
  endAt: new Date(Date.now() + 3_600_000), graceMinutes: 0, redemptionEndsAt: null, codes: [],
};
const project = {
  id: PROJECT, kind: 'QR_EVENT', name: 'Gift night', assetCode: 'XLM', budget: '6', status: 'DRAFT', ownerWallet: 'GOWNER',
  createdAt: new Date(), updatedAt: new Date(), issueAt: null, recipients: [],
};
const funding = { eventId: event.id, assetCode: 'XLM', shortfallAtomic: '60000000', fundedAtomic: '0' };
const conversion = { enabled: true, eligible: true, reason: null, attempt: null };

beforeEach(() => {
  ownerFunding.mockReset();
  ownerFunding.mockResolvedValue(funding);
  Object.assign(caller, { wallet: 'GOWNER', role: undefined });
  settings.STUDIO_USDC_FUNDING = 'false';
  for (const key of Object.keys(db)) delete db[key];
  const none = async () => ({ count: 0 });
  Object.assign(db, {
    project: { findUnique: vi.fn(async ({ include }: { include?: unknown }) => (include ? { ...project, qrEvent: event } : { ownerWallet: project.ownerWallet })) },
    qrEvent: { findUnique: vi.fn(async ({ include }: { include?: { project?: boolean } }) => (include?.project ? { ...event, project } : { id: event.id })) },
    claimPass: { updateMany: none, count: async () => 0, aggregate: async () => ({ _count: 0, _sum: { reservedAmount: null } }), findMany: async () => [] },
    qrCode: { updateMany: none, findMany: async () => [] },
    outbox: { findMany: async () => [] },
  });
});

describe('GET /api/qr/projects/:id/funding', () => {
  it('answers what ownerFunding says for this project, its ledger row and the signed-in wallet', async () => {
    const answer = await request(app).get('/api/qr/projects/' + PROJECT + '/funding');
    expect([answer.status, answer.body]).toEqual([200, { funding }]);
    expect(ownerFunding).toHaveBeenCalledTimes(1);
    const [client, forProject, forEvent, wallet] = ownerFunding.mock.calls[0];
    expect(client).toBe(db);
    expect([forProject.id, forProject.ownerWallet, forEvent.id, wallet]).toEqual([PROJECT, 'GOWNER', event.id, 'GOWNER']);
    // The ledger row is read with its project, which ownerFunding needs to tell the owner from anyone else.
    expect(db.qrEvent.findUnique).toHaveBeenCalledWith({ where: { projectId: PROJECT }, include: { project: true } });
    expect(answer.headers['cache-control']).not.toBe('private, no-store'); // the plain summary: as before
  });

  it('marks an answer that carries the conversion block as private, never to be stored', async () => {
    ownerFunding.mockResolvedValue({ ...funding, conversion });
    const answer = await request(app).get('/api/qr/projects/' + PROJECT + '/funding');
    expect([answer.status, answer.body.funding.conversion, answer.headers['cache-control']]).toEqual([200, conversion, 'private, no-store']);
    // Also when the block says there is nothing to offer.
    ownerFunding.mockResolvedValue({ ...funding, conversion: null });
    expect((await request(app).get('/api/qr/projects/' + PROJECT + '/funding')).headers['cache-control']).toBe('private, no-store');
  });

  it('and an answer that names what was paid from USDC, which outlives the block', async () => {
    ownerFunding.mockResolvedValue({ ...funding, usdcHistory: [{ id: 'paid' }] });
    for (const path of ['', '/funding']) {
      const answer = await request(app).get('/api/qr/projects/' + PROJECT + path);
      expect([path, answer.status, answer.body.funding.usdcHistory, answer.headers['cache-control']]).toEqual([path, 200, [{ id: 'paid' }], 'private, no-store']);
    }
  });

  it('passes an administrator\'s wallet as it is: ownerFunding decides that it is not the owner\'s', async () => {
    Object.assign(caller, { wallet: 'GADMIN', role: 'admin' });
    await request(app).get('/api/qr/projects/' + PROJECT + '/funding');
    expect(ownerFunding.mock.calls[0][3]).toBe('GADMIN');
  });
});

describe('GET /api/qr/projects/:id', () => {
  it('takes its funding from ownerFunding too, and is private when the conversion block is there', async () => {
    const plain = await request(app).get('/api/qr/projects/' + PROJECT);
    expect([plain.status, plain.body.funding]).toEqual([200, funding]);
    const [client, forProject, forEvent, wallet] = ownerFunding.mock.calls[0];
    expect(client).toBe(db);
    expect([forProject.id, forEvent.id, wallet]).toEqual([PROJECT, event.id, 'GOWNER']);
    expect(plain.headers['cache-control']).not.toBe('private, no-store');

    ownerFunding.mockResolvedValue({ ...funding, conversion });
    const withBlock = await request(app).get('/api/qr/projects/' + PROJECT);
    expect([withBlock.body.funding.conversion, withBlock.headers['cache-control']]).toEqual([conversion, 'private, no-store']);
  });
});

describe('GET /api/qr/settings', () => {
  it('says whether funding from USDC is switched on: only for exactly "true"', async () => {
    expect((await request(app).get('/api/qr/settings')).body.studioUsdcFunding).toBe(false);
    settings.STUDIO_USDC_FUNDING = 'true';
    expect((await request(app).get('/api/qr/settings')).body.studioUsdcFunding).toBe(true);
    for (const other of ['TRUE', '1', 'yes', '']) {
      settings.STUDIO_USDC_FUNDING = other;
      expect([other, (await request(app).get('/api/qr/settings')).body.studioUsdcFunding]).toEqual([other, false]);
    }
  });
});
