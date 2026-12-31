import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, fireEvent, waitFor, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ClaimPass } from '@/api/guest.api';
import { renderRoute } from '@/test/renderRoute';
import { confirmedPayout, GUEST_A, GUEST_B, makePayout, mockApi, requestsOf } from '@/test/apiMocks';
import { shortAddress } from '@/lib/stellarAddress';
import { formatDateTime } from '@/lib/formatTime';
import { messageForError } from '@/api/errorMessages';
import { ClaimPassPage } from './ClaimPassPage';

vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({}) } }));

const PASS_URL = 'GET /api/qr/passes/tok123';
const REDEEM_URL = 'POST /api/qr/passes/tok123/redeem';

const issuedPass: ClaimPass = {
  status: 'ISSUED',
  amount: '3',
  assetCode: 'XLM',
  projectName: 'Volunteer Night',
  expiresAt: '2026-12-31T00:00:00.000Z',
  walletAddress: null,
  canRedeem: true,
  windowMessage: '',
};

/** The read-only receipt the API returns for a redeemed pass link. */
const receiptView = (payout: ClaimPass['payout']): ClaimPass => ({
  status: 'REDEEMED',
  amount: '3',
  assetCode: 'XLM',
  eventName: 'Volunteer Night',
  walletAddress: GUEST_B,
  payout,
});

const renderPage = () => renderRoute(<ClaimPassPage />, { path: '/claim-pass/:token', url: '/claim-pass/tok123' });

/** A USDC quote for the gift, and the refusal of a claim made on a quote that promises less by now. */
const QUOTES_URL = 'GET /api/qr/payout-options';
const USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const quote = (estimateAtomic: string, minReceiveAtomic: string) => ({
  body: {
    options: [{ asset: 'XLM', available: true }, { asset: 'USDC', available: true, estimateAtomic, minReceiveAtomic }],
    usdc: { code: 'USDC', issuer: USDC_ISSUER },
    pricesAreTestnet: true,
  },
});
const QUOTE_CHANGED = {
  status: 409,
  body: {
    error: 'usdc_quote_changed', message: 'The USDC quote changed and now promises less than was shown; nothing was claimed',
    reason: 'quote_changed', estimateAtomic: '61234567', minReceiveAtomic: '60622221',
  },
};
const QUOTE_CHANGED_TEXT =
  'The USDC quote changed and now promises less than this page showed, so this attempt claimed nothing. The summary below shows what you can confirm now.';

