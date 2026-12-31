import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.mock('../db/client.js', () => ({ prisma: Promise.resolve({ $queryRaw: vi.fn().mockResolvedValue([{ ok: 1 }]) }) }));

import { prisma } from '../db/client.js';
import { logger } from '../lib/log.js';
import healthRoutes from '../routes/health.js';

const app = express().use('/api/health', healthRoutes);
const PUBLIC_RPC = 'https://soroban-testnet.stellar.org';

/** Every URL the health check asks; each answers as a healthy Horizon or RPC would. Nothing leaves the test. */
function recordFetches() {
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
    asked.push(String(url));
    const body = String(url).includes('soroban') ? { jsonrpc: '2.0', id: 1, result: { status: 'healthy' } } : { horizon_version: 'sim' };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
  return asked;
}

describe('GET /api/health', () => {
  const saved = { ...process.env };
  const logged = () => vi.mocked(logger.error).mock.calls.map(([entry]) => (entry as unknown as { reason: string }).reason);
  beforeEach(() => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined as never);
    process.env.SOROBAN_RPC_URL = PUBLIC_RPC;
  });
  afterEach(() => {
    process.env = { ...saved };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('on the simulated ledger (loopback Horizon) it asks no public server and says the RPC is not used', async () => {
    process.env.HORIZON_URL = 'http://127.0.0.1:24080';
    const asked = recordFetches();
    const res = await request(app).get('/api/health');
    expect(asked.filter((url) => !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)), 'sim mode must make no outside call').toEqual([]);
    expect(res.body.ok).toBe(true);
    expect(res.body.services).toMatchObject({ api: true, db: true, horizon: true, rpc: null });
    expect(res.body.notes?.rpc).toMatch(/not used/i);
    expect(res.body.errors?.rpc).toBeUndefined();
  });

  it('on Testnet it still checks the Soroban RPC', async () => {
    process.env.HORIZON_URL = 'https://horizon-testnet.stellar.org';
    const asked = recordFetches();
    const res = await request(app).get('/api/health');
    expect(asked).toContain(PUBLIC_RPC);
    expect(res.body.services).toMatchObject({ horizon: true, rpc: true });
  });

  function setup() {
    process.env.HORIZON_URL = 'https://horizon.invalid/' + expect.getState().currentTestName;
    process.env.SOROBAN_RPC_URL = 'https://soroban.invalid/' + expect.getState().currentTestName;
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    const asked = recordFetches();
    return { clock, asked, get: () => request(app).get('/api/health').expect(200) };
  }

  it('checks the database twelve times but each network once in a minute and preserves the answer', async () => {
    const { clock, asked, get } = setup();
    for (let i = 0; i < 12; i++) {
      clock.mockReturnValue(i * 5000);
      expect((await get()).body).toEqual({
        ok: true, services: { api: true, db: true, horizon: true, rpc: true },
        ts: expect.any(String), elapsed_ms: expect.any(Number),
      });
    }
    expect((await prisma).$queryRaw).toHaveBeenCalledTimes(12);
    expect(asked).toEqual([process.env.HORIZON_URL, process.env.SOROBAN_RPC_URL]);
    clock.mockReturnValue(60_000);
    await get();
    expect(asked).toHaveLength(4);
  });

  const UNAVAILABLE = { db: 'Database unavailable', horizon: 'Horizon unavailable', rpc: 'RPC unavailable' };

  it('says in one fixed word each that the database and the network services are down, and keeps the reasons for the log', async () => {
    const { get } = setup();
    const reasons = ["Invalid `prisma.$queryRaw()` invocation: Can't reach database server at `127.0.0.1:25432`", 'connect ECONNREFUSED 10.0.0.7:8000', 'HTTP 502'];
    vi.mocked((await prisma).$queryRaw).mockRejectedValueOnce(new Error(reasons[0]));
    vi.mocked(fetch).mockRejectedValueOnce(new Error(reasons[1])).mockResolvedValueOnce(new Response(null, { status: 502 }));
    const { body } = await get();
    expect([body.ok, body.services, body.errors]).toEqual([false, { api: true, db: false, horizon: false, rpc: false }, UNAVAILABLE]);
    const said = { ...body, ts: '', elapsed_ms: 0 }; // the clock's digits are not what is looked at
    expect(JSON.stringify(said)).not.toMatch(/prisma|25432|\d+\.\d+\.\d+\.\d+|502/i);
    expect(logged()).toEqual(reasons);
  });

  it('does not name a setting that is missing', async () => {
    const { get } = setup();
    delete process.env.HORIZON_URL;
    delete process.env.SOROBAN_RPC_URL;
    expect((await get()).body.errors).toEqual({ horizon: UNAVAILABLE.horizon, rpc: UNAVAILABLE.rpc });
    expect(logged()).toEqual(['HORIZON_URL not set', 'SOROBAN_RPC_URL not set']);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('shares in-flight checks among twenty concurrent calls', async () => {
    const { get } = setup();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(fetch).mockImplementation(async () => {
      await pending;
      return Response.json({ result: { status: 'healthy' } });
    });
    const db = (await prisma).$queryRaw;
    const answers = Promise.all(Array.from({ length: 20 }, () => get().then(r => r.body.ok)));
    try {
      await vi.waitFor(() => expect(db).toHaveBeenCalledTimes(20));
    } finally {
      release();
    }
    expect(await answers).toEqual(Array(20).fill(true));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps the deadline through a stalled Horizon body so later calls can recover', async () => {
    const { clock, get } = setup();
    process.env.HORIZON_URL = 'http://127.0.0.1:24081';
    let bodyStarted!: () => void;
    const started = new Promise<void>(resolve => { bodyStarted = resolve; });
    let finish!: () => void;
    vi.mocked(fetch).mockImplementationOnce(async (_, init) => {
      const response = Response.json({});
      response.json = () => new Promise((resolve, reject) => {
        finish = () => resolve({});
        init?.signal?.addEventListener('abort', () => reject(new Error('timeout')));
        bodyStarted();
      });
      return response;
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const first = get().then(r => r.body);
      await started;
      vi.advanceTimersByTime(2000);
      finish(); // an answer arriving after the deadline must not become a cached success
      expect((await first).errors).toEqual({ horizon: UNAVAILABLE.horizon });
      expect(logged()).toEqual(['timeout']);
      clock.mockReturnValue(5001);
      expect((await get()).body.ok).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rechecks failures after five seconds, independently for each service', async () => {
    const { clock, get } = setup();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 502 }));
    const errors = { horizon: UNAVAILABLE.horizon, rpc: UNAVAILABLE.rpc };
    expect((await get()).body.errors).toEqual(errors);
    clock.mockReturnValue(4999);
    expect((await get()).body.errors).toEqual(errors);
    clock.mockReturnValue(5001);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect((await get()).body.errors).toEqual({ horizon: UNAVAILABLE.horizon });
    expect(logged()).toEqual(['HTTP 503', 'HTTP 502', 'HTTP 503']); // once for each look, not for each question
    clock.mockReturnValue(10002);
    expect((await get()).body.services).toEqual({ api: true, db: true, horizon: true, rpc: true });
    expect(fetch).toHaveBeenCalledTimes(5);
  });
});
