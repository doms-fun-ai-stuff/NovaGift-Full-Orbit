import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { ToastProvider } from '@/hooks/useToast';
import userEvent from '@testing-library/user-event';
import type { ClaimPass } from '@/api/guest.api';
import { noteReplyRefused, readReplyKey, replyKeyName, storeReplyKey } from '@/api/thanks.api';
import { shortAddress } from '@/lib/stellarAddress';
import { confirmedPayout, GUEST_A, GUEST_B, makePayout, mockApi, requestsOf } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import { ClaimPassPage } from './ClaimPassPage';

vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({}) } }));

/** The email credential (the token in the link) and the reply key a redeem answer carries. */
const TOKEN = 'tok123';
const KEY = '5eed'.repeat(16);
const PASS_URL = `GET /api/qr/passes/${TOKEN}`;
const REDEEM_URL = `POST /api/qr/passes/${TOKEN}/redeem`;
const THANKS_GET = 'GET /api/thanks/gifts/job_gift';

const issued: ClaimPass = {
  kind: 'GIFT', status: 'ISSUED', amount: '3', assetCode: 'XLM', projectName: 'Gift for bob@example.test', senderName: 'Alice',
  expiresAt: '2026-12-31T00:00:00.000Z', walletAddress: null, canRedeem: true, windowMessage: '',
};
const giftPayout = (over: Parameters<typeof makePayout>[0] = {}) => makePayout({ id: 'job_gift', kind: 'GIFT', destination: GUEST_B, ...over });
const paid = (destination = GUEST_B) => confirmedPayout({ id: 'job_gift', kind: 'GIFT', destination });
const redeemed = (payout: ClaimPass['payout'], over: Partial<ClaimPass> = {}): ClaimPass => ({
  kind: 'GIFT', status: 'REDEEMED', amount: '3', assetCode: 'XLM', projectName: 'Gift for bob@example.test', senderName: 'Alice',
  walletAddress: payout?.destination ?? GUEST_B, payout, ...over,
});
const redeemOk = (extra: Record<string, unknown> = {}) => ({ body: { success: true, amount: '3', assetCode: 'XLM', ...extra } });
const open = { body: { senderName: 'Alice', reply: null } };

const renderPage = () => renderRoute(<ClaimPassPage />, { path: '/claim-pass/:token', url: `/claim-pass/${TOKEN}` });
const heading = () => screen.getByRole('heading', { level: 1 });
const thanksCalls = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key.includes('/api/thanks/'));
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));

async function claimTo(address: string, user = userEvent.setup()) {
  await user.type(await screen.findByTestId('wallet-address-input'), address);
  await user.click(screen.getByTestId('claim-confirm'));
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

// Only a confirmed payment with its hash can be described as collected.
describe('the heading says what happened to the payment', () => {
  it.each([
    ['not reported yet', 'Gift on its way', null],
    ['queued', 'Gift on its way', giftPayout()],
    ['signed and being sent', 'Gift on its way', giftPayout({ status: 'submitted', txHash: 'c'.repeat(64) })],
    ['failed before it was signed', 'Payment did not go through', giftPayout({ status: 'failed' })],
    ['failed after it was signed', 'Payment not confirmed yet', giftPayout({ status: 'failed', txHash: 'c'.repeat(64) })],
    ['failed after payments that were given up', 'Payment not confirmed yet', giftPayout({ status: 'failed', paymentsTried: { failed: 5, neverArrived: 0 } })],
    ['confirmed without a hash', 'Gift on its way', giftPayout({ status: 'confirmed' })],
  ])('reopened while the payout is %s: "%s", never "claimed"', async (_state, title, payout) => {
    mockApi({ [PASS_URL]: { body: redeemed(payout) } });
    renderPage();
    await screen.findByTestId('claim-receipt');
    expect(heading()).toHaveTextContent(new RegExp(`^${title}$`));
    expect(screen.queryByText(/Gift (already )?claimed|This gift was collected/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Go to NovaGift' })).toBeVisible();
    expect(screen.queryByText(/You received/)).toBeNull();
  });

  it('reopened once Stellar confirmed it: "This gift was collected"', async () => {
    mockApi({ [PASS_URL]: { body: redeemed(paid()) } });
    renderPage();
    await screen.findByTestId('claim-receipt');
    expect(heading()).toHaveTextContent(/^This gift was collected$/);
    expect(screen.getByRole('button', { name: 'Create a gift of your own' })).toBeVisible();
  });

  it('claimed here: "Gift on its way" while queued, then "Gift received" once confirmed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true); // the window the guest is claiming in (review R2)
    mockApi({ [PASS_URL]: [{ body: issued }, { body: redeemed(giftPayout()) }, { body: redeemed(paid()) }], [REDEEM_URL]: redeemOk() });
    renderPage();
    await claimTo(GUEST_B, userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
    await screen.findByTestId('claim-success');
    expect(heading()).toHaveTextContent(/^Gift on its way$/);
    expect(screen.queryByText(/Gift claimed/)).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    await waitFor(() => expect(heading()).toHaveTextContent(/^Gift received$/));
    expect(screen.getByRole('button', { name: 'Create a gift of your own' })).toBeVisible();
    vi.mocked(document.hasFocus).mockRestore();
  });

  // Rewritten for review W1/W2: "you"/"your wallet" only in the tab that made the claim. A reopened link does not
  // know who is looking, so it says who can put the payment right without saying whose wallet it was for.
  it('a failed personal gift, in the tab that claimed it, says to contact the person who sent it; a saved spot says the event host', async () => {
    mockApi({ [PASS_URL]: [{ body: issued }, { body: redeemed(giftPayout({ status: 'failed' })) }], [REDEEM_URL]: redeemOk() });
    const gift = renderPage();
    await claimTo(GUEST_B);
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Please contact the person who sent you this gift'));
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('nothing reached your wallet');
    expect(screen.getByTestId('claim-receipt')).not.toHaveTextContent(/event host/);
    gift.unmount();

    const passIssued = { ...issued, kind: 'PASS', eventName: 'Volunteer Night' };
    mockApi({
      [PASS_URL]: [{ body: passIssued }, { body: redeemed(makePayout({ kind: 'PASS', destination: GUEST_B, status: 'failed' }), { kind: 'PASS', eventName: 'Volunteer Night' }) }],
      [REDEEM_URL]: redeemOk(),
    });
    renderPage();
    await claimTo(GUEST_B);
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Please contact the event host.'));
    expect(heading()).toHaveTextContent(/^Payment did not go through$/);
  });

  it('a failed payment on a reopened link names who can put it right, and says nothing of "you" or "your wallet"', async () => {
    mockApi({ [PASS_URL]: { body: redeemed(giftPayout({ status: 'failed' })) } });
    const gift = renderPage();
    const receipt = await screen.findByTestId('claim-receipt');
    expect(receipt).toHaveTextContent('did not go through, so nothing was paid. The person who sent this gift can send the payment again from their NovaGift Studio.');
    expect(receipt).not.toHaveTextContent(/your wallet|sent you|event host/);
    gift.unmount();

    mockApi({ [PASS_URL]: { body: redeemed(makePayout({ kind: 'PASS', destination: GUEST_B, status: 'failed' }), { kind: 'PASS', eventName: 'Volunteer Night' }) } });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveTextContent('did not go through. The event host can send it again.'));
    expect(heading()).toHaveTextContent(/^Payment did not go through$/);
  });
});

// Contract revision 2, sections 1 and 3: the key comes once, in the redeem answer, to this browser.
describe('the reply key from the redeem answer', () => {
  it('is kept in localStorage under a digest, never in the address bar, and then authorises the thank-you read', async () => {
    const api = mockApi({ [PASS_URL]: [{ body: issued }, { body: redeemed(paid()) }], [REDEEM_URL]: redeemOk({ replyKey: KEY }), [THANKS_GET]: open });
    const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level));
    renderPage();
    await claimTo(GUEST_B);
    expect(await screen.findByTestId('thanks-open')).toHaveTextContent('Send a thank-you');
    expect(readReplyKey(TOKEN)).toBe(KEY);
    expect(Object.keys({ ...localStorage }).filter((name) => name.startsWith('ng.reply.'))).toEqual([replyKeyName(TOKEN)]);
    expect(JSON.stringify({ ...localStorage })).not.toContain(TOKEN);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(KEY);
    expect(window.location.href).not.toContain(KEY);
    // On the wire: the key only as the thank-you call's Authorization header; the redeem call carries no key.
    for (const [input, init] of api.mock.calls) {
      expect(String(input)).not.toContain(KEY);
      expect(String(init?.body ?? '')).not.toContain(KEY);
    }
    const [, thanksInit] = api.mock.calls.find(([input]) => String(input).includes('/api/thanks/'))!;
    expect(thanksInit?.headers).toEqual({ Authorization: `GiftReply ${KEY}` });
    expect(JSON.stringify(logged.flatMap((spy) => spy.mock.calls))).not.toContain(KEY);
    logged.forEach((spy) => spy.mockRestore());
  });

  it.each([
    ['no key (any pass that is not a personal gift, or an older server)', {}],
    ['a key that is not 64 lowercase hex', { replyKey: KEY.toUpperCase() }],
    ['a key of the wrong type', { replyKey: 12345 }],
  ])('an answer with %s: the receipt only, nothing stored, no thank-you request', async (_what, extra) => {
    const api = mockApi({ [PASS_URL]: [{ body: issued }, { body: redeemed(paid()) }], [REDEEM_URL]: redeemOk(extra), [THANKS_GET]: open });
    renderPage();
    await claimTo(GUEST_B);
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'));
    await settle();
    expect(readReplyKey(TOKEN)).toBeNull();
    expect(Object.keys({ ...localStorage }).filter((name) => name.startsWith('ng.reply.'))).toEqual([]);
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    expect(thanksCalls(api)).toEqual([]);
  });

  it('a redeem answer that never arrives leaves no key: the receipt shows and no thank-you is offered or asked for', async () => {
    const api = mockApi({ [PASS_URL]: [{ body: issued }, { body: redeemed(paid()) }], [THANKS_GET]: open });
    const answer = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      if (init?.method === 'POST' && String(input).endsWith('/redeem')) throw new TypeError('Failed to fetch');
      return answer(input, init);
    });
    renderPage();
    await claimTo(GUEST_B);
    // The person reloads: the gift was collected, the answer (and its key) was lost on the way back.
    cleanup();
    renderPage();
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'));
    await settle();
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    expect(thanksCalls(api)).toEqual([]);
  });
});

