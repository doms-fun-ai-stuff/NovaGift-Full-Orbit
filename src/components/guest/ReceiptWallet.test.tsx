import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Payout } from '@/api/funding.api';
import { confirmedPayout, GUEST_A, GUEST_B, HOST, makePayout, mockApi, requestsOf, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { useWalletStore } from '@/stores/useWalletStore';
import { PayoutReceipt } from './PayoutReceipt';

const BALANCES = `GET /api/wallet/balances/${GUEST_A}`;
const balances = (...lines: Array<{ code: string; issuer: string | null; balance: string }>) => ({
  body: { ok: true, xlm: '12.5000000', balances: [...lines, { code: 'XLM', issuer: null, balance: '1012.5000000' }] },
});
const USDC = { code: 'USDC', issuer: TEST_SETTINGS.usdc.issuer, balance: '6.6123456' };
const paid = confirmedPayout({ requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '66123456', destination: GUEST_A });

const connect = (publicKey: string, accountUnconfirmed = false) => act(() => useWalletStore.setState({ connected: !!publicKey, publicKey, accountUnconfirmed }));
const show = (payout: Payout, network: 'simulated' | 'testnet' | null = 'testnet') =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PayoutReceipt payout={payout} amount="3" assetCode="XLM" network={network ?? undefined} />
    </QueryClientProvider>,
  );
/** Long enough for an answer to be read, when one was asked for. */
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));

beforeEach(() => connect(GUEST_A));
afterEach(() => {
  connect('');
  vi.unstubAllGlobals();
});

it('says what the paid wallet holds now, when it is the one connected here: XLM, and the USDC NovaGift pays', async () => {
  mockApi({ [BALANCES]: balances({ code: 'USDC', issuer: HOST, balance: '900.0000000' }, USDC) });
  show(paid);
  await waitFor(() => expect(screen.getByTestId('receipt-wallet')).toHaveTextContent(/^Your connected wallet now holds 1,012.5 XLM and 6.6123456 USDC on Stellar Testnet.$/));
});

it.each<[string, 'simulated' | null, unknown, RegExp]>([
  ['the page', 'simulated', 'testnet', / USDC \(simulated\)\.$/],
  ['the settings, where the page names none', null, 'simulated', / USDC \(simulated\)\.$/],
  ['the settings, on Stellar Testnet', null, 'testnet', / USDC on Stellar Testnet\.$/],
  ['nobody', null, undefined, /6.6123456 USDC\.$/],
])('the ledger is the one named by %s', async (_who, named, setting, says) => {
  mockApi({ [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, network: setting } }, [BALANCES]: balances(USDC) });
  // The local simulation has no public page for a payment, and none is linked.
  show({ ...paid, explorerUrl: null }, named);
  await waitFor(() => expect(screen.getByTestId('receipt-wallet')).toHaveTextContent(says));
  // One receipt never says both: its own line about the simulation goes with this one.
  expect(!!screen.queryByTestId('receipt-local-ledger')).toBe(String(says).includes('simulated'));
  expect(screen.queryByRole('link')).toBeNull();
});

it('says nothing for an address this browser only remembers, until the wallet itself has named it', async () => {
  const api = mockApi({ [BALANCES]: balances(USDC) });
  connect(GUEST_A, true);
  show(paid);
  await settled();
  expect(requestsOf(api)).toEqual([]);
  expect(screen.queryByTestId('receipt-wallet')).toBeNull();
  connect(GUEST_A);
  await waitFor(() => expect(screen.getByTestId('receipt-wallet')).toBeVisible());
});

it('names XLM alone for a wallet without that USDC', async () => {
  mockApi({ [BALANCES]: balances({ code: 'USDC', issuer: HOST, balance: '900.0000000' }) });
  show(confirmedPayout({ destination: GUEST_A }));
  await waitFor(() => expect(screen.getByTestId('receipt-wallet')).toHaveTextContent(/^Your connected wallet now holds 1,012.5 XLM on Stellar Testnet.$/));
});

it('says nothing, and asks nothing, for another wallet, for none, and before the payment is confirmed', async () => {
  const api = mockApi({ [BALANCES]: balances(USDC) });
  show(makePayout({ destination: GUEST_A }));
  await settled();
  connect(GUEST_B);
  show(paid);
  await settled();
  connect('');
  await settled();
  expect(requestsOf(api)).toEqual([]);
  expect(screen.queryByTestId('receipt-wallet')).toBeNull();
});

it('leaves the receipt as it was with USDC payouts switched off, or when the balance cannot be read', async () => {
  const off = mockApi({ [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, usdcPayouts: false } } });
  const { unmount } = show(paid);
  await settled();
  expect(requestsOf(off)).toEqual([]);
  expect(screen.queryByTestId('receipt-wallet')).toBeNull();
  unmount();

  const failing = mockApi({ [BALANCES]: { status: 502, body: { ok: false, error: 'horizon_unavailable' } } });
  show(paid);
  await waitFor(() => expect(requestsOf(failing)).toHaveLength(1));
  await settled();
  expect(screen.queryByTestId('receipt-wallet')).toBeNull();
  expect(screen.getByText('Paid: 6.6123456 USDC')).toBeVisible();
});
