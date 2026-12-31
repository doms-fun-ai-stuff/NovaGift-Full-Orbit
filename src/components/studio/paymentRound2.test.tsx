/**
 * Paying from the browser, independent frontend review (REVIEW-R3F) items P1 to P5.
 *
 * P1  one press that pays at a time per project and paying wallet in every tab of the browser, from before what is
 *     due is read until the payment is recorded or durably remembered;
 * P2  the guard lasts as long as the operation (not 150 seconds), and the page that asked is asked again right
 *     before the wallet is;
 * P4  Pay again looks for the first payment (its hash, then the memo scan) before it replaces it;
 * P5  a look that read only recent payments is never permission to pay: the sender decides with a separate control,
 *     and the decision covers one request for exactly that project, wallet and amount.
 *
 * Since the deposit reservation the look before the wallet is the server's: it prepares and reserves the payment
 * (POST /deposits/prepare) and looks on Stellar while it does. P1, P2 and P4 are proven here through that request.
 * P5's separate control ("I have not paid yet: ask my wallet") is removed by the owner's rule that an incomplete
 * history authorizes nothing by any control: what is left of P5 is that such a look asks nothing, by any button.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { GUEST_A as OTHER_WALLET, HOST, makeFunding, mockApi as mockAllApis, requestsOf, TX_HASH } from '@/test/apiMocks';
import { earlierFound, historyIncomplete, PREPARE, prepared, RECONCILE, refused, walletSigns, type PreparedSend } from '@/test/preparedDeposit';
import { installFakeLocks } from '@/test/fakeLocks';
import { FundingPanel } from './FundingPanel';
import { GiftPayment } from '@/components/gift/GiftPayment';

const mocks = vi.hoisted(() => {
  const wallet = { connected: true, publicKey: '', connect: vi.fn(), liveAddress: vi.fn() };
  wallet.liveAddress.mockImplementation(async () => wallet.publicKey);
  return { sendPreparedXlm: vi.fn(), wallet };
});
vi.mock('@/services/xlm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/xlm')>()),
  sendPreparedXlm: mocks.sendPreparedXlm,
}));
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => mocks.wallet } }));

import { readPendingDeposit, readSupersededDeposits, storePendingDeposit } from './pendingDeposit';

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const render = (ui: ReactElement) => rtlRender(ui, { wrapper });
const FUNDING = 'GET /api/qr/projects/proj_1/funding';
const DEPOSITS = 'POST /api/qr/projects/proj_1/deposits';
const SCAN = 'POST /api/qr/projects/proj_1/deposits/scan';
const OLD = TX_HASH;
const NEW = 'e'.repeat(64);
const LOCK = `novagift.pay.proj_1.${HOST}`;
const ELSEWHERE =
  'A payment for this project is in progress in another tab or window of this browser, so your wallet was not asked here. Finish or cancel it there first; it will not be paid twice.';
const HERE =
  'A payment for this project is already under way here: your wallet is being asked, or is about to be. Answer that request first; it will not be asked twice.';
const STILL_READING = (subject: string) =>
  `NovaGift is still reading this wallet's earlier payments on Stellar, to be sure this ${subject} is not paid twice, so your wallet was not asked. Press Check again in a moment.`;

const scanOf = (over: Record<string, unknown> = {}) => ({ body: { recorded: 0, found: 0, refused: 0, complete: true, funding: makeFunding(), ...over } });
const nothing = scanOf();
const notFound = { status: 404, body: { error: 'deposit_not_found' } };
const paid = makeFunding({ funded: 6 });
const recordedAs = (hash: string) => ({ body: { deposit: { ...paid.deposits[0], txHash: hash }, funding: { ...paid, deposits: [{ ...paid.deposits[0], txHash: hash }] }, alreadyRecorded: false } });
const byHash = (body: unknown) => ((body as { txHash?: string } | undefined)?.txHash === NEW ? recordedAs(NEW) : notFound);

type Routes = Parameters<typeof mockAllApis>[0];
const mockApi = (routes: Routes = {}) =>
  // The server prepares and reserves the payment NEW before the wallet is asked (it finds no earlier payment).
  mockAllApis({ ['GET /accounts/' + HOST]: { body: {} }, [FUNDING]: { body: { funding: makeFunding() } }, [PREPARE]: prepared(NEW), [DEPOSITS]: byHash, [SCAN]: nothing, ...routes });
const keys = (api: ReturnType<typeof mockAllApis>) => requestsOf(api).map((r) => r.key).filter((k) => !k.startsWith('GET /accounts/') && !k.includes('/settings'));
const count = (api: ReturnType<typeof mockAllApis>, key: string) => keys(api).filter((k) => k === key).length;
const settle = (ms = 30) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** The wallet signs the payment the server prepared, and it lands. */
function walletPays() {
  mocks.sendPreparedXlm.mockImplementation(walletSigns());
}
/** The wallet's window stays open until `approve()`. */
function walletWaits() {
  let approve!: () => void;
  let decline!: () => void;
  mocks.sendPreparedXlm.mockImplementationOnce(
    walletSigns({
      wallet: () =>
        new Promise<void>((resolve, reject) => {
          approve = resolve;
          decline = () => reject(new Error('User declined access'));
        }),
    }),
  );
  return { approve: () => act(async () => approve()), decline: () => act(async () => decline()) };
}
const studio = (onRecorded = vi.fn(), funding = makeFunding(), ownerWallet = HOST) => ({
  onRecorded,
  ...render(<FundingPanel projectId="proj_1" funding={funding} ownerWallet={ownerWallet} onRecorded={onRecorded} />),
});

