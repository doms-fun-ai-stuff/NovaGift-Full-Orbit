/**
 * Regressions of the last frontend round in the browser payment guard, from the fourth review (REVIEW-R4F):
 *
 * B2   Pay again went on after a slow read of what is due with whatever session was current by then;
 * B1   without the Web Locks API, a lease holder that lost its lease still asked the wallet and submitted;
 * B10  the payment lock was held through a local wait for the next scan that a changed clock could stretch to an hour.
 *      With the deposit reservation the paying press no longer scans or waits for the scan's pace at all (the server
 *      looks while it prepares the payment), so these cases now show that nothing local can stretch the lock.
 *
 * The real wallet store and wallet scope are used; only the payment itself (sendPreparedXlm) and fetch are stand-ins.
 * jsdom has no navigator.locks, so a press runs on the stand-in lease unless a test installs the fake locks.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { GUEST_A as OTHER, HOST, makeFunding, mockApi as mockAllApis, requestsOf, TX_HASH } from '@/test/apiMocks';
import { PREPARE, prepared, walletSigns, type PreparedSend } from '@/test/preparedDeposit';
import { installFakeLocks } from '@/test/fakeLocks';
import { FundingPanel } from './FundingPanel';

const mocks = vi.hoisted(() => ({ sendPreparedXlm: vi.fn() }));
vi.mock('@/services/xlm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/xlm')>()),
  sendPreparedXlm: mocks.sendPreparedXlm,
}));

import { PaymentAbandonedError } from '@/services/xlm';
import { watchWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import { readPendingDeposit, readSupersededDeposits, storePendingDeposit } from './pendingDeposit';
import { forgetPaymentLocksForTest } from './paymentLock';

const ELSEWHERE =
  'A payment for this project is in progress in another tab or window of this browser, so your wallet was not asked here. Finish or cancel it there first; it will not be paid twice.';
const NOT_SENT =
  'A payment for this project was started in another tab or window of this browser while your wallet was open here, so the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). Finish or cancel the payment there first; it will not be paid twice.';
const CANNOT_CHECK_EARLIER =
  'NovaGift could not check Stellar for an earlier payment, so your wallet was not asked. A payment you already approved may still be on its way. Press Check again in a moment.';

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const render = (ui: ReactElement) => rtlRender(ui, { wrapper });
const FUNDING = 'GET /api/qr/projects/proj_1/funding';
const DEPOSITS = 'POST /api/qr/projects/proj_1/deposits';
const SCAN = 'POST /api/qr/projects/proj_1/deposits/scan';
const LOCK = `novagift.pay.proj_1.${HOST}`;
const OLD = TX_HASH;
const NEW = 'e'.repeat(64);
const notFound = { status: 404, body: { error: 'deposit_not_found' } };
const paid = makeFunding({ funded: 6 });
const recorded = (hash: string) => ({ body: { deposit: { ...paid.deposits[0], txHash: hash }, funding: { ...paid, deposits: [{ ...paid.deposits[0], txHash: hash }] }, alreadyRecorded: false } });
const nothingFound = { body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding() } };
const byHash = (body: unknown) => ((body as { txHash?: string } | undefined)?.txHash === NEW ? recorded(NEW) : notFound);

/** mockApi, with answers that can be held on their way back: `hold(key)` holds the next request for that route. */
function heldApi(routes: Parameters<typeof mockAllApis>[0] = {}) {
  // The server prepares and reserves the payment NEW before the wallet is asked (it finds no earlier payment).
  const api = mockAllApis({ ['GET /accounts/' + HOST]: { body: {} }, [FUNDING]: { body: { funding: makeFunding() } }, [PREPARE]: prepared(NEW), [DEPOSITS]: byHash, [SCAN]: nothingFound, ...routes });
  const answer = api.getMockImplementation()!;
  const gates = new Map<string, Array<Promise<void>>>();
  api.mockImplementation(async (input, init) => {
    const key = `${init?.method ?? 'GET'} ${new URL(String(input), 'http://localhost').pathname}`;
    const gate = gates.get(key)?.shift();
    if (gate) await gate;
    return answer(input, init);
  });
  const hold = (key: string) => {
    let release!: () => void;
    gates.set(key, [...(gates.get(key) ?? []), new Promise<void>((resolve) => (release = resolve))]);
    return release;
  };
  return { api, hold };
}
const count = (api: ReturnType<typeof mockAllApis>, key: string) => requestsOf(api).filter((r) => r.key === key).length;
const projectRequests = (api: ReturnType<typeof mockAllApis>) => requestsOf(api).map((r) => r.key).filter((k) => k.includes('/api/qr/projects/'));
const settle = (ms = 50) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** The wallet signs the payment the server prepared, and it lands. */
function walletPays() {
  mocks.sendPreparedXlm.mockImplementation(walletSigns());
}
const panel = (onRecorded = vi.fn(), funding = makeFunding()) => ({
  onRecorded,
  ...render(<FundingPanel projectId="proj_1" funding={funding} ownerWallet={HOST} onRecorded={onRecorded} />),
});
const lease = () => JSON.parse(localStorage.getItem(LOCK) ?? 'null') as { id: string; at: number } | null;
/** Another tab takes the lease over, as it may once this tab has looked dead for 90 seconds. */
const anotherTabTakesOver = () => localStorage.setItem(LOCK, JSON.stringify({ id: 'successor-tab', at: Date.now() }));

