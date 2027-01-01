import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@/test-utils';
import SwapPage from './Swap';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('Swap page', () => {
  it('explains that swaps need Testnet and offers nothing to click against a local simulator', () => {
    vi.stubEnv('VITE_SOROBAN_RPC_URL', 'http://127.0.0.1:24080');
    render(<SwapPage />);
    expect(screen.getByTestId('swap-status')).toHaveTextContent('Swaps need Stellar Testnet');
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.queryByTestId('swap-amount')).toBeNull();
    expect(screen.getByTestId('swap-testnet-note')).toHaveTextContent('Testnet prices are not real');
  });

  it('refuses any network but Testnet', () => {
    vi.stubEnv('VITE_NETWORK_PASSPHRASE', 'Public Global Stellar Network ; September 2015');
    render(<SwapPage />);
    expect(screen.getByTestId('swap-status')).toHaveTextContent('Swaps run on Stellar Testnet only');
    expect(screen.queryAllByRole('button')).toEqual([]);
  });
});

describe('the VITE_SOROSWAP_SWAP switch', () => {
  const navIds = async () => (await import('@/config/nav')).NAV.map((item) => item.id);

  it('adds the menu entry only when on', async () => {
    expect(await navIds()).not.toContain('swap');
    vi.resetModules();
    vi.stubEnv('VITE_SOROSWAP_SWAP', 'true');
    expect(await navIds()).toContain('swap');
  });

  it('routes /swap only when on', async () => {
    window.history.pushState({}, '', '/swap');
    const Off = (await import('@/App')).default;
    const first = render(<Off />, { withRouter: false });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId('swap-page')).toBeNull();
    first.unmount();
    window.history.pushState({}, '', '/create');
    const home = render(<Off />, { withRouter: false });
    expect(screen.getAllByText(/Create/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    expect(screen.queryByRole('link', { name: /Swap/ })).toBeNull();
    home.unmount();
    window.history.pushState({}, '', '/swap');

    vi.resetModules();
    vi.stubEnv('VITE_SOROSWAP_SWAP', 'true');
    const On = (await import('@/App')).default;
    render(<On />, { withRouter: false });
    expect(await screen.findByTestId('swap-page')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    expect(screen.getAllByRole('link', { name: /Swap/ })).not.toHaveLength(0);
    window.history.pushState({}, '', '/');
  });
});