let locks: ReturnType<typeof installFakeLocks>;
beforeEach(() => {
  mocks.sendPreparedXlm.mockReset();
  walletPays();
  mocks.wallet.publicKey = HOST;
  localStorage.clear();
  sessionStorage.clear();
  storePendingDeposit('proj_1', null);
  locks = installFakeLocks();
});
afterEach(() => {
  locks.uninstall();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('P1: one payment at a time per project and paying wallet, in every tab of the browser', () => {
  it('while another tab is paying, a press here reads nothing, looks for nothing and asks no wallet; afterwards it reads what is due afresh and does not pay twice', async () => {
    const api = mockApi({ [FUNDING]: { body: { funding: paid } } }); // by the time this tab may read, the other tab's payment is recorded
    const otherTabDone = locks.otherTabHolds(LOCK);
    const { onRecorded } = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(ELSEWHERE);
    expect(keys(api), 'no read, nothing prepared, no scan').toEqual([]);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();

    otherTabDone();
    await settle();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByText('This project is already funded in full, so your wallet was not asked.')).toBeInTheDocument();
    expect(keys(api)).toEqual([FUNDING]);
    expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('once the other tab has paid and the card says so, nothing here still says that a payment is in progress', async () => {
    mockApi();
    const otherTabDone = locks.otherTabHolds(LOCK);
    const { rerender } = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(ELSEWHERE);
    // Part of what is due arrives first: the payment in the other tab may still be open, so the sentence stays.
    rerender(<FundingPanel projectId="proj_1" funding={makeFunding({ funded: 2 })} ownerWallet={HOST} onRecorded={vi.fn()} />);
    expect(screen.getByTestId('funding-error')).toHaveTextContent(ELSEWHERE);

    otherTabDone();
    rerender(<FundingPanel projectId="proj_1" funding={paid} ownerWallet={HOST} onRecorded={vi.fn()} />);
    expect(screen.queryByTestId('funding-error')).toBeNull();
    expect(screen.queryByText(/in progress/)).toBeNull();
    // A larger budget later: more is due, and the old sentence is not about that.
    rerender(<FundingPanel projectId="proj_1" funding={makeFunding({ funded: 6, required: 9 })} ownerWallet={HOST} onRecorded={vi.fn()} />);
    expect(screen.queryByTestId('funding-error')).toBeNull();
  });

  it.each([
    ['a payment for this project', { attempt: null }],
    ['a conversion for this project', { attempt: { kind: 'CONVERSION', validUntil: null } }],
    ['a payment for another project of the wallet', { attempt: null, otherProjectId: 'proj_2' }],
  ])("the server's refusal because of %s goes as well once nothing is due", async (_what, more) => {
    mockApi({ [PREPARE]: refused(409, 'funding_in_progress', more) });
    const { rerender } = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(/already in progress, so your wallet was not asked/);
    rerender(<FundingPanel projectId="proj_1" funding={paid} ownerWallet={HOST} onRecorded={vi.fn()} />);
    expect(screen.queryByTestId('funding-error')).toBeNull();
  });

  // The look is the server's now, inside the prepare request: a late answer to it is what tab B would have been given.
  it("the reviewer's delayed scan: tab A holds its wallet open, tab B's look is answered late with the old amount; B asks the wallet 0 times", async () => {
    // This panel is tab B. Tab A (the fake lock's other holder) passed its checks and is waiting for its wallet.
    let releaseScan!: () => void;
    const scanHeld = new Promise<void>((resolve) => (releaseScan = resolve));
    const api = mockApi();
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/deposits/prepare') || String(input).includes('/deposits/scan')) await scanHeld; // B's look is answered late, and says 6 XLM is still due
      return inner(input, init);
    }));
    const tabADone = locks.otherTabHolds(LOCK);
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await settle();
    // Tab A is approved, submits, is recorded and clears its pending hash: nothing in storage tells B about it.
    tabADone();
    releaseScan(); // B's old answer arrives now
    await settle(100);
    expect(mocks.sendPreparedXlm, 'tab B must not open a second wallet request').not.toHaveBeenCalled();
    expect([count(api, PREPARE), count(api, SCAN)], 'B never got as far as a look: it was refused at the press').toEqual([0, 0]);
    expect(screen.getByTestId('funding-error')).toHaveTextContent(ELSEWHERE);
  });

  it('the lock is held from before what is due is read, through the look, the wallet and the signed record, until the payment is recorded; then it is free', async () => {
    const seen: Array<[string, boolean]> = [];
    const api = mockApi();
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path.includes('/projects/proj_1/')) seen.push([`${init?.method ?? 'GET'} ${path}`, locks.isHeld(LOCK)]);
      return inner(input, init);
    }));
    mocks.sendPreparedXlm.mockImplementation(
      walletSigns({
        wallet: () => seen.push(['wallet asked', locks.isHeld(LOCK)]),
        remembered: () => seen.push(['signed and remembered', locks.isHeld(LOCK) && readPendingDeposit('proj_1')?.hash === NEW]),
      }),
    );
    const { onRecorded } = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    // The look is the server's prepare request, before the wallet; it is asked once more after the wallet signed.
    expect(seen).toEqual([[FUNDING, true], [PREPARE, true], ['wallet asked', true], ['signed and remembered', true], [PREPARE, true], [DEPOSITS, true]]);
    await waitFor(() => expect(locks.isHeld(LOCK)).toBe(false));
    expect(keys(api)).toEqual([FUNDING, PREPARE, PREPARE, DEPOSITS]);
  });

  it('a payment for another wallet of the same project, or for another project, is not held up', async () => {
    mockApi();
    locks.otherTabHolds(`novagift.pay.proj_1.${OTHER_WALLET}`);
    locks.otherTabHolds(`novagift.pay.proj_2.${HOST}`);
    const { onRecorded } = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
  });

  it('a declined wallet request frees the lock, and so does a failed read', async () => {
    mockApi({ [FUNDING]: [{ status: 502, body: { error: 'horizon_unavailable' } }, { body: { funding: makeFunding() } }] });
    mocks.sendPreparedXlm.mockImplementationOnce(async () => {
      throw new Error('User declined access');
    });
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('could not check what is still due');
    expect(locks.isHeld(LOCK)).toBe(false);
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toBeEnabled());
    expect(locks.isHeld(LOCK)).toBe(false);
  });

  it('a read that never answers does not keep the lock: it is given up after 30 seconds, the wallet is not asked, and the next press can pay', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const api = mockApi();
    const inner = globalThis.fetch;
    let hang = true;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (hang && String(input).endsWith('/funding')) return new Promise<Response>(() => {}); // accepted, never answered
      return inner(input, init);
    }));
    const { onRecorded } = studio();
    await user.click(screen.getByTestId('fund-with-wallet'));
    await act(() => vi.advanceTimersByTimeAsync(29_000));
    expect(locks.isHeld(LOCK), 'still waiting for the read').toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('NovaGift could not check what is still due, so your wallet was not asked. Please try again.');
    await waitFor(() => expect(locks.isHeld(LOCK)).toBe(false));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    hang = false;
    await user.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(count(api, DEPOSITS)).toBe(1);
  });

  describe('where the browser has no Web Locks API, a lease in localStorage stands in', () => {
    beforeEach(() => locks.uninstall());

    it("another tab's fresh lease refuses the press: nothing is read and no wallet is asked", async () => {
      const api = mockApi();
      localStorage.setItem(LOCK, JSON.stringify({ id: 'another-tab', at: Date.now() }));
      studio();
      await userEvent.click(screen.getByTestId('fund-with-wallet'));
      expect(await screen.findByTestId('funding-error')).toHaveTextContent(ELSEWHERE);
      expect(keys(api)).toEqual([]);
      expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
      expect(JSON.parse(localStorage.getItem(LOCK) as string).id, "the other tab's lease is left alone").toBe('another-tab');
    });

    it('a lease whose tab stopped answering 90 seconds ago no longer stands in the way, and this tab removes its own lease when it is done', async () => {
      mockApi();
      localStorage.setItem(LOCK, JSON.stringify({ id: 'crashed-tab', at: Date.now() - 91_000 }));
      let during: string | null = null;
      mocks.sendPreparedXlm.mockImplementation(walletSigns({ wallet: () => (during = localStorage.getItem(LOCK)) }));
      const { onRecorded } = studio();
      await userEvent.click(screen.getByTestId('fund-with-wallet'));
      await waitFor(() => expect(onRecorded).toHaveBeenCalled());
      expect(JSON.parse(during as unknown as string).id, 'this tab held the lease while the wallet was asked').not.toBe('crashed-tab');
      await waitFor(() => expect(localStorage.getItem(LOCK)).toBeNull());
    });
  });
});

