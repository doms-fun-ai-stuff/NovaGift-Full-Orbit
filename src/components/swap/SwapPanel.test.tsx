import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, makeQueryClient, render, screen, waitFor } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { Account, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import * as soroswap from '@/lib/soroswap';
import { onBalanceChange } from '@/lib/walletBalance';
import { useWalletStore } from '@/stores/useWalletStore';
import { SwapPanel } from './SwapPanel';
import { dropMemory, noteRequest } from './swapRecord';

vi.mock('@/lib/soroswap', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/soroswap')>()),
  quoteSwap: vi.fn(),
  readHoldings: vi.fn(),
  addTrustline: vi.fn(),
  buildSwap: vi.fn(),
  signAndSubmitSwap: vi.fn(),
  findOutcome: vi.fn(),
}));

const OWNER = 'GAPWPEZ5IMHAH7KO5QVJENKN2PMRC6ILAFX75RLF52C6EG6ULPFP23JP';
const HASH = 'e'.repeat(64);
const XLM = 10_000_000n;
const [xlm, usdc, xtar] = soroswap.swapTokens();
const lib = vi.mocked(soroswap);
/** Balances as read at one ledger; the swaps and new lines here are confirmed in ledger 9. */
const holdings = (usdcBalance: bigint | null, xlmBalance = 100n * XLM, ledger = 5): soroswap.Holdings => ({
  balances: { [xlm.id]: xlmBalance, [usdc.id]: usdcBalance, [xtar.id]: 0n },
  reservedXlm: XLM,
  ledger,
});
const quoteFor = (amountIn: bigint) => ({ from: xlm, to: usdc, amountIn, amountOut: 28_960_891n, path: [xlm.id, usdc.id] });

const signXdr = vi.fn();
function connect() {
  useWalletStore.setState({ connected: true, publicKey: OWNER, signXdr });
}

/**
 * How long a test waits for the quote. It shows about 0.4 seconds after the last key (the page's typing pause), but twice on
 * 28 December 2026, in the whole suite on a busy machine, it was not there after Testing Library's one second. Under vitest's
 * 5 seconds for a test, so that a missing quote is still named, and under the page's own refresh (15 seconds), so that a
 * quote that got lost still fails.
 */
const QUOTE_WAIT_MS = 3_000;
const quoteShown = () => screen.findByTestId('swap-min-received', undefined, { timeout: QUOTE_WAIT_MS });

async function typeAmount(value: string) {
  await userEvent.type(screen.getByTestId('swap-amount'), value);
  return quoteShown();
}

const plan = { tx: {}, amountOutMin: 28_671_282n, deadline: 1n } as never;
/** A connected wallet with its balances read, an amount and a quote: the next press swaps. */
async function readyToSwap(options?: Parameters<typeof render>[1]) {
  connect();
  lib.buildSwap.mockResolvedValue(plan);
  render(<SwapPanel />, options);
  await screen.findByText('Balance: 100 XLM');
  await typeAmount('5');
}

beforeEach(() => {
  lib.quoteSwap.mockImplementation(async (_config, _from, _to, amountIn) => quoteFor(amountIn));
  lib.readHoldings.mockResolvedValue(holdings(0n));
  lib.findOutcome.mockResolvedValue(null); // a look that finds nothing yet
});
afterEach(() => {
  cleanup();
  dropMemory();
  sessionStorage.clear();
  vi.useRealTimers();
  useWalletStore.setState({ connected: false, publicKey: '' });
  vi.resetAllMocks();
});

