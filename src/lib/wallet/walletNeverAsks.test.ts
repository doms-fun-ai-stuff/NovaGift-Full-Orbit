import { afterEach, expect, it, vi } from 'vitest';
import { walletNeverAsks } from './walletNeverAsks';

afterEach(() => vi.unstubAllEnvs());

it('only the throwaway test wallet signs without asking, and not when its simulated prompt is on', () => {
  expect(walletNeverAsks(), "a wallet of the person's own always asks").toBe(false);
  vi.stubEnv('VITE_DEV_WALLET', 'true');
  vi.stubEnv('VITE_NETWORK', 'testnet');
  expect(walletNeverAsks()).toBe(true);
  vi.stubEnv('VITE_DEV_WALLET_PROMPT', 'true');
  expect(walletNeverAsks()).toBe(false);
  vi.stubEnv('VITE_DEV_WALLET_PROMPT', 'false');
  vi.stubEnv('DEV', false); // a production build carries no such wallet
  expect(walletNeverAsks()).toBe(false);
});
