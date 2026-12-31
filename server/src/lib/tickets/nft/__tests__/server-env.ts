/**
 * The settings config/env.ts asks for when it is imported. Import this file
 * first. Every address is loopback on a port nothing listens on.
 */
import { vi } from 'vitest';

const required = {
  NODE_ENV: 'test',
  APP_BASE_URL: 'http://127.0.0.1:33023',
  HORIZON_URL: 'http://127.0.0.1:9',
  SOROBAN_RPC_URL: 'http://127.0.0.1:9',
  NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
  DATABASE_URL: 'postgresql://postgres@127.0.0.1:9/none',
  WEB_AUTH_HOME_DOMAIN: 'localhost',
  WEB_AUTH_DOMAIN: 'localhost',
  JWT_SECRET: 'fixture-only',
  LINK_SIGNING_KEY: 'fixture-only',
  ESCROW_WEBHOOK_SECRET: 'fixture-only',
  POSTER_SIGNING_KEY: 'fixture-only',
};

for (const [name, value] of Object.entries(required)) vi.stubEnv(name, value);
