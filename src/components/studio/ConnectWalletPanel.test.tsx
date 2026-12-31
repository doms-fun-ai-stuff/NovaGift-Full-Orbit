import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HOST, mockApi, requestsOf } from '@/test/apiMocks';

const TESTNET = 'Test SDF Network ; September 2015';
const PUBLIC = 'Public Global Stellar Network ; September 2015';

const { kitMock, freighter } = vi.hoisted(() => ({
  kitMock: { openModal: vi.fn(), setWallet: vi.fn(), getPublicKey: vi.fn(), signTx: vi.fn() },
  freighter: { getNetworkDetails: vi.fn(), getAddress: vi.fn(), isConnected: vi.fn() },
}));
// The real kit wrapper, store, SEP-10 login and bootstrap run; only the wallet itself is faked.
vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  StellarWalletsKit: vi.fn().mockImplementation(() => kitMock),
  WalletNetwork: { TESTNET: 'Test SDF Network ; September 2015', PUBLIC: 'Public Global Stellar Network ; September 2015' },
  FREIGHTER_ID: 'freighter',
  FreighterModule: vi.fn(),
  AlbedoModule: vi.fn(),
  xBullModule: vi.fn(),
  RabetModule: vi.fn(),
  LobstrModule: vi.fn(),
  HanaModule: vi.fn(),
}));
vi.mock('@stellar/freighter-api', () => freighter);

import { useStudioAuthBootstrap } from '@/hooks/useStudioAuthBootstrap';
import { useWalletStore } from '@/stores/useWalletStore';
import { clearSessionToken, getSessionToken } from '@/lib/session';
import { ConnectWalletPanel } from './ConnectWalletPanel';
import { DEV_WALLET_ID } from '@/lib/wallet/devWallet';

const TOKEN = ['e30', btoa(JSON.stringify({ exp: 4102444800 })).replace(/=+$/, ''), 'sig'].join('.');

/** How Studio pages compose the bootstrap and the panel. */
function StudioGate() {
  const { bootstrapping, hasSession, authError, retry } = useStudioAuthBootstrap();
  if (bootstrapping) return <p>Authorizing wallet…</p>;
  return hasSession ? <p>Signed in</p> : <ConnectWalletPanel authError={authError} retry={retry} />;
}

