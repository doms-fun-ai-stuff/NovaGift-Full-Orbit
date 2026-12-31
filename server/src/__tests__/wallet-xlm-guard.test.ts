import { afterAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';

vi.mock('../db/client.js', () => ({ prisma: { qrEvent: { findUnique: async () => ({ id: 'project' }) } } }));
afterAll(() => vi.unstubAllEnvs());

it('the application returns 404 and no transaction with or without a project memo', async () => {
  for (const name of ['HORIZON_URL', 'SOROBAN_RPC_URL', 'APP_BASE_URL']) vi.stubEnv(name, 'http://127.0.0.1:9');
  for (const name of ['WEB_AUTH_HOME_DOMAIN', 'WEB_AUTH_DOMAIN']) vi.stubEnv(name, 'localhost');
  for (const name of ['DATABASE_URL', 'JWT_SECRET', 'LINK_SIGNING_KEY']) vi.stubEnv(name, 'unused');
  vi.stubEnv('SKIP_SECRET_VALIDATION', 'true');
  const { default: app } = await import('../server.js');
  const payment = { sourcePublicKey: Keypair.random().publicKey(), destination: Keypair.random().publicKey(), amount: '6' };
  for (const memo of ['NG-ABCDEFGH23', undefined]) {
    const answer = await request(app).post('/api/wallet/build-xlm-payment').send({ ...payment, memo });
    expect(answer.status).toBe(404);
    expect(answer.body).not.toHaveProperty('xdr');
    expect(answer.text).not.toMatch(/AAAA[A-Za-z0-9+/=]{40,}/);
  }
});