describe('P2: the guard lasts as long as the operation, and the page is asked again right before the wallet', () => {
  it('a wallet request still open after 150 seconds still stops a new panel from opening a second one', async () => {
    mockApi();
    const wallet = walletWaits();
    const realNow = Date.now.bind(Date);
    let later = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + later);
    try {
      const first = studio();
      await userEvent.click(screen.getByTestId('fund-with-wallet'));
      await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
      first.unmount();
      later = 151_000; // the fixed 150 seconds of the earlier guard have passed; the wallet has still not answered
      studio();
      await userEvent.click(screen.getByTestId('fund-with-wallet'));
      expect(await screen.findByTestId('funding-error')).toHaveTextContent(HERE);
      expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
      await wallet.approve();
      await waitFor(() => expect(readPendingDeposit('proj_1')).toBeNull());
      expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  it('the payment is given the page\'s own answer to "may the wallet still be asked?": yes while the panel is there, no once it is gone', async () => {
    mockApi();
    let mayAsk: (() => boolean) | undefined;
    let finish!: () => void;
    mocks.sendPreparedXlm.mockImplementationOnce(((_reservation, _expected, steps) => {
      mayAsk = steps.mayAsk;
      return new Promise((_resolve, reject) => (finish = () => reject(new Error('User declined access'))));
    }) as PreparedSend);
    const view = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
    expect(mayAsk, 'the payment is told how to ask').toBeTypeOf('function');
    expect(mayAsk?.()).toBe(true);
    view.unmount(); // the sender leaves while the payment is being prepared
    expect(mayAsk?.()).toBe(false);
    await act(async () => finish());
  });
});

describe('P4: Pay again looks for the first payment before it replaces it', () => {
  const unresolvedOld = () => storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() - 120_000, unresolved: true });

  it('the first payment has appeared meanwhile: it is recorded by its hash and the wallet is asked 0 times', async () => {
    const api = mockApi({ [DEPOSITS]: (body) => ((body as { txHash?: string }).txHash === OLD ? recordedAs(OLD) : notFound) });
    unresolvedOld();
    const { onRecorded } = studio();
    await userEvent.click(screen.getByTestId('deposit-pay-again'));
    await waitFor(() => expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toBeNull();
    expect(readSupersededDeposits('proj_1')).toEqual([]);
    expect(keys(api)).toEqual([FUNDING, DEPOSITS]);
  });

  // The look by memo is the server's now: it finds and records the payment while it is asked to prepare a new one.
  it('its hash is still not found, but the look by memo finds a payment: it is recorded, nothing is replaced and the wallet is asked 0 times', async () => {
    mockApi({ [DEPOSITS]: notFound, [PREPARE]: earlierFound({ ...paid, deposits: [{ ...paid.deposits[0], txHash: OLD }] }) });
    unresolvedOld();
    const { onRecorded } = studio();
    await userEvent.click(screen.getByTestId('deposit-pay-again'));
    expect(await screen.findByText('A payment for this project was already on Stellar. It is recorded now, and your wallet was not asked to pay again.')).toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(readSupersededDeposits('proj_1')).toEqual([]);
    expect(readPendingDeposit('proj_1')).toBeNull(); // the server's look recorded this very payment
    expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true }));
  });

  it('the amount due changed by the time of the look: nothing is replaced and the wallet is asked 0 times', async () => {
    // 4 XLM arrived another way (a payment with another hash, recorded elsewhere): 2 XLM is due now, not 6.
    const part = makeFunding({ funded: 4 });
    mockApi({ [DEPOSITS]: notFound, [PREPARE]: earlierFound({ ...part, deposits: part.deposits.map((d) => ({ ...d, txHash: 'b'.repeat(64) })) }, 0) });
    unresolvedOld();
    studio();
    await userEvent.click(screen.getByTestId('deposit-pay-again'));
    // The server's answer lists a deposit this press's own read did not show, so the page says where the change comes from.
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(
      'An earlier payment for this project was already on Stellar and is recorded now. 2 XLM is still due, so your wallet was not asked. Check the amount and press again.',
    );
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: OLD, unresolved: true });
    expect(readSupersededDeposits('proj_1')).toEqual([]);
  });

  it.each([
    ['the hash lookup', { [DEPOSITS]: { status: 502, body: { error: 'horizon_unavailable' } } }, 'NovaGift could not check for your first payment just now, so your wallet was not asked. Press Check again in a moment.'],
    ['the look by memo', { [DEPOSITS]: notFound, [PREPARE]: refused(502, 'horizon_unavailable') }, 'NovaGift could not check Stellar for an earlier payment, so your wallet was not asked.'],
  ])('%s gets no answer: nothing is replaced and the wallet is asked 0 times', async (_what, routes, message) => {
    mockApi(routes as Routes);
    unresolvedOld();
    studio();
    await userEvent.click(screen.getByTestId('deposit-pay-again'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(message);
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: OLD, unresolved: true });
    expect(readSupersededDeposits('proj_1')).toEqual([]);
  });

  it('neither finds it and the amount is unchanged: only then is it set aside and the wallet asked, once, in that order', async () => {
    const order: string[] = [];
    const api = mockApi();
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path.endsWith('/deposits/scan')) order.push('scan');
      else if (path.endsWith('/deposits/prepare')) order.push(`server looks (set aside: ${readSupersededDeposits('proj_1').length})`);
      else if (path.endsWith('/deposits')) order.push(`record ${JSON.parse(String(init?.body)).txHash === OLD ? 'old' : 'new'}`);
      return inner(input, init);
    }));
    mocks.sendPreparedXlm.mockImplementation(walletSigns({ wallet: () => order.push(`wallet (set aside: ${readSupersededDeposits('proj_1').length})`) }));
    unresolvedOld();
    const { onRecorded } = studio();
    await userEvent.click(screen.getByTestId('deposit-pay-again'));
    await waitFor(() => expect(onRecorded).toHaveBeenCalled());
    // The look by memo is the server's, inside its prepare request; it is asked once more after the wallet signed.
    expect(order.slice(0, 5)).toEqual(['record old', 'server looks (set aside: 0)', 'wallet (set aside: 1)', 'server looks (set aside: 1)', 'record new']);
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(readSupersededDeposits('proj_1').map((s) => s.hash)).toEqual([OLD]);
    expect(count(api, FUNDING)).toBe(1);
  });
});

