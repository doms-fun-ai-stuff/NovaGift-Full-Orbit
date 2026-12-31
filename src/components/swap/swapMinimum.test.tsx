/**
 * One swap, one minimum: what the page guarantees, what the wallet is asked to sign and what the receipt says are the same
 * number, also when the price moves while the wallet's window is open. Everything of src/lib/soroswap.ts is the real code here
 * but the reading of balances; only the RPC service's answers and the wallet are stand-ins, and the minimum is read out of the
 * transaction itself.
 */
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { Account, Keypair, Networks, SorobanDataBuilder, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr, type Operation, type Transaction } from '@stellar/stellar-sdk';
import userEvent from '@testing-library/user-event';
import { act, cleanup, makeQueryClient, render, screen, waitFor } from '@/test-utils';
import { readHoldings, swapTokens } from '@/lib/soroswap';
import { useWalletStore } from '@/stores/useWalletStore';
import { swapAuth } from '@/test/realSwaps';
import { SwapPanel } from './SwapPanel';
import { dropMemory } from './swapRecord';

// Stellar key operations need Node's own Uint8Array (jsdom brings another one); this file's page needs jsdom.
const jsdomUint8Array = globalThis.Uint8Array;
globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor as Uint8ArrayConstructor;
afterAll(() => {
  globalThis.Uint8Array = jsdomUint8Array;
});

vi.mock('@/lib/soroswap', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/soroswap')>()), readHoldings: vi.fn() }));

const owner = Keypair.random();
const XLM = 10_000_000n;
const [xlm, usdc, xtar] = swapTokens();
/** The call to the router in a transaction: its name and its arguments. */
const callIn = (tx: Transaction) => {
  const call = (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract();
  return { name: call.functionName().toString(), args: call.args().map((arg) => scValToNative(arg) as unknown) };
};

afterEach(() => {
  cleanup();
  dropMemory();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  useWalletStore.setState({ connected: false, publicKey: '' });
});

it.each([
  ['better', 40_000_000n, '3.96'],
  ['worse', 28_800_000n, '2.8512'],
])('the quote is refreshed to a %s price while the wallet window is open: the page, the transaction and the receipt name one minimum', async (_what, laterPrice, laterMinimum) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  let price = 28_960_891n;
  const server = rpc.Server.prototype;
  vi.spyOn(server, 'getAccount').mockImplementation(async () => new Account(owner.publicKey(), '100'));
  vi.spyOn(server, 'simulateTransaction').mockImplementation(
    async (tx) =>
      ({
        id: '1', latestLedger: 1, events: [], _parsed: true, minResourceFee: '20000',
        transactionData: new SorobanDataBuilder().setReadWrite([xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: owner.xdrAccountId() }))]),
        result: { auth: callIn(tx as Transaction).name === 'swap_exact_tokens_for_tokens' ? swapAuth(tx as Transaction) : [], retval: xdr.ScVal.scvVec([5n * XLM, price].map((units) => nativeToScVal(units, { type: 'i128' }))) },
      }) as unknown as rpc.Api.SimulateTransactionResponse,
  );
  const send = vi.spyOn(server, 'sendTransaction').mockResolvedValue({ status: 'PENDING' } as rpc.Api.SendTransactionResponse);
  // Confirmed, without the amount that arrived: the receipt can then name only the minimum.
  let confirm: () => void = () => {};
  vi.spyOn(server, 'pollTransaction').mockImplementation(() => new Promise((resolve) => (confirm = () => resolve({ status: 'SUCCESS', ledger: 5 } as rpc.Api.GetTransactionResponse))));
  vi.mocked(readHoldings).mockResolvedValue({ balances: { [xlm.id]: 100n * XLM, [usdc.id]: 0n, [xtar.id]: 0n }, reservedXlm: XLM, ledger: 5 });
  let approve: () => void = () => {};
  const signXdr = vi.fn(
    (envelope: string) =>
      new Promise<string>((resolve) => {
        approve = () => {
          const tx = TransactionBuilder.fromXDR(envelope, Networks.TESTNET);
          tx.sign(owner);
          resolve(tx.toXDR());
        };
      }),
  );
  useWalletStore.setState({ connected: true, publicKey: owner.publicKey(), signXdr });

  const queryClient = makeQueryClient();
  render(<SwapPanel />, { queryClient });
  await screen.findByText('Balance: 100 XLM');
  await userEvent.type(screen.getByTestId('swap-amount'), '5');
  const onPage = async () => /^Guaranteed minimum (\S+) USDC/.exec((await screen.findByTestId('swap-min-received', undefined, { timeout: 3_000 })).textContent ?? '')?.[1];
  const promised = await onPage();
  expect(promised).toBe('2.8671282');
  await userEvent.click(screen.getByTestId('swap-submit'));
  await waitFor(() => expect(signXdr).toHaveBeenCalledTimes(1));

  price = laterPrice;
  await act(async () => void vi.advanceTimersByTime(15_000));
  await waitFor(() => expect(queryClient.getQueryData(['swap', 'quote', xlm.id, usdc.id, String(5n * XLM)]), 'the page has read the newer price').toMatchObject({ amountOut: laterPrice }));
  expect(await onPage(), 'the page, while the wallet is asked').toBe(promised);
  expect(screen.getByTestId('swap-quote')).toHaveTextContent('You receive about 2.8960891 USDC');

  await act(async () => approve());
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(await onPage(), 'the page, while the network decides').toBe(promised);
  const { name, args } = callIn(send.mock.calls[0][0] as Transaction);
  expect([name, args[0], args[1]], 'the transaction that was signed').toEqual(['swap_exact_tokens_for_tokens', 5n * XLM, 28_671_282n]);

  await act(async () => confirm());
  expect(await screen.findByText(`Swapped 5 XLM for at least ${promised} USDC`)).toBeVisible();
  // Only now the newer price is shown, and it says that it is for another swap.
  expect(await onPage(), 'the page, once the swap is over').toBe(laterMinimum);
  expect(screen.getByTestId('swap-quote')).toHaveTextContent(/^Quote for a new swap/);
});
