// Rehearsal, gap row 4: a project creation retried with the same
// Idempotency-Key must return the first project when the retry reaches
// another API process or one restarted since. Each "process" is a fresh import
// of the QR routes (its own memory); the stand-in tables below outlive them and
// enforce the ProjectCreateKey primary key as PostgreSQL does. The
// real-process version is tests/reliability/restart.test.mjs.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import express from 'express';

const store = vi.hoisted(() => {
  vi.stubEnv('APP_BASE_URL', 'http://localhost:5173');
  vi.stubEnv('QR_BASE_URL', 'http://localhost:5173');
  vi.stubEnv('NETWORK_PASSPHRASE', 'Test SDF Network ; September 2015');
  vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:65535');
  vi.stubEnv('JWT_SECRET', 'test-secret');
  vi.stubEnv('WEB_AUTH_HOME_DOMAIN', 'localhost');
  vi.stubEnv('WEB_AUTH_DOMAIN', 'localhost');
  vi.stubEnv('RESEND_API_KEY', 're_dummy_key_for_testing');
  vi.stubEnv('EMAIL_FROM', 'test@example.com');
  return {
    projects: new Map<string, Record<string, unknown>>(),
    keys: new Map<string, { slot: string; fingerprint: string; projectId: string; createdAt: Date }>(),
    created: 0,
  };
});

vi.mock('../config/env.js', () => ({
  env: {
    APP_BASE_URL: 'http://localhost:5173',
    QR_BASE_URL: 'http://localhost:5173',
    HORIZON_URL: 'http://127.0.0.1:65535',
    SOROBAN_RPC_URL: 'http://127.0.0.1:65535',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    ESCROW_CONTRACT_ID: 'C1234567890',
    FUNDING_SECRET_KEY: 'S1234567890',
    DATABASE_URL: 'file:./test.db',
    WEB_AUTH_HOME_DOMAIN: 'localhost',
    WEB_AUTH_DOMAIN: 'localhost',
    WEB_AUTH_SERVER_SECRET: 'test-secret',
    JWT_SECRET: 'test-secret',
    JWT_EXPIRES_IN: '1h',
    RESEND_API_KEY: 're_dummy_key_for_testing',
    USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    PAYOUT_SLIPPAGE_BPS: 100,
  },
}));
vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../db/tx.js', () => ({ withTx: vi.fn() }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.auth = { wallet: 'OWNER_WALLET' };
    next();
  },
}));

const unique = () => Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
vi.mock('../db/client.js', () => ({
  prisma: {
    project: {
      // One statement writes the project and its key row, or neither (the nested create).
      create: async ({ data }: { data: Record<string, any> }) => {
        const { createKey, ...fields } = data;
        await Promise.resolve(); // let a concurrent request interleave, as two processes would
        if (createKey && store.keys.has(createKey.create.slot)) throw unique();
        const project = { id: 'project-' + ++store.created, ...fields };
        store.projects.set(project.id, project);
        if (createKey) store.keys.set(createKey.create.slot, { ...createKey.create, projectId: project.id, createdAt: new Date() });
        return project;
      },
      findUnique: async ({ where }: { where: { id: string } }) => store.projects.get(where.id) ?? null,
    },
    projectCreateKey: {
      findUnique: async ({ where }: { where: { slot: string } }) => store.keys.get(where.slot) ?? null,
      deleteMany: async ({ where }: { where: { slot: string; createdAt: Date } }) => {
        const row = store.keys.get(where.slot);
        if (!row || row.createdAt.getTime() !== where.createdAt.getTime()) return { count: 0 };
        store.keys.delete(where.slot);
        return { count: 1 };
      },
    },
  },
}));

/** A freshly started API process: its own module state, the shared tables. */
async function apiProcess() {
  vi.resetModules();
  const { default: qrRoutes } = await import('../routes/qr.js');
  return express().use(express.json()).use('/api/qr', qrRoutes);
}

const body = { name: 'Lost response party', assetCode: 'XLM', budget: '6' };
const post = (app: express.Express, key: string, payload: object = body) =>
  request(app).post('/api/qr/projects').set('Authorization', 'Bearer owner-token').set('Idempotency-Key', key).send(payload);

beforeEach(() => {
  store.projects.clear();
  store.keys.clear();
  store.created = 0;
});
afterAll(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
});

describe('rehearsal: project retry keys across API processes and restarts', () => {
  it('returns the first project when the retry reaches another process', async () => {
    const [first, second] = [await apiProcess(), await apiProcess()];
    const a = await post(first, 'wizard-key-cross');
    const b = await post(second, 'wizard-key-cross');
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(b.body.project.id).toBe(a.body.project.id);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(store.projects.size).toBe(1);
  });

  it('returns the first project after the process restarts', async () => {
    let api = await apiProcess();
    const a = await post(api, 'wizard-key-restart');
    api = await apiProcess();
    const b = await post(api, 'wizard-key-restart');
    expect(b.body.project.id).toBe(a.body.project.id);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(store.projects.size).toBe(1);
  });

  it('settles two processes racing with one key on one project', async () => {
    const [first, second] = [await apiProcess(), await apiProcess()];
    const [a, b] = await Promise.all([post(first, 'wizard-key-race'), post(second, 'wizard-key-race')]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.project.id).toBe(b.body.project.id);
    expect(store.projects.size).toBe(1);
  });

  it('refuses the key on another process for a different project, with the same code and message', async () => {
    const [first, second] = [await apiProcess(), await apiProcess()];
    await post(first, 'wizard-key-other');
    const reused = await post(second, 'wizard-key-other', { ...body, name: 'Another party' });
    expect([reused.status, reused.body]).toEqual([
      409,
      { error: 'idempotency_key_reused', message: 'This Idempotency-Key was already used to create a different project' },
    ]);
    expect(store.projects.size).toBe(1);
  });

  it('returns the first project however old its key is, and creates afresh only once that project was deleted', async () => {
    const [first, second, third] = [await apiProcess(), await apiProcess(), await apiProcess()];
    const a = await post(first, 'wizard-key-old');
    store.keys.get('OWNER_WALLET:wizard-key-old')!.createdAt = new Date(Date.now() - 49 * 60 * 60 * 1000);
    const b = await post(second, 'wizard-key-old');
    expect([b.status, b.body.project.id]).toEqual([200, a.body.project.id]);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(store.projects.size).toBe(1); // the first may be paid by now: a second one could be paid again
    const changed = await post(second, 'wizard-key-old', { ...body, budget: '7' });
    expect([changed.status, changed.body.error]).toEqual([409, 'idempotency_key_reused']);
    // The draft is deleted; its key row goes with it (ON DELETE CASCADE).
    store.projects.delete(a.body.project.id);
    store.keys.delete('OWNER_WALLET:wizard-key-old');
    const c = await post(third, 'wizard-key-old');
    expect(c.status).toBe(200);
    expect(c.body.project.id).not.toBe(a.body.project.id);
    expect(c.headers['idempotent-replayed']).toBeUndefined();
  });

  it('gives the first project back in the same process too, two days after the first press', async () => {
    const api = await apiProcess();
    const a = await post(api, 'wizard-key-memory');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 49 * 60 * 60 * 1000 }); // this process forgot the key; the table did not
    try {
      const b = await post(api, 'wizard-key-memory');
      expect([b.status, b.body.project.id, b.headers['idempotent-replayed']]).toEqual([200, a.body.project.id, 'true']);
      expect(store.projects.size).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