beforeEach(() => {
  mocks.sendPreparedXlm.mockReset();
  forgetPaymentLocksForTest();
  walletPays();
  localStorage.clear();
  sessionStorage.clear();
  storePendingDeposit('proj_1', null);
  useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'freighter', connect: vi.fn(), liveAddress: vi.fn(async () => HOST) } as never);
  watchWalletScope();
});
afterEach(() => {
  useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
  delete (navigator as { locks?: unknown }).locks;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('B2: a press that pays goes no further once another wallet has taken over the tab', () => {
  it("Pay again whose read of what is due answers after wallet B took over: A's first payment is not looked up with B's session, nothing is set aside and no wallet is asked", async () => {
    const { api, hold } = heldApi();
    storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() - 120_000, unresolved: true });
    const release = hold(FUNDING);
    panel();
    await userEvent.click(screen.getByTestId('deposit-pay-again'));
    await waitFor(() => expect(count(api, FUNDING)).toBe(1));

    // Wallet B takes over. The panel is left mounted on purpose: the wallet check alone must stop the press.
    act(() => useWalletStore.setState({ publicKey: OTHER }));
    release(); // A's unchanged amount due arrives
    await settle();

    expect(count(api, DEPOSITS), "no record call for A's project and hash with B's session").toBe(0);
    expect(count(api, PREPARE), "and nothing is prepared or reserved with B's session").toBe(0);
    expect(count(api, SCAN)).toBe(0);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1'), 'kept for its owner').toMatchObject({ hash: OLD, unresolved: true });
    expect(readSupersededDeposits('proj_1')).toEqual([]);
  });

  it('with the wallet unchanged, the same slow read still goes on to look for the first payment and pays once', async () => {
    const { api, hold } = heldApi();
    storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() - 120_000, unresolved: true });
    const release = hold(FUNDING);
    const { onRecorded } = panel();
    await userEvent.click(screen.getByTestId('deposit-pay-again'));
    await waitFor(() => expect(count(api, FUNDING)).toBe(1));
    release();
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(requestsOf(api).filter((r) => r.key === DEPOSITS).map((r) => (r.body as { txHash: string }).txHash)).toEqual([OLD, NEW]);
    expect(readSupersededDeposits('proj_1').map((s) => s.hash)).toEqual([OLD]);
  });

  it("a press whose lock the browser grants only after wallet B took over reads nothing with B's session and asks no wallet", async () => {
    const { api } = heldApi();
    let grant!: () => void;
    const granted = new Promise<void>((resolve) => (grant = resolve));
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: async (_name: string, _options: unknown, run: (lock: unknown) => Promise<unknown>) => {
          await granted; // the browser answers a lock request asynchronously
          return run({});
        },
        query: async () => ({ held: [] }),
      },
    });
    panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    act(() => useWalletStore.setState({ publicKey: OTHER }));
    grant();
    await settle();
    expect(projectRequests(api)).toEqual([]);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });
});

