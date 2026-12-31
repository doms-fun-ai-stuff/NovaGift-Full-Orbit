import { StrictMode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmedPayout, GUEST_A, GUEST_B, makePayout, makeTicket, mockApi } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import App from '@/App';
import { QrClaimPage } from './QrClaimPage';
import claimLimits from '../../server/src/routes/claimLimits.ts?raw';

vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({}) } }));

const CODE = 'TICKET1';
const GET = 'GET /api/qr/' + CODE;
const POST = 'POST /api/qr/claim';
const hints = { ticketProof: 'opaque-proof', usdcPayouts: false, network: 'simulated' } as const;
const available = { body: makeTicket(hints) };
const used = (payout: ReturnType<typeof makePayout> | null) => ({
  body: makeTicket({ ...hints, ticketProof: 'read-proof', active: false, status: 'USED', payout }),
});
const interrupt = () => { throw new TypeError('Failed to fetch'); };
const accepted = { body: { success: true, amount: '3', assetCode: 'XLM' } };
const collectedHere = 'This gift was collected with a wallet entered on this device. Each ticket works only once.';
const usedHere = 'This ticket was used with a wallet entered on this device. Each ticket works only once.';
const reads = (api: ReturnType<typeof mockApi>) => api.mock.calls.filter(([url]) => url === '/api/qr/' + CODE);
const submissions = (api: ReturnType<typeof mockApi>) => api.mock.calls.filter(([, init]) => init?.method === 'POST');

function openTicket(code = CODE) {
  return renderRoute(<QrClaimPage />, { path: '/qr-claim', url: '/qr-claim?code=' + code });
}

async function enterAddress() {
  fireEvent.change(await screen.findByTestId('wallet-address-input'), { target: { value: GUEST_A } });
}