describe('P5: a look that is not complete is never permission to pay', () => {
  // Rewritten for the deposit reservation. An incomplete look is the server's 409 history_incomplete now (it has not
  // read the wallet's payments up to the present). The owner's rule: it authorizes nothing by any control. So the
  // separate decision "I have not paid yet: ask my wallet" is gone, with the four cases that proved how it behaved
  // (used up by one request; tied to the amount; tied to the wallet and the project; a complete look after all).

  it('pressing the same button again never pays: every press says the same and the wallet is asked 0 times', async () => {
    const api = mockApi({ [PREPARE]: historyIncomplete });
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(STILL_READING('project'));
    expect(screen.getByTestId('deposit-recheck'), 'the only thing offered is to check again').toHaveTextContent('Check again');
    expect(screen.queryByTestId('deposit-pay-unchecked'), 'no control pays without the check').not.toBeInTheDocument();
    for (let press = 2; press <= 3; press++) {
      await userEvent.click(screen.getByTestId('fund-with-wallet'));
      await waitFor(() => expect(count(api, PREPARE)).toBe(press));
      await waitFor(() => expect(screen.getByTestId('fund-with-wallet')).toBeEnabled());
      expect(screen.getByTestId('funding-error')).toHaveTextContent(STILL_READING('project'));
    }
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toBeNull();
  });

  it('nothing on the page offers to pay past it: no "I have not paid yet" control, for any amount, wallet or project shown', async () => {
    mockApi({ [PREPARE]: historyIncomplete });
    const onRecorded = vi.fn();
    const view = studio(onRecorded);
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await screen.findByTestId('deposit-recheck');
    const noSuchControl = () => {
      expect(screen.queryByTestId('deposit-pay-unchecked')).not.toBeInTheDocument();
      expect(screen.queryByText(/I have not paid yet/)).not.toBeInTheDocument();
    };
    noSuchControl();
    view.rerender(<FundingPanel projectId="proj_1" funding={makeFunding({ funded: 4 })} ownerWallet={HOST} onRecorded={onRecorded} />);
    noSuchControl();
    view.rerender(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={OTHER_WALLET} onRecorded={onRecorded} />);
    noSuchControl();
    view.rerender(<FundingPanel projectId="proj_2" funding={makeFunding()} ownerWallet={HOST} onRecorded={onRecorded} />);
    noSuchControl();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('once the server has read the whole history, the same button pays as usual and Check again goes away', async () => {
    mockApi({ [PREPARE]: [historyIncomplete, prepared(NEW)] });
    const { onRecorded } = studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await screen.findByTestId('deposit-recheck');
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(onRecorded).toHaveBeenCalledWith(expect.objectContaining({ isFullyFunded: true })));
    expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('deposit-recheck')).not.toBeInTheDocument();
  });

  it('Check again after a failed look never says "You can pay now" when the history is not read to the end', async () => {
    const api = mockApi({ [PREPARE]: refused(502, 'horizon_unavailable'), [RECONCILE]: historyIncomplete });
    studio();
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    await userEvent.click(await screen.findByTestId('deposit-recheck'));
    expect(await screen.findByText(STILL_READING('project'))).toBeInTheDocument();
    expect([count(api, PREPARE), count(api, RECONCILE)], 'Check again asked the server to look, and prepared nothing').toEqual([1, 1]);
    expect(screen.queryByText(/You can pay now/)).not.toBeInTheDocument();
    expect(screen.getByTestId('deposit-recheck'), 'Check again stays: the server reads on when it is asked again').toBeEnabled();
    expect(screen.queryByTestId('deposit-pay-unchecked')).not.toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('front door: the payment that opens by itself stops the same way, and no control pays past it', async () => {
    const api = mockApi({ [PREPARE]: historyIncomplete });
    const onPaid = vi.fn();
    render(<GiftPayment projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} autoStart onPaid={onPaid} />);
    expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent(STILL_READING('gift'));
    await userEvent.click(screen.getByTestId('gift-pay'));
    await waitFor(() => expect(count(api, PREPARE)).toBe(2));
    await waitFor(() => expect(screen.getByTestId('gift-pay')).toBeEnabled());
    expect(screen.getByTestId('gift-pay-error')).toHaveTextContent(STILL_READING('gift'));
    expect(screen.getByTestId('gift-pay-recheck')).toHaveTextContent('Check again');
    expect(screen.queryByTestId('gift-pay-unchecked')).not.toBeInTheDocument();
    expect(screen.queryByText(/I have not paid yet/)).not.toBeInTheDocument();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(onPaid).not.toHaveBeenCalled();
  });

  it('Pay again after an incomplete look replaces nothing and asks nothing either; no decision can override it', async () => {
    mockApi({ [PREPARE]: historyIncomplete, [DEPOSITS]: notFound });
    storePendingDeposit('proj_1', { hash: OLD, validUntil: Date.now() - 120_000, unresolved: true });
    studio();
    await userEvent.click(screen.getByTestId('deposit-pay-again'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent(STILL_READING('project'));
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(readPendingDeposit('proj_1')).toMatchObject({ hash: OLD, unresolved: true });
    expect(readSupersededDeposits('proj_1')).toEqual([]);
    expect(screen.queryByTestId('deposit-pay-unchecked')).not.toBeInTheDocument();
  });
});