describe('Swap panel', () => {
  it.each([
    ['no pool can make it', () => new soroswap.SwapError('no_route')],
    ['the network does not answer', () => new Error('Failed to fetch')],
  ])('an amount without a quote is not asked for again: %s', async (_, why) => {
    lib.quoteSwap.mockRejectedValue(why());
    render(<SwapPanel />); // no wallet connected: the line below speaks of that, and nothing else says that there is no quote
    await userEvent.type(screen.getByTestId('swap-amount'), '5');
    await waitFor(() => expect(screen.getByTestId('swap-quote')).toHaveTextContent('No quote for this amount right now.'), { timeout: QUOTE_WAIT_MS });
    expect(screen.getByTestId('swap-quote')).not.toHaveTextContent('Enter an amount');
    await userEvent.clear(screen.getByTestId('swap-amount'));
    await waitFor(() => expect(screen.getByTestId('swap-quote')).toHaveTextContent('Enter an amount, such as 5 or 2.5, to see a quote.'));
  });

  it('an amount with a comma asks for no quote, and an example shows how to write it', async () => {
    connect();
    render(<SwapPanel />);
    await screen.findByText('Balance: 100 XLM');
    await userEvent.type(screen.getByTestId('swap-amount'), '2,5');
    await new Promise((done) => setTimeout(done, 600)); // longer than the typing pause
    expect(screen.getByTestId('swap-quote')).toHaveTextContent('Enter an amount, such as 5 or 2.5, to see a quote.');
    expect(lib.quoteSwap).not.toHaveBeenCalledWith(expect.anything(), xlm, usdc, 25n * XLM);
    expect(screen.getByTestId('swap-submit')).toBeDisabled();
  });

  it('quotes before a wallet is connected, but asks to connect before swapping', async () => {
    render(<SwapPanel />);
    expect(await typeAmount('5')).toHaveTextContent('Guaranteed minimum 2.8671282 USDC (1% slippage allowed)');
    expect(screen.getByTestId('swap-quote')).toHaveTextContent('You receive about 2.8960891 USDC');
    expect(screen.getByTestId('swap-error')).toHaveTextContent('Connect your wallet to swap.');
    expect(screen.getByTestId('swap-submit')).toBeDisabled();
    expect(lib.readHoldings).not.toHaveBeenCalled();
  });

  it('shows balances, swaps with one approval and shows the transaction and new balances', async () => {
    connect();
    lib.readHoldings.mockResolvedValueOnce(holdings(0n)).mockResolvedValue(holdings(28_960_891n, 95n * XLM, 9));
    let approve: (signed: string) => void = () => {};
    signXdr.mockImplementation(() => new Promise((resolve) => (approve = resolve)));
    lib.buildSwap.mockImplementation(async (_config, quote) => ({ tx: {}, amountOutMin: soroswap.minimumOut(quote.amountOut), deadline: 1n }) as never);
    lib.signAndSubmitSwap.mockImplementation(async (_config, _plan, sign) => {
      await sign('unsigned-envelope');
      return { hash: HASH, ledger: 9 };
    });
    render(<SwapPanel />);
    await waitFor(() => expect(screen.getByTestId('swap-balance-from')).toHaveTextContent('Balance: 100 XLM'));
    expect(screen.getByTestId('swap-balance-to')).toHaveTextContent('Balance: 0 USDC');
    await typeAmount('5');
    await userEvent.click(screen.getByTestId('swap-submit'));

    expect(await screen.findByTestId('swap-status')).toHaveTextContent('Approve the request in your wallet');
    expect(signXdr).toHaveBeenCalledWith('unsigned-envelope', OWNER);
    approve('signed-envelope');
    const link = await screen.findByTestId('swap-result-hash');
    expect(link).toHaveAttribute('href', `https://stellar.expert/explorer/testnet/tx/${HASH}`);
    expect(lib.buildSwap).toHaveBeenCalledWith(expect.anything(), quoteFor(5n * XLM), OWNER);
    expect(await screen.findByText('Balance: 2.8960891 USDC')).toBeVisible();
    expect(screen.getByTestId('swap-balance-from')).toHaveTextContent('Balance: 95 XLM');
    expect(screen.getByText('Your balances above now include this swap.')).toBeVisible();
  });

  it('adds a missing trustline with one approval before the swap is offered', async () => {
    connect();
    lib.readHoldings.mockResolvedValueOnce(holdings(null)).mockResolvedValue(holdings(0n, 100n * XLM, 9));
    lib.addTrustline.mockResolvedValue({ hash: HASH, ledger: 9 });
    render(<SwapPanel />);
    await waitFor(() => expect(screen.getByTestId('swap-balance-to')).toHaveTextContent('No USDC in your wallet yet'));
    await typeAmount('5');
    expect(screen.getByTestId('swap-submit')).toBeDisabled();
    await userEvent.click(screen.getByTestId('swap-add-trustline'));
    expect(lib.addTrustline).toHaveBeenCalledWith(expect.anything(), OWNER, usdc, expect.any(Function));
    await waitFor(() => expect(screen.queryByTestId('swap-add-trustline')).toBeNull());
    expect(screen.getByTestId('swap-submit')).toBeEnabled();
  });

  it('keeps the minimum balance out of what can be swapped', async () => {
    connect();
    lib.readHoldings.mockResolvedValue(holdings(0n, 2n * XLM));
    render(<SwapPanel />);
    await screen.findByText('Balance: 2 XLM');
    await typeAmount('5');
    expect(screen.getByTestId('swap-error')).toHaveTextContent(/You can swap up to 0\.95 XLM\. Your balance is too low/);
    expect(screen.getByTestId('swap-submit')).toBeDisabled();
  });

  it('says when no pool can make the swap', async () => {
    connect();
    lib.quoteSwap.mockRejectedValue(new soroswap.SwapError('no_route'));
    render(<SwapPanel />);
    await userEvent.type(screen.getByTestId('swap-amount'), '5');
    expect(await screen.findByTestId('swap-error')).toHaveTextContent('No Soroswap pool can make this swap right now');
  });

  it('says when the swap is declined in the wallet, or the price moved', async () => {
    connect();
    lib.buildSwap.mockResolvedValue({ tx: {}, amountOutMin: 1n, deadline: 1n } as never);
    lib.signAndSubmitSwap.mockRejectedValueOnce(new soroswap.SwapError('declined'));
    render(<SwapPanel />);
    await screen.findByText('Balance: 100 XLM');
    await typeAmount('5');
    await userEvent.click(screen.getByTestId('swap-submit'));
    expect(await screen.findByTestId('swap-error')).toHaveTextContent('You declined in your wallet, so nothing was signed or swapped.');

    lib.buildSwap.mockRejectedValueOnce(new soroswap.SwapError('price_moved'));
    await userEvent.click(screen.getByTestId('swap-submit'));
    expect(await screen.findByText(/The price moved beyond your guaranteed minimum/)).toBeVisible();
  });

  it('switches the two tokens when the other side is picked', async () => {
    render(<SwapPanel />);
    await userEvent.selectOptions(screen.getByTestId('swap-from-token'), usdc.id);
    expect(screen.getByTestId('swap-from-token')).toHaveValue(usdc.id);
    expect(screen.getByTestId('swap-to-token')).toHaveValue(xlm.id);
    await userEvent.click(screen.getByRole('button', { name: 'Switch tokens' }));
    expect(screen.getByTestId('swap-from-token')).toHaveValue(xlm.id);
  });

  // The judge's journey on Stellar Testnet presses this and reads these words (tests/rig/support/judge-journey.ts, swapBothWays).
  // The local simulation has no exchange, so the way back is held here.
  it('swaps XLM into USDC and then a part of it back, each with its own quote, minimum and receipt', async () => {
    const back = 'd'.repeat(64);
    lib.quoteSwap.mockImplementation(async (_config, from, to, amountIn) => ({ from, to, amountIn, amountOut: from.id === xlm.id ? 20n * XLM : 30n * XLM, path: [from.id, to.id] }));
    lib.buildSwap.mockImplementation(async (_config, quote) => ({ tx: {}, amountOutMin: (quote.amountOut * 99n) / 100n, deadline: 1n }) as never);
    lib.readHoldings.mockResolvedValue(holdings(0n, 10_000n * XLM));
    connect();
    render(<SwapPanel />);
    const nothingYet = await screen.findByText('Balance: 0 USDC');
    await userEvent.type(screen.getByTestId('swap-amount'), '100');
    expect(await quoteShown()).toHaveTextContent('Guaranteed minimum 19.8 USDC (1% slippage allowed)');
    expect(screen.getByTestId('swap-submit')).toHaveTextContent(/^Swap XLM for USDC$/);
    lib.signAndSubmitSwap.mockImplementationOnce(async () => {
      lib.readHoldings.mockResolvedValue(holdings(20n * XLM, 9_900n * XLM, 9));
      return { hash: HASH, ledger: 9, received: 20n * XLM };
    });
    await userEvent.click(screen.getByTestId('swap-submit'));
    expect(await screen.findByTestId('swap-result-hash')).toHaveTextContent(HASH);
    expect(screen.getByText(/^Swapped \S+ XLM for/)).toHaveTextContent(/^Swapped 100 XLM for 20 USDC$/);
    await waitFor(() => expect(nothingYet).not.toHaveTextContent('Balance: 0 USDC'));

    await userEvent.click(screen.getByRole('button', { name: 'Switch tokens' }));
    expect(screen.queryByTestId('swap-result-hash')).toBeNull(); // the first receipt is put away
    await userEvent.clear(screen.getByTestId('swap-amount'));
    await userEvent.type(screen.getByTestId('swap-amount'), '5');
    expect(await quoteShown()).toHaveTextContent('Guaranteed minimum 29.7 XLM (1% slippage allowed)');
    expect(screen.queryByTestId('swap-add-trustline')).toBeNull(); // XLM needs no line
    expect(screen.getByTestId('swap-submit')).toHaveTextContent(/^Swap USDC for XLM$/);
    lib.signAndSubmitSwap.mockImplementationOnce(async () => {
      lib.readHoldings.mockResolvedValue(holdings(15n * XLM, 9_930n * XLM, 12));
      return { hash: back, ledger: 12, received: 30n * XLM };
    });
    await userEvent.click(screen.getByTestId('swap-submit'));
    expect(await screen.findByTestId('swap-result-hash')).toHaveTextContent(back);
    expect(screen.getByText(/^Swapped \S+ USDC for/)).toHaveTextContent(/^Swapped 5 USDC for 30 XLM$/);
    await waitFor(() => expect(screen.getByTestId('swap-result-balances')).toHaveTextContent('Your balances above now include this swap.'));
    expect(lib.buildSwap.mock.calls.map(([, quote]) => [quote.from.id, quote.to.id, quote.amountIn, quote.path])).toEqual([
      [xlm.id, usdc.id, 100n * XLM, [xlm.id, usdc.id]],
      [usdc.id, xlm.id, 5n * XLM, [usdc.id, xlm.id]],
    ]);
  });

  it('takes one press of "Add USDC" at a time, from the press until the new line is there', async () => {
    connect();
    lib.readHoldings.mockResolvedValueOnce(holdings(null)).mockResolvedValue(holdings(0n, 100n * XLM, 9));
    let confirm: () => void = () => {};
    lib.addTrustline.mockImplementation(() => new Promise((resolve) => (confirm = () => resolve({ hash: HASH, ledger: 9 }))));
    render(<SwapPanel />);
    const add = await screen.findByTestId('swap-add-trustline');
    act(() => {
      add.click();
      add.click(); // a double click: the second one lands before the page can draw the button as disabled
    });
    // Still being prepared: the wallet has not been asked yet.
    expect(await screen.findByTestId('swap-status')).toHaveTextContent('Getting the request for your wallet ready');
    expect(add).toBeDisabled();
    expect(screen.getByTestId('swap-amount')).toBeDisabled();
    act(() => confirm());
    await waitFor(() => expect(add).not.toBeInTheDocument());
    expect(await screen.findByText('Balance: 0 USDC')).toBeVisible();
    expect(screen.queryByTestId('swap-status')).toBeNull();
    expect(lib.addTrustline).toHaveBeenCalledTimes(1);
  });

  it('takes one press of "Swap" at a time, from the press until its outcome is known', async () => {
    await readyToSwap();
    let prepare: () => void = () => {};
    lib.buildSwap.mockImplementation(() => new Promise((resolve) => (prepare = () => resolve(plan))));
    lib.signAndSubmitSwap.mockResolvedValue({ hash: HASH, ledger: 9 });
    const button = screen.getByTestId('swap-submit');
    act(() => {
      button.click();
      button.click();
    });
    expect(await screen.findByTestId('swap-status')).toHaveTextContent('Checking the swap against the pool');
    expect(button).toBeDisabled();
    fireEvent.submit(button.closest('form')!); // Enter in the amount field
    act(() => prepare());
    await screen.findByTestId('swap-result-hash');
    expect([lib.buildSwap.mock.calls.length, lib.signAndSubmitSwap.mock.calls.length]).toEqual([1, 1]);
  });

  it("offers no swap before the wallet's balances have been read", async () => {
    connect();
    let read: () => void = () => {};
    lib.readHoldings.mockImplementation(() => new Promise((resolve) => (read = () => resolve(holdings(0n)))));
    render(<SwapPanel />);
    await typeAmount('5');
    expect(screen.getByTestId('swap-balance-from')).toHaveTextContent('Balance: —');
    expect(screen.getByTestId('swap-submit')).toBeDisabled();
    act(() => read());
    await waitFor(() => expect(screen.getByTestId('swap-submit')).toBeEnabled());
  });

  it('shows a balance that could not be read as unknown, and only that token cannot be swapped', async () => {
    connect();
    const read = holdings(0n);
    lib.readHoldings.mockResolvedValue({ ...read, balances: { ...read.balances, [xtar.id]: undefined } });
    render(<SwapPanel />);
    await screen.findByText('Balance: 100 XLM');
    await typeAmount('5');
    expect(screen.getByTestId('swap-submit')).toBeEnabled();
    expect(screen.queryByTestId('swap-error')).toBeNull();

    await userEvent.selectOptions(screen.getByTestId('swap-to-token'), xtar.id);
    expect(screen.getByTestId('swap-balance-to')).toHaveTextContent('Balance: unknown');
    await waitFor(() => expect(screen.getByTestId('swap-submit')).toBeEnabled()); // it can still be received
    await userEvent.selectOptions(screen.getByTestId('swap-from-token'), xtar.id);
    expect(screen.getByTestId('swap-balance-from')).toHaveTextContent('Balance: unknown');
    expect(screen.getByTestId('swap-error')).toHaveTextContent('Your XTAR balance could not be read, so it cannot be swapped right now.');
    expect(screen.getByTestId('swap-submit')).toBeDisabled();
  });

  it.each([
    ['not known yet', 'pending', /It is not known yet whether this transaction went through\. Check the explorer link/],
    ['failed', 'rejected', /The network rejected this transaction, so nothing was exchanged\./],
  ] as const)('says when the outcome of a swap is %s, with the transaction number, and sends nothing again by itself', async (_known, kind, words) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await readyToSwap();
    lib.signAndSubmitSwap.mockRejectedValue(new soroswap.SwapError(kind, HASH));
    await userEvent.click(screen.getByTestId('swap-submit'));
    const alert = await screen.findByTestId('swap-error');
    expect(alert).toHaveTextContent(words);
    expect(alert).not.toHaveTextContent(/nothing was swapped/i);
    const link = screen.getByTestId('swap-error-hash');
    expect(link).toHaveTextContent(HASH);
    expect(link).toHaveAttribute('href', `https://stellar.expert/explorer/testnet/tx/${HASH}`);
    expect(screen.queryByTestId('swap-result-hash')).toBeNull();
    expect(lib.signAndSubmitSwap).toHaveBeenCalledTimes(1);

    // Past every interval the page has (3, 10, 15 and 30 seconds), more than once: it reads again, and sends nothing.
    const [quotes, reads] = [lib.quoteSwap.mock.calls.length, lib.readHoldings.mock.calls.length];
    for (let i = 0; i < 3; i++) await act(async () => void vi.advanceTimersByTime(31_000));
    expect(lib.quoteSwap.mock.calls.length).toBeGreaterThan(quotes);
    expect(lib.readHoldings.mock.calls.length).toBeGreaterThan(reads);
    expect(lib.findOutcome.mock.calls.length > 2).toBe(kind === 'pending');
    expect(screen.getByTestId('swap-error')).toHaveTextContent(words);
    expect([lib.buildSwap.mock.calls.length, lib.signAndSubmitSwap.mock.calls.length, lib.addTrustline.mock.calls.length]).toEqual([1, 1, 0]);
  });

  it('a new line whose outcome was not known is known once the balances show it', async () => {
    connect();
    lib.readHoldings.mockResolvedValue(holdings(null));
    lib.addTrustline.mockRejectedValue(new soroswap.SwapError('pending', HASH));
    const queryClient = makeQueryClient();
    render(<SwapPanel />, { queryClient });
    await userEvent.click(await screen.findByTestId('swap-add-trustline'));
    expect(await screen.findByTestId('swap-error')).toHaveTextContent(HASH);
    lib.readHoldings.mockResolvedValue(holdings(0n, 100n * XLM, 9));
    await act(() => queryClient.invalidateQueries({ queryKey: ['swap', 'holdings'] }));
    await waitFor(() => expect(screen.queryByTestId('swap-error')).toBeNull());
    expect(screen.queryByTestId('swap-add-trustline')).toBeNull();
  });

  it('says that the balances include the swap only when they were read after it, and reads them again soon', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await readyToSwap();
    lib.signAndSubmitSwap.mockResolvedValue({ hash: HASH, ledger: 9 });
    lib.readHoldings.mockResolvedValueOnce(holdings(0n, 100n * XLM, 8)); // a node that has not seen ledger 9 yet
    const reads = lib.readHoldings.mock.calls.length;
    await userEvent.click(screen.getByTestId('swap-submit'));
    expect(await screen.findByTestId('swap-result-balances')).toHaveTextContent('Reading your new balances');
    await waitFor(() => expect(lib.readHoldings).toHaveBeenCalledTimes(reads + 1));
    expect(screen.getByTestId('swap-result-balances')).toHaveTextContent('Reading your new balances');
    expect(screen.getByTestId('swap-submit')).toBeDisabled(); // nothing is decided on balances from before the swap

    lib.readHoldings.mockResolvedValue(holdings(28_960_891n, 95n * XLM, 9));
    await act(async () => void vi.advanceTimersByTime(3_000));
    await waitFor(() => expect(screen.getByTestId('swap-result-balances')).toHaveTextContent('Your balances above now include this swap.'));
    expect(screen.getByTestId('swap-balance-to')).toHaveTextContent('Balance: 2.8960891 USDC');
    expect(screen.getByTestId('swap-submit')).toBeEnabled();
  });

  it('speaks of the balances above only when they are those of the two tokens that were swapped', async () => {
    await swapNotKnown();
    await userEvent.selectOptions(screen.getByTestId('swap-to-token'), xtar.id);
    lib.findOutcome.mockResolvedValue({ hash: HASH, ledger: 5, received: 28_900_000n });
    await userEvent.click(screen.getByTestId('swap-check-again'));
    expect(await screen.findByText('Swapped 5 XLM for 2.89 USDC')).toBeVisible();
    expect(screen.getByTestId('swap-balance-to')).toHaveTextContent('XTAR');
    await waitFor(() => expect(screen.getByTestId('swap-result-balances')).toHaveTextContent(/^Your balances now include this swap\.$/));
  });

  it('never says that nothing was swapped when balances or a quote cannot be read after a confirmed swap', async () => {
    const queryClient = makeQueryClient();
    await readyToSwap({ queryClient });
    lib.signAndSubmitSwap.mockResolvedValue({ hash: HASH, ledger: 9 });
    lib.readHoldings.mockRejectedValue(new soroswap.SwapError('rpc_unavailable'));
    await userEvent.click(screen.getByTestId('swap-submit'));
    await screen.findByTestId('swap-result-hash');
    expect(await screen.findByTestId('swap-error')).toHaveTextContent('Your balances could not be read just now. This page tries again by itself.');
    expect(screen.getByTestId('swap-result-balances')).toHaveTextContent('Reading your new balances');

    lib.readHoldings.mockResolvedValue(holdings(28_960_891n, 95n * XLM, 9));
    lib.quoteSwap.mockRejectedValue(new Error('something odd'));
    await act(() => queryClient.invalidateQueries({ queryKey: ['swap'] }));
    await waitFor(() => expect(screen.getByTestId('swap-error')).toHaveTextContent('The quote could not be read just now. This page tries again by itself.'));
    expect(document.body).not.toHaveTextContent(/nothing was swapped/i);
  });

  it('shows what arrived when the network says it, and the guaranteed minimum when it does not', async () => {
    await readyToSwap();
    lib.signAndSubmitSwap.mockResolvedValueOnce({ hash: HASH, ledger: 9, received: 28_900_000n }).mockResolvedValue({ hash: HASH, ledger: 9 });
    lib.readHoldings.mockResolvedValue(holdings(0n, 100n * XLM, 9));
    await userEvent.click(screen.getByTestId('swap-submit'));
    expect(await screen.findByText('Swapped 5 XLM for 2.89 USDC')).toBeVisible();
    await waitFor(() => expect(screen.getByTestId('swap-submit')).toBeEnabled());
    await userEvent.click(screen.getByTestId('swap-submit'));
    expect(await screen.findByText('Swapped 5 XLM for at least 2.8671282 USDC')).toBeVisible();
  });

  it("says that the wallet's balance changed after a confirmed swap or a new line, and after nothing else", async () => {
    const changed = vi.fn();
    onTestFinished(onBalanceChange(OWNER, changed));
    // Read when the page opens, after the first press and after its answer, still without the line; then with it.
    lib.readHoldings.mockResolvedValueOnce(holdings(null)).mockResolvedValueOnce(holdings(null)).mockResolvedValueOnce(holdings(null)).mockResolvedValue(holdings(0n, 100n * XLM, 9));
    lib.addTrustline.mockRejectedValueOnce(new soroswap.SwapError('pending', HASH)).mockResolvedValue({ hash: HASH, ledger: 9 });
    await readyToSwap();
    await userEvent.click(screen.getByTestId('swap-add-trustline'));
    await screen.findByTestId('swap-error');
    expect(changed).not.toHaveBeenCalled();
    lib.findOutcome.mockResolvedValue(new soroswap.SwapError('rejected', HASH)); // only an answer makes room for another press
    await userEvent.click(screen.getByTestId('swap-check-again'));
    await waitFor(() => expect(screen.getByTestId('swap-add-trustline')).toBeEnabled());
    expect(changed).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('swap-add-trustline'));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));

    lib.signAndSubmitSwap.mockRejectedValueOnce(new soroswap.SwapError('rejected', HASH)).mockResolvedValue({ hash: HASH, ledger: 9 });
    await waitFor(() => expect(screen.getByTestId('swap-submit')).toBeEnabled());
    await userEvent.click(screen.getByTestId('swap-submit'));
    await screen.findByTestId('swap-error');
    expect(changed).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByTestId('swap-submit'));
    await screen.findByTestId('swap-result-hash');
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
  });

  it('a confirmed swap stays confirmed when whoever shows the balance fails over it', async () => {
    // The signal itself keeps a failing listener from the caller (src/lib/walletBalance.ts) and says so in a warning.
    const logged = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stop = onBalanceChange(OWNER, () => {
      throw new Error('not this time');
    });
    onTestFinished(() => {
      stop();
      logged.mockRestore();
    });
    await readyToSwap();
    lib.signAndSubmitSwap.mockResolvedValue({ hash: HASH, ledger: 9 });
    lib.readHoldings.mockResolvedValue(holdings(0n, 100n * XLM, 9));
    await userEvent.click(screen.getByTestId('swap-submit'));
    expect(await screen.findByTestId('swap-result-hash')).toHaveTextContent(HASH);
    expect(screen.queryByTestId('swap-error')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('swap-submit')).toBeEnabled()); // and the next swap is not locked out
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('could not be read again'), 'not this time');
  });

  it('leads back to Projects after a swap that brought USDC, and after no other', async () => {
    await readyToSwap();
    expect(screen.queryByTestId('swap-back-to-projects')).toBeNull();
    lib.signAndSubmitSwap.mockResolvedValue({ hash: HASH, ledger: 9 });
    lib.readHoldings.mockResolvedValue(holdings(0n, 100n * XLM, 9));
    await userEvent.click(screen.getByTestId('swap-submit'));
    const back = await screen.findByTestId('swap-back-to-projects');
    expect(back).toHaveTextContent('Back to Projects');
    expect(back).toHaveAttribute('href', '/studio/projects');

    lib.quoteSwap.mockImplementation(async (_config, from, to, amountIn) => ({ from, to, amountIn, amountOut: XLM, path: [from.id, to.id] }));
    await userEvent.selectOptions(screen.getByTestId('swap-to-token'), xtar.id);
    await waitFor(() => expect(screen.getByTestId('swap-submit')).toBeEnabled());
    await userEvent.click(screen.getByTestId('swap-submit'));
    await screen.findByTestId('swap-result-hash');
    expect(screen.queryByTestId('swap-back-to-projects')).toBeNull();
  });
});