async function submit() {
  await enterAddress();
  fireEvent.click(screen.getByTestId('claim-confirm'));
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('Venue ticket reliability', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    window.history.replaceState({}, '', '/');
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('opens the public route under StrictMode with a single ticket request', async () => {
    const api = mockApi({ [GET]: { body: makeTicket({ ...hints, usdcPayouts: true }) } });
    window.history.replaceState({}, '', '/qr-claim?code=' + CODE);
    render(<StrictMode><App /></StrictMode>);
    await screen.findByTestId('wallet-address-input');
    await advance(1000);
    expect(reads(api)).toHaveLength(1);
    expect(api.mock.calls).toHaveLength(1);
  });

  it('uses the actual Retry-After deadline across sleep and reopen, and never auto-submits', async () => {
    const api = mockApi({
      [GET]: available,
      [POST]: {
        status: 429,
        headers: { 'Retry-After': '127' },
        body: { error: 'claim_rate_limited', message: 'Try again in 60 seconds.', retryAfterSeconds: 60 },
      },
    });
    const page = openTicket();
    await submit();
    expect(await screen.findByTestId('claim-retry')).toHaveAttribute('data-retry-seconds', '127');
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
    expect(screen.getByTestId('claim-confirm')).toHaveTextContent('127 seconds');
    expect(screen.getByTestId('wallet-address-input')).toHaveValue(GUEST_A);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    vi.setSystemTime(Date.now() + 97_000);
    hidden.mockRestore();
    fireEvent(document, new Event('visibilitychange'));
    expect(screen.getByTestId('claim-retry')).toHaveAttribute('data-retry-seconds', '30');
    page.unmount();
    openTicket();
    await enterAddress();
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
    expect(screen.getByTestId('claim-confirm')).toHaveTextContent('30 seconds');
    await advance(30_100);
    expect(screen.queryByTestId('claim-retry')).toBeNull();
    expect(screen.getByTestId('claim-confirm')).toBeEnabled();
    expect(submissions(api)).toHaveLength(1);
  });

  it('checks automatically after losing both the POST and the first GET without persisting browser credentials', async () => {
    const api = mockApi({
      [GET]: [available, interrupt, used(confirmedPayout({ explorerUrl: null }))],
      [POST]: interrupt,
    });
    openTicket();
    await submit();
    await screen.findByTestId('claim-recovering');
    expect(screen.queryByTestId('claim-success')).toBeNull();
    expect(screen.queryByTestId('claim-confirm')).toBeNull();
    expect(screen.queryByTestId('claim-receipt')).toBeNull();
    const stored = JSON.stringify([localStorage, sessionStorage]);
    expect(stored.includes(CODE) || stored.includes(GUEST_A) || stored.includes(hints.ticketProof)).toBe(false);
    await advance(10_100);
    expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    expect(screen.getByTestId('receipt-local-ledger')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Payment confirmed' })).toBeInTheDocument();
    expect(submissions(api)).toHaveLength(1);
    expect(reads(api)).toHaveLength(3);
    expect(api.mock.calls).toHaveLength(4); // No extra settings or quote request.
    for (const [url, init] of api.mock.calls.slice(1)) {
      expect(new Headers(init?.headers).get('X-Ticket-Proof')).toBe(hints.ticketProof);
      expect(String(url).includes(hints.ticketProof)).toBe(false);
    }
  });

  it('holds an ambiguous claim on a racing ACTIVE read, then checks manually without a second claim', async () => {
    const api = mockApi({ [GET]: [available, available, used(null), used(makePayout())], [POST]: { status: 502 } });
    openTicket();
    await submit();
    await screen.findByTestId('claim-recovering');
    expect(screen.queryByTestId('claim-confirm')).toBeNull();
    const check = () => screen.getByRole('button', { name: 'Check payment status' });
    await advance(50);
    fireEvent.click(check());
    await advance(50);
    expect(screen.queryByTestId('claim-success')).toBeNull();
    fireEvent.click(check());
    expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'queued');
    expect(submissions(api)).toHaveLength(1);
  });

  it.each([
    ['a different wallet', interrupt, confirmedPayout({ destination: GUEST_B })],
    ['a pass payout to the same address', interrupt, confirmedPayout({ kind: 'PASS' })],
    ['a refund to the same address', interrupt, confirmedPayout({ kind: 'REFUND' })],
    ['a refused attempt at the same address', { status: 400, body: { error: 'code_already_used' } }, confirmedPayout()],
  ] as const)('never attributes %s to a competing guest, even after reopening', async (_, response, payout) => {
    const api = mockApi({ [GET]: [available, used(payout)], [POST]: response });
    const page = openTicket();
    await submit();
    for (const first of [true, false]) {
      if (!first) {
        page.unmount();
        openTicket();
      }
      const notice = await screen.findByTestId('ticket-used');
      expect(notice).not.toHaveTextContent(/on this device/);
      expect(screen.getByRole('button', { name: 'Go to NovaGift' })).toBeVisible();
      expect(screen.queryByTestId('claim-success')).toBeNull();
      expect(screen.queryByTestId('claim-receipt')).toBeNull();
      expect(screen.queryByTestId('claim-confirm')).toBeNull();
      expect(screen.queryByText(/gift on its way/i)).toBeNull();
    }
    expect(submissions(api)).toHaveLength(1);
  });

  // Web review F2: the first POST was given up by the page but committed later, a ticket read still said
  // ACTIVE, and the guest deliberately tapped again. The server refuses that second claim (code_already_used).
  it.each([
    ['the same wallet', GUEST_A],
    ['another wallet', GUEST_B],
  ] as const)('keeps a late-committed claim as this device’s after a refused re-tap with %s, also after a reload (R3)', async (_, retapWallet) => {
    let committed = false;
    const api = mockApi({
      [GET]: () => (committed ? used(confirmedPayout()) : available),
      [POST]: [interrupt, () => {
        committed = true;
        return { status: 400, body: { error: 'code_already_used' } };
      }],
    });
    const page = openTicket();
    await submit();
    await screen.findByTestId('claim-recovering');
    await advance(34_000);
    expect(await screen.findByText(/ticket is still available/)).toBeVisible();
    fireEvent.change(screen.getByTestId('wallet-address-input'), { target: { value: retapWallet } });
    fireEvent.click(screen.getByTestId('claim-confirm'));
    for (const reopened of [false, true]) {
      if (reopened) {
        page.unmount();
        openTicket();
      }
      await screen.findByTestId('ticket-used');
      expect(screen.queryByText(/can’t verify a payment to your wallet/)).toBeNull();
      expect(screen.getByTestId('claim-success')).toBeVisible();
      expect(screen.getByTestId('ticket-used')).toHaveTextContent(collectedHere);
      expect(screen.getByRole('button', { name: 'Create a gift of your own' })).toBeVisible();
      expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Paid: 3 XLM');
      expect(screen.getByRole('heading', { name: 'Payment confirmed' })).toBeInTheDocument();
    }
    // Two deliberate taps, and nothing else was posted.
    expect(submissions(api).map(([, init]) => JSON.parse(String(init?.body)).wallet)).toEqual([GUEST_A, retapWallet]);
  });

  it('keeps a late-committed claim as this device’s when the re-tap first waited out a claim limit (R3)', async () => {
    let committed = false;
    const api = mockApi({
      [GET]: () => (committed ? used(confirmedPayout()) : available),
      [POST]: [
        interrupt,
        { status: 429, headers: { 'Retry-After': '5' }, body: { error: 'claim_rate_limited', message: 'Try again in 5 seconds.' } },
        () => {
          committed = true;
          return { status: 400, body: { error: 'code_already_used' } };
        },
      ],
    });
    openTicket();
    await submit();
    await screen.findByTestId('claim-recovering');
    await advance(34_000);
    expect(await screen.findByText(/ticket is still available/)).toBeVisible();
    await submit();
    expect(await screen.findByTestId('claim-retry')).toBeVisible();
    await advance(5_100);
    fireEvent.click(screen.getByTestId('claim-confirm'));
    await screen.findByTestId('ticket-used');
    expect(screen.queryByText(/can’t verify a payment to your wallet/)).toBeNull();
    expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    expect(submissions(api)).toHaveLength(3);
  });

  it('keeps the neutral wording when the payout matches none of this device’s attempts, after a refused re-tap (R3)', async () => {
    let committed = false;
    const api = mockApi({
      [GET]: () => (committed ? used(confirmedPayout({ destination: GUEST_B })) : available),
      [POST]: [interrupt, () => {
        committed = true;
        return { status: 400, body: { error: 'code_already_used' } };
      }],
    });
    const page = openTicket();
    await submit();
    await screen.findByTestId('claim-recovering');
    await advance(34_000);
    expect(await screen.findByText(/ticket is still available/)).toBeVisible();
    await submit();
    for (const reopened of [false, true]) {
      if (reopened) {
        page.unmount();
        openTicket();
      }
      expect(await screen.findByText(/This ticket was already claimed/)).toBeVisible();
      expect(screen.queryByTestId('claim-success')).toBeNull();
      expect(screen.queryByTestId('claim-receipt')).toBeNull();
      expect(screen.queryByTestId('claim-confirm')).toBeNull();
      expect(screen.queryByText(/payment matches|on this device|secured|GA4D/)).toBeNull();
    }
    expect(submissions(api)).toHaveLength(2);
  });

  // Review T1 (G1c): a refusal other than code_already_used (here Stellar could not be reached) must not erase
  // the earlier unverified attempt in this tab, or the next refused re-tap would forget it.
  it('keeps a late-committed claim as this device’s when an ordinary refusal came between the attempts (R3)', async () => {
    let committed = false;
    const api = mockApi({
      [GET]: () => (committed ? used(confirmedPayout()) : available),
      [POST]: [
        interrupt,
        { status: 503, body: { error: 'horizon_unavailable' } },
        () => {
          committed = true;
          return { status: 400, body: { error: 'code_already_used' } };
        },
      ],
    });
    const page = openTicket();
    await submit();
    await screen.findByTestId('claim-recovering');
    await advance(34_000);
    expect(await screen.findByText(/ticket is still available/)).toBeVisible();
    await submit();
    expect(await screen.findByTestId('claim-error')).toHaveTextContent('Nothing was claimed');
    fireEvent.click(screen.getByTestId('claim-confirm'));
    for (const reopened of [false, true]) {
      if (reopened) {
        page.unmount();
        openTicket();
      }
      await screen.findByTestId('ticket-used');
      expect(screen.queryByText(/can’t verify a payment to your wallet/)).toBeNull();
      expect(screen.getByTestId('ticket-used')).toHaveTextContent(collectedHere);
      expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    }
    expect(submissions(api)).toHaveLength(3);
  });

  // Review T1 (G1d): the server refused the re-tap, so its address is not a claim from this device. A payout to it
  // came from somewhere else and stays neutral, because no earlier unrefused attempt here used that address.
  it('never treats the address of a refused re-tap as this device’s winner (R3)', async () => {
    let committed = false;
    const api = mockApi({
      [GET]: () => (committed ? used(confirmedPayout({ destination: GUEST_B })) : available),
      [POST]: [interrupt, () => {
        committed = true;
        return { status: 400, body: { error: 'code_already_used' } };
      }],
    });
    const page = openTicket();
    await submit();
    await screen.findByTestId('claim-recovering');
    await advance(34_000);
    expect(await screen.findByText(/ticket is still available/)).toBeVisible();
    fireEvent.change(screen.getByTestId('wallet-address-input'), { target: { value: GUEST_B } });
    fireEvent.click(screen.getByTestId('claim-confirm'));
    for (const reopened of [false, true]) {
      if (reopened) {
        page.unmount();
        openTicket();
      }
      await screen.findByTestId('ticket-used');
      expect(screen.queryByTestId('claim-receipt')).toBeNull();
      expect(screen.queryByTestId('claim-success')).toBeNull();
      expect(screen.queryAllByText(/payment matches|on this device|secured|GA4D/)).toHaveLength(0);
      expect(screen.getByText('This ticket was already claimed. We can’t verify a payment to your wallet.')).toBeVisible();
    }
    expect(submissions(api).map(([, init]) => JSON.parse(String(init?.body)).wallet)).toEqual([GUEST_A, GUEST_B]);
  });

  it.each([
    ['same address', GUEST_A, accepted, used(makePayout())],
    ['different addresses', GUEST_B, accepted, used(makePayout())],
    ['lost response and first read', GUEST_B, interrupt, interrupt],
  ] as const)('preserves independent recovery across two tabs with %s', async (_, secondWallet, reply, firstRead) => {
    const api = mockApi({
      [GET]: [available, available, firstRead, used(makePayout())],
      [POST]: [reply, { status: 400, body: { error: 'code_already_used' } }],
    });
    const winner = openTicket();
    const loser = openTicket();
    const first = within(winner.container);
    const second = within(loser.container);
    const wallet1 = await first.findByTestId('wallet-address-input');
    const wallet2 = await second.findByTestId('wallet-address-input');
    // jsdom provides one browsing context. Swap each tab’s session while preserving shared localStorage.
    fireEvent.change(wallet1, { target: { value: GUEST_A } });
    fireEvent.click(first.getByTestId('claim-confirm'));
    await first.findByTestId(reply === interrupt ? 'claim-recovering' : 'claim-success');
    await advance(50);
    const firstSession = { ...sessionStorage };
    sessionStorage.clear();
    fireEvent.change(wallet2, { target: { value: secondWallet } });
    fireEvent.click(second.getByTestId('claim-confirm'));
    await second.findByTestId('ticket-used');
    expect(second.queryByTestId('claim-receipt')).toBeNull();
    winner.unmount();
    loser.unmount();

    const refused = openTicket();
    await screen.findByTestId('ticket-used');
    expect(screen.queryByTestId('claim-receipt')).toBeNull();
    expect(screen.queryByTestId('claim-success')).toBeNull();
    refused.unmount();

    sessionStorage.clear();
    Object.assign(sessionStorage, firstSession);
    const restored = openTicket();
    expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'queued');
    expect(screen.getByText('This ticket’s gift is secured.')).toBeVisible();
    restored.unmount();

    sessionStorage.clear();
    openTicket();
    await screen.findByTestId('ticket-used');
    expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'queued');
    expect(screen.queryByTestId('claim-success')).toBeNull();
    expect(screen.queryByText(/your gift is secured/i)).toBeNull();
    expect(submissions(api)).toHaveLength(2);
  });

  it('stays accepted after the receipt read breaks, restores processing on reopen, and checks a failure', async () => {
    const api = mockApi({
      [GET]: [available, interrupt, used(makePayout({ status: 'submitted' })), used(makePayout({ status: 'failed' }))],
      [POST]: accepted,
    });
    const page = openTicket();
    await submit();
    expect(await screen.findByRole('heading', { name: 'Gift on its way' })).toBeVisible();
    await screen.findByText(/couldn’t update the receipt/);
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Your gift is secured.');
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('You can safely close this page and reopen your ticket to check the receipt.');
    page.unmount();
    openTicket();
    expect(await screen.findByRole('heading', { name: 'Gift on its way' })).toBeVisible();
    expect(screen.getByTestId('ticket-used')).toHaveTextContent(usedHere);
    fireEvent.click(screen.getByRole('button', { name: 'Check payment status' }));
    expect(await screen.findByRole('heading', { name: 'Payment failed' })).toBeVisible();
    expect(screen.getByTestId('ticket-used')).toHaveTextContent(usedHere);
    expect(screen.getByRole('button', { name: 'Go to NovaGift' })).toBeVisible();
    expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'failed');
    expect(screen.getByRole('button', { name: 'Check payment status' })).toBeEnabled();
    expect(screen.queryByText(/your gift is secured/i)).toBeNull();
    expect(submissions(api)).toHaveLength(1);
    expect(new Headers(reads(api).at(-1)?.[1]?.headers).get('X-Ticket-Proof')).toBe('read-proof');
  });

