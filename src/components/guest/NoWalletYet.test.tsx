import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { mockApi, onLedger } from '@/test/apiMocks';
import { WalletAddressStep } from './WalletAddressStep';

vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({}) } }));

/** How often the settings were read (requestsOf leaves these requests out). */
const reads = (api: ReturnType<typeof mockApi>) => api.mock.calls.filter(([url]) => String(url).endsWith('/api/qr/settings')).length;
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WalletAddressStep amount="3" assetCode="XLM" gift={{ token: 'pass' }} busy={false} confirmLabel="Claim 3 XLM" onConfirm={vi.fn()} />
    </QueryClientProvider>,
  );

// The wallet named here has to be able to show the gift: on Testnet that is one that can be switched to Testnet.
describe('the advice for a guest without a wallet', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('names a wallet that shows a gift on Testnet, and says to switch it there', async () => {
    const api = mockApi(onLedger('testnet'));
    show();
    const help = screen.getByText('No Stellar wallet yet?');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reads(api), 'nothing is read for a guest who has a wallet').toBe(0);
    await userEvent.click(help);
    expect(await screen.findByText('In Varial, open Settings, then Network, and choose Test Net. On another network the wallet does not show this gift.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Varial (formerly Freighter)' })).toHaveAttribute('href', 'https://varialwallet.com');
    expect(help.closest('details')).not.toHaveTextContent(/lobstr/i);
  });

  it('sends nobody to install a wallet on the local simulation, where no wallet shows the gift, and says nothing of Testnet', async () => {
    const api = mockApi(onLedger('simulated'));
    show();
    const help = screen.getByText('No Stellar wallet yet?');
    await userEvent.click(help);
    await waitFor(() => expect(reads(api)).toBe(1));
    expect(await screen.findByText(/a wallet app does not show its gifts, so there is nothing to install/)).toBeInTheDocument();
    expect(help.closest('details')).not.toHaveTextContent(/test ?net|varial/i);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