// Review B7 (of the deposit reservation). The wallet has signed; before anything is submitted the server is asked once
// more. A wallet change anywhere between the signature and the submit stops the payment: nothing is asked with the
// other wallet's session, nothing is submitted, and the record made at signing is cleared, since nothing was sent.
describe('another wallet takes over between the signature and the submit: the signed payment is not sent', () => {
  const WALLET_CHANGED =
    'Another wallet took over this page while your wallet was open, so the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it).';

  it("right after the wallet signed: the server is not asked again with the other wallet's session, and nothing is submitted", async () => {
    const { api } = heldApi();
    let submitted = false;
    mocks.sendPreparedXlm.mockImplementation(
      walletSigns({
        remembered: () => {
          expect(readPendingDeposit('proj_1'), 'held from signing on').toMatchObject({ hash: NEW });
          useWalletStore.setState({ publicKey: OTHER }); // wallet B takes over; the panel is left mounted on purpose
        },
        submit: () => (submitted = true),
      }),
    );
    panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(WALLET_CHANGED);
    expect(count(api, PREPARE), 'only the asking before the wallet').toBe(1);
    expect(submitted).toBe(false);
    expect(readPendingDeposit('proj_1'), 'a payment that was never sent is not held as pending').toBeNull();
    expect(count(api, DEPOSITS)).toBe(0);
  });

  it('while the server is being asked again: its answer, though it names the same payment, no longer sends it', async () => {
    const { api, hold } = heldApi();
    let submitted = false;
    let release = () => {};
    mocks.sendPreparedXlm.mockImplementation(
      walletSigns({
        wallet: () => (release = hold(PREPARE)), // the second asking will be slow
        remembered: () => {
          // It leaves with wallet A's session; then wallet B takes over; then the answer arrives.
          setTimeout(() => {
            useWalletStore.setState({ publicKey: OTHER });
            release();
          }, 30);
        },
        submit: () => (submitted = true),
      }),
    );
    panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(WALLET_CHANGED);
    expect(count(api, PREPARE), "the second asking had left with wallet A's session").toBe(2);
    expect(submitted).toBe(false);
    expect(readPendingDeposit('proj_1'), 'a payment that was never sent is not held as pending').toBeNull();
    expect(count(api, DEPOSITS)).toBe(0);
  });

  it('with the wallet unchanged the same slow second asking still sends the payment once', async () => {
    const { api, hold } = heldApi();
    let submissions = 0;
    let release = () => {};
    mocks.sendPreparedXlm.mockImplementation(
      walletSigns({
        wallet: () => (release = hold(PREPARE)),
        remembered: () => {
          setTimeout(() => release(), 30);
        },
        submit: () => (submissions += 1),
      }),
    );
    const { onRecorded } = panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(submissions).toBe(1);
    expect(count(api, PREPARE)).toBe(2);
  });
});

