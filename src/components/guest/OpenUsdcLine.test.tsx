import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUEST_A, GUEST_B, mockApi, requestsOf } from '@/test/apiMocks';
import { DEV_WALLET_ID } from '@/lib/wallet/devWallet';
import type { LineRequest, LineStage, LineSteps } from '@/services/usdcLine';

const { wallet, openUsdcLine } = vi.hoisted(() => {
  type State = { connected: boolean; publicKey: string; walletType: string };
  let state: State;
  const listeners = new Set<() => void>();
  const answer = async () => ({ connected: state.connected, publicKey: state.publicKey, confirmed: true });
  return {
    openUsdcLine: vi.fn(),
    wallet: {
      set: (next: State) => {
        state = next;
        for (const listener of [...listeners]) listener();
      },
      store: {
        getState: () => ({ ...state, restore: answer, connect: answer }),
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    },
  };
});
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: wallet.store }));
// The service has tests of its own (services/usdcLine.test.ts). Where it may be used at all is its real answer here.
vi.mock('@/services/usdcLine', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/services/usdcLine')>()), openUsdcLine }));

import { UsdcLineError } from '@/services/usdcLine';
import { OpenUsdcLine } from './OpenUsdcLine';
import { WalletAddressStep } from './WalletAddressStep';

const OPTIONS = 'GET /api/qr/payout-options';
const ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'; // the build's pinned issuer on Testnet
const answer = (usdc: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  body: { options: [{ asset: 'XLM', available: true }, { asset: 'USDC', ...usdc }], usdc: { code: 'USDC', issuer: ISSUER }, pricesAreTestnet: true, network: 'testnet', ...over },
});
const NO_LINE = answer({ available: false, reason: 'no_trustline' });
const NO_ACCOUNT = answer({ available: false, reason: 'no_account' });
const UNAVAILABLE = answer({ available: false, reason: 'unavailable' });
const AVAILABLE = answer({ available: true, estimateAtomic: '66123456', minReceiveAtomic: '65462221' });

const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const press = async (id: string) => {
  fireEvent.click(screen.getByTestId(id));
  await tick();
};
const field = () => screen.getByTestId('wallet-address-input');
const myWalletButton = () => screen.getByRole('button', { name: 'Use my connected wallet' });
const asked = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((request) => request.key === OPTIONS).length;