// S27: a lost answer says nothing about the booking, so the pass is read before Claim is offered again.
describe('when the answer to a claim is lost (S27)', () => {
  const offline = () => { throw new TypeError('Failed to fetch'); };
  const claims = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key === REDEEM_URL).length;

  it.each([['the connection is lost', offline], ['the server fails', { status: 500, body: { error: 'internal_server_error' } }]])(
    'and it was booked (%s): the page reads the pass and shows the payment, with no second claim', async (_how, answer) => {
      const api = mockApi({ [PASS_URL]: [{ body: issued }, { body: redeemed(giftPayout()) }], [REDEEM_URL]: answer });
      renderPage();
      await claimTo(GUEST_B);
      await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'queued'));
      expect(screen.queryByTestId('claim-already-collected')).toBeNull();
      expect(screen.queryByTestId('claim-confirm')).toBeNull();
      expect(claims(api)).toBe(1);
    });

  it('and someone else had collected it to another address: says where it goes', async () => {
    mockApi({ [PASS_URL]: [{ body: issued }, { body: redeemed(paid(GUEST_A)) }], [REDEEM_URL]: offline });
    renderPage();
    await claimTo(GUEST_B);
    expect(await screen.findByTestId('claim-already-collected')).toHaveTextContent(`It was paid to ${shortAddress(GUEST_A)}, not to the address you entered here`);
  });

  it('and the server names no address: the page does not say that nothing went to the one entered', async () => {
    mockApi({ [PASS_URL]: [{ body: issued }, { body: redeemed(null, { walletAddress: null }) }], [REDEEM_URL]: offline });
    renderPage();
    await claimTo(GUEST_B);
    expect(await screen.findByTestId('claim-receipt')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Nothing was sent|not to the address/);
  });

  it('and the pass cannot be read: no second claim and no promise, only Check again; the address stays', async () => {
    const api = mockApi({ [PASS_URL]: [{ body: issued }, { status: 502 }, { body: issued }, { body: redeemed(giftPayout()) }], [REDEEM_URL]: [offline, redeemOk()] });
    renderPage();
    await claimTo(GUEST_B);
    await waitFor(() => expect(screen.getByTestId('claim-check')).toBeEnabled());
    expect(screen.getByTestId('claim-error')).toHaveTextContent('The answer did not arrive, so we do not know yet whether this gift was collected.');
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
    expect(screen.getByTestId('wallet-address-input')).toBeDisabled();

    await userEvent.click(screen.getByTestId('claim-check'));
    await waitFor(() => expect(screen.getByTestId('claim-confirm')).toBeEnabled());
    expect(screen.getByTestId('claim-error')).toHaveTextContent('this gift is not collected yet');
    expect(screen.getByTestId('wallet-address-input')).toHaveValue(GUEST_B);
    expect(claims(api), 'looking claims nothing').toBe(1);
    await userEvent.click(screen.getByTestId('claim-confirm'));
    await waitFor(() => expect(screen.getByTestId('claim-success')).toBeInTheDocument());
    expect(claims(api)).toBe(2);
  });

  // The redemption and the read of the pass have a time limit (20 and 15 seconds). A request that runs into it is a
  // lost answer like any other, and a read that runs into it leaves Check again usable: nothing stays switched off.
  it('a claim and then a read of the pass that run into their time limit: Check again works, then the claim', async () => {
    const timedOut = () => { throw new DOMException('The operation timed out.', 'TimeoutError'); };
    const api = mockApi({ [PASS_URL]: [{ body: issued }, timedOut, { body: issued }, { body: redeemed(giftPayout()) }], [REDEEM_URL]: [timedOut, redeemOk()] });
    renderPage();
    await claimTo(GUEST_B);
    await waitFor(() => expect(screen.getByTestId('claim-check')).toBeEnabled());
    expect(screen.getByTestId('claim-error')).toHaveTextContent('The answer did not arrive, so we do not know yet whether this gift was collected.');
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();

    await userEvent.click(screen.getByTestId('claim-check'));
    await waitFor(() => expect(screen.getByTestId('claim-confirm')).toBeEnabled());
    expect(screen.getByTestId('claim-error')).toHaveTextContent('this gift is not collected yet');
    expect(claims(api), 'looking claims nothing').toBe(1);
    await userEvent.click(screen.getByTestId('claim-confirm'));
    await waitFor(() => expect(screen.getByTestId('claim-success')).toBeInTheDocument());
    expect(claims(api)).toBe(2);
  });

  // A second review: "not collected yet" after a lost answer is what one read saw. The claim that got
  // no answer can be booked after that read, so the page says when it looked and keeps the look on offer.
  it('a look that finds the gift not collected is worded as that look, and Check again stays: a claim booked after it shows at the next look, with no second claim', async () => {
    const api = mockApi({ [PASS_URL]: [{ body: issued }, { body: issued }, { body: redeemed(paid()) }], [REDEEM_URL]: offline });
    renderPage();
    await claimTo(GUEST_B);
    await waitFor(() => expect(screen.getByTestId('claim-error')).toHaveTextContent('this gift is not collected yet'));
    expect(screen.getByTestId('claim-error')).toHaveTextContent(
      'That was so at the last look that this page got an answer to: the claim that got no answer may still be booked after that look. Check again looks once more and collects nothing.',
    );
    expect(screen.getByTestId('claim-confirm')).toBeEnabled();
    expect(screen.getByTestId('claim-check')).toBeEnabled();
    expect(claims(api)).toBe(1);

    await userEvent.click(screen.getByTestId('claim-check'));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'));
    expect(screen.queryByTestId('claim-already-collected')).toBeNull();
    expect(screen.queryByTestId('claim-confirm')).toBeNull();
    expect(claims(api), 'looking claims nothing').toBe(1);
  });

  // Another review: the words outlive that look. After a look that failed, "just now" was untrue.
  it('a later look that fails does not make the words about the last answered look untrue', async () => {
    const api = mockApi({ [PASS_URL]: [{ body: issued }, { body: issued }, { status: 502 }, { body: redeemed(paid()) }], [REDEEM_URL]: offline });
    const looks = () => requestsOf(api).filter((r) => r.key === PASS_URL).length;
    renderPage();
    await claimTo(GUEST_B);
    await waitFor(() => expect(screen.getByTestId('claim-error')).toHaveTextContent('this gift is not collected yet'));
    await userEvent.click(screen.getByTestId('claim-check'));
    await waitFor(() => expect(looks()).toBe(3));
    await waitFor(() => expect(screen.getByTestId('claim-check')).toBeEnabled());
    expect(screen.getByTestId('claim-error')).not.toHaveTextContent('just now');
    expect(screen.getByTestId('claim-error')).toHaveTextContent('That was so at the last look that this page got an answer to:');
    await userEvent.click(screen.getByTestId('claim-check'));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'));
    expect(claims(api), 'looking claims nothing').toBe(1);
  });

  it('a named refusal is an answer: its words stay, and the claim is offered again without a look', async () => {
    const api = mockApi({ [PASS_URL]: { body: issued }, [REDEEM_URL]: { status: 503, body: { error: 'horizon_unavailable' } } });
    renderPage();
    await claimTo(GUEST_B);
    expect(await screen.findByTestId('claim-error')).toHaveTextContent('Nothing was claimed');
    expect(screen.getByTestId('claim-confirm')).toBeEnabled();
    expect(requestsOf(api).filter((r) => r.key === PASS_URL)).toHaveLength(1);
  });
});

