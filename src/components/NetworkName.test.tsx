import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, waitFor } from '@/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render as rtlRender } from '@testing-library/react';
import { confirmedPayout, makeFunding, mockApi, TEST_SETTINGS } from '@/test/apiMocks';
import App from '@/App';
import { PayoutReceipt } from '@/components/guest/PayoutReceipt';
import { FundingPanel } from '@/components/studio/FundingPanel';
import { networkKind } from '@/hooks/useNetworkName';
import { Header } from '@/components/layout/Header';

const sim = { 'GET /api/qr/settings': { body: { ...TEST_SETTINGS, network: 'simulated' } } };
const withClient = (ui: React.ReactElement) => rtlRender(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

describe('naming the network from the public settings', () => {
  afterEach(() => {
    window.history.pushState({}, '', '/');
    vi.unstubAllGlobals();
  });

  it('prefers the server, and falls back to the build until it answers', () => {
    expect(networkKind('simulated', 'testnet')).toBe('simulated');
    expect(networkKind('testnet', 'testnet')).toBe('testnet');
    expect(networkKind(null, 'testnet')).toBe('testnet');
    expect(networkKind(null, 'mainnet')).toBe('mainnet');
  });

  it('says Local simulation in the header and on the gift form in sim, Stellar Testnet on Testnet', async () => {
    mockApi(sim);
    window.history.pushState({}, '', '/create');
    const { unmount } = render(<App />, { withRouter: false });
    expect(await screen.findByText('Local simulation')).toBeInTheDocument();
    expect(screen.getByTestId('gift-network')).toHaveTextContent('Local simulation ·');
    expect(screen.queryByText('Stellar Testnet')).toBeNull();
    unmount();
  });

  it('says Stellar Testnet in the header on Testnet', async () => {
    mockApi({});
    render(<Header />);
    expect(await screen.findByText('Stellar Testnet')).toBeInTheDocument();
  });

  it('names no network in the header until the server has said which, and none if it cannot be asked', async () => {
    mockApi(sim);
    const { unmount } = render(<Header />);
    const place = () => document.querySelector('.nova-network');
    expect(place()?.textContent?.trim()).toBe('');
    expect(await screen.findByText('Local simulation')).toBe(place());
    unmount();
    mockApi({ 'GET /api/qr/settings': { status: 503, body: { error: 'unavailable', message: 'Not now.' } } });
    render(<Header />);
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/api/qr/settings')).length).toBeGreaterThan(0));
    expect(place()?.textContent?.trim()).toBe('');
  });

  it('names the network on the funding panel', async () => {
    mockApi(sim);
    withClient(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={null} onRecorded={vi.fn()} />);
    expect(await screen.findByText('Network: Local simulation')).toBeInTheDocument();
  });

  it('says a receipt on the local simulation has no public explorer page', async () => {
    mockApi(sim);
    withClient(<PayoutReceipt payout={confirmedPayout({ explorerUrl: null })} amount="3" assetCode="XLM" />);
    expect(await screen.findByTestId('receipt-local-ledger')).toHaveTextContent('Recorded on the local simulation');
    expect(screen.queryByRole('link', { name: 'View on Stellar Expert' })).toBeNull();
  });
});
