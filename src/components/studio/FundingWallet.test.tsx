/**
 * What the event's wallet holds, said on the funding card: the card itself, with the real balance hook (hooks/useBalances)
 * and the real signal (lib/walletBalance). Only fetch and the wallet are stand-ins.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { FundingConversion } from '@/api/conversion.api';
import type { Funding } from '@/api/funding.api';
import { announceBalanceChange } from '@/lib/walletBalance';
import { GUEST_A, HOST, makeFunding, mockApi, requestsOf, SETTINGS_KEY } from '@/test/apiMocks';
import { fundingWithConversion, makeConversion, makeUsdcPayment, PASSPHRASE, SETTINGS_USDC_ON, SIM_HORIZON, USDC_ISSUER } from '@/test/conversionMocks';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: { getState: () => ({ connected: true, publicKey: HOST, walletType: 'dev', connect: vi.fn(), liveAddress: async () => HOST, signXdr: vi.fn() }), subscribe: () => () => {} },
}));
vi.mock('@/lib/session', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/session')>()), storedSessionWallet: () => HOST }));
vi.mock('@/lib/wallet/rigWallet', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/wallet/rigWallet')>()), rigWalletInUse: () => true }));

import { FundingPanel } from './FundingPanel';
import { forgetPaymentLocksForTest } from './paymentLock';

type Routes = Parameters<typeof mockApi>[0];
type Line = { code: string; issuer: string | null; balance: string };
const BALANCES = 'GET /api/wallet/balances/' + HOST;
const QUOTE = 'POST /api/qr/projects/proj_1/funding/conversions/quote';
const ENDED = 'This event has ended, so it takes no more funding.';
const usdc = (balance: string, issuer = USDC_ISSUER): Line => ({ code: 'USDC', issuer, balance });
const holds = (xlm: string, ...lines: Line[]) => ({ body: { ok: true, xlm, balances: [...lines, { code: 'XLM', issuer: null, balance: xlm }] } });
/** The block as a copy on Stellar Testnet sends it. */
const ON_TESTNET: Partial<FundingConversion> = { simulated: false, network: { label: 'Stellar Testnet', passphrase: PASSPHRASE, horizonUrl: 'https://horizon-testnet.stellar.org' } };

