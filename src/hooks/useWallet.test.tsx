import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const { addToast, connectFailure } = vi.hoisted(() => ({ addToast: vi.fn(), connectFailure: vi.fn() }));
vi.mock('./useToast.helpers', () => ({ useToast: () => ({ addToast }) }));
vi.mock('../lib/telemetry', () => ({ walletTelemetry: { walletDetected: vi.fn(), connectAttempt: vi.fn(), connectFailure } }));

import { useWallet } from './useWallet';
import { useWalletStore } from '../stores/useWalletStore';

type Outcome = 'error' | 'no_public_key' | 'modal_open_failed';
async function connectThatEnds(outcome: Outcome, error?: string) {
  useWalletStore.setState({ init: async () => {}, connecting: false, connect: async () => ({ connected: false, publicKey: '', outcome, error }) });
  const { result } = renderHook(() => useWallet());
  await act(() => result.current.connect());
}

beforeEach(() => vi.clearAllMocks());

it("reports a failed connection by its outcome, never in the wallet's own words, which can hold an address", async () => {
  await connectThatEnds('error', 'Account GABC is locked');
  await connectThatEnds('modal_open_failed', 'Popup blocked');
  await connectThatEnds('no_public_key');
  expect(connectFailure.mock.calls).toEqual([['error'], ['modal_open_failed'], ['no_public_key']]);
});