describe('ConnectWalletPanel with a real-wallet sign-in', () => {
  beforeEach(() => {
    localStorage.clear();
    clearSessionToken();
    useWalletStore.setState({ publicKey: '', connected: false, connecting: false, walletType: undefined, _initialized: true });
    kitMock.openModal.mockReset().mockImplementation(async (opts: { onWalletSelected: (w: { id: string }) => void }) => {
      opts.onWalletSelected({ id: 'freighter' });
    });
    kitMock.getPublicKey.mockReset().mockResolvedValue(HOST);
    kitMock.signTx.mockReset().mockResolvedValue({ result: 'signed-challenge' });
    freighter.getNetworkDetails.mockReset().mockResolvedValue({ network: 'TESTNET', networkPassphrase: TESTNET });
    freighter.isConnected.mockReset().mockResolvedValue({ isConnected: true });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const sep10 = () =>
    mockApi({
      'POST /auth/sep10/challenge': { body: { xdr: 'challenge-xdr' } },
      'POST /auth/sep10/verify': { body: { token: TOKEN } },
    });

  it('connects, asks the wallet to approve the Testnet sign-in, and signs in', async () => {
    const api = sep10();
    render(<StudioGate />);
    expect(screen.getByText(/approve a sign-in to NovaGift Studio\. It is not a payment/)).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('connect-wallet'));

    expect(await screen.findByText('Signed in')).toBeInTheDocument();
    expect(kitMock.signTx).toHaveBeenCalledWith({ xdr: 'challenge-xdr', publicKeys: [HOST], network: TESTNET });
    expect(requestsOf(api)[0]).toEqual({ key: 'POST /auth/sep10/challenge', body: { account: HOST } });
    expect(getSessionToken()).toBe(TOKEN);
  });

  it('refuses to sign while the wallet is on another network, and says how to fix it', async () => {
    sep10();
    freighter.getNetworkDetails.mockResolvedValue({ network: 'PUBLIC', networkPassphrase: PUBLIC });
    render(<StudioGate />);
    await userEvent.click(screen.getByTestId('connect-wallet'));

    const feedback = await screen.findByTestId('wallet-feedback');
    expect(feedback).toHaveTextContent('Your wallet is set to PUBLIC. Switch it to Testnet');
    expect(feedback).toHaveAttribute('role', 'alert');
    expect(kitMock.signTx).not.toHaveBeenCalled();
    expect(getSessionToken()).toBeNull();
  });

  it.each<[string, unknown]>([
    ['Varial, a bare text', 'User declined access'],
    ['Rabet, its own answer', { error: 'user-rejected' }],
    ['Albedo, an answer with a code', { error: { message: 'Action request was rejected by the user.', code: -4 } }],
  ])('returns to the Connect button without an error when the sign-in is declined: %s', async (_, no) => {
    sep10();
    kitMock.signTx.mockRejectedValueOnce(no);
    render(<StudioGate />);
    await userEvent.click(screen.getByTestId('connect-wallet'));

    const feedback = await screen.findByTestId('wallet-feedback');
    expect(feedback).toHaveTextContent('You declined the sign-in in your wallet. Nothing was signed');
    expect(feedback).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // Trying again only asks for the sign-in: the wallet is still connected.
    await userEvent.click(screen.getByTestId('connect-wallet'));
    expect(await screen.findByText('Signed in')).toBeInTheDocument();
    expect(kitMock.openModal).toHaveBeenCalledTimes(1);
  });

  it('signs in a pop-up wallet (xBull without its extension) only from a button press', async () => {
    sep10();
    kitMock.openModal.mockImplementation(async (opts: { onWalletSelected: (w: { id: string }) => void }) => {
      opts.onWalletSelected({ id: 'xbull' });
    });
    render(<StudioGate />);
    await userEvent.click(screen.getByTestId('connect-wallet'));

    // A pop-up opened outside a click would be blocked, so the sign-in waits for one.
    expect(await screen.findByRole('button', { name: 'Sign in with your wallet' })).toBeInTheDocument();
    expect(kitMock.signTx).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('connect-wallet'));
    expect(await screen.findByText('Signed in')).toBeInTheDocument();
  });

  const DECLINED = 'You declined in your wallet, so nothing was signed.';
  it.each<[string, unknown, string, string]>([
    ['Varial says no, bare text', 'The user rejected this request.', DECLINED, 'status'],
    ['LOBSTR says no, bare text', 'User declined access', DECLINED, 'status'],
    ['xBull says no, an Error', new Error('Request rejected from the wallet'), DECLINED, 'status'],
    ['Rabet says no, its own answer', { error: 'user-rejected' }, DECLINED, 'status'],
    ['Albedo says no, an answer with a code', { error: { message: 'Action request was rejected by the user.', code: -4 } }, DECLINED, 'status'],
    ['a locked wallet', new Error('Extension locked'), 'Your wallet could not connect: Extension locked.', 'alert'],
    ['a refusal only in the name', Object.assign(new Error('Unlock your wallet'), { name: 'UnhandledRejectionError' }), 'Your wallet could not connect: Unlock your wallet.', 'alert'],
    ['an answer of another kind', { error: { message: 'External error occurred.', code: -2 } }, 'Your wallet could not connect: Connection failed.', 'alert'],
  ])('says what became of a connection: %s', async (_wallet, failure, told, role) => {
    const api = sep10();
    kitMock.getPublicKey.mockRejectedValueOnce(failure);
    render(<StudioGate />);
    await userEvent.click(screen.getByTestId('connect-wallet'));

    const feedback = await screen.findByTestId('wallet-feedback');
    expect(feedback.textContent).toBe(told);
    expect(feedback).toHaveAttribute('role', role);
    expect(kitMock.signTx).not.toHaveBeenCalled();
    expect(requestsOf(api)).toEqual([]);

    // The same button connects at the second try.
    await userEvent.click(screen.getByTestId('connect-wallet'));
    expect(await screen.findByText('Signed in')).toBeInTheDocument();
  });

  it('says that a wallet did not answer, never that anybody declined', async () => {
    sep10();
    kitMock.getPublicKey.mockReturnValue(new Promise(() => {}));
    render(<StudioGate />);
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByTestId('connect-wallet'));
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(screen.getByTestId('wallet-feedback').textContent).toMatch(/^Your wallet did not answer\./);
      expect(screen.getByTestId('wallet-feedback')).toHaveAttribute('role', 'alert');
    } finally {
      vi.useRealTimers();
    }
  });

  it('explains a missing wallet extension with links to install one', async () => {
    kitMock.getPublicKey.mockRejectedValue(new Error('Freighter is not connected'));
    freighter.isConnected.mockResolvedValue({ isConnected: false });
    render(<StudioGate />);
    expect(await screen.findByText(/^Varial \(formerly Freighter\) was not found in this browser/)).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('connect-wallet'));
    const feedback = await screen.findByTestId('wallet-feedback');
    expect(feedback).toHaveTextContent('No wallet extension answered in this browser');
    expect(screen.getByRole('link', { name: 'Get Varial' })).toHaveAttribute('href', 'https://varialwallet.com');
    // The sentence sends people to the same addresses as the links under it.
    for (const link of within(feedback).getAllByRole('link')) {
      expect(feedback).toHaveTextContent(new URL((link as HTMLAnchorElement).href).host);
    }
    await waitFor(() => expect(useWalletStore.getState().connected).toBe(false));
  });
});

describe('after Sign out with the local dev wallet (Docker review)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    sessionStorage.clear();
    useWalletStore.setState({ connected: false, publicKey: '' });
  });

  it('says Signed out and offers Sign in, never "Varial was not found"', async () => {
    vi.stubEnv('DEV', true);
    vi.stubEnv('VITE_DEV_WALLET', 'true');
    vi.stubEnv('VITE_NETWORK', 'testnet');
    freighter.isConnected.mockResolvedValue({ isConnected: false });
    sessionStorage.setItem('novagift:dev-wallet-disconnected', '1'); // what Sign out leaves behind
    useWalletStore.setState({ connected: false, publicKey: '', walletType: DEV_WALLET_ID } as Partial<ReturnType<typeof useWalletStore.getState>>);
    render(<ConnectWalletPanel authError={null} retry={vi.fn()} />);
    expect(screen.getByTestId('signed-out')).toHaveTextContent('Signed out. Sign in to continue.');
    expect(screen.getByTestId('connect-wallet')).toHaveTextContent('Sign in');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/was not found in this browser/)).toBeNull();
  });
});