type Props = { funding: Funding | null; closed?: string | null; usdcOption?: boolean; refreshes?: number };
const card = ({ usdcOption = true, ...props }: Props) => <FundingPanel projectId="proj_1" ownerWallet={HOST} onRecorded={() => {}} usdcOption={usdcOption} {...props} />;
function show(props: Props, routes: Routes = {}, answersBalance = true) {
  const api = mockApi({ [SETTINGS_KEY]: { body: SETTINGS_USDC_ON }, ['GET /accounts/' + HOST]: { body: {} }, [BALANCES]: holds('100', usdc('250')), ...routes });
  const answer = api.getMockImplementation() as typeof fetch;
  if (!answersBalance) api.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => (String(input).includes('/wallet/balances/') ? new Promise<Response>(() => {}) : answer(input, init)));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = render(card(props), { wrapper });
  return { api, again: (next: Props) => view.rerender(card(next)), reads: () => requestsOf(api).filter((r) => r.key === BALANCES).length };
}
const line = () => screen.getByTestId('funding-wallet');
const settled = () => waitFor(() => expect(line()).not.toHaveTextContent('Reading what your wallet holds'));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  forgetPaymentLocksForTest();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('what it says', () => {
  it('XLM and the one USDC this build accepts, to the last digit, with the network they are on', async () => {
    show({ funding: fundingWithConversion(ON_TESTNET) }, { [BALANCES]: holds('9994.9999900', usdc('5000.0000000', GUEST_A), usdc('248.8000000')) });
    expect(await screen.findByTestId('funding-wallet-xlm')).toHaveTextContent(/^9994\.99999 XLM$/);
    expect(screen.getByTestId('funding-wallet-usdc')).toHaveTextContent(/^248\.8 USDC$/);
    await waitFor(() => expect(line()).toHaveTextContent('Your wallet (GAPW…23JP) holds 9994.99999 XLM and 248.8 USDC on Stellar Testnet.'));
    cleanup();
    show({ funding: fundingWithConversion() });
    await waitFor(() => expect(line()).toHaveTextContent('Your wallet (GAPW…23JP) holds 100 XLM and 250 USDC (simulated).'));
  });

  it.each([
    ['nothing left on its USDC line', holds('5', usdc('0.0000000')), 'holds 5 XLM and 0 USDC on Stellar Testnet.'],
    // The header lists another issuer's USDC, so it is not said that there is none: only that it is not the one for this.
    ['no USDC line', holds('5'), 'holds 5 XLM on Stellar Testnet and has no USDC line for the USDC NovaGift accepts.'],
    ["another issuer's token named USDC", holds('5', usdc('900', GUEST_A)), 'holds 5 XLM on Stellar Testnet and has no USDC line for the USDC NovaGift accepts.'],
    ['a token named XLM beside the real one', holds('5', { code: 'XLM', issuer: GUEST_A, balance: '900' }, usdc('1')), 'holds 5 XLM and 1 USDC on Stellar Testnet.'],
    ['no account yet', { status: 404, body: { ok: false, error: { code: 'ACCOUNT_NOT_FOUND', message: 'Account not found on the network' } } }, 'has no account on Stellar Testnet yet, so it holds nothing.'],
  ])('%s is told apart', async (_what, answer, said) => {
    show({ funding: fundingWithConversion(ON_TESTNET) }, { [BALANCES]: answer });
    await waitFor(() => expect(line().textContent).toBe('Your wallet (GAPW…23JP) ' + said));
  });

  it('while it is read for the first time it says so, and nothing waits for it', async () => {
    show({ funding: fundingWithConversion() }, {}, false);
    expect(await screen.findByTestId('funding-wallet')).toHaveTextContent('Reading what your wallet holds…');
    expect(screen.queryByTestId('funding-wallet-usdc'), 'no figure is made up meanwhile').toBeNull();
    expect(screen.getByTestId('funding-source-usdc')).toBeEnabled();
    expect(screen.getByTestId('fund-with-wallet')).toBeEnabled();
  });

  it('a balance that cannot be read: said quietly, nothing is held back, and it can be read again', async () => {
    const { reads } = show({ funding: fundingWithConversion() }, { [BALANCES]: [{ status: 502, body: { ok: false, error: 'Horizon error' } }, holds('100', usdc('250'))] });
    await settled();
    expect(line()).toHaveTextContent('What your wallet holds could not be read just now.');
    expect(screen.queryByTestId('funding-wallet-xlm')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await screen.findByTestId('funding-source-usdc')).toBeEnabled();
    expect(screen.getByTestId('fund-with-wallet')).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Read it again' }));
    expect(await screen.findByTestId('funding-wallet-usdc')).toHaveTextContent('250 USDC');
    expect(reads()).toBe(2);
  });

  it('with the throwaway test wallet, that no wallet window opens; not when its prompt is on, and never of a wallet of the person\'s own', async () => {
    show({ funding: fundingWithConversion() });
    await settled();
    expect(line()).not.toHaveTextContent('throwaway');
    cleanup();
    vi.stubEnv('VITE_DEV_WALLET', 'true');
    show({ funding: fundingWithConversion() });
    await settled();
    expect(line()).toHaveTextContent('It is a throwaway test wallet that approves by itself what you press here: no wallet window opens.');
    cleanup();
    vi.stubEnv('VITE_DEV_WALLET_PROMPT', 'true');
    show({ funding: fundingWithConversion() });
    await settled();
    expect(line()).not.toHaveTextContent('throwaway');
  });
});

