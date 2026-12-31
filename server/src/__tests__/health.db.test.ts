import './setup';
import express from 'express';
import request from 'supertest';
import { afterAll, describe, expect, it, vi } from 'vitest';

/** The health report with the real database of the run; health.test.ts holds everything else, with stand-ins. */
describe.skipIf(process.env.RUN_DB_TESTS !== 'true')('GET /api/health on PostgreSQL', () => {
  afterAll(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it('asks the database that is there and, on a local Horizon, no RPC', async () => {
    vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:24080');
    vi.stubEnv('SOROBAN_RPC_URL', 'https://rpc.example.invalid');
    const network = vi.fn(async () => Response.json({ horizon_version: 'stand-in' }));
    vi.stubGlobal('fetch', network);
    const { prisma } = await import('../db/client.js');
    try {
      const app = express().use('/api/health', (await import('../routes/health.js')).default);
      const { body } = await request(app).get('/api/health').expect(200);
      expect([body.ok, body.services]).toEqual([true, { api: true, db: true, horizon: true, rpc: null }]);
      expect(network.mock.calls.map(([url]: unknown[]) => String(url))).toEqual(['http://127.0.0.1:24080']);
    } finally {
      await prisma.$disconnect();
    }
  });
});
