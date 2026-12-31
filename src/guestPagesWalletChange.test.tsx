/**
 * The guest's pages (an emailed gift link, a QR ticket) and a wallet change.
 *
 * A wallet change mounts the wallet's pages afresh so that nothing of the previous wallet stays on screen. The
 * guest's pages hold nothing that was loaded with a wallet session: what they show comes from the link itself, and
 * what the guest typed is the guest's. They used to be thrown away with the rest:
 *
 * - "Use my connected wallet" left the address field empty on the first press when the wallet app was on another
 *   account than this tab last showed (review round 3, finding 6): the change it caused remounted the step, and
 *   the address went to the step that was no longer there.
 * - An address or a thank-you being typed was wiped when the wallet signed out in another tab.
 *
 * The real App, wallet store, session and wallet scope; only the wallet kit and fetch are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';

const kit = vi.hoisted(() => ({ freighterAddress: vi.fn() }));
vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  StellarWalletsKit: vi.fn().mockImplementation(() => ({ openModal: vi.fn(() => new Promise<void>(() => {})), setWallet: vi.fn(), getPublicKey: vi.fn(), signTx: vi.fn() })),
  WalletNetwork: { TESTNET: 'TESTNET', PUBLIC: 'PUBLIC' },
  FREIGHTER_ID: 'freighter',
  FreighterModule: vi.fn(),
  AlbedoModule: vi.fn(),
  xBullModule: vi.fn(),
  RabetModule: vi.fn(),
  LobstrModule: vi.fn(),
  HanaModule: vi.fn(),
}));
vi.mock('@stellar/freighter-api', () => ({
  getNetworkDetails: async () => ({ network: 'TESTNET', networkPassphrase: 'TESTNET' }),
  getAddress: () => kit.freighterAddress(),
  isConnected: async () => ({ isConnected: true }),
}));

import { StellarWalletsKit } from '@creit.tech/stellar-wallets-kit';
import App from '@/App';
import type { ClaimPass } from '@/api/guest.api';
import { setSessionToken } from '@/lib/session';
import { watchWalletScope } from '@/lib/walletScope';
import { dropWalletQueries } from '@/lib/walletScopeCache';
import { useWalletStore } from '@/stores/useWalletStore';
import { GUEST_A as B, GUEST_B, HOST as A, mockApi, requestsOf } from '@/test/apiMocks';
import { fakeSessionToken } from '@/test/auraFixture';

const TOKEN = 'tok123';
const issued: ClaimPass = {
  kind: 'GIFT', status: 'ISSUED', amount: '3', assetCode: 'XLM', projectName: 'Gift for bob@example.test', senderName: 'Alice',
  expiresAt: '2026-12-31T00:00:00.000Z', walletAddress: null, canRedeem: true, windowMessage: '',
};
const none = { connected: false, publicKey: '', walletType: undefined, accountUnconfirmed: false };
function fromAnotherTab(key: string, newValue: string | null) {
  if (newValue === null) localStorage.removeItem(key);
  else localStorage.setItem(key, newValue);
  window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
}
function connectedAs(wallet: string) {
  useWalletStore.setState({ connected: true, publicKey: wallet, walletType: 'freighter', accountUnconfirmed: false });
  setSessionToken(fakeSessionToken(wallet));
  localStorage.setItem('wallet_type', 'freighter');
  localStorage.setItem('wallet_connected', 'true');
  localStorage.setItem('wallet_address', wallet);
}

const quiet: Array<{ mockRestore: () => void }> = [];
beforeEach(() => {
  quiet.push(vi.spyOn(console, 'error').mockImplementation(() => {}), vi.spyOn(console, 'debug').mockImplementation(() => {}));
  localStorage.clear();
  sessionStorage.clear();
  useWalletStore.setState(none);
  watchWalletScope();
  window.history.pushState({}, '', `/claim-pass/${TOKEN}`);
  mockApi({ [`GET /api/qr/passes/${TOKEN}`]: { body: issued } });
});
afterEach(() => {
  cleanup();
  act(() => useWalletStore.setState(none));
  localStorage.clear();
  vi.unstubAllGlobals();
  quiet.splice(0).forEach((spy) => spy.mockRestore()); // only these: the test setup's own stand-ins stay in place
  window.history.pushState({}, '', '/');
});

describe("the guest's pages are not the wallet's pages", () => {
  it('"Use my connected wallet" fills the address on the first press when the wallet app is on another account', async () => {
    connectedAs(A); // what this tab last showed
    kit.freighterAddress.mockResolvedValue({ address: B }); // the wallet app has moved to another account since
    render(<App />);
    const field = await screen.findByTestId('wallet-address-input');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Use my connected wallet' }));
    await waitFor(() => expect(useWalletStore.getState().publicKey).toBe(B));
    await waitFor(() => expect(screen.getByTestId('wallet-address-input')).toHaveValue(B));
    expect(screen.getByTestId('wallet-address-input'), 'the same field, not a new one').toBe(field);
    expect(screen.getByTestId('claim-review')).toHaveTextContent(B);
  });

  it('keeps the address the guest typed when the wallet signs out in another tab', async () => {
    connectedAs(A);
    render(<App />);
    const field = await screen.findByTestId('wallet-address-input');
    fireEvent.change(field, { target: { value: GUEST_B } });
    act(() => {
      fromAnotherTab('auth_token', null);
      fromAnotherTab('novagift.walletScope', JSON.stringify({ wallet: '', at: Date.now(), id: 'x' }));
    });
    expect(useWalletStore.getState().connected).toBe(false);
    expect(screen.getByTestId('wallet-address-input')).toHaveValue(GUEST_B);
    expect(screen.getByTestId('wallet-address-input')).toBe(field);
    expect(screen.queryByText('Loading your gift…'), 'the gift is not loaded again from nothing').toBeNull();
  });
});

// Review A4 and A12 (the part the guest exemption made worse): the claim page stays mounted across a wallet change,
// so an address that the button took from a wallet stayed in the field after that wallet had left the browser.
describe('an address taken from the connected wallet belongs to that wallet', () => {
  const REMOVED = 'The wallet this address came from is no longer connected here, so the address was removed.';
  const fill = async () => {
    render(<App />);
    const field = await screen.findByTestId('wallet-address-input');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Use my connected wallet' }));
    await waitFor(() => expect(field).toHaveValue(A));
    return field;
  };

  it('is removed when that wallet signs out in another tab, and the page says why', async () => {
    connectedAs(A);
    kit.freighterAddress.mockResolvedValue({ address: A });
    const field = await fill();
    act(() => {
      fromAnotherTab('auth_token', null);
      fromAnotherTab('novagift.walletScope', JSON.stringify({ wallet: '', at: Date.now(), id: 'x' }));
    });
    expect(field).toHaveValue('');
    expect(screen.queryByTestId('claim-review')).toBeNull();
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
    expect(screen.getByTestId('wallet-address-removed')).toHaveTextContent(REMOVED);
    expect(document.body.textContent).not.toContain(A);
  });

  it('is removed when another wallet takes over the browser', async () => {
    connectedAs(A);
    kit.freighterAddress.mockResolvedValue({ address: A });
    const field = await fill();
    act(() => fromAnotherTab('novagift.walletScope', JSON.stringify({ wallet: B, at: Date.now(), id: 'y' })));
    expect(field).toHaveValue('');
    expect(screen.getByTestId('wallet-address-removed')).toBeVisible();
  });

  it('is removed on Disconnect in this tab', async () => {
    connectedAs(A);
    kit.freighterAddress.mockResolvedValue({ address: A });
    const field = await fill();
    await act(() => useWalletStore.getState().disconnect());
    expect(field).toHaveValue('');
  });

  it('stays once the guest has made it their own by editing it, like any address they typed', async () => {
    connectedAs(A);
    kit.freighterAddress.mockResolvedValue({ address: A });
    const field = await fill();
    fireEvent.change(field, { target: { value: GUEST_B } }); // the guest pastes their own over it
    act(() => {
      fromAnotherTab('auth_token', null);
      fromAnotherTab('novagift.walletScope', JSON.stringify({ wallet: '', at: Date.now(), id: 'z' }));
    });
    expect(field).toHaveValue(GUEST_B);
    expect(screen.queryByTestId('wallet-address-removed')).toBeNull();
  });

  // Outside review, finding 1: the wallet can take its time, and the guest does not wait for it.
  it('does not take the place of an address the guest pasted while the wallet was still connecting: what they pasted is what is collected to', async () => {
    connectedAs(A);
    kit.freighterAddress.mockResolvedValue({ address: A });
    const api = mockApi({
      [`GET /api/qr/passes/${TOKEN}`]: { body: issued },
      [`POST /api/qr/passes/${TOKEN}/redeem`]: { body: { success: true, amount: '3', assetCode: 'XLM' } },
      'GET /api/qr/payout-options': { status: 503 },
    });
    render(<App />);
    const field = await screen.findByTestId('wallet-address-input');
    let walletAnswers!: (answer: { address: string }) => void;
    kit.freighterAddress.mockReturnValue(new Promise((resolve) => (walletAnswers = resolve)));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Use my connected wallet' }));
    expect(await screen.findByRole('button', { name: 'Connecting…' })).toBeDisabled();

    await user.click(field);
    await user.paste(GUEST_B);
    expect(field).toHaveValue(GUEST_B);
    await act(async () => walletAnswers({ address: A }));
    expect(await screen.findByRole('button', { name: 'Use my connected wallet' })).toBeEnabled(); // the wallet has answered
    expect(field).toHaveValue(GUEST_B);
    expect(screen.getByTestId('claim-review')).toHaveTextContent(GUEST_B);
    expect(document.body.textContent).not.toContain(A);

    await user.click(screen.getByTestId('claim-confirm'));
    await waitFor(() => expect(requestsOf(api).filter((r) => r.key.endsWith('/redeem')).map((r) => r.body)).toEqual([{ wallet: GUEST_B }]));
  });

  it('still fills the field when the guest began to type while it was connecting and then emptied it again', async () => {
    connectedAs(A);
    kit.freighterAddress.mockResolvedValue({ address: A });
    render(<App />);
    const field = await screen.findByTestId('wallet-address-input');
    let walletAnswers!: (answer: { address: string }) => void;
    kit.freighterAddress.mockReturnValue(new Promise((resolve) => (walletAnswers = resolve)));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Use my connected wallet' }));
    await user.type(field, 'G');
    await user.clear(field);
    await act(async () => walletAnswers({ address: A }));
    await waitFor(() => expect(field).toHaveValue(A));
  });

  it('is never the address this browser merely remembers: a wallet that cannot be asked silently is asked, not assumed', async () => {
    // The person before used xBull's web wallet here; the browser still remembers their address.
    localStorage.setItem('wallet_type', 'xbull');
    localStorage.setItem('wallet_connected', 'true');
    localStorage.setItem('wallet_address', A);
    render(<App />);
    const field = await screen.findByTestId('wallet-address-input');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Use my connected wallet' }));
    const opened = () => vi.mocked(StellarWalletsKit).mock.results.some((made) => (made.value as { openModal: { mock: { calls: unknown[] } } }).openModal.mock.calls.length > 0);
    await waitFor(() => expect(opened(), 'the wallet itself is asked').toBe(true));
    expect(field, "the previous person's address is not put in the field").toHaveValue('');
    expect(document.body.textContent).not.toContain(A);
    expect(screen.queryByTestId('claim-review')).toBeNull();
  });
});

describe('what a wallet change drops from the request cache', () => {
  it("drops everything loaded for the wallet and keeps the guest's link and ticket", () => {
    const client = new QueryClient();
    client.setQueryData(['project', 'p1'], { name: 'A private project' });
    client.setQueryData(['studio', 'projects', 'list', 'page'], [{ id: 'p1' }]);
    client.setQueryData(['activity', {}], [{ id: 'a1' }]);
    client.setQueryData(['aura', A], { auraPoints: 10 });
    client.setQueryData(['claim-pass', TOKEN], issued);
    client.setQueryData(['qr-ticket', 'code'], { status: 'ACTIVE' });
    dropWalletQueries(client);
    expect(client.getQueryCache().getAll().map((query) => query.queryKey[0]).sort()).toEqual(['claim-pass', 'qr-ticket']);
  });
});