describe('ClaimPassPage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([false, true])('keeps Nova@Nine on the saved spot page (receipt %s)', async receipt => {
    const pass = receipt ? receiptView(confirmedPayout({ kind: 'PASS', destination: GUEST_B })) : issuedPass;
    mockApi({ [PASS_URL]: { body: { ...pass, kind: 'PASS', projectName: 'Nova@Nine', eventName: undefined } } });
    renderPage();
    expect(await screen.findByText(receipt ? 'From Nova@Nine' : 'You saved a spot at Nova@Nine.')).toBeVisible();
  });

  it('shows the receipt, not an error, when a redeemed pass is reopened', async () => {
    mockApi({ [PASS_URL]: { body: receiptView(confirmedPayout({ kind: 'PASS', destination: GUEST_B })) } });
    renderPage();
    const receipt = await screen.findByTestId('claim-receipt');
    expect(receipt).toHaveAttribute('data-status', 'confirmed');
    expect(receipt).toHaveTextContent('b'.repeat(64));
    // Anyone with the link can reopen it: the wallet is shortened (Docker review).
    expect(receipt).toHaveTextContent(shortAddress(GUEST_B));
    expect(receipt).not.toHaveTextContent(GUEST_B);
    expect(screen.queryByTestId('claim-error')).not.toBeInTheDocument();
  });

  it('says the payment is on its way while the payout is queued', async () => {
    mockApi({ [PASS_URL]: { body: receiptView(makePayout({ kind: 'PASS', destination: GUEST_B })) } });
    renderPage();
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Payment on its way'));
  });

  it('redeems to the typed address after showing it, then shows the receipt', async () => {
    const api = mockApi({
      [PASS_URL]: [{ body: issuedPass }, { body: receiptView(makePayout({ kind: 'PASS', destination: GUEST_B })) }],
      [REDEEM_URL]: { body: { success: true, amount: '3', assetCode: 'XLM' } },
    });
    const user = userEvent.setup();
    renderPage();

    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_B);
    expect(screen.getByTestId('wallet-address-input')).toHaveValue(GUEST_B);
    expect(screen.getByText('You are claiming').parentElement).toHaveTextContent(GUEST_B);
    await user.click(screen.getByTestId('claim-confirm'));

    await waitFor(() => expect(screen.getByTestId('claim-success')).toBeInTheDocument());
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Payment on its way');
    expect(requestsOf(api).find((r) => r.key === REDEEM_URL)?.body).toEqual({ wallet: GUEST_B });
  });

  it('a double tap on confirm redeems the pass once', async () => {
    const api = mockApi({
      [PASS_URL]: [{ body: issuedPass }, { body: receiptView(makePayout({ kind: 'PASS', destination: GUEST_B })) }],
      [REDEEM_URL]: { body: { success: true, amount: '3', assetCode: 'XLM' } },
    });
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_B);
    await user.dblClick(screen.getByTestId('claim-confirm'));
    await waitFor(() => expect(screen.getByTestId('claim-success')).toBeInTheDocument());
    expect(requestsOf(api).filter((r) => r.key === REDEEM_URL)).toHaveLength(1);
  });

  it('reloads to the receipt when the pass turns out to be redeemed already', async () => {
    mockApi({
      [PASS_URL]: [{ body: issuedPass }, { body: receiptView(confirmedPayout({ kind: 'PASS', destination: GUEST_B })) }],
      [REDEEM_URL]: { status: 400, body: { error: 'token_used' } },
    });
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_B);
    await user.click(screen.getByTestId('claim-confirm'));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'));
  });

  it("words a STANDARD project's gift as a gift from the project, not a saved spot", async () => {
    mockApi({ [PASS_URL]: { body: { ...issuedPass, kind: 'GIFT', projectName: 'Team Thanks' } } });
    renderPage();
    expect(await screen.findByText('Team Thanks sent you a gift.')).toBeInTheDocument();
    expect(screen.queryByText(/saved a spot/)).not.toBeInTheDocument();
    expect(screen.getByTestId('wallet-address-input')).toBeInTheDocument();
  });

  it('words a saved spot as a saved spot', async () => {
    mockApi({ [PASS_URL]: { body: issuedPass } });
    renderPage();
    expect(await screen.findByText('You saved a spot at Volunteer Night.')).toBeInTheDocument();
  });

  it('says an expired gift expired', async () => {
    const past = new Date(Date.now() - 24 * 60 * 60_000).toISOString(); // its expiry has really passed
    mockApi({ [PASS_URL]: { body: { ...issuedPass, kind: 'GIFT', projectName: 'Team Thanks', status: 'EXPIRED', expiresAt: past } } });
    renderPage();
    expect(await screen.findByText('Gift expired')).toBeInTheDocument();
    expect(screen.getByText(/This gift from Team Thanks expired on/)).toBeInTheDocument();
  });

  // Round 4, C1b follow-up: a spot the host released ends before its expiry time.
  it('a saved spot released by the host (ended before its expiry) says the Claim Pass has ended, with no date', async () => {
    const ahead = new Date(Date.now() + 3 * 24 * 60 * 60_000).toISOString();
    mockApi({ [PASS_URL]: { body: { ...issuedPass, status: 'EXPIRED', expiresAt: ahead, endedEarly: true } } });
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Pass ended' })).toBeInTheDocument();
    expect(screen.getByText('This Claim Pass has ended.')).toBeInTheDocument();
    expect(screen.queryByText(/expired/i)).not.toBeInTheDocument();
  });

  // Regression fix: the server's clock decides (endedEarly), never this device's clock. The rig moves the server's
  // clock forward while the browser's stays put, and a guest's phone clock can be wrong.
  it.each([
    ['false', false],
    ['missing (an older server)', undefined],
  ])('a pass the server says expired (endedEarly %s) reads expired with its date, though this device is still before the expiry', async (_case, endedEarly) => {
    const ahead = new Date(Date.now() + 3 * 24 * 60 * 60_000).toISOString(); // the device clock is behind the server's
    mockApi({ [PASS_URL]: { body: { ...issuedPass, status: 'EXPIRED', expiresAt: ahead, ...(endedEarly === undefined ? {} : { endedEarly }) } } });
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Pass expired' })).toBeInTheDocument();
    expect(screen.getByText(/This Claim Pass expired on/)).toBeInTheDocument();
    expect(screen.queryByText(/has ended/)).not.toBeInTheDocument();
  });

  it('an emailed gift the server says expired reads Gift expired, though this device is still before the expiry', async () => {
    const ahead = new Date(Date.now() + 3 * 24 * 60 * 60_000).toISOString();
    mockApi({ [PASS_URL]: { body: { ...issuedPass, kind: 'GIFT', projectName: 'Team Thanks', status: 'EXPIRED', expiresAt: ahead, endedEarly: false } } });
    renderPage();
    expect(await screen.findByText('Gift expired')).toBeInTheDocument();
    expect(screen.getByText(/This gift from Team Thanks expired on/)).toBeInTheDocument();
  });

  it('a pass the server says ended early reads ended, though this device is already past the expiry', async () => {
    const past = new Date(Date.now() - 24 * 60 * 60_000).toISOString(); // the device clock is ahead of the server's
    mockApi({ [PASS_URL]: { body: { ...issuedPass, status: 'EXPIRED', expiresAt: past, endedEarly: true } } });
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Pass ended' })).toBeInTheDocument();
    expect(screen.getByText('This Claim Pass has ended.')).toBeInTheDocument();
  });

  it('a saved spot whose expiry has really passed keeps the sentence with its date', async () => {
    const past = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    mockApi({ [PASS_URL]: { body: { ...issuedPass, status: 'EXPIRED', expiresAt: past } } });
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Pass expired' })).toBeInTheDocument();
    expect(screen.getByText(/This Claim Pass expired on/)).toBeInTheDocument();
  });

  it('a changed USDC quote redeems nothing: the page says so, keeps USDC chosen and shows the new minimum', async () => {
    const api = mockApi({
      [PASS_URL]: { body: issuedPass },
      [QUOTES_URL]: [quote('66000000', '65340000'), quote('61234567', '60622221')],
      [REDEEM_URL]: QUOTE_CHANGED,
    });
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_B);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    await user.click(screen.getByTestId('claim-confirm'));
    expect(await screen.findByTestId('claim-error')).toHaveTextContent(
      'The USDC quote changed and now promises less than this page showed, so this attempt claimed nothing. The summary below shows what you can confirm now.',
    );
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
    expect(screen.getByTestId('claim-usdc-requoting')).toBeInTheDocument();
    await waitFor(
      () => expect(screen.getByTestId('receive-estimate')).toHaveTextContent('about 6.1234567 USDC, at least 6.0622221 USDC'),
      { timeout: 3000 },
    );
    expect(screen.getByTestId('receive-asset-usdc')).toBeChecked();
    expect(screen.getByTestId('claim-review')).toHaveTextContent('delivered as USDC: at least 6.0622221 USDC');
    expect(requestsOf(api).filter((r) => r.key === REDEEM_URL).map((r) => r.body)).toEqual([
      { wallet: GUEST_B, receiveAsset: 'USDC', shownMinReceiveAtomic: '65340000', shownUsdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
    ]);
  });

  // Outside review, finding 8: what a refused USDC claim says is about the choice it refused.
  it('a refused USDC claim says "XLM is selected" only while that is so: with another address and USDC chosen again it is gone, and a later answer has its own words', async () => {
    const refused = { status: 400, body: { error: 'usdc_trustline_required', reason: 'no_trustline' } };
    const api = mockApi({
      [PASS_URL]: { body: issuedPass },
      [QUOTES_URL]: quote('66000000', '65340000'),
      [REDEEM_URL]: [refused, refused, { status: 503, body: { error: 'horizon_unavailable' } }],
    });
    const user = userEvent.setup();
    renderPage();
    const field = await screen.findByTestId('wallet-address-input');
    await user.type(field, GUEST_B);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    await user.click(screen.getByTestId('claim-confirm'));
    const refusal = 'Your wallet cannot receive USDC right now: it needs a USDC trustline. Nothing was claimed: XLM is selected, so you can confirm again.';
    expect(await screen.findByTestId('claim-error')).toHaveTextContent(refusal);
    expect(await screen.findByTestId('receive-asset-xlm')).toBeChecked();
    expect(screen.getByTestId('claim-error')).toHaveTextContent(refusal); // true, so it stays

    await user.clear(field);
    await user.type(field, GUEST_A);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    expect(screen.getByTestId('claim-confirm')).toHaveTextContent(/^Claim 3 XLM as USDC$/);
    expect(document.body.textContent).not.toContain('XLM is selected');
    expect(screen.queryByTestId('claim-error')).not.toBeInTheDocument();

    // The same refusal once more, for this address: it is said again, and goes when USDC is chosen again.
    await user.click(screen.getByTestId('claim-confirm'));
    expect(await screen.findByTestId('claim-error')).toHaveTextContent(refusal);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    expect(screen.queryByTestId('claim-error')).not.toBeInTheDocument();
    // Another refusal is not about the asset: it is said, and stays while the guest changes the address.
    await user.click(screen.getByTestId('claim-confirm'));
    expect(await screen.findByTestId('claim-error')).toHaveTextContent('The Stellar network could not be reached');
    await user.clear(field);
    expect(screen.getByTestId('claim-error')).toHaveTextContent('The Stellar network could not be reached');
    expect(requestsOf(api).filter((r) => r.key === REDEEM_URL)).toHaveLength(3);
  });

  it('redeems as USDC when chosen, sending receiveAsset', async () => {
    const api = mockApi({
      [PASS_URL]: [{ body: issuedPass }, { body: receiptView(makePayout({ kind: 'PASS', destination: GUEST_B, requestedAsset: 'USDC', minReceiveAtomic: '65340000' })) }],
      'GET /api/qr/payout-options': {
        body: {
          options: [{ asset: 'XLM', available: true }, { asset: 'USDC', available: true, estimateAtomic: '66000000', minReceiveAtomic: '65340000' }],
          usdc: { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
          pricesAreTestnet: true,
        },
      },
      [REDEEM_URL]: { body: { success: true, amount: '3', assetCode: 'XLM', receiveAsset: 'USDC', minReceiveAtomic: '65340000' } },
    });
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_B);
    const usdcChoice = await screen.findByTestId('receive-asset-usdc');
    // The button says what a press does: the gift as it is, until the guest chooses USDC.
    expect(screen.getByTestId('claim-confirm')).toHaveTextContent(/^Claim 3 XLM$/);
    await user.click(usdcChoice);
    expect(screen.getByTestId('claim-confirm')).toHaveTextContent(/^Claim 3 XLM as USDC$/);
    await user.click(screen.getByTestId('claim-confirm'));
    expect(await screen.findByTestId('receipt-usdc-pending')).toHaveTextContent('at least 6.534 USDC');
    expect(requestsOf(api).find((r) => r.key === REDEEM_URL)?.body).toEqual({ wallet: GUEST_B, receiveAsset: 'USDC', shownMinReceiveAtomic: '65340000', shownUsdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' });
    // The quote is for this gift, named by its link token (the API no longer quotes free amounts).
    const quote = api.mock.calls.map(([url]) => String(url)).find((url) => url.includes('/api/qr/payout-options'))!;
    expect(new URL(quote, 'http://localhost').searchParams.get('token')).toBe('tok123');
    expect(quote).not.toContain('amountAtomic');
  });

  it('explains an expired link in plain words', async () => {
    mockApi({ [PASS_URL]: { status: 400, body: { error: 'token_expired', message: 'This link has expired' } } });
    renderPage();
    expect(await screen.findByTestId('claim-error')).toHaveTextContent('This link has expired.');
  });

  it('shows the window message once when the pass cannot be redeemed yet', async () => {
    mockApi({ [PASS_URL]: { body: { ...issuedPass, canRedeem: false, windowMessage: 'Redemption opens after event ends.' } } });
    renderPage();
    expect(await screen.findAllByText('Redemption opens after event ends.')).toHaveLength(1);
  });

  // Outside review, finding 6: the page of a saved spot stays open until the gift can be collected.
  describe('a saved spot that opens while the page is open', () => {
    const lookups = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key === PASS_URL).length;
    const waitingPass = (opensInMs: number): ClaimPass => ({
      ...issuedPass, canRedeem: false, windowMessage: 'Redemption opens after event ends.', opensAt: new Date(Date.now() + opensInMs).toISOString(),
    });
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.spyOn(document, 'hasFocus').mockReturnValue(true); // the window in use
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.mocked(document.hasFocus).mockRestore();
    });

    it('is looked at when that time comes, and the claim appears by itself; nothing is asked before', async () => {
      const api = mockApi({ [PASS_URL]: [{ body: waitingPass(2 * 3_600_000) }, { body: issuedPass }] });
      renderPage();
      expect(await screen.findByTestId('pass-opens')).toHaveTextContent('Until then it is held for you.');
      expect(screen.getByTestId('pass-opens')).not.toHaveTextContent('This page does not show it as open yet');
      await act(() => vi.advanceTimersByTimeAsync(2 * 3_600_000 - 5_000));
      expect(lookups(api), 'nothing is asked while it is closed').toBe(1);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(await screen.findByTestId('wallet-address-input')).toBeEnabled();
      expect(screen.queryByTestId('pass-opens')).not.toBeInTheDocument();
      expect(lookups(api)).toBe(2);
      await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
      expect(lookups(api), 'open: nothing more is asked').toBe(2);
    });

    it('that cannot be read then, or is not open yet by the server: the page says so, offers Check again, and looks on at the pace of a receipt until ten minutes have passed', async () => {
      const closed = waitingPass(60_000);
      const api = mockApi({ [PASS_URL]: [{ body: closed }, { status: 502 }, { body: closed }] });
      renderPage();
      await screen.findByTestId('pass-opens');
      await act(() => vi.advanceTimersByTimeAsync(63_000));
      expect(lookups(api)).toBe(2);
      expect(screen.getByTestId('claim-check')).toBeEnabled();
      expect(screen.getByTestId('pass-opens')).toHaveTextContent('This page does not show it as open yet. Check again: that only looks, it collects nothing.');
      expect(screen.queryByTestId('wallet-address-input')).not.toBeInTheDocument();

      await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
      const inFiveMinutes = lookups(api);
      expect(inFiveMinutes, 'it looks again by itself').toBeGreaterThan(5);
      expect(inFiveMinutes, 'within the allowance of 30 looks in five minutes, with room for reloads').toBeLessThanOrEqual(20);
      await act(() => vi.advanceTimersByTimeAsync(6 * 60_000));
      const atStop = lookups(api);
      await act(() => vi.advanceTimersByTimeAsync(30 * 60_000));
      expect(lookups(api), 'then it stops').toBe(atStop);

      mockApi({ [PASS_URL]: { body: issuedPass } });
      fireEvent.click(screen.getByTestId('claim-check'));
      expect(await screen.findByTestId('wallet-address-input')).toBeEnabled();
    });

    it('is looked at when the guest comes back to a page that was in the background at that time', async () => {
      const api = mockApi({ [PASS_URL]: [{ body: waitingPass(60_000) }, { body: issuedPass }] });
      const visibility = vi.spyOn(document, 'visibilityState', 'get');
      const shown = (visible: boolean) => {
        visibility.mockReturnValue(visible ? 'visible' : 'hidden');
        act(() => void document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
      };
      renderPage();
      await screen.findByTestId('pass-opens');
      shown(false);
      await act(() => vi.advanceTimersByTimeAsync(3_600_000));
      expect(lookups(api), 'nothing is asked in the background').toBe(1);
      shown(true);
      expect(await screen.findByTestId('wallet-address-input')).toBeEnabled();
      expect(lookups(api)).toBe(2);
      visibility.mockRestore();
    });

    // Second review: the page's own looks and its "not open yet" go by this device's clock, which can be wrong.
    it('on a device whose clock is two hours slow: Check again is there all the time, and the press that finds it open shows the claim', async () => {
      const closed = waitingPass(2 * 3_600_000 + 10 * 60_000); // in ten minutes, by the server's clock
      const api = mockApi({ [PASS_URL]: [{ body: closed }, { body: closed }, { body: issuedPass }] });
      renderPage();
      expect(await screen.findByTestId('pass-opens')).toHaveTextContent('Until then it is held for you.');
      expect(screen.getByTestId('claim-check')).toBeEnabled();
      fireEvent.click(screen.getByTestId('claim-check')); // too early by any clock: the page stays as it was
      await waitFor(() => expect(lookups(api)).toBe(2));
      await waitFor(() => expect(screen.getByTestId('claim-check')).toBeEnabled());
      expect(screen.getByTestId('pass-opens')).not.toHaveTextContent('This page does not show it as open yet');

      await act(() => vi.advanceTimersByTimeAsync(20 * 60_000));
      expect(lookups(api), 'nothing is asked without a press').toBe(2);
      fireEvent.click(screen.getByTestId('claim-check'));
      expect(await screen.findByTestId('wallet-address-input')).toBeEnabled();
      expect(screen.queryByTestId('pass-opens')).not.toBeInTheDocument();
      expect(screen.queryByTestId('claim-check')).not.toBeInTheDocument();
      expect(lookups(api)).toBe(3);
    });

    it('that opens in more days than a timer can count is not asked about before', async () => {
      const api = mockApi({ [PASS_URL]: { body: waitingPass(40 * 86_400_000) } });
      renderPage();
      await screen.findByTestId('pass-opens');
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(lookups(api)).toBe(1);
    });
  });

  it('gives the time and zone of an expiry within 48 hours', async () => {
    const soon = new Date(Date.now() + 30 * 60_000).toISOString();
    mockApi({ [PASS_URL]: { body: { ...issuedPass, expiresAt: soon } } });
    renderPage();
    expect(await screen.findByText('Expires:')).toBeInTheDocument();
    expect(screen.getByText('Expires:').parentElement).toHaveTextContent(/\d{1,2}:\d{2}\s?(AM|PM)/);
  });

  it('gives the time and zone of an expiry days away too: the link stops at that moment, not at the end of that day', async () => {
    const at = new Date(Date.now() + 5 * 86_400_000).toISOString();
    mockApi({ [PASS_URL]: { body: { ...issuedPass, expiresAt: at } } });
    renderPage();
    expect((await screen.findByText('Expires:')).parentElement!.textContent).toBe('Expires: ' + formatDateTime(at));
  });

  it('explains that a gift below the new-wallet minimum cannot open a brand-new wallet', async () => {
    mockApi({ [PASS_URL]: { body: { ...issuedPass, amount: '1', newWalletMinAtomic: '30000000' } } });
    renderPage();
    expect(await screen.findByTestId('claim-new-wallet-note')).toHaveTextContent(
      'This gift is 1 XLM. A brand-new Stellar wallet needs at least 3 XLM to open',
    );
  });
});