/** An approval by the wallet that this test gives, or not, when it wants. */
function walletWaits() {
  let answer: (signed: string) => void = () => {};
  signXdr.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  return () => act(async () => answer('signed-envelope'));
}
const pending = () => new soroswap.SwapError('pending', HASH, undefined, 1_000);
/** Presses Swap; the network's answer to it is not known. */
async function swapNotKnown(options?: Parameters<typeof render>[1]) {
  await readyToSwap(options);
  lib.signAndSubmitSwap.mockRejectedValueOnce(pending());
  await userEvent.click(screen.getByTestId('swap-submit'));
  await screen.findByTestId('swap-check-again');
}

describe('a transaction whose outcome is not known yet', () => {
  it('stays on the page through every edit, and nothing more can be signed until it is answered', async () => {
    await swapNotKnown();
    const stillThere = () => {
      expect(screen.getByTestId('swap-error')).toHaveTextContent(/It is not known yet whether this transaction went through/);
      expect(screen.getByTestId('swap-error-hash')).toHaveTextContent(HASH);
      expect(screen.getByTestId('swap-submit')).toBeDisabled();
    };
    stillThere();
    await userEvent.type(screen.getByTestId('swap-amount'), '0');
    await screen.findByText('Balance: 100 XLM');
    await waitFor(() => expect(lib.quoteSwap).toHaveBeenCalledWith(expect.anything(), xlm, usdc, 50n * XLM));
    await quoteShown();
    stillThere();
    await userEvent.selectOptions(screen.getByTestId('swap-to-token'), xtar.id);
    await userEvent.click(screen.getByRole('button', { name: 'Switch tokens' }));
    await userEvent.click(screen.getByRole('button', { name: 'Switch tokens' }));
    await quoteShown();
    stillThere();
    fireEvent.submit(screen.getByTestId('swap-submit').closest('form')!); // Enter in the amount field
    expect([lib.buildSwap.mock.calls.length, lib.signAndSubmitSwap.mock.calls.length]).toEqual([1, 1]);
  });

  it('holds back "Add USDC", too', async () => {
    lib.readHoldings.mockResolvedValue(holdings(null));
    lib.addTrustline.mockRejectedValue(pending());
    connect();
    render(<SwapPanel />);
    await userEvent.click(await screen.findByTestId('swap-add-trustline'));
    await screen.findByTestId('swap-check-again');
    const add = screen.getByTestId('swap-add-trustline');
    expect(add).toBeDisabled();
    // Also when another token was chosen and USDC again.
    await userEvent.selectOptions(screen.getByTestId('swap-to-token'), xtar.id);
    expect(screen.getByTestId('swap-error-hash')).toHaveTextContent(HASH);
    await userEvent.selectOptions(screen.getByTestId('swap-to-token'), usdc.id);
    expect(screen.getByTestId('swap-add-trustline')).toBeDisabled();
    expect(lib.addTrustline).toHaveBeenCalledTimes(1);
  });

  it('is looked up again quietly: once it is done the receipt is shown, the balances are read and the next swap is possible', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const changed = vi.fn();
    onTestFinished(onBalanceChange(OWNER, changed));
    await swapNotKnown();
    await waitFor(() => expect(lib.findOutcome).toHaveBeenCalledWith(expect.anything(), HASH, 1_000));
    await act(async () => void vi.advanceTimersByTime(10_000));
    expect(screen.getByTestId('swap-submit')).toBeDisabled();

    lib.findOutcome.mockResolvedValue({ hash: HASH, ledger: 9, received: 28_900_000n });
    lib.readHoldings.mockResolvedValue(holdings(28_900_000n, 95n * XLM, 9));
    await act(async () => void vi.advanceTimersByTime(10_000));
    expect(await screen.findByText('Swapped 5 XLM for 2.89 USDC')).toBeVisible();
    expect(screen.getByTestId('swap-result-hash')).toHaveTextContent(HASH);
    expect(screen.queryByTestId('swap-error')).toBeNull();
    expect(await screen.findByText('Balance: 2.89 USDC')).toBeVisible();
    expect(screen.getByTestId('swap-submit')).toBeEnabled();
    expect(changed).toHaveBeenCalledTimes(1);

    const looks = lib.findOutcome.mock.calls.length;
    await act(async () => void vi.advanceTimersByTime(31_000));
    expect(lib.findOutcome).toHaveBeenCalledTimes(looks); // answered: no more looks
    expect(lib.signAndSubmitSwap).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['failed', new soroswap.SwapError('rejected', HASH), /The network rejected this transaction, so nothing was exchanged\./],
    ['can no longer go through', new soroswap.SwapError('too_late', HASH), /time limit has passed and Stellar did not take it: it can no longer go through, and nothing was exchanged\./],
  ])('is looked up by "Check again": it %s, and the next swap is possible', async (_what, answer, words) => {
    await swapNotKnown();
    let look: (found: null) => void = () => {};
    lib.findOutcome.mockImplementationOnce(() => new Promise((resolve) => (look = resolve)));
    const button = screen.getByTestId('swap-check-again');
    await userEvent.click(button);
    expect(button).toHaveTextContent('Checking…');
    await act(async () => look(null));
    await waitFor(() => expect(button).toHaveTextContent('Check again')); // still not known
    expect(screen.getByTestId('swap-submit')).toBeDisabled();

    lib.findOutcome.mockResolvedValue(answer);
    await userEvent.click(button);
    await waitFor(() => expect(screen.getByTestId('swap-error')).toHaveTextContent(words));
    expect(screen.getByTestId('swap-error-hash')).toHaveTextContent(HASH);
    expect(screen.queryByTestId('swap-check-again')).toBeNull();
    expect(screen.getByTestId('swap-submit')).toBeEnabled();
    expect(lib.signAndSubmitSwap).toHaveBeenCalledTimes(1);
  });

  it('a look that fails says nothing: the question stays open', async () => {
    await swapNotKnown();
    lib.findOutcome.mockRejectedValue(new Error('something odd'));
    await userEvent.click(screen.getByTestId('swap-check-again'));
    await waitFor(() => expect(screen.getByTestId('swap-check-again')).toBeEnabled());
    expect(screen.getByTestId('swap-error')).toHaveTextContent(/It is not known yet/);
    expect(screen.getByTestId('swap-submit')).toBeDisabled();
  });

  it('an answer that comes after its question was closed changes nothing', async () => {
    lib.readHoldings.mockResolvedValueOnce(holdings(null)).mockResolvedValueOnce(holdings(null)).mockResolvedValue(holdings(0n, 100n * XLM, 8));
    lib.addTrustline.mockRejectedValue(pending());
    let look: (found: soroswap.SwapError) => void = () => {};
    lib.findOutcome.mockImplementation(() => new Promise((resolve) => (look = resolve)));
    const queryClient = makeQueryClient();
    await readyToSwap({ queryClient });
    await userEvent.click(screen.getByTestId('swap-add-trustline'));
    await screen.findByTestId('swap-check-again');
    await act(() => queryClient.invalidateQueries({ queryKey: ['swap', 'holdings'] })); // the balances show the line first
    await waitFor(() => expect(screen.getByTestId('swap-submit')).toBeEnabled());
    lib.signAndSubmitSwap.mockResolvedValue({ hash: 'a'.repeat(64), ledger: 8 });
    await userEvent.click(screen.getByTestId('swap-submit'));
    expect(await screen.findByTestId('swap-result-hash')).toHaveTextContent('a'.repeat(64));
    await act(async () => look(new soroswap.SwapError('rejected', HASH)));
    expect(screen.getByTestId('swap-result-hash')).toHaveTextContent('a'.repeat(64));
    expect(screen.queryByTestId('swap-error')).toBeNull();
  });
});

