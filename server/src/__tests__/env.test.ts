import { describe, it, expect, vi, afterEach } from 'vitest';

const saved = { ...process.env };
const required = {
  APP_BASE_URL: 'http://127.0.0.1:25173',
  HORIZON_URL: 'http://127.0.0.1:24080',
  SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org',
  NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
  DATABASE_URL: 'postgresql://localhost:25432/novagift_sim',
  WEB_AUTH_HOME_DOMAIN: 'localhost',
  WEB_AUTH_DOMAIN: 'localhost',
  JWT_SECRET: 'test-only',
  POSTER_SIGNING_KEY: 'test-only',
};

async function loadEnv(extra: Record<string, string> = {}) {
  process.env = { ...required, ...extra };
  vi.resetModules();
  return (await import('../config/env.js')).env;
}

describe('server env', () => {
  afterEach(() => {
    process.env = { ...saved };
  });

  it('boots Studio without escrow settings and with service defaults', async () => {
    const env = await loadEnv();
    expect(env.ESCROW_CONTRACT_ID).toBe('');
    expect(env.FUNDING_SECRET_KEY).toBe('');
    expect(env.EMAIL_FROM).toBe('NovaGift <noreply@novagift.dev>');
    expect(env.RESEND_BASE_URL).toBeUndefined();
    expect(env.REMINDER_INTERVAL_MS).toBe(60000);
    expect(env.SCHEDULER_PORT).toBe(24003);
    expect(env.OUTBOX_WORKER_PORT).toBe(4002);
  });

  it('keeps verified names off by default and accepts only true or false', async () => {
    expect((await loadEnv()).VERIFIED_NAMES).toBe('false');
    for (const value of ['false', 'true']) {
      expect((await loadEnv({ VERIFIED_NAMES: value })).VERIFIED_NAMES).toBe(value);
    }
    await expect(loadEnv({ VERIFIED_NAMES: 'yes' })).rejects.toThrow(/VERIFIED_NAMES/);
  });

  it('reads the rig settings', async () => {
    const env = await loadEnv({
      RESEND_BASE_URL: 'http://127.0.0.1:24025',
      EMAIL_FROM: 'NovaGift Rig <rig@example.test>',
      REMINDER_INTERVAL_MS: '5000',
      SCHEDULER_PORT: '24003',
      OUTBOX_WORKER_PORT: '24002',
    });
    expect(env).toMatchObject({ RESEND_BASE_URL: 'http://127.0.0.1:24025', REMINDER_INTERVAL_MS: 5000, OUTBOX_WORKER_PORT: 24002 });
  });

  it('rejects a mistyped mail endpoint or a reminder interval that would hammer the database', async () => {
    await expect(loadEnv({ RESEND_BASE_URL: '127.0.0.1:24025' })).rejects.toThrow();
    await expect(loadEnv({ REMINDER_INTERVAL_MS: '10' })).rejects.toThrow();
  });

  it('trusts no proxy unless TRUST_PROXY says which', async () => {
    expect((await loadEnv()).TRUST_PROXY).toBe(false);
    for (const off of ['', 'false', '0']) expect((await loadEnv({ TRUST_PROXY: off })).TRUST_PROXY).toBe(false);
  });

  it('accepts proxy names, addresses, subnets and hop counts', async () => {
    expect((await loadEnv({ TRUST_PROXY: 'loopback' })).TRUST_PROXY).toEqual(['loopback']);
    expect((await loadEnv({ TRUST_PROXY: 'loopback, 10.0.0.0/8, fd00::/8, 192.0.2.5' })).TRUST_PROXY).toEqual([
      'loopback',
      '10.0.0.0/8',
      'fd00::/8',
      '192.0.2.5',
    ]);
    expect((await loadEnv({ TRUST_PROXY: '1' })).TRUST_PROXY).toBe(1);
  });

  it('refuses TRUST_PROXY=true, unknown names, bad subnets and absurd hop counts', async () => {
    await expect(loadEnv({ TRUST_PROXY: 'true' })).rejects.toThrow(/would trust every client/);
    for (const bad of ['everyone', '10.0.0.0/33', '300.1.1.1', '11']) {
      await expect(loadEnv({ TRUST_PROXY: bad })).rejects.toThrow(/TRUST_PROXY/);
    }
  });

  it('keeps funding from USDC off unless told, with a 30-second quote and a 50 basis point allowance', async () => {
    const env = await loadEnv();
    expect([env.STUDIO_USDC_FUNDING, env.STUDIO_USDC_QUOTE_SECONDS, env.STUDIO_USDC_TOLERANCE_BPS]).toEqual(['false', 30, 50]);
    const on = await loadEnv({ STUDIO_USDC_FUNDING: 'true', STUDIO_USDC_QUOTE_SECONDS: '90', STUDIO_USDC_TOLERANCE_BPS: '0' });
    expect([on.STUDIO_USDC_FUNDING, on.STUDIO_USDC_QUOTE_SECONDS, on.STUDIO_USDC_TOLERANCE_BPS]).toEqual(['true', 90, 0]);
    const widest = await loadEnv({ STUDIO_USDC_QUOTE_SECONDS: '300', STUDIO_USDC_TOLERANCE_BPS: '10000' });
    expect([widest.STUDIO_USDC_QUOTE_SECONDS, widest.STUDIO_USDC_TOLERANCE_BPS]).toEqual([300, 10000]);
    // The shortest quote the settings allow is one that can be prepared and signed (studio-conversion.test.ts).
    expect((await loadEnv({ STUDIO_USDC_QUOTE_SECONDS: '10' })).STUDIO_USDC_QUOTE_SECONDS).toBe(10);
    // It has its own switch: USDC payouts being on says nothing about it.
    expect((await loadEnv({ USDC_PAYOUTS: 'true' })).STUDIO_USDC_FUNDING).toBe('false');
  });

  it('refuses a funding switch that is not exactly true or false, a quote outside 10 to 300 seconds and an allowance outside 0 to 10000', async () => {
    for (const flag of ['1', 'yes', 'TRUE', 'on', '']) await expect(loadEnv({ STUDIO_USDC_FUNDING: flag })).rejects.toThrow();
    for (const seconds of ['0', '1', '9', '301', '-5', '30.5', '1e2', ' 30', 'thirty', '']) await expect(loadEnv({ STUDIO_USDC_QUOTE_SECONDS: seconds })).rejects.toThrow();
    for (const bps of ['10001', '-1', '0.5', '050', 'fifty', '']) await expect(loadEnv({ STUDIO_USDC_TOLERANCE_BPS: bps })).rejects.toThrow();
  });

  it("defaults USDC to Circle's Testnet issuer and the promised minimum to 1% below the quote", async () => {
    const env = await loadEnv();
    expect(env.USDC_ISSUER).toBe('GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
    expect(env.PAYOUT_SLIPPAGE_BPS).toBe(100);
  });

  it("takes the simulator's own USDC issuer and a slippage within 10 to 1000 basis points", async () => {
    const issuer = 'GDQOE23CFSUMSVQK4Y5JHPPYK73VYCNHZHA7ENKCV37P6SUEO6XQBKPP';
    const env = await loadEnv({ USDC_ISSUER: issuer, PAYOUT_SLIPPAGE_BPS: '250' });
    expect(env).toMatchObject({ USDC_ISSUER: issuer, PAYOUT_SLIPPAGE_BPS: 250 });
  });

  it('refuses an issuer that is not an account address and a slippage outside 10 to 1000', async () => {
    await expect(loadEnv({ USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA4' })).rejects.toThrow(/USDC_ISSUER/);
    await expect(loadEnv({ PAYOUT_SLIPPAGE_BPS: '9' })).rejects.toThrow();
    await expect(loadEnv({ PAYOUT_SLIPPAGE_BPS: '1001' })).rejects.toThrow();
  });

  it('reads Reflector prices on Testnet by default: the CEX & DEX feed through the Soroban RPC', async () => {
    const env = await loadEnv();
    expect(env.ENABLE_REFLECTOR).toBe('true');
    expect(env.REFLECTOR_URL).toBe('https://soroban-testnet.stellar.org');
    expect(env.REFLECTOR_CONTRACT_ID).toBe('CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63');
    expect(env.REFLECTOR_RPC_TIMEOUT_MS).toBe(4000);
    expect(env).not.toHaveProperty('ALLOW_MOCK_PRICES');
  });

  it('honours explicit Reflector settings and refuses an absurd timeout', async () => {
    const env = await loadEnv({ ENABLE_REFLECTOR: 'false', REFLECTOR_URL: 'https://rpc.example.test', REFLECTOR_CONTRACT_ID: 'CBRV5ZEQSSCQ4FFO64OF46I3UASBVEJNE5C2MCFWVIXL4Z7DMD7PJJMF' });
    expect(env).toMatchObject({ ENABLE_REFLECTOR: 'false', REFLECTOR_URL: 'https://rpc.example.test', REFLECTOR_CONTRACT_ID: 'CBRV5ZEQSSCQ4FFO64OF46I3UASBVEJNE5C2MCFWVIXL4Z7DMD7PJJMF' });
    await expect(loadEnv({ REFLECTOR_RPC_TIMEOUT_MS: '100' })).rejects.toThrow();
  });
});