describe('B1: without the Web Locks API, a holder that lost its lease neither asks the wallet nor submits', () => {
  // The look on Stellar is the server's now, inside the prepare request: that request is what this tab waits for.
  it('the lease was taken over while this tab waited for the look on Stellar: it stops with the "in another tab" message, and the wallet is not asked', async () => {
    const { api, hold } = heldApi();
    const release = hold(PREPARE);
    panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(count(api, PREPARE)).toBe(1));
    expect(lease()?.id, 'this tab holds the lease').toBeTruthy();
    anotherTabTakesOver();
    release();
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(ELSEWHERE);
    expect(mocks.sendPreparedXlm, 'the prepared payment never reaches the wallet').not.toHaveBeenCalled();
    expect(count(api, PREPARE), 'and the server is not asked again').toBe(1);
    expect(lease()?.id, "the successor's lease is left alone").toBe('successor-tab');
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it('the lease is lost while the payment is being prepared: asked right before the wallet, the page says no, and the "in another tab" message is shown', async () => {
    const { api } = heldApi();
    let answer: boolean | undefined;
    mocks.sendPreparedXlm.mockImplementation((async (reservation, _expected, steps) => {
      anotherTabTakesOver(); // while the prepared transaction is checked, right before the wallet
      answer = steps.mayAsk?.();
      if (!answer) throw new PaymentAbandonedError(); // what the real sendPreparedXlm does: no wallet window opens
      steps.onSigned?.({ hash: reservation.attempt.txHash, validUntil: Date.now() + 120_000 });
      return { hash: reservation.attempt.txHash };
    }) as PreparedSend);
    panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(ELSEWHERE);
    expect(answer, 'may the wallet still be asked?').toBe(false);
    expect(count(api, DEPOSITS)).toBe(0);
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it('the lease is lost while the wallet window is open: the signed payment is not submitted, not remembered as on its way, and the page says it was not sent', async () => {
    const { api } = heldApi();
    let submitted = false;
    mocks.sendPreparedXlm.mockImplementation(
      walletSigns({
        wallet: () => anotherTabTakesOver(), // the sender took two minutes in the wallet; this tab looked dead meanwhile
        // Handing over the signed payment (onSigned) then throws: the real sendPreparedXlm stops there, before the network.
        submit: () => (submitted = true),
      }),
    );
    panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(NOT_SENT);
    expect(submitted).toBe(false);
    expect(readPendingDeposit('proj_1'), 'a payment that was never sent is not held as pending').toBeNull();
    expect(count(api, DEPOSITS)).toBe(0);
    expect(count(api, PREPARE), 'the server is not asked again for a payment that will not be sent').toBe(1);
    expect(lease()?.id).toBe('successor-tab');
  });

  it('the lease is lost while the server is asked again after signing: the signed payment is not submitted, and its record made at signing is cleared', async () => {
    const { api, hold } = heldApi();
    let submitted = false;
    let release = () => {};
    mocks.sendPreparedXlm.mockImplementation(
      walletSigns({
        wallet: () => (release = hold(PREPARE)), // the second asking will be slow
        remembered: () => {
          expect(readPendingDeposit('proj_1'), 'held from signing on').toMatchObject({ hash: NEW });
          anotherTabTakesOver();
          release();
        },
        submit: () => (submitted = true),
      }),
    );
    panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(NOT_SENT);
    expect(count(api, PREPARE)).toBe(2);
    expect(submitted).toBe(false);
    expect(readPendingDeposit('proj_1'), 'a payment that was never sent is not held as pending').toBeNull();
    expect(count(api, DEPOSITS)).toBe(0);
  });

  it('a holder that still has its lease pays as before, and removes the lease when it is done', async () => {
    heldApi();
    const { onRecorded } = panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(lease()).toBeNull());
  });
});

describe('B10: the lock is not held through a local wait longer than the server ever asks for', () => {
  // Rewritten for the deposit reservation. It used to prove that a press which found its local wait for the scan's
  // pace stretched to an hour gave up, released the lock and offered Check again. The paying press no longer waits
  // for any pace (the server looks inside the prepare request), so a clock set back has nothing to stretch: the
  // press asks the server at once, never announces a wait, and holds the lock no longer than its own requests.
  it('the device clock was set back an hour after a payment: the next press does not wait an hour holding the lock; it asks the server at once and the lock is released', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const locks = installFakeLocks();
    const still = new Date(Date.now() + 60_000).toISOString();
    // The first press pays. By the second the server holds a reservation of another window: it refuses, with no transaction.
    const { api } = heldApi({
      [PREPARE]: [prepared(NEW), prepared(NEW), { status: 409, body: { error: 'funding_in_progress', attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: still } } }],
    });
    const { onRecorded } = panel();
    await user.click(screen.getByTestId('fund-with-wallet')); // the server prepares, then one payment
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    expect([count(api, PREPARE), count(api, SCAN), mocks.sendPreparedXlm.mock.calls.length]).toEqual([2, 0, 1]);

    vi.setSystemTime(Date.now() - 3_600_000);
    await user.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(/^A payment for this project is already in progress, so your wallet was not asked\./);
    expect(document.body.textContent, 'no hour-long wait is announced').not.toMatch(/about 36\d\d seconds/);
    expect(locks.isHeld(LOCK), 'other windows can pay').toBe(false);
    expect([count(api, PREPARE), count(api, SCAN), mocks.sendPreparedXlm.mock.calls.length], 'the server was asked at once, there was no scan and no wallet request by this press').toEqual([3, 0, 1]);
  });

  // Rewritten for the deposit reservation: the answer that asks for a long wait is now the prepare request's own.
  it('a server that asks for ten minutes before it can be asked again is not waited for holding the lock either', async () => {
    const locks = installFakeLocks();
    const { api } = heldApi({ [PREPARE]: { status: 429, body: { error: 'rate_limited', message: 'Too soon', retryAfterSeconds: 600 }, headers: { 'Retry-After': '600' } } });
    panel();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(CANNOT_CHECK_EARLIER);
    expect(locks.isHeld(LOCK)).toBe(false);
    expect(screen.getByTestId('deposit-recheck')).toBeVisible();
    expect(count(api, PREPARE)).toBe(1);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  // Rewritten for the deposit reservation: there is no 15-second pace on the paying press any more. What stays is
  // that a wait for the server (here its answer takes 15 seconds) is spent on screen, and that the press then pays.
  it('an ordinary wait for the server (its answer takes 15 seconds) is still spent on screen, and then the press pays', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { api } = heldApi();
    const answer = api.getMockImplementation()!;
    let slow = true;
    api.mockImplementation(async (input, init) => {
      if (slow && String(input).endsWith('/deposits/prepare')) {
        slow = false;
        await new Promise((resolve) => setTimeout(resolve, 15_000));
      }
      return answer(input, init);
    });
    const { onRecorded } = panel();
    await user.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toHaveTextContent('Checking for an earlier payment…'));
    expect(screen.getByTestId('funding-progress')).toHaveTextContent('Before your wallet is asked, NovaGift looks on Stellar for a payment already made for this event.');
    await act(() => vi.advanceTimersByTimeAsync(14_000));
    expect(mocks.sendPreparedXlm, 'nothing is paid meanwhile').not.toHaveBeenCalled();
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    expect(count(api, PREPARE)).toBe(2);
    expect(count(api, SCAN)).toBe(0);
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
  });
});