// The amounts are the ledger's that this copy runs on: simulated ones are never called Testnet's, nor the reverse.
describe('which ledger the amounts are on', () => {
  const TESTNET_SETTINGS = { ...SETTINGS_USDC_ON, network: 'testnet' };
  /** What the server sends once the operator has switched USDC funding off and nothing is unresolved: its `simulated` is then no answer about any ledger. */
  const switchedOff = (simulated: boolean) => ({ ...makeFunding({ funded: 6 }), conversion: makeConversion({ enabled: false, eligible: false, reason: 'disabled', simulated, sourceAsset: null }) });

  it('paid on Stellar Testnet, then USDC is switched off, whose block says simulated: still Stellar Testnet, after a reload and on a page that was open', async () => {
    const off = { ...switchedOff(true), usdcHistory: [makeUsdcPayment({ simulated: false })] };
    const settings = { [SETTINGS_KEY]: { body: TESTNET_SETTINGS } };
    show({ funding: off }, settings);
    await waitFor(() => expect(line()).toHaveTextContent('holds 100 XLM and 250 USDC on Stellar Testnet.'));
    expect(screen.getAllByRole('link').some((a) => a.getAttribute('href')?.startsWith('https://stellar.expert/'))).toBe(true);
    cleanup();
    const { again } = show({ funding: fundingWithConversion(ON_TESTNET) }, settings);
    await settled();
    again({ funding: off });
    expect(line()).toHaveTextContent('holds 100 XLM and 250 USDC on Stellar Testnet.');
    expect(line()).not.toHaveTextContent('simulated');
  });

  it('the reverse: on the simulation it stays simulated, also while the public settings cannot be read', async () => {
    const noSettings = { [SETTINGS_KEY]: { status: 500, body: { error: 'internal_error' } } };
    show({ funding: { ...switchedOff(false), usdcHistory: [makeUsdcPayment()] } }, noSettings);
    await waitFor(() => expect(line()).toHaveTextContent('holds 100 XLM and 250 USDC (simulated).'));
    cleanup();
    // The deposit's answer drops the block before the record is read: what the last enabled block said still holds.
    const { again } = show({ funding: fundingWithConversion() }, noSettings);
    await settled();
    again({ funding: makeFunding({ funded: 6 }) });
    expect(line()).toHaveTextContent('holds 100 XLM and 250 USDC (simulated).');
    again({ funding: { ...switchedOff(false), usdcHistory: [makeUsdcPayment()] } });
    expect(line()).toHaveTextContent('holds 100 XLM and 250 USDC (simulated).');
  });

  it('where nothing names the ledger, no amount is shown until the public settings do', async () => {
    const unreadable = { ...makeFunding({ funded: 6 }), usdcHistory: {} } as unknown as Funding;
    show({ funding: unreadable }, { [SETTINGS_KEY]: { status: 500, body: { error: 'internal_error' } } });
    await settled();
    expect(line()).toHaveTextContent('What your wallet holds is shown here once NovaGift has read which network this is.');
    expect(screen.queryByTestId('funding-wallet-xlm')).toBeNull();
    cleanup();
    show({ funding: unreadable });
    await waitFor(() => expect(line()).toHaveTextContent('holds 100 XLM and 250 USDC (simulated).'));
  });
});