// Finding WRONG 1 of the price review of 29 December 2026: the refresh put a newer quote beside "Approve the request in your wallet".
describe('from the press until the outcome is known, the terms on the page are those of that swap', () => {
  const quote = () => screen.getByTestId('swap-quote');
  const minimum = () => screen.getByTestId('swap-min-received');
  let queryClient = makeQueryClient();
  /** The page has this quote: not only asked for, it is what a page that kept nothing would show. */
  const hasRead = (from: soroswap.SwapToken, to: soroswap.SwapToken, amountIn: bigint, amountOut: bigint) =>
    waitFor(() => expect(queryClient.getQueryData(['swap', 'quote', from.id, to.id, String(amountIn)])).toMatchObject({ from, to, amountOut }), { timeout: QUOTE_WAIT_MS });
  /** The pool pays more from now on, for the pair that is asked, and the page has read it. */
  const betterPrice = async (amountOut = 40_000_000n) => {
    lib.quoteSwap.mockImplementation(async (_config, from, to, amountIn) => ({ from, to, amountIn, amountOut, path: [from.id, to.id] }));
    await act(async () => void vi.advanceTimersByTime(15_000));
    await hasRead(xlm, usdc, 5n * XLM, amountOut);
  };
  beforeEach(() => {
    queryClient = makeQueryClient();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });

  it('a better price that arrives meanwhile changes nothing: the minimum is the press\'s, then the built transaction\'s', async () => {
    await readyToSwap({ queryClient });
    expect(quote()).not.toHaveTextContent('You asked to swap');
    let built: () => void = () => {};
    lib.buildSwap.mockImplementation(() => new Promise((resolve) => (built = () => resolve({ tx: {}, amountOutMin: 28_500_000n, deadline: 1n } as never))));
    walletWaits();
    lib.signAndSubmitSwap.mockImplementation(async (_config, _plan, sign) => {
      await sign('unsigned-envelope');
      return new Promise(() => {});
    });
    await userEvent.click(screen.getByTestId('swap-submit'));
    expect(await screen.findByTestId('swap-status')).toHaveTextContent('Checking the swap against the pool');
    await betterPrice();
    expect(quote()).toHaveTextContent('You asked to swap 5 XLM');
    expect(quote()).toHaveTextContent('You receive about 2.8960891 USDC');
    expect(minimum()).toHaveTextContent('Guaranteed minimum 2.8671282 USDC (1% slippage allowed)');

    await act(async () => built());
    expect(await screen.findByText('Approve the request in your wallet…')).toBeVisible();
    await betterPrice(41_000_000n);
    expect(quote()).toHaveTextContent('You receive about 2.8960891 USDC');
    expect(minimum()).toHaveTextContent('Guaranteed minimum 2.85 USDC (1% slippage allowed)');
  });

  it('they stay while the outcome is unknown, also beside another amount, and give way to the new price once it is known', async () => {
    await swapNotKnown({ queryClient });
    await betterPrice();
    await userEvent.type(screen.getByTestId('swap-amount'), '0');
    await hasRead(xlm, usdc, 50n * XLM, 40_000_000n);
    await userEvent.click(screen.getByRole('button', { name: 'Switch tokens' }));
    await hasRead(usdc, xlm, 50n * XLM, 40_000_000n);
    expect(quote()).toHaveTextContent('You asked to swap 5 XLM');
    expect(quote()).toHaveTextContent('You receive about 2.8960891 USDC');
    expect(quote()).toHaveTextContent('Route: XLM → USDC on Soroswap');
    expect(minimum()).toHaveTextContent('Guaranteed minimum 2.8671282 USDC');

    await userEvent.click(screen.getByRole('button', { name: 'Switch tokens' }));
    lib.findOutcome.mockResolvedValue({ hash: HASH, ledger: 5, received: 28_900_000n });
    await userEvent.click(screen.getByTestId('swap-check-again'));
    expect(await screen.findByText('Swapped 5 XLM for 2.89 USDC')).toBeVisible();
    await waitFor(() => expect(quote()).toHaveTextContent('You receive about 4 USDC'));
    expect(quote()).not.toHaveTextContent('You asked to swap');
  });

  // The independent review of 29 December 2026: the newest minimum stood beside a receipt for less, and nothing said whose it was.
  it('beside the receipt the newest quote is called a quote for a new swap, until the receipt is put away', async () => {
    await readyToSwap({ queryClient });
    let confirm: () => void = () => {};
    lib.signAndSubmitSwap.mockImplementation(() => new Promise((resolve) => (confirm = () => resolve({ hash: HASH, ledger: 5 }))));
    expect(quote()).not.toHaveTextContent('Quote for a new swap');
    await userEvent.click(screen.getByTestId('swap-submit'));
    await betterPrice();
    expect(quote()).not.toHaveTextContent('Quote for a new swap');
    await act(async () => confirm());
    expect(await screen.findByText('Swapped 5 XLM for at least 2.8671282 USDC')).toBeVisible();
    expect(quote()).toHaveTextContent(/^Quote for a new swap.*Guaranteed minimum 3\.96 USDC/);
    await userEvent.type(screen.getByTestId('swap-amount'), '0');
    await hasRead(xlm, usdc, 50n * XLM, 40_000_000n);
    expect(await quoteShown()).toBeVisible();
    expect(screen.queryByTestId('swap-result-hash')).toBeNull();
    expect(quote()).not.toHaveTextContent('Quote for a new swap');
  });

  it('the same beside a failure, and the next press is for that quote', async () => {
    await readyToSwap({ queryClient });
    let refuse: () => void = () => {};
    lib.signAndSubmitSwap.mockImplementationOnce(() => new Promise((_resolve, reject) => (refuse = () => reject(new soroswap.SwapError('declined')))));
    await userEvent.click(screen.getByTestId('swap-submit'));
    await betterPrice();
    expect(minimum()).toHaveTextContent('Guaranteed minimum 2.8671282 USDC');
    await act(async () => refuse());
    expect(await screen.findByText('You declined in your wallet, so nothing was signed or swapped.')).toBeVisible();
    expect(quote()).toHaveTextContent(/^Quote for a new swap.*Guaranteed minimum 3\.96 USDC/);
    lib.buildSwap.mockImplementation(() => new Promise(() => {}));
    await userEvent.click(screen.getByTestId('swap-submit'));
    expect(quote()).toHaveTextContent(/^You asked to swap 5 XLM.*Guaranteed minimum 3\.96 USDC/);
  });

  it('after a reload only what the note kept is said: the amount and the minimum, no estimate and no route', async () => {
    noteRequest(OWNER, { hash: HASH, validUntil: 1_000 }, { kind: 'swap', from: xlm, to: usdc, amountIn: 5n * XLM, amountOutMin: 28_671_282n });
    connect();
    render(<SwapPanel />);
    await screen.findByText('Balance: 100 XLM');
    expect(quote()).toHaveTextContent('You asked to swap 5 XLM');
    expect(minimum()).toHaveTextContent(/^Guaranteed minimum 2\.8671282 USDC$/);
    expect(quote()).not.toHaveTextContent(/about|slippage|Route|Enter an amount/);
  });
});