// First-time-user report, list 2: two tabs claimed one gift to different addresses; the losing tab said "You received 3 XLM".
describe('the tab that lost the claim', () => {
  const lostTo = (winner: string, payout: ClaimPass['payout'] = paid(winner)) => ({
    [PASS_URL]: [{ body: issued }, { body: redeemed(payout, { walletAddress: winner }) }],
    [REDEEM_URL]: { status: 400, body: { error: 'already_redeemed' } },
    [THANKS_GET]: open,
  });

  it('says the gift was already collected and to which address, never "You received", and offers no thank-you', async () => {
    storeReplyKey(TOKEN, KEY); // the winning tab of the same browser stored the key
    const api = mockApi(lostTo(GUEST_A));
    renderPage();
    await claimTo(GUEST_B);
    const notice = await screen.findByTestId('claim-already-collected');
    expect(heading()).toHaveTextContent(/^Gift already collected$/);
    expect(screen.getByRole('button', { name: 'Go to NovaGift' })).toBeVisible();
    expect(notice).toHaveTextContent('This gift was already collected.');
    expect(notice).toHaveTextContent(`It was paid to ${shortAddress(GUEST_A)}, not to the address you entered here (${shortAddress(GUEST_B)}).`);
    expect(notice).toHaveTextContent('Nothing was sent to the address you entered.');
    expect(screen.queryByText(/You received/)).toBeNull();
    expect(screen.queryByTestId('gift-thanks')).toBeNull();
    expect(screen.queryByTestId('claim-success')).toBeNull();
    await settle();
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    expect(thanksCalls(api)).toEqual([]);
    // The receipt is still there, for the address that was really paid.
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent(shortAddress(GUEST_A));
  });

  // Outside review, finding 3: two tabs, one address. An address the server does not name yet is not another address.
  it('and the server does not say yet where the gift goes: the page does not say that nothing was sent to the address entered', async () => {
    mockApi({
      [PASS_URL]: [{ body: issued }, { body: redeemed(null, { walletAddress: null }) }],
      [REDEEM_URL]: { status: 400, body: { error: 'already_redeemed' } },
    });
    renderPage();
    await claimTo(GUEST_B);
    const receipt = await screen.findByTestId('claim-receipt');
    expect(document.body.textContent).not.toMatch(/Nothing was sent|not to the address/);
    expect(screen.queryByTestId('claim-already-collected')).toBeNull();
    // Collected, and no more than that: nothing says that it was this person's claim either.
    expect(heading()).toHaveTextContent(/^Gift on its way$/);
    expect(receipt).toHaveTextContent('The payment of 3 XLM for this gift is queued');
    expect(document.body.textContent).not.toMatch(/You received|You collected|Your claim was accepted/);
    expect(screen.queryByTestId('claim-confirm')).toBeNull();
  });

  it('while the winning payment is still on its way, says where it is going, not that it was paid', async () => {
    mockApi(lostTo(GUEST_A, giftPayout({ destination: GUEST_A })));
    renderPage();
    await claimTo(GUEST_B);
    const notice = await screen.findByTestId('claim-already-collected');
    expect(notice).toHaveTextContent(`It is being paid to ${shortAddress(GUEST_A)}, not to the address you entered here (${shortAddress(GUEST_B)}).`);
    expect(notice).not.toHaveTextContent(/was paid/);
    expect(screen.queryByText(/You received/)).toBeNull();
  });

  // Rewritten for review W1: this tab's own claim was refused, so nothing here shows that it completed the claim,
  // even though it asked for the address that was paid. It gets the ordinary receipt in the neutral wording.
  it('the same address in both tabs is the same claim: the ordinary receipt and the offer, in the neutral wording', async () => {
    storeReplyKey(TOKEN, KEY);
    mockApi(lostTo(GUEST_B));
    renderPage();
    await claimTo(GUEST_B);
    expect(await screen.findByTestId('thanks-open')).toBeVisible();
    expect(screen.queryByTestId('claim-already-collected')).toBeNull();
    expect(screen.getByTestId('thanks-received')).toHaveTextContent(/^This gift was paid: 3 XLM$/);
    expect(screen.queryByText(/You received/)).toBeNull();
  });

  // Outside review, finding 5: the refusal arrived, and the read of the pass that should have shown the receipt did not.
  it('and the pass cannot be read after it: no second claim is offered, only another look, which opens the receipt', async () => {
    const api = mockApi({
      [PASS_URL]: [{ body: { ...issued, newWalletMinAtomic: '30000000', amount: '1' } }, { status: 502 }, { status: 502 }, { body: redeemed(paid()) }],
      [REDEEM_URL]: { status: 400, body: { error: 'already_redeemed' } },
    });
    const claims = () => requestsOf(api).filter((r) => r.key === REDEEM_URL).length;
    renderPage();
    await claimTo(GUEST_B);
    await waitFor(() => expect(requestsOf(api).filter((r) => r.key === PASS_URL)).toHaveLength(2)); // it looked, and could not read
    await settle();
    // Second review: nor does it go on saying what would be paid to the address that was refused.
    const onlyTheRefusal = () => {
      expect(document.body.textContent).not.toMatch(/You are claiming|to be paid to this address|Enter the Stellar address|Expires/);
      expect(document.body.textContent).not.toContain(GUEST_B);
      for (const part of ['wallet-address-input', 'claim-review', 'claim-confirm', 'claim-new-wallet-note']) expect(screen.queryByTestId(part)).toBeNull();
      expect(screen.getByRole('alert')).toBe(screen.getByTestId('claim-error'));
      expect(screen.getByTestId('claim-error').textContent).toBe(
        'This Claim Pass has already been used. This page could not open the receipt just now. Check again: that only looks, it collects nothing.',
      );
      expect(screen.getByTestId('claim-check')).toBeEnabled();
    };
    onlyTheRefusal();

    await userEvent.click(screen.getByTestId('claim-check')); // this look fails too: nothing changes
    await waitFor(() => expect(screen.getByTestId('claim-check')).toBeEnabled());
    onlyTheRefusal();
    await userEvent.click(screen.getByTestId('claim-check'));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'));
    expect(screen.queryByTestId('claim-confirm')).toBeNull();
    expect(claims(), 'looking claims nothing').toBe(1);
  });

  // Review W1: the refusal lives in the tab's memory. After a reload the page must not fall back to "You received".
  it('after a reload the losing tab is not told "You received", even with the winning tab\'s key in the same browser', async () => {
    storeReplyKey(TOKEN, KEY);
    mockApi(lostTo(GUEST_A));
    const before = renderPage();
    await claimTo(GUEST_B);
    await screen.findByTestId('claim-already-collected');
    before.unmount(); // the reload: memory is gone, the browser's storage stays
    mockApi({ [PASS_URL]: { body: redeemed(paid(GUEST_A), { walletAddress: GUEST_A }) }, [THANKS_GET]: open });
    renderPage();
    expect(await screen.findByTestId('thanks-received')).toHaveTextContent(/^This gift was paid: 3 XLM$/);
    expect(heading()).toHaveTextContent(/^This gift was collected$/);
    expect(document.body.textContent).not.toMatch(/You received|Your claim was accepted/);
  });

  it('a second press with the same address is the same claim, also after a reload', async () => {
    storeReplyKey(TOKEN, KEY);
    mockApi(lostTo(GUEST_B));
    const before = renderPage();
    await claimTo(GUEST_B);
    await screen.findByTestId('claim-receipt');
    before.unmount();
    mockApi({ [PASS_URL]: { body: redeemed(paid()) }, [THANKS_GET]: open });
    renderPage();
    await screen.findByTestId('claim-receipt');
    expect(heading()).toHaveTextContent(/^You collected this gift$/);
  });

  // Review W2: the explanation and the receipt under it must say the same thing about the payment.
  it.each([
    ['never signed', giftPayout({ destination: GUEST_A, status: 'failed' }), `Its payment did not go through. It was meant for ${shortAddress(GUEST_A)}, not for the address you entered here (${shortAddress(GUEST_B)}).`, 'Payment did not go through'],
    ['signed, not confirmed', giftPayout({ destination: GUEST_A, status: 'failed', txHash: 'c'.repeat(64) }), `Its payment is not confirmed yet. It goes to ${shortAddress(GUEST_A)}, not to the address you entered here (${shortAddress(GUEST_B)}).`, 'Payment not confirmed yet'],
    ['given up, not confirmed', giftPayout({ destination: GUEST_A, status: 'failed', paymentsTried: { failed: 5, neverArrived: 0 } }), `Its payment is not confirmed yet. It goes to ${shortAddress(GUEST_A)}, not to the address you entered here (${shortAddress(GUEST_B)}).`, 'Payment not confirmed yet'],
  ])('when the winning payment failed (%s), the explanation says so, as the receipt does, and neither speaks of "your wallet"', async (_what, payout, sentence, receiptTitle) => {
    mockApi(lostTo(GUEST_A, payout));
    renderPage();
    await claimTo(GUEST_B);
    const notice = await screen.findByTestId('claim-already-collected');
    expect(notice).toHaveTextContent(sentence);
    expect(notice).not.toHaveTextContent(/is being paid|was paid/);
    const receipt = screen.getByTestId('claim-receipt');
    expect(receipt).toHaveTextContent(receiptTitle);
    expect(receipt).not.toHaveTextContent(/your wallet|sent you this gift/);
    expect(screen.queryByText(/You received/)).toBeNull();
  });
});