describe('a wallet that has no account yet', () => {
  const NONE = { status: 404, body: { ok: false, error: { code: 'ACCOUNT_NOT_FOUND', message: 'Account not found on the network' } } };
  const ACCOUNT = 'GET /accounts/' + HOST;

  it('test XLM arrives and Check again is pressed: the box goes, and the line says what arrived', async () => {
    let funded = false;
    const { reads } = show({ funding: fundingWithConversion(ON_TESTNET) }, { [ACCOUNT]: () => (funded ? { body: {} } : { status: 404, body: {} }), [BALANCES]: () => (funded ? holds('10000') : NONE) });
    await screen.findByTestId('account-unfunded');
    await waitFor(() => expect(line()).toHaveTextContent('has no account on Stellar Testnet yet, so it holds nothing.'));
    funded = true; // Friendbot, in another tab
    fireEvent.click(screen.getByTestId('account-check-again'));
    await waitFor(() => expect(screen.queryByTestId('account-unfunded')).toBeNull());
    await waitFor(() => expect(line()).toHaveTextContent('holds 10000 XLM on Stellar Testnet'));
    expect(line()).not.toHaveTextContent('no account');
    expect(reads()).toBe(2);
  });

  it('the line finds the account first (somebody came back to the tab): the box beside it does not go on saying that there is none', async () => {
    let funded = false;
    show({ funding: fundingWithConversion(ON_TESTNET) }, { [ACCOUNT]: () => (funded ? { body: {} } : { status: 404, body: {} }), [BALANCES]: () => (funded ? holds('10000') : NONE) });
    await screen.findByTestId('account-unfunded');
    await settled();
    funded = true;
    act(() => announceBalanceChange(HOST));
    await waitFor(() => expect(line()).toHaveTextContent('holds 10000 XLM on Stellar Testnet'));
    await waitFor(() => expect(screen.queryByTestId('account-unfunded')).toBeNull());
  });
});

describe('when it is there, and when it is read', () => {
  it('with the switch off and nothing ever paid from USDC there is no line and no request; nor on a page that never offers USDC', async () => {
    const off = fundingWithConversion({ enabled: false, eligible: false, reason: 'disabled' });
    for (const props of [{ funding: makeFunding() }, { funding: makeFunding({ funded: 6 }), closed: ENDED }, { funding: off }, { funding: { ...fundingWithConversion(), usdcHistory: [makeUsdcPayment()] }, usdcOption: false }]) {
      const { api, reads } = show(props);
      await waitFor(() => expect(requestsOf(api).some((r) => r.key.startsWith('GET /accounts/'))).toBe(true));
      await act(async () => undefined);
      expect([screen.queryByTestId('funding-wallet'), reads()]).toEqual([null, 0]);
      cleanup();
    }
  });

  it('it stays through the whole funding and after it, on one reading: an answer that does not speak of USDC, the end of the event', async () => {
    const { again, reads } = show({ funding: fundingWithConversion() });
    await settled();
    again({ funding: makeFunding({ funded: 6 }) }); // a deposit's answer: the money alone
    expect(line()).toHaveTextContent('holds 100 XLM and 250 USDC');
    again({ funding: { ...makeFunding({ funded: 6 }), usdcHistory: [makeUsdcPayment()] }, closed: ENDED });
    expect(screen.getByTestId('funding-status')).toHaveTextContent('Funding closed');
    expect(line()).toHaveTextContent('holds 100 XLM and 250 USDC');
    expect(reads(), 'the same line on both cards: it was read once').toBe(1);
  });

  it('beside a payment from USDC it is there with the switch off again and after a reload, on the open and the closed card', async () => {
    const paid = { ...makeFunding({ funded: 6 }), usdcHistory: [makeUsdcPayment()] };
    for (const closed of [null, ENDED]) {
      show({ funding: paid, closed });
      expect(await screen.findByTestId('funding-wallet-usdc')).toHaveTextContent('250 USDC');
      cleanup();
    }
  });

  it('it is read again when a change of this wallet was confirmed, and never by the clock', async () => {
    const { reads } = show({ funding: fundingWithConversion() }, { [BALANCES]: [holds('100', usdc('250')), holds('106', usdc('248.8'))] });
    await settled();
    vi.useFakeTimers();
    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
    announceBalanceChange(GUEST_A);
    expect(reads()).toBe(1);
    vi.useRealTimers();
    act(() => announceBalanceChange(HOST));
    await waitFor(() => expect(line()).toHaveTextContent('holds 106 XLM and 248.8 USDC'));
    expect(reads()).toBe(2);
  });
});

