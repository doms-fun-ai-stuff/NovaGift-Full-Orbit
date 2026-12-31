import { afterAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';

vi.mock('../db/client.js', () => ({ prisma: {} }));
afterAll(() => vi.unstubAllEnvs());

it('the application reads the largest list a project may send, and keeps the ordinary limit elsewhere', async () => {
  for (const name of ['HORIZON_URL', 'SOROBAN_RPC_URL', 'APP_BASE_URL']) vi.stubEnv(name, 'http://127.0.0.1:9');
  for (const name of ['WEB_AUTH_HOME_DOMAIN', 'WEB_AUTH_DOMAIN']) vi.stubEnv(name, 'localhost');
  for (const name of ['DATABASE_URL', 'JWT_SECRET', 'LINK_SIGNING_KEY']) vi.stubEnv(name, 'unused');
  vi.stubEnv('SKIP_SECRET_VALIDATION', 'true');
  const { default: app } = await import('../server.js');
  const { MAX_RECIPIENTS } = await import('../routes/standard.js');
  // The longest email address, with a wallet, its network and a username.
  const wallet = Keypair.random().publicKey();
  const expected = Array.from({ length: MAX_RECIPIENTS }, (_, i) => ({
    email: String(i).padStart(242, 'a') + '@example.com', amountAtomic: '10000000000000', wallet,
    network: 'Public Global Stellar Network ; September 2015', username: 'a'.repeat(30),
  }));
  expect(JSON.stringify(expected).length).toBeGreaterThan(200_000);
  // 401 comes from the sign-in check behind the parser: the list was read.
  expect((await request(app).post('/api/qr/projects/p1/standard/send').send({ expected })).status).toBe(401);
  expect((await request(app).post('/api/qr/projects/p1/standard/prepare').send({ expected })).status).toBe(413);
  const tooLong = [...expected, ...expected, ...expected];
  expect((await request(app).post('/api/qr/projects/p1/standard/send').send({ expected: tooLong })).status).toBe(413);
  // Anybody can add a line to the log of page events: a short one.
  const note = async (text: string, more = {}) => (await request(app).post('/api/events').send({ type: 'note', metadata: { text }, ...more })).body.ok;
  expect([await note('a'.repeat(2000)), await note('a'.repeat(2100)), await note('a', { envelopeId: 'a'.repeat(201) })]).toEqual([true, false, false]);
});