// A second review ("409 recovery can still misrepresent collection"): a claim refused because its USDC
// quote had changed left nothing behind that said this tab had tried, so a gift collected meanwhile to another address
// could read as this tab's own, with the winning tab's key in the same browser.
describe('after a claim refused over a changed USDC quote', () => {
  const QUOTES_URL = 'GET /api/qr/payout-options';
  const ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
  const quote = (estimateAtomic: string, minReceiveAtomic: string) => ({
    body: {
      options: [{ asset: 'XLM', available: true }, { asset: 'USDC', available: true, estimateAtomic, minReceiveAtomic }],
      usdc: { code: 'USDC', issuer: ISSUER },
      pricesAreTestnet: true,
    },
  });
  const quotes = [quote('66000000', '65340000'), quote('61234567', '60622221')];
  const quoteChanged = {
    status: 409,
    body: { error: 'usdc_quote_changed', message: 'The USDC quote changed and now promises less than was shown; nothing was claimed', reason: 'quote_changed', estimateAtomic: '61234567', minReceiveAtomic: '60622221' },
  };
  const claims = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key === REDEEM_URL).map((r) => r.body);
  const asked = (shownMinReceiveAtomic: string) => ({ wallet: GUEST_B, receiveAsset: 'USDC', shownMinReceiveAtomic, shownUsdcIssuer: ISSUER });

  async function claimUsdcTo(address: string) {
    const user = userEvent.setup();
    await user.type(await screen.findByTestId('wallet-address-input'), address);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    await user.click(screen.getByTestId('claim-confirm'));
    return user;
  }

  it('a gift collected to another address meanwhile: this tab is told where it was paid, never "You received" or "You collected", also after a reload', async () => {
    storeReplyKey(TOKEN, KEY); // the winning tab of the same browser stored the key
    const api = mockApi({
      [PASS_URL]: [{ body: issued }, { body: redeemed(paid(GUEST_A), { walletAddress: GUEST_A }) }],
      [QUOTES_URL]: quotes,
      [REDEEM_URL]: quoteChanged,
      [THANKS_GET]: open,
    });
    const before = renderPage();
    await claimUsdcTo(GUEST_B);
    const notice = await screen.findByTestId('claim-already-collected');
    expect(heading()).toHaveTextContent(/^Gift already collected$/);
    expect(notice).toHaveTextContent(`It was paid to ${shortAddress(GUEST_A)}, not to the address you entered here (${shortAddress(GUEST_B)}).`);
    expect(notice).toHaveTextContent('Nothing was sent to the address you entered.');
    expect(screen.queryByTestId('claim-confirm')).toBeNull();
    expect(screen.queryByTestId('claim-success')).toBeNull();
    expect(screen.queryByTestId('gift-thanks')).toBeNull();
    expect(document.body.textContent).not.toMatch(/You received|You collected/);
    await settle();
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    expect(thanksCalls(api)).toEqual([]);
    expect(claims(api)).toEqual([asked('65340000')]);
    before.unmount(); // the reload: memory is gone, the browser's storage stays

    mockApi({ [PASS_URL]: { body: redeemed(paid(GUEST_A), { walletAddress: GUEST_A }) }, [THANKS_GET]: open });
    renderPage();
    expect(await screen.findByTestId('thanks-received')).toHaveTextContent(/^This gift was paid: 3 XLM$/);
    expect(heading()).toHaveTextContent(/^This gift was collected$/);
    expect(document.body.textContent).not.toMatch(/You received|You collected/);
  });

  it('a gift that is still there: the same tab confirms again at the new quote, and is the one who collected it, also after a reload', async () => {
    const api = mockApi({
      [PASS_URL]: [{ body: issued }, { body: issued }, { body: redeemed(paid()) }],
      [QUOTES_URL]: quotes,
      [REDEEM_URL]: [quoteChanged, redeemOk({ replyKey: KEY, receiveAsset: 'USDC', minReceiveAtomic: '60622221' })],
      [THANKS_GET]: open,
    });
    const claiming = renderPage();
    const user = await claimUsdcTo(GUEST_B);
    expect(await screen.findByTestId('claim-error')).toHaveTextContent('The USDC quote changed and now promises less than this page showed');
    // The pass was read after the refusal and is still to collect: the claim comes back once the new quote is shown.
    await waitFor(() => expect(screen.getByTestId('claim-confirm')).toBeEnabled(), { timeout: 3000 });
    expect(screen.getByTestId('claim-review')).toHaveTextContent('delivered as USDC: at least 6.0622221 USDC');
    expect(screen.queryByTestId('claim-check')).toBeNull();
    await user.click(screen.getByTestId('claim-confirm'));
    expect(await screen.findByTestId('thanks-received')).toHaveTextContent(/^You received 3 XLM$/);
    expect(heading()).toHaveTextContent(/^Gift received$/);
    expect(screen.getByTestId('claim-success')).toBeInTheDocument();
    expect(screen.queryByTestId('claim-already-collected')).toBeNull();
    expect(claims(api)).toEqual([asked('65340000'), asked('60622221')]);
    claiming.unmount(); // a reload: this browser holds the key the claim was answered with, and nothing says this tab lost

    mockApi({ [PASS_URL]: { body: redeemed(paid()) }, [THANKS_GET]: open });
    renderPage();
    await screen.findByTestId('claim-receipt');
    expect(heading()).toHaveTextContent(/^You collected this gift$/);
    expect(screen.queryByTestId('claim-already-collected')).toBeNull();
  });
});