// Web review F4: a second person who opens an already-claimed ticket on the same phone entered nothing.
  it('tells whoever reopens a claimed ticket on the same phone only what is true for them (R4)', async () => {
    mockApi({ [GET]: [available, used(makePayout())], [POST]: accepted });
    const page = openTicket();
    await submit();
    await screen.findByTestId('claim-success');
    page.unmount();
    openTicket();
    const note = await screen.findByTestId('ticket-used');
    expect(note).not.toHaveTextContent(/you entered/i);
    expect(note).toHaveTextContent(usedHere);
    expect(note).not.toHaveTextContent(/collected/i);
    const receipt = screen.getByTestId('claim-receipt');
    expect(receipt).not.toHaveTextContent(/your gift/i);
    expect(receipt).toHaveTextContent('This ticket’s gift is secured.');
    expect(receipt).toHaveTextContent('You can safely close this page and reopen the ticket to check the receipt.');
  });

  // Hands-on H5: a payout that could not be confirmed can still change, because the host can retry it.
  it('keeps checking a payout that could not be confirmed, at the slow late pace, and shows it paid after the host retries (H5)', async () => {
    let retried = false;
    const notConfirmed = used(makePayout({ status: 'failed', txHash: 'c'.repeat(64) }));
    const api = mockApi({ [GET]: [available, () => (retried ? used(confirmedPayout()) : notConfirmed)], [POST]: accepted });
    openTicket();
    await submit();
    expect(await screen.findByText('Payment not confirmed yet')).toBeVisible();
    const before = reads(api).length;
    retried = true; // The host's Try again went through and the guest was paid.
    await advance(59_000);
    expect(reads(api)).toHaveLength(before); // No faster than the late pace.
    await advance(32_000);
    expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Paid: 3 XLM');
    expect(screen.getByRole('heading', { name: 'Payment confirmed' })).toBeVisible();
    expect(reads(api)).toHaveLength(before + 1);
    expect(submissions(api)).toHaveLength(1);
  });

  it('stops checking a payout that stays unconfirmed after 30 minutes and says how to check again (H5)', async () => {
    const api = mockApi({ [GET]: [available, used(makePayout({ status: 'failed', txHash: 'c'.repeat(64) }))], [POST]: accepted });
    openTicket();
    await submit();
    expect(await screen.findByText('Payment not confirmed yet')).toBeVisible();
    const before = reads(api).length;
    await advance(31 * 60_000);
    const checked = reads(api).length - before;
    expect(checked).toBeGreaterThan(0);
    expect(checked).toBeLessThanOrEqual(30); // Never more often than once a minute.
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent(
      'This page has stopped checking. Open this ticket link again later to see the receipt, or check your wallet.',
    );
    expect(screen.getByRole('button', { name: 'Check payment status' })).toBeEnabled();
    await advance(10 * 60_000);
    expect(reads(api)).toHaveLength(before + checked);
    expect(document.body.textContent).not.toContain('by itself');
    expect(screen.queryByText(/Paid/)).toBeNull();
    expect(submissions(api)).toHaveLength(1);
  });

  it('a page that has stopped checking and is asked to wait names the seconds, and does not say that it goes on by itself', async () => {
    const unconfirmed = used(makePayout({ status: 'failed', txHash: 'c'.repeat(64) }));
    let limited = false;
    const answers = mockApi({ [GET]: [available, unconfirmed], [POST]: accepted });
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) =>
      limited && String(args[0]) === '/api/qr/' + CODE ? new Response('', { status: 429, headers: { 'Retry-After': '40' } }) : answers(...args));
    openTicket();
    await submit();
    await screen.findByText('Payment not confirmed yet');
    await advance(31 * 60_000);
    limited = true;
    fireEvent.click(screen.getByRole('button', { name: 'Check payment status' }));
    expect(await screen.findByText('Please wait 40 seconds before checking again.')).toBeVisible();
    expect(document.body.textContent).not.toContain('by itself');
  });

  it('pauses receipt reads while hidden and resumes with a single read', async () => {
    const api = mockApi({ [GET]: [available, used(makePayout()), used(confirmedPayout())], [POST]: accepted });
    openTicket();
    await submit();
    await screen.findByTestId('claim-success');
    await advance(100);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    await advance(135_000);
    expect(reads(api)).toHaveLength(2);
    hidden.mockRestore();
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByTestId('claim-receipt')).toBeVisible();
    await advance(100);
    expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    await advance(90_000);
    expect(reads(api)).toHaveLength(3);
  });

  it('honors a throttled receipt read through reload, independently of the accepted claim', async () => {
    const api = mockApi({
      [GET]: [
        available,
        { status: 429, headers: { 'Retry-After': '44' } },
        used(confirmedPayout()),
      ],
      [POST]: accepted,
    });
    const page = openTicket();
    await submit();
    await screen.findByText(/checks again by itself in 44 seconds/);
    expect(screen.getByRole('button', { name: 'Check payment status' })).toBeDisabled();
    page.unmount();
    openTicket();
    await advance(36_000);
    expect(reads(api)).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Check payment status' })).toBeDisabled();
    await advance(8200);
    expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    expect(submissions(api)).toHaveLength(1);
  });

  it('a guest whose first look is refused reads why, waits on the open page and gets the ticket without a press', async () => {
    const api = mockApi({ [GET]: [{ status: 429, headers: { 'Retry-After': '44' } }, available] });
    openTicket();
    expect(await screen.findByText('Too many checks. Keep this page open: it checks again by itself in 44 seconds.')).toBeVisible();
    await advance(44_200);
    expect(await screen.findByTestId('wallet-address-input')).toBeEnabled();
    expect(reads(api)).toHaveLength(2);
  });