const onConfirm = vi.fn();
const step = (over: Partial<Parameters<typeof WalletAddressStep>[0]> = {}) => (
  <WalletAddressStep amount="3" assetCode="XLM" gift={{ code: 'TICKET1', usdcPayouts: true }} busy={false} confirmLabel="Claim 3 XLM" onConfirm={onConfirm} {...over} />
);
const show = (over = {}) => {
  const client = new QueryClient();
  return render(step(over), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
};
/** The page takes the address from the connected wallet, and the first answer about it arrives. */
async function fillFromWallet() {
  fireEvent.click(myWalletButton());
  await tick(); // the address is in the field, and from here the question waits its moment
  await tick(500);
}

/** The service's run in progress, which the test carries on as Stellar and the wallet would. */
let run: { request: LineRequest; steps: LineSteps; done: () => void; fail: (error: unknown) => void };
/** Stellar has the line, and the page asks about the offer again. */
const opened = async () => {
  run.done();
  await tick();
  await tick(500);
};
const at = async (stage: LineStage) => {
  act(() => run.steps.onStage?.(stage));
  await tick();
};

beforeEach(() => {
  vi.useFakeTimers();
  wallet.set({ connected: true, publicKey: GUEST_A, walletType: 'freighter' });
  openUsdcLine.mockImplementation((request: LineRequest, steps: LineSteps) => new Promise<void>((done, fail) => (run = { request, steps, done, fail })));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('whose wallet gets the button', () => {
  it("the connected wallet's own address, as the page filled it in, with what will happen said beside it", async () => {
    mockApi({ [OPTIONS]: NO_LINE });
    show();
    await fillFromWallet();
    expect(screen.getByTestId('receive-usdc-hint')).toHaveTextContent('USDC trustline');
    const button = screen.getByRole('button', { name: 'Let this wallet hold USDC' });
    expect(button).toBe(screen.getByTestId('receive-usdc-open-line'));
    expect(button).toHaveAccessibleDescription(
      'Your wallet signs one small change. Stellar locks 0.5 XLM of its balance as a reserve (it is not charged), and the network fee is at most 0.0001 XLM. Nothing is claimed yet. ' +
        'This is Stellar Testnet: its XLM and USDC are test money, which has no real value.',
    );
    expect(document.body).not.toHaveTextContent(/simulat/i);
  });

  it('on the local simulation it says so from the first look to the end, and never names Testnet', async () => {
    vi.stubEnv('VITE_HORIZON_URL', 'http://127.0.0.1:8000');
    mockApi({ [OPTIONS]: answer({ available: false, reason: 'no_trustline' }, { network: 'simulated', pricesAreTestnet: false }) });
    show();
    await fillFromWallet();
    const says = () => screen.getByTestId('receive-usdc-ledger');
    expect(says()).toHaveTextContent(/^This is the local simulation: nothing here is on a real network.$/);
    expect(screen.getByTestId('receive-usdc-open-line')).toHaveAccessibleDescription(/Nothing is claimed yet. This is the local simulation: nothing here is on a real network.$/);

    await press('receive-usdc-open-line');
    for (const stage of ['checking', 'approving', 'submitting', 'looking'] as const) {
      await at(stage);
      expect(screen.getByTestId('receive-usdc-opening')).toHaveTextContent(/ \(simulated\)$/);
    }
    run.fail(new UsdcLineError('unconfirmed', 'Your wallet signed the change, but Stellar has not confirmed it.', 'c'.repeat(64)));
    await tick();
    expect(screen.getByTestId('receive-usdc-open-error')).toHaveTextContent('Transaction hash (simulated) ' + 'c'.repeat(64));
    expect(says()).toBeVisible();
    expect(document.body).not.toHaveTextContent('Testnet');
    expect(screen.getByTestId('receive-usdc-open-error').querySelector('a')).toBeNull();
  });

  it('names no ledger when it is not told which one it is', () => {
    render(<OpenUsdcLine owner={GUEST_A} issuer={ISSUER} disabled={false} onStage={vi.fn()} onOpened={vi.fn()} />);
    expect(screen.queryByTestId('receive-usdc-ledger')).toBeNull();
    expect(document.body).not.toHaveTextContent(/simulat|Testnet/i);
    expect(screen.getByTestId('receive-usdc-open-line')).toHaveAccessibleDescription(/Nothing is claimed yet.$/);
  });

  it('not an address that was typed or pasted, also when it is the same one', async () => {
    mockApi({ [OPTIONS]: NO_LINE });
    show();
    fireEvent.change(field(), { target: { value: GUEST_A } });
    await tick(500);
    expect(screen.getByTestId('receive-usdc-hint')).toBeInTheDocument();
    expect(screen.queryByTestId('receive-usdc-open-line')).toBeNull();

    await fillFromWallet();
    expect(screen.getByTestId('receive-usdc-open-line')).toBeInTheDocument();
    // Pasted over with the very same address: the value does not change, and the permission is gone all the same.
    fireEvent.input(field(), { target: { value: GUEST_A } });
    await tick(500);
    expect(field()).toHaveValue(GUEST_A);
    expect(screen.getByTestId('receive-usdc-hint')).toBeInTheDocument();
    expect(screen.queryByTestId('receive-usdc-open-line')).toBeNull();
  });

  it.each<[string, Record<string, unknown>]>([
    ['names another USDC than this build knows', { usdc: { code: 'USDC', issuer: GUEST_B } }],
    ['names no USDC', { usdc: undefined }],
    ['is about another kind of ledger than this browser submits to', { network: 'simulated' }],
    ['names no ledger', { network: undefined }],
  ])('no wallet when the answer %s: the hint alone, as before', async (_what, over) => {
    mockApi({ [OPTIONS]: answer({ available: false, reason: 'no_trustline' }, over) });
    show();
    await fillFromWallet();
    expect(screen.getByTestId('receive-usdc-hint')).toBeInTheDocument();
    expect(screen.queryByTestId('receive-usdc-open-line')).toBeNull();
  });

  it('for another wallet the hint names the Swap page where there is one, without leading away from the gift', async () => {
    mockApi({ [OPTIONS]: NO_LINE });
    show();
    fireEvent.change(field(), { target: { value: GUEST_B } });
    await tick(500);
    expect(screen.getByTestId('receive-usdc-hint')).not.toHaveTextContent('Swap');
    vi.stubEnv('VITE_SOROSWAP_SWAP', 'true');
    fireEvent.change(field(), { target: { value: GUEST_A } });
    await tick(500);
    expect(screen.getByTestId('receive-usdc-hint')).toHaveTextContent('NovaGift’s Swap page can add it too, with that wallet connected.');
    expect(screen.getByTestId('receive-usdc-hint').querySelector('a')).toBeNull();
    // The Swap page adds Circle's test USDC and no other: for another issuer's it would be the wrong advice.
    mockApi({ [OPTIONS]: answer({ available: false, reason: 'no_trustline' }, { usdc: { code: 'USDC', issuer: GUEST_A } }) });
    fireEvent.change(field(), { target: { value: GUEST_B } });
    await tick(500);
    expect(screen.getByTestId('receive-usdc-hint')).toHaveTextContent('USDC trustline');
    expect(screen.getByTestId('receive-usdc-hint')).not.toHaveTextContent('Swap');
    // The connected wallet's own address has the button instead.
    await fillFromWallet();
    expect(screen.getByTestId('receive-usdc-hint')).not.toHaveTextContent('Swap');
  });
});

describe('letting the wallet hold USDC', () => {
  it('leads to the usual choice by itself: XLM stays selected, nothing is claimed, and the guest chooses USDC', async () => {
    const api = mockApi({ [OPTIONS]: [NO_LINE, AVAILABLE] });
    show({ children: <button type="button">Save My Spot</button> });
    const saveMySpot = () => screen.queryByRole('button', { name: 'Save My Spot' });
    await fillFromWallet();
    expect(saveMySpot()).toBeInTheDocument();
    await press('receive-usdc-open-line');
    expect(run.request).toEqual({ owner: GUEST_A, issuer: ISSUER, network: 'testnet' });
    expect(run.steps.mayAsk()).toBe(true);

    // While the wallet is asked, the claim's controls are held.
    for (const [stage, says] of [
      ['checking', 'Reading your wallet on Stellar'],
      ['approving', 'Waiting for your wallet to sign'],
      ['submitting', 'Waiting for Stellar to confirm'],
    ] as const) {
      await at(stage);
      expect(screen.getByRole('status')).toHaveTextContent(says);
      expect(screen.getByRole('status')).toHaveAttribute('data-testid', 'receive-usdc-opening');
      for (const held of [field(), myWalletButton(), screen.getByTestId('claim-confirm'), screen.getByTestId('receive-usdc-open-line')]) expect(held).toBeDisabled();
      expect(saveMySpot()).toBeNull();
    }

    run.done();
    await tick();
    expect(saveMySpot()).toBeInTheDocument();
    expect(screen.queryByTestId('receive-usdc-open-line')).toBeNull();
    expect(screen.getByTestId('receive-usdc-opening')).toHaveTextContent('Your wallet can hold USDC now. Getting a USDC quote…');
    expect(screen.getByTestId('claim-confirm')).toBeEnabled(); // XLM never waits for the quote
    await tick(500);
    expect(asked(api)).toBe(2);
    expect(screen.queryByTestId('receive-usdc-opening')).toBeNull();
    expect(screen.getByTestId('receive-asset-xlm')).toBeChecked();
    expect(screen.getByTestId('claim-confirm')).toHaveTextContent(/^Claim 3 XLM$/);
    expect(onConfirm).not.toHaveBeenCalled();

    await press('receive-asset-usdc');
    expect(screen.getByTestId('claim-confirm')).toHaveTextContent(/^Claim 3 XLM as USDC$/);
    await press('claim-confirm');
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith(GUEST_A, 'USDC', '65462221', ISSUER);
    expect(openUsdcLine).toHaveBeenCalledTimes(1);
  });

  it('asks again while the answer is still the one from before the change, also when a request fails', async () => {
    const api = mockApi({ [OPTIONS]: [NO_LINE, NO_LINE, { status: 500, body: { error: 'internal_error' } }, UNAVAILABLE, AVAILABLE] });
    show();
    await fillFromWallet();
    await press('receive-usdc-open-line');
    await opened();
    for (const times of [2, 3, 4]) {
      expect(asked(api)).toBe(times);
      expect(screen.getByTestId('receive-usdc-opening')).toHaveTextContent('Getting a USDC quote');
      expect(screen.queryByTestId('receive-usdc-hint')).toBeNull(); // the wallet has the line: it is not told to add one
      await tick(3_000);
    }
    expect(screen.getByTestId('receive-asset')).toBeInTheDocument();
    expect(asked(api)).toBe(5);
  });

  it('says so when no quote comes, and looks once more when the guest comes back to the tab', async () => {
    const api = mockApi({ [OPTIONS]: [NO_LINE, answer({ available: false, reason: 'no_path' }), AVAILABLE] });
    show();
    await fillFromWallet();
    await press('receive-usdc-open-line');
    await opened();
    expect(screen.getByTestId('receive-usdc-no-offer')).toHaveTextContent('Your wallet can hold USDC now, but there is no USDC quote for this gift at the moment. You can take the gift as XLM.');
    expect(screen.queryByTestId('receive-usdc-open-line')).toBeNull();
    await tick(60_000);
    expect(asked(api)).toBe(2);
    fireEvent(document, new Event('visibilitychange'));
    await tick(500);
    expect(asked(api)).toBe(3);
    expect(screen.getByTestId('receive-asset-xlm')).toBeChecked();
  });

  it('two presses do one thing', async () => {
    mockApi({ [OPTIONS]: NO_LINE });
    show();
    await fillFromWallet();
    const button = screen.getByTestId('receive-usdc-open-line');
    act(() => {
      button.click();
      button.click();
    });
    fireEvent.click(button);
    await tick();
    expect(openUsdcLine).toHaveBeenCalledTimes(1);
  });

  it('a problem is said, the claim is free again at once in XLM, and the button may be pressed again', async () => {
    const api = mockApi({ [OPTIONS]: NO_LINE });
    show();
    await fillFromWallet();
    await press('receive-usdc-open-line');
    await at('approving');
    run.fail(new UsdcLineError('wallet', 'You declined in your wallet, so nothing was signed. You can still take the gift as XLM.'));
    await tick();
    expect(screen.getByRole('alert')).toHaveTextContent('You declined in your wallet, so nothing was signed. You can still take the gift as XLM.');
    expect(screen.getByRole('alert')).toHaveAttribute('data-testid', 'receive-usdc-open-error');
    expect(screen.queryByTestId('receive-usdc-opening')).toBeNull();
    expect(asked(api)).toBe(1);

    // The next press clears it, and what it could not confirm is said with the hash to look for.
    await press('receive-usdc-open-line');
    expect(screen.queryByTestId('receive-usdc-open-error')).toBeNull();
    run.fail(new UsdcLineError('unconfirmed', 'Your wallet signed the change, but Stellar has not confirmed it.', 'c'.repeat(64)));
    await tick();
    expect(screen.getByTestId('receive-usdc-open-error')).toHaveTextContent('Transaction hash ' + 'c'.repeat(64));
    await press('claim-confirm');
    expect(onConfirm).toHaveBeenCalledWith(GUEST_A, 'XLM');
  });

  it('a fault of the page is logged and said in words of its own', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockApi({ [OPTIONS]: NO_LINE });
    show();
    await fillFromWallet();
    await press('receive-usdc-open-line');
    run.fail(new TypeError('x is undefined'));
    await tick();
    expect(screen.getByTestId('receive-usdc-open-error')).toHaveTextContent(/^USDC could not be added to your wallet just now. You can still take the gift as XLM.$/);
    expect(logged).toHaveBeenCalled();
    expect(screen.getByTestId('claim-confirm')).toBeEnabled();
  });

  it('while NovaGift only looks for the change on Stellar, the guest may go on in XLM', async () => {
    mockApi({ [OPTIONS]: NO_LINE });
    show({ children: <button type="button">Save My Spot</button> });
    await fillFromWallet();
    await press('receive-usdc-open-line');
    await at('submitting');
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
    await at('looking');
    expect(screen.getByTestId('receive-usdc-opening')).toHaveTextContent('it is not sent again');
    expect(screen.getByTestId('receive-usdc-open-line')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save My Spot' })).toBeEnabled();
    await press('claim-confirm');
    expect(onConfirm).toHaveBeenCalledWith(GUEST_A, 'XLM');
  });

  it('is not started while a claim is under way', async () => {
    mockApi({ [OPTIONS]: NO_LINE });
    const view = show();
    await fillFromWallet();
    view.rerender(step({ busy: true }));
    expect(screen.getByTestId('receive-usdc-open-line')).toBeDisabled();
    view.rerender(step({ checkingTicket: true }));
    expect(screen.getByTestId('receive-usdc-open-line')).toBeDisabled();
  });
});

describe('when something changes in the middle', () => {
  it('another wallet: it may no longer be asked, nothing stays held, and a late end changes nothing', async () => {
    const api = mockApi({ [OPTIONS]: NO_LINE });
    show();
    await fillFromWallet();
    await press('receive-usdc-open-line');
    await at('approving');
    act(() => {
      wallet.set({ connected: true, publicKey: GUEST_B, walletType: 'freighter' });
      expect(run.steps.mayAsk()).toBe(false); // at once, before the page has drawn anything new
    });
    expect(run.steps.mayAsk()).toBe(false);
    expect(field()).toHaveValue('');
    expect(field()).toBeEnabled();
    expect(myWalletButton()).toBeEnabled();
    run.done();
    await tick(60_000);
    expect(screen.queryByTestId('receive-usdc-opening')).toBeNull();
    expect(asked(api)).toBe(1);
  });

  it('the wallet signs out: the same', async () => {
    mockApi({ [OPTIONS]: NO_LINE });
    show();
    await fillFromWallet();
    await press('receive-usdc-open-line');
    act(() => wallet.set({ connected: false, publicKey: '', walletType: 'freighter' }));
    expect(run.steps.mayAsk()).toBe(false);
    run.fail(new UsdcLineError('left', 'This page was left.'));
    await tick();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('another gift, or the page left', async () => {
    mockApi({ [OPTIONS]: NO_LINE });
    const view = show();
    await fillFromWallet();
    await press('receive-usdc-open-line');
    view.rerender(step({ gift: { code: 'TICKET2', usdcPayouts: true } }));
    expect(run.steps.mayAsk()).toBe(false);
    await tick(500);
    expect(screen.getByTestId('claim-confirm')).toBeEnabled();

    await press('receive-usdc-open-line');
    expect(openUsdcLine).toHaveBeenCalledTimes(2);
    expect(run.steps.mayAsk()).toBe(true);
    view.unmount();
    expect(run.steps.mayAsk()).toBe(false);
  });
});

describe('asking about the offer again', () => {
  it('after the hint, when the tab is shown again: once each time, with the hint standing meanwhile', async () => {
    const api = mockApi({ [OPTIONS]: [NO_LINE, NO_LINE, AVAILABLE] });
    show();
    fireEvent.change(field(), { target: { value: GUEST_B } });
    await tick(500);
    await tick(60_000);
    expect(asked(api)).toBe(1); // never on a clock
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    await tick(500);
    expect(asked(api)).toBe(1);
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    expect(screen.getByTestId('receive-usdc-hint')).toBeInTheDocument();
    await tick(500);
    expect(asked(api)).toBe(2);
    fireEvent(document, new Event('visibilitychange'));
    await tick(500);
    expect(screen.getByTestId('receive-asset')).toBeInTheDocument();
    fireEvent(document, new Event('visibilitychange'));
    await tick(500);
    expect(asked(api)).toBe(3); // on offer: nothing is asked again
  });

  it.each<[string, { status?: number; body?: unknown }]>([
    ['the request fails', { status: 502, body: { error: 'bad_gateway' } }],
    ['the server could not ask Stellar', UNAVAILABLE],
  ])('and when %s then, the hint and the button stay', async (_what, failure) => {
    const api = mockApi({ [OPTIONS]: [NO_LINE, failure, AVAILABLE] });
    show();
    await fillFromWallet();
    fireEvent(document, new Event('visibilitychange'));
    await tick(500);
    expect(asked(api)).toBe(2);
    expect(screen.getByTestId('receive-usdc-open-line')).toBeEnabled();
    fireEvent(document, new Event('visibilitychange'));
    await tick(500);
    expect(screen.getByTestId('receive-asset')).toBeInTheDocument();
  });

  it('not while the wallet is being asked: coming back from the wallet app does not take the change away', async () => {
    const api = mockApi({ [OPTIONS]: [NO_LINE, UNAVAILABLE] });
    show();
    await fillFromWallet();
    await press('receive-usdc-open-line');
    await at('approving');
    fireEvent(document, new Event('visibilitychange'));
    await tick(500);
    expect(asked(api)).toBe(1);
    expect(run.steps.mayAsk()).toBe(true);
  });

  const throwaway = () => wallet.set({ connected: true, publicKey: GUEST_A, walletType: DEV_WALLET_ID });

  it('for a throwaway wallet Stellar does not know yet: every 3 seconds, at most ten times', async () => {
    throwaway();
    const api = mockApi({ [OPTIONS]: NO_ACCOUNT });
    show();
    await fillFromWallet();
    expect(asked(api)).toBe(1);
    expect(screen.getByTestId('receive-usdc-waiting')).toHaveTextContent('USDC can be offered once Stellar shows this new wallet. Looking again…');
    expect(screen.getByTestId('claim-confirm')).toBeEnabled();
    await tick(2_800);
    expect(asked(api)).toBe(1);
    await tick(200);
    expect(asked(api)).toBe(2);
    await tick(9 * 3_100);
    expect(asked(api)).toBe(11);
    await tick(120_000);
    expect(asked(api)).toBe(11);
    expect(screen.queryByTestId('receive-usdc-waiting')).toBeNull();
  });

  it('and the button appears by itself once the account is there', async () => {
    throwaway();
    const api = mockApi({ [OPTIONS]: [NO_ACCOUNT, NO_ACCOUNT, NO_LINE] });
    show();
    await fillFromWallet();
    await tick(6_200);
    expect(screen.getByTestId('receive-usdc-open-line')).toBeInTheDocument();
    await tick(60_000);
    expect(asked(api)).toBe(3);
  });

  it('it stops when the address changes', async () => {
    throwaway();
    const api = mockApi({ [OPTIONS]: NO_ACCOUNT });
    show();
    await fillFromWallet();
    await tick(3_100);
    expect(asked(api)).toBe(2);
    fireEvent.change(field(), { target: { value: GUEST_B } });
    await tick(60_000);
    expect(api.mock.calls.map(([url]) => new URL(String(url), 'http://localhost').searchParams.get('address'))).toEqual([GUEST_A, GUEST_A, GUEST_B]);
  });

  it.each<[string, () => void, () => Promise<void> | void]>([
    ['another wallet', () => {}, fillFromWallet],
    ["the throwaway wallet's address, typed", throwaway, () => void fireEvent.change(field(), { target: { value: GUEST_A } })],
  ])('nothing changes for %s: asked once', async (_whose, connect, enter) => {
    connect();
    const api = mockApi({ [OPTIONS]: NO_ACCOUNT });
    show();
    await enter();
    await tick(60_000);
    expect(asked(api)).toBe(1);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('coming back to the tab does not ask before a request limit is over', async () => {
    const api = mockApi({ [OPTIONS]: [NO_LINE, { status: 429, body: { error: 'too_many_requests' }, headers: { 'Retry-After': '20' } }, AVAILABLE] });
    show();
    await fillFromWallet();
    fireEvent(document, new Event('visibilitychange'));
    await tick(500);
    expect(asked(api)).toBe(2);
    fireEvent(document, new Event('visibilitychange'));
    await tick(19_000);
    expect(asked(api)).toBe(2);
    expect(screen.getByTestId('receive-usdc-open-line')).toBeEnabled();
    await tick(1_500);
    expect(asked(api)).toBe(3);
    expect(screen.getByTestId('receive-asset')).toBeInTheDocument();
  });

  it('a request limit is respected: not before it says, and not at all when that is long', async () => {
    throwaway();
    const limit = (seconds: number) => ({ status: 429, body: { error: 'too_many_requests' }, headers: { 'Retry-After': String(seconds) } });
    const api = mockApi({ [OPTIONS]: [NO_ACCOUNT, limit(20), NO_ACCOUNT, limit(300)] });
    show();
    await fillFromWallet();
    await tick(3_000);
    expect(asked(api)).toBe(2);
    await tick(19_000);
    expect(asked(api)).toBe(2);
    await tick(1_500);
    expect(asked(api)).toBe(3);
    await tick(3_000);
    expect(asked(api)).toBe(4);
    await tick(600_000);
    expect(asked(api)).toBe(4);
    expect(screen.queryByTestId('receive-usdc-waiting')).toBeNull();
  });
});