// Review W1: "You received" is said only where this tab itself completed the claim.
describe('who is told "You received"', () => {
  it('the tab that claimed is; the same tab after a reload, and anyone else who opens the link, is told what was paid instead', async () => {
    mockApi({ [PASS_URL]: [{ body: issued }, { body: redeemed(paid()) }], [REDEEM_URL]: redeemOk({ replyKey: KEY }), [THANKS_GET]: open });
    const claiming = renderPage();
    await claimTo(GUEST_B);
    expect(await screen.findByTestId('thanks-received')).toHaveTextContent(/^You received 3 XLM$/);
    expect(heading()).toHaveTextContent(/^Gift received$/);
    claiming.unmount(); // a reload, or the link forwarded to someone else: no claim in this page's memory

    mockApi({ [PASS_URL]: { body: redeemed(paid()) }, [THANKS_GET]: open });
    const reloaded = renderPage();
    expect(await screen.findByTestId('thanks-received')).toHaveTextContent(/^This gift was paid: 3 XLM$/);
    // Walk round, 3.23: this browser holds the key the claim was answered with, so it is the one that collected.
    expect(heading()).toHaveTextContent(/^You collected this gift$/);
    expect(document.body.textContent).not.toMatch(/You received/);
    expect(await screen.findByTestId('thanks-open')).toBeVisible(); // the browser that collected still has its offer
    reloaded.unmount();

    localStorage.clear(); // someone else's browser
    renderPage();
    expect(await screen.findByTestId('thanks-received')).toHaveTextContent(/^This gift was paid: 3 XLM$/);
    expect(heading()).toHaveTextContent(/^This gift was collected$/);
  });

  it('the browser that collected keeps its heading when the server no longer takes its key', async () => {
    noteReplyRefused(TOKEN);
    mockApi({ [PASS_URL]: { body: redeemed(paid()) } });
    renderPage();
    await screen.findByTestId('claim-receipt');
    expect(heading()).toHaveTextContent(/^You collected this gift$/);
  });

  it.each([
    ['on its way', giftPayout(), 'Gift on its way'],
    ['not gone through', giftPayout({ status: 'failed' }), 'Payment did not go through'],
  ])('a payment %s keeps its own heading there', async (_state, payout, title) => {
    storeReplyKey(TOKEN, KEY);
    mockApi({ [PASS_URL]: { body: redeemed(payout) } });
    renderPage();
    await screen.findByTestId('claim-receipt');
    expect(heading().textContent).toBe(title);
  });

  it('a reopened link with the payment still queued does not say "Your claim was accepted"', async () => {
    mockApi({ [PASS_URL]: { body: redeemed(giftPayout()) } });
    renderPage();
    const receipt = await screen.findByTestId('claim-receipt');
    // The ledger is named once the settings have named it.
    await waitFor(() => expect(receipt).toHaveTextContent('The payment of 3 XLM for this gift is queued and has not reached Stellar yet.'));
    expect(receipt).not.toHaveTextContent(/Your claim/);
  });
});

