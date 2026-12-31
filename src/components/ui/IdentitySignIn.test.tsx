import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@/test-utils';
import { HOST, mockApi } from '@/test/apiMocks';
import { UnifiedHeaderPill } from './UnifiedHeaderPill';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useToast.helpers', async (original) => ({
  ...await original<typeof import('@/hooks/useToast.helpers')>(),
  useToast: () => ({ addToast: toast }),
}));
vi.mock('@/hooks/useNotifications', () => ({
  useNotifications: () => ({
    access: 'signed-out', summary: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: [] },
    signIn: async () => { throw { code: 'not_checked' }; },
  }),
}));
vi.mock('@/hooks/useAura', () => ({
  useAura: () => ({
    wallet: HOST, status: 'signed-out',
    signIn: async () => { throw { code: 'unsupported_signers' }; },
  }),
}));
vi.mock('@/hooks/useBalances', () => ({ useBalances: () => ({ xlm: '0', balances: [], loading: false }) }));
vi.mock('@/hooks/usePrices', () => ({ usePrices: () => ({ prices: [], priceOf: () => undefined }) }));

afterEach(() => { vi.unstubAllGlobals(); });

it('keeps the reason for a refused sign-in at both header buttons', async () => {
  mockApi({});
  render(<UnifiedHeaderPill wallet={{ connected: true, publicKey: HOST }} onConnect={vi.fn()} onDisconnect={vi.fn()} />);
  fireEvent.click(screen.getByTestId('aura-connect'));
  await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/own key alone cannot approve a payment/), 'warning'));
  fireEvent.click(screen.getByRole('button', { name: /^Notifications, / }));
  fireEvent.click(screen.getByTestId('bell-sign-in'));
  expect(await screen.findByRole('alert')).toHaveTextContent(/ledger.*try signing in again/);
});