describe('ClaimPassPage: the server refuses NovaGift\'s own payout address', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('drops "Address looks good." and the payment summary for the refused address', async () => {
    mockApi({
      [PASS_URL]: { body: issuedPass },
      [REDEEM_URL]: { status: 400, body: { error: 'destination_is_distribution', message: 'refused' } },
    });
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_B);
    await user.click(screen.getByTestId('claim-confirm'));
    expect(await screen.findByTestId('claim-error')).toHaveTextContent(messageForError('destination_is_distribution', 400, 'refused'));
    expect(screen.queryByText('Address looks good.')).not.toBeInTheDocument();
    expect(screen.queryByTestId('claim-review')).not.toBeInTheDocument();
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
  });
});

// A second review ("409 recovery can still misrepresent collection"): the cached pass still said ISSUED
// after the refusal, so a quick new quote put Confirm back before anything had looked at the gift again.
describe('ClaimPassPage: after a refused USDC quote the claim is offered again only once the pass has been read', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });
  const offline = () => { throw new TypeError('Failed to fetch'); };
  const redeems = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key === REDEEM_URL).map((r) => r.body);
  const first = { wallet: GUEST_B, receiveAsset: 'USDC', shownMinReceiveAtomic: '65340000', shownUsdcIssuer: USDC_ISSUER };

  it.each([['fails (502)', { status: 502 }], ['cannot be reached', offline]])(
    'a read of the pass that %s offers no claim, also once the new quote is there; the refusal keeps its own words; Check again brings the claim back at the new quote',
    async (_how, failedRead) => {
      const api = mockApi({
        [PASS_URL]: [
          { body: issuedPass },
          failedRead,
          { body: issuedPass },
          { body: receiptView(makePayout({ kind: 'PASS', destination: GUEST_B, requestedAsset: 'USDC', minReceiveAtomic: '60622221' })) },
        ],
        [QUOTES_URL]: [quote('66000000', '65340000'), quote('61234567', '60622221')],
        [REDEEM_URL]: [QUOTE_CHANGED, { body: { success: true, amount: '3', assetCode: 'XLM', receiveAsset: 'USDC', minReceiveAtomic: '60622221' } }],
      });
      const user = userEvent.setup();
      renderPage();
      await user.type(await screen.findByTestId('wallet-address-input'), GUEST_B);
      await user.click(await screen.findByTestId('receive-asset-usdc'));
      await user.click(screen.getByTestId('claim-confirm'));

      // The read after the refusal failed: nothing has looked at the gift since, so only another look is offered.
      await waitFor(() => expect(screen.getByTestId('claim-check')).toBeEnabled());
      expect(screen.getByTestId('claim-confirm')).toBeDisabled();
      expect(screen.getByTestId('claim-error')).toHaveTextContent(QUOTE_CHANGED_TEXT);
      expect(screen.getByTestId('claim-error')).toHaveTextContent(
        'This page could not check the gift again just now, so it does not offer the claim yet. Check again: that only looks, it collects nothing.',
      );
      expect(screen.getByTestId('claim-error')).not.toHaveTextContent('The answer did not arrive');
      expect(redeems(api)).toEqual([first]);
      // The new quote arriving is not a look at the gift: still nothing to confirm.
      await waitFor(() => expect(screen.getByTestId('receive-estimate')).toHaveTextContent('about 6.1234567 USDC, at least 6.0622221 USDC'), { timeout: 3000 });
      expect(screen.getByTestId('claim-confirm')).toBeDisabled();
      expect(screen.getByTestId('claim-check')).toBeEnabled();

      await user.click(screen.getByTestId('claim-check'));
      await waitFor(() => expect(screen.getByTestId('claim-confirm')).toBeEnabled());
      expect(screen.getByTestId('receive-asset-usdc')).toBeChecked();
      expect(screen.getByTestId('claim-review')).toHaveTextContent('delivered as USDC: at least 6.0622221 USDC');
      expect(screen.getByTestId('claim-error')).toHaveTextContent(QUOTE_CHANGED_TEXT);
      expect(screen.getByTestId('claim-error')).not.toHaveTextContent('could not check the gift again');
      expect(screen.queryByTestId('claim-check')).not.toBeInTheDocument();
      expect(redeems(api), 'looking claims nothing').toEqual([first]);

      await user.click(screen.getByTestId('claim-confirm'));
      await waitFor(() => expect(screen.getByTestId('claim-success')).toBeInTheDocument());
      expect(redeems(api)).toEqual([first, { ...first, shownMinReceiveAtomic: '60622221' }]);
    },
  );
});