// First-time-user report D16: the page said "has not reached Stellar yet" about 15 s after the money arrived.
describe('catching up with the payment', () => {
  const lookups = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key === PASS_URL).length;
  // These are about the window the person is using: the quick looks are for the focused window only (review R2;
  // jsdom's document is unfocused unless told otherwise).
  let focus: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });
  afterEach(() => focus.mockRestore());

  it('shows a payment confirmed two seconds after the claim within a few seconds, not fifteen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockApi({ [PASS_URL]: [{ body: issued }, { body: redeemed(giftPayout()) }, { body: redeemed(paid()) }], [REDEEM_URL]: redeemOk() });
    renderPage();
    await claimTo(GUEST_B, userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveTextContent('has not reached Stellar yet'));
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'));
    expect(screen.queryByText(/has not reached Stellar yet/)).toBeNull();
  });

  // A second review: the redemption was acknowledged, the first read after it failed, and the pass in
  // hand still said ISSUED, so nothing looked again and "is being prepared" stayed for good.
  it.each([
    ['fails', { status: 502 }],
    ['runs into its time limit', () => { throw new DOMException('The operation timed out.', 'TimeoutError'); }],
  ])('after an acknowledged claim a first look that %s is not the last: the page looks again by itself and shows the receipt, with one claim sent', async (_how, firstLook) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi({ [PASS_URL]: [{ body: issued }, firstLook, { body: redeemed(paid()) }], [REDEEM_URL]: redeemOk() });
    renderPage();
    await claimTo(GUEST_B, userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
    await waitFor(() => expect(screen.getByTestId('claim-success')).toBeInTheDocument());
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Your claim was accepted. The payment of 3 XLM is being prepared.');
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'));
    expect(lookups(api)).toBe(3);
    expect(requestsOf(api).filter((r) => r.key === REDEEM_URL)).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(lookups(api)).toBe(3); // the pass shows the redemption and its payment is settled: nothing more is asked
  });

  it('does not hammer the server: a payment that stays pending costs no more lookups than the limit allows', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi({ [PASS_URL]: [{ body: issued }, { body: redeemed(giftPayout()) }], [REDEEM_URL]: redeemOk() });
    renderPage();
    await claimTo(GUEST_B, userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
    await screen.findByTestId('claim-success');
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    const firstHalfMinute = lookups(api);
    expect(firstHalfMinute).toBeGreaterThanOrEqual(6); // quick at first
    expect(firstHalfMinute).toBeLessThanOrEqual(11);
    await act(() => vi.advanceTimersByTimeAsync(270_000));
    // The server allows 30 pass lookups per 5 minutes per address; this page stays under it with room for a reload.
    expect(lookups(api)).toBeLessThanOrEqual(26);
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Payment on its way');
  });

  it('a reopened link with a payment still pending looks again within a few seconds, and then slows down', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi({ [PASS_URL]: [{ body: redeemed(giftPayout()) }, { body: redeemed(giftPayout()) }, { body: redeemed(paid()) }] });
    renderPage();
    await screen.findByTestId('claim-receipt');
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'));
    expect(lookups(api)).toBe(3);
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(lookups(api)).toBe(3); // settled: nothing more is asked
  });

  // Outside review, finding 10, on the page of an emailed gift, where the thank-you comes around the receipt once it is paid.
  it.each(['in the tab that claimed it', 'on a reopened link'])('the confirmation is said in the status line that was already there, for a screen reader (%s)', async (where) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const claimed = where === 'in the tab that claimed it';
    mockApi({ [PASS_URL]: [...(claimed ? [{ body: issued }] : []), { body: redeemed(giftPayout()) }, { body: redeemed(paid()) }], [REDEEM_URL]: redeemOk() });
    renderPage();
    if (claimed) await claimTo(GUEST_B, userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveTextContent('has not reached Stellar yet'));
    const line = within(screen.getByTestId('claim-receipt')).getByRole('status');
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'));
    expect(line, 'the same line, not a new one').toBeInTheDocument();
    expect(line).toHaveTextContent(/^Paid: 3 XLM$/);
  });

  // Outside review, finding 4: reloaded right after the collection, before the server names the payment.
  it('a reopened link whose payment is not named yet looks again too: it shows the payment once there is one, and then its confirmation', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi({ [PASS_URL]: [{ body: redeemed(null) }, { body: redeemed(giftPayout()) }, { body: redeemed(paid()) }] });
    renderPage();
    expect(await screen.findByTestId('claim-receipt')).toHaveTextContent('Payment on its way');
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'));
    expect(lookups(api)).toBe(3);
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(lookups(api)).toBe(3); // settled: nothing more is asked
  });

  it('so a tab whose claim was refused is told where the gift goes as soon as the server names that address', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockApi({
      [PASS_URL]: [{ body: issued }, { body: redeemed(null, { walletAddress: null }) }, { body: redeemed(giftPayout({ destination: GUEST_A })) }],
      [REDEEM_URL]: { status: 400, body: { error: 'already_redeemed' } },
    });
    renderPage();
    await claimTo(GUEST_B, userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
    await screen.findByTestId('claim-receipt');
    expect(screen.queryByTestId('claim-already-collected')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(await screen.findByTestId('claim-already-collected')).toHaveTextContent(
      `It is being paid to ${shortAddress(GUEST_A)}, not to the address you entered here (${shortAddress(GUEST_B)}). Nothing was sent to the address you entered.`,
    );
  });

  it('and when no payment is ever named it keeps to the allowance, stops after ten minutes and says how to look again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi({ [PASS_URL]: { body: redeemed(null) } });
    renderPage();
    const receipt = await screen.findByTestId('claim-receipt');
    await waitFor(() => expect(receipt).toHaveTextContent('This page checks Stellar for the confirmation.'));
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(lookups(api)).toBeGreaterThan(5); // what it says it does
    expect(lookups(api)).toBeLessThanOrEqual(20);
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000));
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('this page has stopped checking. Open the link from your email again later to see the receipt');
    const atStop = lookups(api);
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(lookups(api)).toBe(atStop);
  });

  it('waits as long as the server asks after a 429 instead of asking again at once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi({
      [PASS_URL]: [{ body: redeemed(giftPayout()) }, { status: 429, body: { error: 'rate_limited' }, headers: { 'Retry-After': '60' } }, { body: redeemed(paid()) }],
    });
    renderPage();
    await screen.findByTestId('claim-receipt');
    await act(() => vi.advanceTimersByTimeAsync(5_000)); // the second look is refused
    expect(lookups(api)).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(50_000));
    expect(lookups(api)).toBe(2); // still waiting, and the receipt is still on the page
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Payment on its way');
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'));
  });
});