// Web review F9: only the ticket read was limited, and no claim was sent.
  it('says no claim is sent while a limited ticket check makes the guest wait (F9)', async () => {
    const api = mockApi({ [GET]: [available, { status: 429, headers: { 'Retry-After': '40' } }] });
    openTicket();
    await enterAddress();
    vi.setSystemTime(Date.now() + 16 * 60_000);
    fireEvent.click(screen.getByTestId('claim-confirm'));
    const notice = await screen.findByTestId('claim-retry');
    expect(notice).not.toHaveTextContent(/attempt/i);
    expect(notice).toHaveTextContent('Too many checks. Please wait.No claim is sent');
    expect(notice).toHaveTextContent('No claim is sent while you wait. Keep your address here and confirm when the wait ends.');
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
    expect(submissions(api)).toHaveLength(0);
  });

  // The connection is named only where the server's answer names it: an event and a ticket have limits of their own.
  it.each([
    ['Too many claim attempts for this event.', false],
    ['Too many attempts to claim this ticket on this network.', false],
    ['Too many claim attempts on this network.', true],
  ])('says what the wait is about: %s', async (reason, connection) => {
    expect(claimLimits).toContain(`'${reason}'`);
    const api = mockApi({
      [GET]: available,
      [POST]: { status: 429, headers: { 'Retry-After': '42' }, body: { error: 'claim_rate_limited', message: `${reason} Try again in 42 seconds.` } },
    });
    const page = openTicket();
    await submit();
    const words = (await screen.findByTestId('claim-retry')).textContent;
    expect(words).toBe(connection
      ? 'Too many attempts from this internet connection. Please wait.Guests on the same Wi-Fi are counted together. The last attempt didn’t claim the gift. Keep your address here and confirm when the wait ends.'
      : 'Too many attempts. Please wait.The last attempt didn’t claim the gift. Keep your address here and confirm when the wait ends.');
    page.unmount();
    openTicket(); // only the end of the wait is kept over a reload, not its cause
    expect(await screen.findByTestId('claim-retry')).not.toHaveTextContent(/internet connection|Wi-Fi/);
    await advance(42_400);
    expect(screen.queryByTestId('claim-retry')).toBeNull();
    expect(submissions(api)).toHaveLength(1);
  });

  it('Save My Spot counts its wait down, holds the button meanwhile and is then free again', async () => {
    const api = mockApi({ [GET]: available, 'POST /api/qr/passes/issue': { status: 429, headers: { 'Retry-After': '121' }, body: 'Too many Save My Spot requests, please try again later' } });
    openTicket();
    fireEvent.click(await screen.findByTestId('save-my-spot'));
    fireEvent.change(screen.getByTestId('save-my-spot-email'), { target: { value: 'guest@example.test' } });
    fireEvent.click(screen.getByTestId('save-my-spot-submit'));
    expect((await screen.findByTestId('claim-error')).textContent).toBe('Too many attempts. Please wait. This attempt saved nothing.');
    const button = screen.getByTestId('save-my-spot-submit');
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('Try again in 121 seconds');
    await advance(100_000);
    expect(button.textContent).toMatch(/^Try again in 2[01] seconds$/);
    await advance(22_000);
    expect(screen.queryByTestId('claim-error')).toBeNull();
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent('Send me the link');
    expect(screen.getByTestId('save-my-spot-email')).toHaveValue('guest@example.test');
    expect(submissions(api)).toHaveLength(1);
  });

  // Hands-on F5: the countdown survives a reload, the address does not (it is never stored).
  it('asks for the address again after a reload during a claim limit, and keeps it otherwise (F5)', async () => {
    const api = mockApi({
      [GET]: available,
      [POST]: { status: 429, headers: { 'Retry-After': '120' }, body: { error: 'claim_rate_limited', message: 'Try again in 120 seconds.' } },
    });
    const page = openTicket();
    await submit();
    expect(await screen.findByTestId('claim-retry')).toHaveTextContent('Keep your address here and confirm when the wait ends.');
    page.unmount();
    openTicket();
    const notice = await screen.findByTestId('claim-retry');
    expect(screen.getByTestId('wallet-address-input')).toHaveValue('');
    expect(notice).not.toHaveTextContent(/Keep your address/);
    expect(notice).toHaveTextContent('The last attempt didn’t claim the gift. Enter your address and confirm when the wait ends.');
    await enterAddress();
    expect(notice).toHaveTextContent('Too many attempts. Please wait.The last attempt didn’t claim the gift. Keep your address here and confirm when the wait ends.');
    expect(submissions(api)).toHaveLength(1);
  });

  it('ignores an early ACTIVE lookup that arrives after the recovery grace period', async () => {
    const api = mockApi({ [GET]: [available, available, available, used(confirmedPayout())], [POST]: interrupt });
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => { release = resolve; });
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      const response = api(...args);
      if (reads(api).length === 3) await delayed;
      return response;
    });
    openTicket();
    await submit();
    await screen.findByTestId('claim-recovering');
    await advance(10_100);
    expect(reads(api)).toHaveLength(3);
    await advance(14_500);
    release();
    await advance(100);
    expect(screen.queryByTestId('claim-confirm')).toBeNull();
    expect(screen.getByTestId('claim-recovering')).toBeVisible();
    await advance(10_100);
    expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    expect(submissions(api)).toHaveLength(1);
  });

  it('offers a fresh confirmation only after a later ACTIVE read and never replays the POST', async () => {
    const api = mockApi({ [GET]: available, [POST]: interrupt });
    openTicket();
    await submit();
    await screen.findByTestId('claim-recovering');
    await advance(12_000);
    expect(screen.queryByTestId('claim-confirm')).toBeNull();
    await advance(22_000);
    expect(await screen.findByText(/ticket is still available/)).toBeVisible();
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
    expect(submissions(api)).toHaveLength(1);
  });

  it('renews a stale foreground proof once on confirm and keeps the reviewed USDC choice and wallet', async () => {
    const offer = makeTicket({ ...hints, usdcPayouts: true });
    const api = mockApi({
      [GET]: [{ body: offer }, { body: { ...offer, ticketProof: 'new-proof' } }, used(confirmedPayout())],
      [POST]: accepted,
      'GET /api/qr/payout-options': { body: { options: [{ asset: 'USDC', available: true, estimateAtomic: '66', minReceiveAtomic: '65' }], usdc: { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' } } },
    });
    openTicket();
    await enterAddress();
    await advance(500);
    fireEvent.click(await screen.findByTestId('receive-asset-usdc'));
    await advance(16 * 60_000);
    expect(reads(api)).toHaveLength(1);
    const confirm = screen.getByTestId('claim-confirm');
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await screen.findByTestId('claim-success');
    expect(submissions(api)).toHaveLength(1);
    const init = submissions(api)[0][1];
    const body = JSON.parse(String(init?.body));
    expect(body.wallet === GUEST_A && body.receiveAsset === 'USDC').toBe(true);
    expect(new Headers(init?.headers).get('X-Ticket-Proof')).toBe('new-proof');
    expect(reads(api)).toHaveLength(3); // Open, preflight, receipt.
  });

  it('never marks a failed preflight as a submitted claim and keeps the original entry for a deliberate retry', async () => {
    const offer = makeTicket({ ...hints, usdcPayouts: true });
    const api = mockApi({
      [GET]: [{ body: offer }, interrupt, { body: { ...offer, ticketProof: 'new-proof' } }, used(confirmedPayout())],
      [POST]: accepted,
      'GET /api/qr/payout-options': { body: { options: [{ asset: 'USDC', available: true, estimateAtomic: '66', minReceiveAtomic: '65' }], usdc: { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' } } },
    });
    openTicket();
    await enterAddress();
    await advance(500);
    fireEvent.click(await screen.findByTestId('receive-asset-usdc'));
    vi.setSystemTime(Date.now() + 16 * 60_000);
    fireEvent.click(screen.getByTestId('claim-confirm'));
    expect(await screen.findByTestId('claim-error')).toHaveTextContent('Nothing was submitted');
    await advance(15_000);
    expect(screen.queryByTestId('claim-recovering')).toBeNull();
    expect(screen.queryByTestId('claim-success')).toBeNull();
    expect(screen.getByTestId('wallet-address-input')).toHaveValue(GUEST_A);
    expect(screen.getByTestId('receive-asset-usdc')).toBeChecked();
    expect(screen.getByTestId('claim-amount')).toHaveTextContent('3 XLM');
    expect([...Object.keys(localStorage), ...Object.keys(sessionStorage)].some((k) => k.startsWith('nv.qr.'))).toBe(false);
    expect(submissions(api)).toHaveLength(0);
    fireEvent.click(screen.getByTestId('claim-confirm'));
    await screen.findByTestId('claim-success');
    expect(submissions(api)).toHaveLength(1);
  });

  it.each([
    ['amount', { amount: '5' }],
    ['asset', { assetCode: 'USDC' }],
    ['event', { eventId: 'other-event' }],
    ['network', { network: 'testnet' }],
    ['USDC eligibility', { usdcPayouts: true }],
    ['missing proof', { ticketProof: undefined }],
    ['used', { status: 'USED', active: false, payout: confirmedPayout({ destination: GUEST_B }) }],
    ['reserved', { status: 'RESERVED', active: false, reserved: true }],
    ['closed', { active: false, windowStatus: 'ended' }],
  ] as const)('stops before posting on a changed or unavailable ticket (%s)', async (_, change) => {
    const api = mockApi({ [GET]: [available, { body: makeTicket({ ...hints, ...change }) }] });
    openTicket();
    await enterAddress();
    vi.setSystemTime(Date.now() + 14 * 60_000);
    fireEvent.click(screen.getByTestId('claim-confirm'));
    await advance(150);
    expect(reads(api)).toHaveLength(2);
    expect(submissions(api)).toHaveLength(0);
    expect(screen.queryByTestId('claim-success')).toBeNull();
    expect(screen.queryByTestId('claim-recovering')).toBeNull();
    expect(screen.queryByTestId('claim-receipt')).toBeNull();
    if (!('active' in change)) {
      expect(screen.getByTestId('claim-error')).toHaveTextContent('Nothing was submitted');
      expect(screen.getByTestId('wallet-address-input')).toHaveValue(GUEST_A);
    }
  });

  it.each(['hide', 'offline', 'leave'])('does not continue a preflight after the guest interrupts it (%s)', async (reason) => {
    const api = mockApi({ [GET]: [available, { body: makeTicket({ ...hints, ticketProof: 'new-proof' }) }] });
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => { release = resolve; });
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      const response = api(...args);
      if (reads(api).length === 2) await delayed;
      return response;
    });
    const view = openTicket();
    await enterAddress();
    vi.setSystemTime(Date.now() + 16 * 60_000);
    fireEvent.click(screen.getByTestId('claim-confirm'));
    await screen.findByText('Checking ticket…');
    expect(screen.getByTestId('wallet-address-input')).toBeDisabled();
    if (reason === 'hide') {
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      fireEvent(document, new Event('visibilitychange'));
      hidden.mockRestore();
      fireEvent(document, new Event('visibilitychange'));
    } else if (reason === 'offline') {
      const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      fireEvent(window, new Event('offline'));
      online.mockRestore();
      fireEvent(window, new Event('online'));
    } else {
      view.unmount();
    }
    release();
    await advance(500);
    expect(submissions(api)).toHaveLength(0);
    if (reason !== 'leave') {
      expect(screen.getByTestId('wallet-address-input')).toHaveValue(GUEST_A);
      expect(screen.getByTestId('claim-error')).toHaveTextContent('Nothing was submitted');
    }
  });

  it('uses the proof for optional USDC quotes, without putting it in the URL or fetching settings', async () => {
    const api = mockApi({
      [GET]: { body: makeTicket({ ...hints, usdcPayouts: true }) },
      'GET /api/qr/payout-options': { body: { options: [{ asset: 'USDC', available: true, estimateAtomic: '66', minReceiveAtomic: '65' }], usdc: { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' } } },
    });
    openTicket();
    await enterAddress();
    await advance(500);
    expect(await screen.findByTestId('receive-asset-usdc')).toBeVisible();
    expect(api.mock.calls).toHaveLength(2);
    const [url, init] = api.mock.calls[1];
    const params = new URL(String(url), 'http://localhost').searchParams;
    expect([...params.keys()]).toEqual(['address', 'code']);
    expect(new Headers(init?.headers).get('X-Ticket-Proof')).toBe(hints.ticketProof);
  });
});