it('says beside every quote that the wallet also pays a network fee, and the most it can be', async () => {
  render(<SwapPanel />);
  expect(screen.queryByTestId('swap-network-fee')).toBeNull();
  await typeAmount('5');
  expect(screen.getByTestId('swap-network-fee')).toHaveTextContent(/^Your wallet also pays a network fee in XLM, at most 0\.5 XLM\.$/);
});

describe('leaving the page and coming back', () => {
  const OTHER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
  const queryClient = makeQueryClient(); // the app has one, which outlives the page
  /** The page is taken away, as by another route or a wallet change, and opened again. */
  const comeBack = async () => {
    cleanup();
    render(<SwapPanel />, { queryClient });
    await screen.findByText('Balance: 100 XLM');
  };

  it('shows the swap that is still on its way, keeps the lock, and then shows its receipt', async () => {
    await readyToSwap({ queryClient });
    const approve = walletWaits();
    let confirm: () => void = () => {};
    lib.signAndSubmitSwap.mockImplementation(async (_config, _plan, sign) => {
      await sign('unsigned-envelope');
      return new Promise((resolve) => (confirm = () => resolve({ hash: HASH, ledger: 9, received: 28_900_000n })));
    });
    await userEvent.click(screen.getByTestId('swap-submit'));
    await comeBack();
    expect(screen.getByTestId('swap-status')).toHaveTextContent('Approve the request in your wallet');
    expect(screen.getByTestId('swap-amount')).toBeDisabled();
    expect(screen.getByTestId('swap-submit')).toBeDisabled();

    await approve();
    await comeBack();
    expect(screen.getByTestId('swap-status')).toHaveTextContent('Waiting for the network to confirm');
    lib.readHoldings.mockResolvedValue(holdings(28_900_000n, 95n * XLM, 9));
    await act(async () => confirm());
    expect(await screen.findByText('Swapped 5 XLM for 2.89 USDC')).toBeVisible();
    expect(await screen.findByText('Your balances above now include this swap.')).toBeVisible();
    await waitFor(() => expect(screen.getByTestId('swap-amount')).toBeEnabled());
    expect(lib.signAndSubmitSwap).toHaveBeenCalledTimes(1);
  });

  it('takes one press for the account, whichever page it comes from', async () => {
    await readyToSwap({ queryClient });
    lib.signAndSubmitSwap.mockImplementation(() => new Promise(() => {}));
    render(<SwapPanel />, { queryClient });
    await userEvent.type(screen.getAllByTestId('swap-amount')[1], '5');
    const buttons = screen.getAllByTestId('swap-submit');
    await waitFor(() => buttons.forEach((button) => expect(button).toBeEnabled()));
    act(() => buttons.forEach((button) => button.click())); // both before either page can draw itself as locked
    await waitFor(() => expect(lib.signAndSubmitSwap).toHaveBeenCalled());
    expect(lib.buildSwap).toHaveBeenCalledTimes(1);
    buttons.forEach((button) => expect(button).toBeDisabled());
  });

  it('shows the outcome that came while nobody looked, and decides nothing on balances from before it', async () => {
    await readyToSwap({ queryClient });
    let confirm: () => void = () => {};
    lib.signAndSubmitSwap.mockImplementation(() => new Promise((resolve) => (confirm = () => resolve({ hash: HASH, ledger: 9 }))));
    await userEvent.click(screen.getByTestId('swap-submit'));
    await waitFor(() => expect(lib.signAndSubmitSwap).toHaveBeenCalled());
    cleanup();
    await act(async () => confirm());
    await comeBack(); // its balances are still those of ledger 5
    expect(screen.getByTestId('swap-result-hash')).toHaveTextContent(HASH);
    expect(screen.getByTestId('swap-result-balances')).toHaveTextContent('Reading your new balances');
    await typeAmount('5');
    expect(screen.getByTestId('swap-submit')).toBeDisabled();
  });

  it('keeps an outcome that is not known, and its lock, for the account it belongs to', async () => {
    await swapNotKnown();
    await comeBack();
    await typeAmount('5');
    expect(screen.getByTestId('swap-error-hash')).toHaveTextContent(HASH);
    expect(screen.getByTestId('swap-submit')).toBeDisabled();

    cleanup();
    useWalletStore.setState({ publicKey: OTHER });
    await comeBack();
    await typeAmount('5');
    expect(screen.queryByTestId('swap-error')).toBeNull();
    expect(screen.getByTestId('swap-submit')).toBeEnabled();

    cleanup();
    useWalletStore.setState({ publicKey: OWNER });
    await comeBack();
    expect(screen.getByTestId('swap-error-hash')).toHaveTextContent(HASH);
  });

  it("after a reload still knows a transaction that may have been sent, by a note without anything signed", async () => {
    const envelope = new TransactionBuilder(new Account(OWNER, '1'), { fee: '100', networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime: 1_000 } })
      .addOperation(Operation.bumpSequence({ bumpTo: '2' }))
      .build();
    const hash = envelope.hash().toString('hex');
    const reload = async () => {
      cleanup();
      dropMemory();
      render(<SwapPanel />);
      await screen.findByText('Balance: 100 XLM');
    };
    await readyToSwap({ queryClient });
    const approve = walletWaits();
    lib.signAndSubmitSwap.mockImplementation(async (_config, _plan, sign) => {
      await sign(envelope.toXDR());
      return new Promise(() => {}); // the reload comes before any answer
    });
    await userEvent.click(screen.getByTestId('swap-submit'));
    await waitFor(() => expect(signXdr).toHaveBeenCalled());
    expect(sessionStorage).toHaveLength(0); // the wallet has not answered: nothing can have been sent
    await approve();
    expect(sessionStorage).toHaveLength(1);
    const note = sessionStorage.getItem(sessionStorage.key(0)!)!;
    expect(JSON.parse(note)).toEqual({ hash, validUntil: 1_000, kind: 'swap', from: xlm.id, to: usdc.id, amountIn: '50000000', amountOutMin: '28671282' });

    await reload();
    expect(screen.getByTestId('swap-error')).toHaveTextContent(/It is not known yet whether this transaction went through/);
    expect(screen.getByTestId('swap-error-hash')).toHaveTextContent(hash);
    expect(lib.findOutcome).toHaveBeenCalledWith(expect.anything(), hash, 1_000);
    await typeAmount('5');
    expect(screen.getByTestId('swap-submit')).toBeDisabled();

    lib.findOutcome.mockResolvedValue({ hash, ledger: 5 });
    await userEvent.click(screen.getByTestId('swap-check-again'));
    expect(await screen.findByText('Swapped 5 XLM for at least 2.8671282 USDC')).toBeVisible();
    expect(screen.getByTestId('swap-back-to-projects')).toBeVisible();
    expect(sessionStorage).toHaveLength(0);
    await reload();
    expect(screen.queryByTestId('swap-error')).toBeNull();
    expect(lib.signAndSubmitSwap).toHaveBeenCalledTimes(1);
  });

  it('after a reload still knows a new line that may have been sent', async () => {
    noteRequest(OWNER, { hash: HASH, validUntil: 1_000 }, { kind: 'line', token: usdc });
    lib.readHoldings.mockResolvedValue(holdings(null));
    connect();
    render(<SwapPanel />, { queryClient });
    expect(await screen.findByTestId('swap-add-trustline')).toBeDisabled();
    expect(screen.getByTestId('swap-error-hash')).toHaveTextContent(HASH);
    lib.findOutcome.mockResolvedValue({ hash: HASH, ledger: 9 });
    lib.readHoldings.mockResolvedValue(holdings(0n, 100n * XLM, 9));
    await userEvent.click(screen.getByTestId('swap-check-again'));
    expect(await screen.findByText('Balance: 0 USDC')).toBeVisible();
    expect(screen.queryByTestId('swap-error')).toBeNull();
    expect(screen.queryByTestId('swap-add-trustline')).toBeNull();
    expect(sessionStorage).toHaveLength(0);
    expect(lib.addTrustline).not.toHaveBeenCalled();
  });

  it.each(['not a note', '{"hash":"x","kind":"swap"}', `{"hash":"${HASH}","kind":"swap","from":"C","to":"C"}`, 'null'])('a note that is none of ours (%s) locks nothing', async (note) => {
    sessionStorage.setItem(`novagift.swap.${OWNER}`, note);
    await readyToSwap({ queryClient });
    expect(screen.queryByTestId('swap-error')).toBeNull();
    expect(screen.getByTestId('swap-submit')).toBeEnabled();
  });
});

it('says that USDC was added, with the transaction number, until the balances show it', async () => {
  connect();
  let read: () => void = () => {};
  lib.readHoldings.mockResolvedValueOnce(holdings(null)).mockImplementation(() => new Promise((resolve) => (read = () => resolve(holdings(0n, 100n * XLM, 9)))));
  lib.addTrustline.mockResolvedValue({ hash: HASH, ledger: 9 });
  render(<SwapPanel />);
  await userEvent.click(await screen.findByTestId('swap-add-trustline'));
  const added = await screen.findByTestId('swap-line-added');
  expect(added).toHaveTextContent('USDC was added to your wallet. Reading your new balances');
  expect(added).toHaveAttribute('role', 'status');
  expect(screen.getByRole('link', { name: HASH })).toHaveAttribute('href', `https://stellar.expert/explorer/testnet/tx/${HASH}`);
  await userEvent.type(screen.getByTestId('swap-amount'), '5'); // typing on does not put it away
  expect(screen.getByTestId('swap-line-added')).toBeVisible();
  act(() => read());
  expect(await screen.findByText('Balance: 0 USDC')).toBeVisible();
  expect(screen.queryByTestId('swap-line-added')).toBeNull();
});