// Review R2: two visible windows on one queued gift each ran the quick looks and together passed the allowance of
// 30 pass lookups per five minutes per address; and a reload forgot a refusal the server had just given.
describe('the receipt asks no more than its share (review R2)', () => {
  const lookups = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key === PASS_URL).length;
  const pending = { body: redeemed(giftPayout()) };
  let focus: ReturnType<typeof vi.spyOn>;
  const setFocus = (focused: boolean) => {
    focus.mockReturnValue(focused);
    act(() => void window.dispatchEvent(new Event(focused ? 'focus' : 'blur')));
  };
  beforeEach(() => {
    focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => focus.mockRestore());

  it('a window that is open but not in use looks once a minute, not every few seconds', async () => {
    const api = mockApi({ [PASS_URL]: pending });
    renderPage();
    await screen.findByTestId('claim-receipt');
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(lookups(api), 'no quick looks in an unfocused window').toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(lookups(api)).toBe(2);
  });

  it('the window in use and one more window stay inside 30 lookups in five minutes together', async () => {
    const first = mockApi({ [PASS_URL]: pending });
    const other = renderPage(); // the second window, never focused
    await screen.findByTestId('claim-receipt');
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    const unfocused = lookups(first);
    other.unmount();
    focus.mockReturnValue(true);
    const second = mockApi({ [PASS_URL]: [{ body: issued }, pending], [REDEEM_URL]: redeemOk() });
    renderPage(); // the window the guest claims in
    await claimTo(GUEST_B, userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
    await screen.findByTestId('claim-success');
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(unfocused).toBeLessThanOrEqual(6);
    expect(lookups(second) + unfocused, 'both windows, five minutes').toBeLessThanOrEqual(30);
  });

  it('a window that comes into use looks at the pace of a window in use, and goes back to once a minute when it is left', async () => {
    const api = mockApi({ [PASS_URL]: pending });
    renderPage();
    await screen.findByTestId('claim-receipt');
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(lookups(api)).toBe(1);
    setFocus(true); // 20 seconds in, the quick looks are over: the pace of a window in use is one look every 20 seconds
    await act(() => vi.advanceTimersByTimeAsync(21_000));
    expect(lookups(api), 'the pace of a window in use').toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(lookups(api)).toBe(3);
    setFocus(false);
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(lookups(api), 'back to once a minute').toBe(3);
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    expect(lookups(api)).toBe(4);
  });

  it('a refusal is honoured across a reload: nothing is asked before the time the server named, the page says it is waiting, then it opens by itself', async () => {
    focus.mockReturnValue(true);
    const api = mockApi({
      [PASS_URL]: [pending, { status: 429, body: { error: 'rate_limited' }, headers: { 'Retry-After': '120' } }, { body: redeemed(paid()) }],
    });
    const before = renderPage();
    await screen.findByTestId('claim-receipt');
    await act(() => vi.advanceTimersByTimeAsync(5_000)); // the second look is refused for two minutes
    expect(lookups(api)).toBe(2);
    before.unmount(); // the guest reloads

    renderPage();
    expect(await screen.findByTestId('claim-held')).toHaveTextContent('It opens this link by itself at');
    await act(() => vi.advanceTimersByTimeAsync(100_000));
    expect(lookups(api), 'the reload asked nothing while the refusal stands').toBe(2);
    expect(screen.queryByTestId('claim-error')).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'));
    expect(lookups(api)).toBe(3);
    expect(screen.queryByTestId('claim-held')).not.toBeInTheDocument();
  });

  it('the stored deadline names the link by a digest only, and a deadline hours away (a clock set back) is not believed beyond ten minutes', async () => {
    const api = mockApi({ [PASS_URL]: { body: redeemed(paid()) } });
    const digest = Object.keys(localStorage).find((k) => k.startsWith('novagift.pass.wait.'));
    expect(digest).toBeUndefined();
    // What an earlier visit, with a clock that was later set back, could have left behind.
    const { sha256Hex } = await import('@/api/thanks.api');
    localStorage.setItem(`novagift.pass.wait.${sha256Hex(`novagift pass v1:${TOKEN}`)}`, String(Date.now() + 5 * 3_600_000));
    renderPage();
    expect(await screen.findByTestId('claim-held')).toBeInTheDocument();
    expect(Object.keys(localStorage).join(' ')).not.toContain(TOKEN);
    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000 + 1_000));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toBeInTheDocument());
    expect(lookups(api)).toBe(1);
  });
});

