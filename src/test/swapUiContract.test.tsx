/**
 * The data-testid values of the Swap page (VITE_SOROSWAP_SWAP=true) are a public
 * interface for browser checks, like those in uiContract.test.tsx. This renders
 * every state that carries them, with the network calls mocked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import * as soroswap from '@/lib/soroswap';
import SwapPage from '@/pages/Swap';
import { useWalletStore } from '@/stores/useWalletStore';
import { HOST } from './apiMocks';

vi.mock('@/lib/soroswap', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/soroswap')>()),
  quoteSwap: vi.fn(),
  readHoldings: vi.fn(),
  addTrustline: vi.fn(),
  buildSwap: vi.fn(),
  signAndSubmitSwap: vi.fn(),
  findOutcome: vi.fn(),
}));

const SWAP_IDS = [
  'swap-page', 'swap-from-token', 'swap-to-token', 'swap-amount', 'swap-quote', 'swap-min-received',
  'swap-add-trustline', 'swap-submit', 'swap-status', 'swap-result-hash', 'swap-balance-from',
  'swap-balance-to', 'swap-error', 'swap-testnet-note', 'swap-error-hash', 'swap-result-balances', 'swap-back-to-projects',
  'swap-check-again', 'swap-line-added',
];

const seen = new Set<string>();
const collect = () => document.querySelectorAll('[data-testid]').forEach((el) => seen.add(el.getAttribute('data-testid')!));

afterEach(() => {
  cleanup();
  useWalletStore.setState({ connected: false, publicKey: '' });
});

describe('Swap page data-testid interface', () => {
  it('renders every Swap data-testid', async () => {
    const [xlm, usdc, xtar] = soroswap.swapTokens();
    const lib = vi.mocked(soroswap);
    const balances = (usdcBalance: bigint | null, ledger = 2) => ({ balances: { [xlm.id]: 1_000_000_000n, [usdc.id]: usdcBalance, [xtar.id]: 0n }, reservedXlm: 10_000_000n, ledger });
    lib.quoteSwap.mockImplementation(async (_c, from, to, amountIn) => ({ from, to, amountIn, amountOut: 28_960_891n, path: [from.id, to.id] }));
    let read: () => void = () => {};
    lib.readHoldings
      .mockResolvedValueOnce(balances(null, 1))
      .mockImplementationOnce(() => new Promise((resolve) => (read = () => resolve(balances(0n)))))
      .mockResolvedValue(balances(0n));
    lib.addTrustline.mockResolvedValue({ hash: 'f'.repeat(64), ledger: 2 });
    lib.findOutcome.mockResolvedValue(null);
    lib.buildSwap.mockResolvedValue({ tx: {}, amountOutMin: 28_671_282n, deadline: 1n } as never);
    let finish: () => void = () => {};
    lib.signAndSubmitSwap
      .mockRejectedValueOnce(new soroswap.SwapError('pending', 'f'.repeat(64)))
      .mockImplementation(() => new Promise((resolve) => (finish = () => resolve({ hash: 'f'.repeat(64), ledger: 2 }))));

    // Signed out: the panel, a quote and the connect message.
    render(<SwapPage />);
    await userEvent.type(screen.getByTestId('swap-amount'), '5');
    await screen.findByTestId('swap-min-received');
    collect();
    cleanup();

    // Signed in without a USDC trustline, then swapping: once without an answer from the network, which holds the next
    // swap back until the transaction can no longer go through, and once with it.
    useWalletStore.setState({ connected: true, publicKey: HOST, signXdr: vi.fn() });
    render(<SwapPage />);
    const addTrustline = await screen.findByTestId('swap-add-trustline');
    collect();
    await userEvent.click(addTrustline);
    await screen.findByTestId('swap-line-added');
    collect();
    read();
    await userEvent.type(screen.getByTestId('swap-amount'), '5');
    await screen.findByTestId('swap-min-received');
    await userEvent.click(screen.getByTestId('swap-submit'));
    await screen.findByTestId('swap-error-hash');
    collect();
    expect(screen.getByTestId('swap-submit')).toBeDisabled();
    lib.findOutcome.mockResolvedValue(new soroswap.SwapError('too_late', 'f'.repeat(64)));
    await userEvent.click(screen.getByTestId('swap-check-again'));
    await waitFor(() => expect(screen.getByTestId('swap-submit')).toBeEnabled());
    await userEvent.click(screen.getByTestId('swap-submit'));
    await screen.findByTestId('swap-status');
    collect();
    finish();
    await screen.findByTestId('swap-result-hash');
    collect();

    expect(SWAP_IDS.filter((id) => !seen.has(id))).toEqual([]);
  });
});