describe('somebody comes back to the page, or presses its Refresh (perhaps after a swap in another tab)', () => {
  it('it is read again, but not within half a minute of the last reading, and never by itself', async () => {
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      const { reads, again } = show({ funding: fundingWithConversion() }, { [BALANCES]: [holds('100', usdc('250')), holds('90', usdc('260')), holds('80', usdc('270'))] });
      await settled();
      act(() => void window.dispatchEvent(new Event('focus')));
      again({ funding: fundingWithConversion(), refreshes: 1 });
      expect(reads(), 'read a moment ago').toBe(1);
      clock.mockReturnValue(start + 30_000);
      again({ funding: fundingWithConversion(), refreshes: 1 }); // the page reads its money by itself: no Refresh was pressed
      expect(reads()).toBe(1);
      act(() => void window.dispatchEvent(new Event('focus')));
      await waitFor(() => expect(line()).toHaveTextContent('holds 90 XLM and 260 USDC'));
      clock.mockReturnValue(start + 60_000);
      again({ funding: fundingWithConversion(), refreshes: 2 });
      await waitFor(() => expect(line()).toHaveTextContent('holds 80 XLM and 270 USDC'));
      expect(reads()).toBe(3);
    } finally {
      clock.mockRestore();
    }
  });
});

describe('the way to test USDC: this app\'s own Swap page', () => {
  const link = () => screen.queryAllByTestId('usdc-get-test-usdc');
  const withSwap = () => vi.stubEnv('VITE_SOROSWAP_SWAP', 'true');
  beforeEach(() => vi.stubEnv('VITE_STUDIO_USDC_TESTNET_ROUTE', 'true'));

  it('is offered beside the balance on Stellar Testnet, to a wallet with no USDC line or nothing on it, where the build has that page', async () => {
    withSwap();
    for (const answer of [holds('100'), holds('100', usdc('0.0000000'))]) {
      show({ funding: fundingWithConversion(ON_TESTNET) }, { [BALANCES]: answer });
      await waitFor(() => expect(link()).toHaveLength(1));
      expect(link()[0]).toHaveTextContent('Get test USDC');
      expect(link()[0]).toHaveAttribute('href', '/swap');
      cleanup();
    }
  });

  it.each([
    ['the wallet holds USDC', {}, { [BALANCES]: holds('100', usdc('0.0000001')) }, true],
    ['there is no account yet', {}, { [BALANCES]: { status: 404, body: { ok: false, error: { code: 'ACCOUNT_NOT_FOUND' } } } }, true],
    ['the build has no Swap page', {}, { [BALANCES]: holds('100') }, false],
    ['this is the simulation', { simulated: true, network: { label: 'Local simulation', passphrase: PASSPHRASE, horizonUrl: SIM_HORIZON } }, { [BALANCES]: holds('100') }, true],
    ['nothing is due any more', { eligible: false, reason: 'nothing_due' }, { [BALANCES]: holds('100') }, true],
  ] as Array<[string, Partial<FundingConversion>, Routes, boolean]>)('is not offered when %s', async (_when, over, routes, swap) => {
    if (swap) withSwap();
    show({ funding: fundingWithConversion({ ...ON_TESTNET, ...over }, makeFunding(over.reason ? { funded: 6 } : {})) }, routes);
    await settled();
    expect(link()).toEqual([]);
  });

  it.each([
    ['no_trustline', holds('100')],
    ['insufficient_usdc', holds('100', usdc('0.0000000'))],
  ])('a quote refused with %s offers it in the refusal, once on the card', async (code, answer) => {
    withSwap();
    show({ funding: fundingWithConversion(ON_TESTNET) }, { [BALANCES]: answer, [QUOTE]: { status: 422, body: { error: code, message: 'server words', serverTime: new Date().toISOString() } } });
    fireEvent.click(await screen.findByTestId('funding-source-usdc'));
    await waitFor(() => expect(screen.getByTestId('usdc-get-quote')).toBeEnabled());
    await act(async () => void fireEvent.click(screen.getByTestId('usdc-get-quote')));
    const refusal = await screen.findByTestId('usdc-refusal');
    expect(refusal).toHaveAttribute('data-code', code);
    expect(link()).toHaveLength(1);
    expect(refusal).toContainElement(link()[0]);
  });
});