// Review T3: two gift links opened in one tab (two emails, the back button). The route's page is the same component
// for both, so whatever it remembers must be tied to the link it was remembered for.
describe('going from one gift link to another in the same tab', () => {
  const OTHER = 'tok456';
  const OTHER_KEY = 'beef'.repeat(16);
  const otherPaid = confirmedPayout({ id: 'job_other', kind: 'GIFT', destination: GUEST_A });
  const otherPass: ClaimPass = { ...redeemed(otherPaid, { walletAddress: GUEST_A }), senderName: 'Carol', projectName: 'Gift for dan@example.test' };
  const renderBoth = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <ToastProvider>
            <MemoryRouter initialEntries={[`/claim-pass/${TOKEN}`]}>
              <Link to={`/claim-pass/${OTHER}`}>the other email</Link>
              <Link to={`/claim-pass/${TOKEN}`}>the first email</Link>
              <Routes>
                <Route path="/claim-pass/:token" element={<ClaimPassPage />} />
                <Route path="/create" element={<h1>Create a gift</h1>} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    );
  };

  it('the button on a confirmed receipt opens the gift builder at /create', async () => {
    mockApi({ [PASS_URL]: { body: redeemed(paid()) } });
    renderBoth();
    await userEvent.click(await screen.findByRole('button', { name: 'Create a gift of your own' }));
    expect(heading()).toHaveTextContent(/^Create a gift$/);
  });

  it('a claim made on the first link is not carried to the second: no "You received", no claim success there', async () => {
    storeReplyKey(OTHER, OTHER_KEY);
    mockApi({
      [PASS_URL]: [{ body: issued }, { body: redeemed(paid()) }],
      [REDEEM_URL]: redeemOk({ replyKey: KEY }),
      [THANKS_GET]: open,
      [`GET /api/qr/passes/${OTHER}`]: { body: otherPass },
      'GET /api/thanks/gifts/job_other': { body: { senderName: 'Carol', reply: null } },
    });
    renderBoth();
    await claimTo(GUEST_B);
    expect(await screen.findByTestId('thanks-received')).toHaveTextContent(/^You received 3 XLM$/);

    fireEvent.click(screen.getByRole('link', { name: 'the other email' }));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveTextContent(shortAddress(GUEST_A)));
    expect(screen.getByTestId('thanks-received')).toHaveTextContent(/^This gift was paid: 3 XLM$/);
    expect(heading()).toHaveTextContent(/^You collected this gift$/); // earlier, in this browser: it holds that link's key
    expect(screen.queryByTestId('claim-success')).toBeNull();
    expect(document.body.textContent).not.toMatch(/You received/);
  });

  it('a note being written for the first gift is not shown, kept or sendable on the second', async () => {
    storeReplyKey(TOKEN, KEY);
    storeReplyKey(OTHER, OTHER_KEY);
    const api = mockApi({
      [PASS_URL]: { body: redeemed(paid()) },
      [THANKS_GET]: open,
      [`GET /api/qr/passes/${OTHER}`]: { body: otherPass },
      'GET /api/thanks/gifts/job_other': { body: { senderName: 'Carol', reply: null } },
    });
    renderBoth();
    // Both receipts have been seen in this tab, so both are in the request cache: going between them paints at once.
    await screen.findByTestId('thanks-open');
    fireEvent.click(screen.getByRole('link', { name: 'the other email' }));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveTextContent(shortAddress(GUEST_A)));
    fireEvent.click(screen.getByRole('link', { name: 'the first email' }));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveTextContent(shortAddress(GUEST_B)));
    fireEvent.click(await screen.findByTestId('thanks-open'));
    fireEvent.click(screen.getByRole('button', { name: 'Write my own' }));
    fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'Only for Alice' } });

    fireEvent.click(screen.getByRole('link', { name: 'the other email' }));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveTextContent(shortAddress(GUEST_A)));
    // The second gift starts from its own offer: no card open, and nothing of the first note in it once opened.
    expect(screen.queryByTestId('thanks-compose')).toBeNull();
    expect(screen.getByTestId('gift-thanks').textContent).not.toContain('Alice');
    fireEvent.click(await screen.findByTestId('thanks-open'));
    expect(screen.getByTestId('thanks-compose')).toHaveTextContent('Send a thank-you to Carol');
    expect(screen.queryByTestId('thanks-note')).toBeNull(); // "Write my own" is not pre-chosen
    expect(screen.getByTestId('thanks-send')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Write my own' }));
    expect(screen.getByTestId('thanks-note')).toHaveValue('');
    expect(requestsOf(api).filter((r) => r.key.startsWith('POST'))).toEqual([]);
  });

  // Review A12: the request cache names the pass by a digest, never by the credential in the link.
  it('keeps the email credential out of the request cache key', async () => {
    mockApi({ [PASS_URL]: { body: redeemed(paid()) } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <ToastProvider>
            <MemoryRouter initialEntries={[`/claim-pass/${TOKEN}`]}>
              <Routes>
                <Route path="/claim-pass/:token" element={<ClaimPassPage />} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    );
    await screen.findByTestId('claim-receipt');
    const keys = client.getQueryCache().getAll().map((query) => JSON.stringify(query.queryKey));
    expect(keys.some((key) => key.includes('claim-pass'))).toBe(true);
    for (const key of keys) expect(key).not.toContain(TOKEN);
  });
});
