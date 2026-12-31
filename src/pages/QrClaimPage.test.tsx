import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderRoute } from '@/test/renderRoute';
import { confirmedPayout, GUEST_A, GUEST_B, makePayout, makeTicket, mockApi, onLedger, requestsOf } from '@/test/apiMocks';
import { shortAddress } from '@/lib/stellarAddress';
import { messageForError } from '@/api/errorMessages';
import { QrClaimPage } from './QrClaimPage';

const wallet = vi.hoisted(() => ({
  state: {
    walletType: undefined as string | undefined,
    // The real store always says who is connected; the address step now watches it (review A4).
    connected: false,
    publicKey: null as string | null,
    restore: async () => ({ connected: false, publicKey: '' }),
    connect: async () => ({ connected: false, publicKey: '', outcome: 'cancelled' as const }),
  },
}));
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => wallet.state } }));

const TICKET_URL = 'GET /api/qr/TICKET1';

const renderPage = (code = 'TICKET1') => renderRoute(<QrClaimPage />, { path: '/qr-claim', url: `/qr-claim?code=${code}` });

// Each example opens a fresh ticket on a different guest's device.
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe('QrClaimPage', () => {
  beforeEach(() => {
    wallet.state.walletType = undefined;
    wallet.state.connected = false;
    wallet.state.publicKey = null;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('opening the ticket only reads it: nothing is reserved or paid', async () => {
    const api = mockApi({ [TICKET_URL]: { body: makeTicket() } });
    renderPage();
    expect(await screen.findByTestId('claim-amount')).toHaveTextContent('3 XLM');
    expect(screen.getByTestId('claim-confirm')).toBeVisible();
    expect(requestsOf(api).map((r) => r.key)).toEqual([TICKET_URL]);
  });

  it('shows the reservation before asking an eligible guest for a wallet', async () => {
    const api = mockApi({ [TICKET_URL]: { body: makeTicket() } });
    renderPage();
    const save = await screen.findByTestId('save-my-spot');
    expect(save).toBeVisible();
    expect(save.compareDocumentPosition(screen.getByTestId('wallet-address-input')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(requestsOf(api).map((r) => r.key)).toEqual([TICKET_URL]);
  });

  it('does not offer a new reservation in the grace period', async () => {
    mockApi({ [TICKET_URL]: { body: makeTicket({ windowStatus: 'grace' }) } });
    renderPage();
    expect(await screen.findByTestId('wallet-address-input')).toBeEnabled();
    expect(screen.queryByTestId('save-my-spot')).not.toBeInTheDocument();
  });

  it('explains the browser-only demo wallet before a disconnected guest presses the button', async () => {
    vi.stubEnv('VITE_DEV_WALLET', 'true');
    vi.stubEnv('VITE_NETWORK', 'testnet');
    const api = mockApi({ [TICKET_URL]: { body: makeTicket() } });
    renderPage();
    const connect = await screen.findByRole('button', { name: 'Use my connected wallet' });
    expect(connect).toHaveAccessibleDescription(/temporary test wallet stored only in this browser/);
    expect(screen.getByText(/temporary test wallet stored only in this browser/)).toBeVisible();
    expect(screen.getByTestId('wallet-address-input')).toHaveValue('');
    expect(requestsOf(api).map((r) => r.key)).toEqual([TICKET_URL]);
  });

  it('omits the temporary wallet hint when the demo wallet is off', async () => {
    vi.stubEnv('VITE_DEV_WALLET', 'false');
    mockApi({ [TICKET_URL]: { body: makeTicket() } });
    renderPage();
    expect(await screen.findByRole('button', { name: 'Use my connected wallet' })).toBeVisible();
    expect(screen.queryByText(/temporary test wallet/)).not.toBeInTheDocument();
  });

  it('typing an address one character at a time stays on the entry step', async () => {
    mockApi({ [TICKET_URL]: { body: makeTicket() } });
    const user = userEvent.setup();
    renderPage();
    const input = await screen.findByTestId('wallet-address-input');

    await user.type(input, GUEST_A.slice(0, 1));
    expect(screen.getByTestId('wallet-address-input')).toHaveValue('G');
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();

    await user.type(input, GUEST_A.slice(1, 30));
    expect(screen.getByTestId('wallet-address-input')).toHaveValue(GUEST_A.slice(0, 30));
    expect(screen.getByText(/you have 30/)).toBeInTheDocument();
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();

    await user.type(input, GUEST_A.slice(30));
    expect(screen.getByTestId('wallet-address-input')).toHaveValue(GUEST_A);
    expect(screen.getByTestId('claim-confirm')).toBeEnabled();
  });

  it('keeps confirm disabled for an address with a bad checksum', async () => {
    mockApi({ [TICKET_URL]: { body: makeTicket() } });
    const user = userEvent.setup();
    renderPage();
    const typo = GUEST_A.slice(0, 55) + (GUEST_A.endsWith('A') ? 'B' : 'A');
    await user.type(await screen.findByTestId('wallet-address-input'), typo);
    expect(screen.getByText(/not a valid Stellar address/)).toBeInTheDocument();
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
  });

  it('shows the exact destination and amount, claims once, then shows the payout hash', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const used = (payout: ReturnType<typeof makePayout>) => ({ body: makeTicket({ active: false, status: 'USED', payout }) });
    const api = mockApi({
      [TICKET_URL]: [{ body: makeTicket() }, used(makePayout()), used(confirmedPayout())],
      'POST /api/qr/claim': { body: { success: true, amount: '3', assetCode: 'XLM' } },
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();

    await user.type(await screen.findByTestId('wallet-address-input'), `  ${GUEST_A.toLowerCase()} `);
    expect(screen.getByText('You are claiming').parentElement).toHaveTextContent(`3 XLMdelivered as XLMto be paid to this address${GUEST_A}`);
    await user.dblClick(screen.getByTestId('claim-confirm'));

    expect(await screen.findByTestId('claim-success')).toBeInTheDocument();
    expect(await screen.findByText('Payment on its way')).toBeInTheDocument();
    const claims = requestsOf(api).filter((r) => r.key === 'POST /api/qr/claim');
    expect(claims).toEqual([{ key: 'POST /api/qr/claim', body: { code: 'TICKET1', wallet: GUEST_A } }]);

    await act(() => vi.advanceTimersByTimeAsync(4100));
    const receipt = await screen.findByText(/Paid: 3 XLM/);
    expect(receipt.parentElement).toHaveTextContent('b'.repeat(64));
    expect(screen.getByRole('link', { name: 'View on Stellar Expert' })).toHaveAttribute(
      'href',
      `https://stellar.expert/explorer/testnet/tx/${'b'.repeat(64)}`,
    );
  });

  it('slows down, then stops checking a payout that stays queued and says how to check later', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi({ [TICKET_URL]: { body: makeTicket({ active: false, status: 'USED', payout: makePayout() }) } });
    renderPage();
    await screen.findByTestId('ticket-used');
    const lookups = () => requestsOf(api).filter((r) => r.key === TICKET_URL).length;

    await act(() => vi.advanceTimersByTimeAsync(60_000));
    const firstMinute = lookups();
    expect(firstMinute).toBeGreaterThanOrEqual(14); // every 4 s
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(lookups() - firstMinute).toBeLessThanOrEqual(5); // every 15 s
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('This page checks Stellar for the confirmation.');

    await act(() => vi.advanceTimersByTimeAsync(9 * 60_000));
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent(/stopped checking\. Open this ticket link again later/);
    const atStop = lookups();
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(lookups()).toBe(atStop);
  });

  it('sends receiveAsset only when the guest chose USDC, and shows the promised minimum', async () => {
    const usdcOptions = {
      body: {
        options: [{ asset: 'XLM', available: true }, { asset: 'USDC', available: true, estimateAtomic: '66123456', minReceiveAtomic: '65462221' }],
        usdc: { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
        pricesAreTestnet: true,
      },
    };
    const api = mockApi({
      [TICKET_URL]: [{ body: makeTicket() }, { body: makeTicket({ active: false, status: 'USED', payout: makePayout({ requestedAsset: 'USDC', minReceiveAtomic: '65462221' }) }) }],
      'GET /api/qr/payout-options': usdcOptions,
      'POST /api/qr/claim': { body: { success: true, amount: '3', assetCode: 'XLM', receiveAsset: 'USDC', minReceiveAtomic: '65462221' } },
    });
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    const usdcChoice = await screen.findByTestId('receive-asset-usdc');
    // The button says what a press does: the gift as it is, until the guest chooses USDC.
    expect(screen.getByTestId('claim-confirm')).toHaveTextContent(/^Claim 3 XLM$/);
    await user.click(usdcChoice);
    expect(screen.getByTestId('claim-confirm')).toHaveTextContent(/^Claim 3 XLM as USDC$/);
    await user.click(screen.getByTestId('claim-confirm'));

    expect(await screen.findByTestId('receipt-usdc-pending')).toHaveTextContent(
      'the conversion happens when the payment is sent, and if it goes through you get at least 6.5462221 USDC',
    );
    // The minimum the page showed goes with the choice; the receipt shows the one the server fixed.
    expect(requestsOf(api).find((r) => r.key === 'POST /api/qr/claim')?.body).toEqual({
      code: 'TICKET1', wallet: GUEST_A, receiveAsset: 'USDC', shownMinReceiveAtomic: '65462221', shownUsdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    });
  });

  // Ruling of 29 December 2026, 1:44 AM. The server takes a claim only at the minimum shown or a higher one, and stores its own
  // (server/src/routes/qr.ts, receiveTerms); the worker signs the stored one (payout-assets.ts, planUsdcPayout).
  it('a quote that promises more by the time of the claim: from the answer on, the page names the stored minimum', async () => {
    const api = mockApi({
      [TICKET_URL]: [
        { body: makeTicket() },
        { body: makeTicket({ active: false, status: 'USED', payout: makePayout({ requestedAsset: 'USDC', minReceiveAtomic: '66000000' }) }) },
      ],
      'GET /api/qr/payout-options': {
        body: {
          options: [{ asset: 'XLM', available: true }, { asset: 'USDC', available: true, estimateAtomic: '66123456', minReceiveAtomic: '65462221' }],
          usdc: { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
          pricesAreTestnet: true,
        },
      },
      'POST /api/qr/claim': { body: { success: true, amount: '3', assetCode: 'XLM', receiveAsset: 'USDC', minReceiveAtomic: '66000000' } },
    });
    // The ticket is read again after the claim: that answer is held back, so that the page stands on the claim's own answer first.
    let readAgain: () => void = () => {};
    const held = new Promise<void>((resolve) => (readAgain = resolve));
    vi.stubGlobal('fetch', async (...asked: Parameters<typeof api>) => {
      const claimed = requestsOf(api).some((r) => r.key === 'POST /api/qr/claim');
      if (claimed && String(asked[0]).includes('/api/qr/TICKET1')) await held;
      return api(...asked);
    });
    /** Every "at least" on the page. */
    const limits = () => [...new Set([...(document.body.textContent ?? '').matchAll(/at least ([\d.]+) USDC/g)].map(([, usdc]) => usdc))];
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    expect(limits(), 'the choice and the review').toEqual(['6.5462221']);
    expect(screen.getByTestId('claim-review')).toHaveTextContent('The minimum is fixed when you confirm and shown on your receipt.');
    await user.click(screen.getByTestId('claim-confirm'));
    expect(await screen.findByTestId('receipt-usdc-pending')).toBeVisible();
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('The payment of 3 XLM is being prepared');
    expect(limits(), "what was stored, by the claim's own answer").toEqual(['6.6']);
    readAgain();
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveTextContent('The payment of 3 XLM is queued'));
    expect(limits(), 'what was stored, by the ticket as it was read again').toEqual(['6.6']);
    expect(requestsOf(api).find((r) => r.key === 'POST /api/qr/claim')?.body).toMatchObject({ shownMinReceiveAtomic: '65462221' });
  });

  it('a refused USDC quote speaks for this attempt only: the ticket is read again, and a ticket used meanwhile is shown as used', async () => {
    const api = mockApi({
      // Read once on opening; read again after the refusal, when another tab has claimed it meanwhile.
      [TICKET_URL]: [{ body: makeTicket() }, { body: makeTicket({ active: false, status: 'USED', payout: confirmedPayout() }) }],
      'GET /api/qr/payout-options': {
        body: {
          options: [{ asset: 'XLM', available: true }, { asset: 'USDC', available: true, estimateAtomic: '66123456', minReceiveAtomic: '65462221' }],
          usdc: { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
          pricesAreTestnet: true,
        },
      },
      'POST /api/qr/claim': {
        status: 409,
        body: { error: 'usdc_quote_changed', message: 'The USDC quote changed', reason: 'quote_changed', estimateAtomic: '61234567', minReceiveAtomic: '60622221' },
      },
    });
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    await user.click(screen.getByTestId('claim-confirm'));

    // The page does not go on offering a gift that is gone: no form, no second confirmation.
    expect(await screen.findByTestId('ticket-used')).toBeInTheDocument();
    expect(screen.queryByTestId('claim-confirm')).not.toBeInTheDocument();
    expect(requestsOf(api).filter((r) => r.key === 'POST /api/qr/claim')).toHaveLength(1);
    expect(requestsOf(api).filter((r) => r.key === TICKET_URL).length).toBeGreaterThanOrEqual(2);
  });

  it('a changed USDC issuer is said as that, not as a lower price, and the new issuer is named in full before anything can be confirmed', async () => {
    const SHOWN = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    const offer = (issuer: string) => ({
      body: {
        options: [{ asset: 'XLM', available: true }, { asset: 'USDC', available: true, estimateAtomic: '66123456', minReceiveAtomic: '65462221' }],
        usdc: { code: 'USDC', issuer },
        pricesAreTestnet: true,
      },
    });
    const api = mockApi({
      [TICKET_URL]: { body: makeTicket() },
      'GET /api/qr/payout-options': [offer(SHOWN), offer(GUEST_B)],
      'POST /api/qr/claim': [
        // An issuer refusal carries no figures: there is no quote yet for the other asset.
        { status: 409, body: { error: 'usdc_quote_changed', message: 'The USDC on offer is not the one that was shown; this attempt claimed nothing', reason: 'issuer_changed' } },
        { body: { success: true, amount: '3', assetCode: 'XLM', receiveAsset: 'USDC', minReceiveAtomic: '65462221' } },
      ],
    });
    const claims = () => requestsOf(api).filter((r) => r.key === 'POST /api/qr/claim');
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    expect(screen.getByTestId('claim-usdc-issuer')).toHaveTextContent(SHOWN);
    await user.click(screen.getByTestId('claim-confirm'));

    // The sentence promises nothing that is not on screen: it is the same, and true, while the quote is being asked
    // again (no issuer shown, the button off) and after the other USDC is on offer.
    const SENTENCE = 'The USDC issuer changed. This attempt claimed nothing. Review the available options before confirming again.';
    const said = await screen.findByTestId('claim-error');
    expect(said.textContent).toBe(SENTENCE);
    expect(screen.getByTestId('claim-usdc-requoting')).toBeInTheDocument();
    expect(screen.queryByTestId('claim-usdc-issuer')).not.toBeInTheDocument();
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
    await waitFor(() => expect(screen.getByTestId('claim-usdc-issuer')).toHaveTextContent(GUEST_B), { timeout: 3000 });
    expect(screen.getByTestId('claim-error').textContent).toBe(SENTENCE);
    await waitFor(() => expect(screen.getByTestId('claim-confirm')).toBeEnabled());
    await user.click(screen.getByTestId('claim-confirm'));
    await waitFor(() => expect(claims()).toHaveLength(2));
    expect(claims().map((r) => r.body.shownUsdcIssuer)).toEqual([SHOWN, GUEST_B]);
  });

  it('after a refused USDC quote another confirmation is offered only once the ticket has been read again: a failed read leaves Check again', async () => {
    const quote = (estimateAtomic: string, minReceiveAtomic: string) => ({
      body: {
        options: [{ asset: 'XLM', available: true }, { asset: 'USDC', available: true, estimateAtomic, minReceiveAtomic }],
        usdc: { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
        pricesAreTestnet: true,
      },
    });
    const api = mockApi({
      // Opened; read again after the refusal, which fails; read again on "Check again", which succeeds.
      [TICKET_URL]: [{ body: makeTicket() }, { status: 502, body: { error: 'bad_gateway', message: 'Bad gateway' } }, { body: makeTicket() }],
      'GET /api/qr/payout-options': [quote('66123456', '65462221'), quote('61234567', '60622221')],
      'POST /api/qr/claim': [
        { status: 409, body: { error: 'usdc_quote_changed', message: 'The USDC quote changed', reason: 'quote_changed', estimateAtomic: '61234567', minReceiveAtomic: '60622221' } },
        { body: { success: true, amount: '3', assetCode: 'XLM', receiveAsset: 'USDC', minReceiveAtomic: '60622221' } },
      ],
    });
    const claims = () => requestsOf(api).filter((r) => r.key === 'POST /api/qr/claim');
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    await user.click(screen.getByTestId('claim-confirm'));

    // The ticket could not be read after the refusal: the page offers a look, not a claim.
    expect(await screen.findByTestId('claim-check')).toBeEnabled();
    expect(screen.getByTestId('claim-recheck-note')).toHaveTextContent('that only looks, it claims nothing');
    // The new quote arrives meanwhile, and the button still stays off.
    await waitFor(
      () => expect(screen.getByTestId('receive-estimate')).toHaveTextContent('about 6.1234567 USDC, at least 6.0622221 USDC'),
      { timeout: 3000 },
    );
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
    expect(claims()).toHaveLength(1);

    await user.click(screen.getByTestId('claim-check'));
    await waitFor(() => expect(screen.getByTestId('claim-confirm')).toBeEnabled());
    expect(screen.queryByTestId('claim-check')).not.toBeInTheDocument();
    expect(claims()).toHaveLength(1); // looking claimed nothing
    await user.click(screen.getByTestId('claim-confirm'));
    await waitFor(() => expect(claims()).toHaveLength(2));
    expect(claims()[1].body).toEqual({
      code: 'TICKET1', wallet: GUEST_A, receiveAsset: 'USDC', shownMinReceiveAtomic: '60622221', shownUsdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    });
  });

  it('a USDC quote that fell since the page showed it claims nothing: the page says so, keeps USDC chosen, shows the new minimum and asks again', async () => {
    const quote = (estimateAtomic: string, minReceiveAtomic: string) => ({
      body: {
        options: [{ asset: 'XLM', available: true }, { asset: 'USDC', available: true, estimateAtomic, minReceiveAtomic }],
        usdc: { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
        pricesAreTestnet: true,
      },
    });
    const api = mockApi({
      [TICKET_URL]: { body: makeTicket() },
      'GET /api/qr/payout-options': [quote('66123456', '65462221'), quote('61234567', '60622221')],
      'POST /api/qr/claim': [
        {
          status: 409,
          body: {
            error: 'usdc_quote_changed', message: 'The USDC quote changed and now promises less than was shown; nothing was claimed',
            reason: 'quote_changed', estimateAtomic: '61234567', minReceiveAtomic: '60622221',
          },
        },
        { body: { success: true, amount: '3', assetCode: 'XLM', receiveAsset: 'USDC', minReceiveAtomic: '60622221' } },
      ],
    });
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    await user.click(screen.getByTestId('claim-confirm'));

    expect(await screen.findByTestId('claim-error')).toHaveTextContent(
      'The USDC quote changed and now promises less than this page showed, so this attempt claimed nothing. The summary below shows what you can confirm now.',
    );
    // While the quote is asked again the button is off and the summary says so: a second tap sends nothing.
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
    expect(screen.getByTestId('claim-usdc-requoting')).toBeInTheDocument();
    // One claim was sent, with the minimum the page had shown; nothing is sent again without a new confirmation.
    expect(requestsOf(api).filter((r) => r.key === 'POST /api/qr/claim').map((r) => r.body)).toEqual([
      { code: 'TICKET1', wallet: GUEST_A, receiveAsset: 'USDC', shownMinReceiveAtomic: '65462221', shownUsdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
    ]);
    // Still the entry step, with the quote asked for again. USDC stays chosen (XLM was never selected for the guest),
    // and the review shows the new minimum before the button can be used again.
    await waitFor(
      () => expect(screen.getByTestId('receive-estimate')).toHaveTextContent('about 6.1234567 USDC, at least 6.0622221 USDC'),
      { timeout: 3000 },
    );
    expect(screen.getByTestId('receive-asset-usdc')).toBeChecked();
    expect(screen.getByTestId('claim-review')).toHaveTextContent('delivered as USDC: at least 6.0622221 USDC');
    expect(screen.queryByTestId('claim-success')).not.toBeInTheDocument();
    // The second confirmation is for the minimum now shown.
    await user.click(screen.getByTestId('claim-confirm'));
    await waitFor(() =>
      expect(requestsOf(api).filter((r) => r.key === 'POST /api/qr/claim').map((r) => r.body)).toEqual([
        { code: 'TICKET1', wallet: GUEST_A, receiveAsset: 'USDC', shownMinReceiveAtomic: '65462221', shownUsdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
        { code: 'TICKET1', wallet: GUEST_A, receiveAsset: 'USDC', shownMinReceiveAtomic: '60622221', shownUsdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
      ]),
    );
  });

  it('claims XLM without a receiveAsset field', async () => {
    const api = mockApi({
      [TICKET_URL]: { body: makeTicket() },
      'GET /api/qr/payout-options': { status: 503, body: { error: 'unavailable' } },
      'POST /api/qr/claim': { body: { success: true, amount: '3', assetCode: 'XLM' } },
    });
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    await user.click(screen.getByTestId('claim-confirm'));
    await screen.findByTestId('claim-success');
    expect(requestsOf(api).find((r) => r.key === 'POST /api/qr/claim')?.body).toEqual({ code: 'TICKET1', wallet: GUEST_A });
  });

  it.each([
    [400, 'usdc_trustline_required', 'no_trustline', 'it needs a USDC trustline. Nothing was claimed'],
    [400, 'usdc_trustline_required', 'line_full', "Your wallet's USDC limit does not leave enough room for the USDC quoted. Nothing was claimed"],
    [503, 'usdc_unavailable', 'no_path', 'no way to convert this gift to USDC right now. Nothing was claimed'],
    [503, 'usdc_unavailable', 'unavailable', 'USDC cannot be priced right now. Nothing was claimed'],
    [503, 'usdc_unavailable', undefined, 'USDC is not available at the moment'],
  ])('returns to the chooser with XLM selected after %i %s (%s), with nothing claimed', async (status, error, reason, message) => {
    const usdcOptions = {
      body: {
        options: [{ asset: 'XLM', available: true }, { asset: 'USDC', available: true, estimateAtomic: '66123456', minReceiveAtomic: '65462221' }],
        usdc: { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
        pricesAreTestnet: true,
      },
    };
    mockApi({
      [TICKET_URL]: { body: makeTicket() },
      'GET /api/qr/payout-options': usdcOptions,
      'POST /api/qr/claim': { status, body: { error, reason } },
    });
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    await user.click(screen.getByTestId('claim-confirm'));

    expect(await screen.findByTestId('claim-error')).toHaveTextContent(message);
    expect(await screen.findByTestId('receive-asset-xlm')).toBeChecked();
    expect(screen.getByTestId('claim-confirm')).toBeEnabled();
    expect(screen.queryByTestId('claim-success')).not.toBeInTheDocument();
  });

  // Outside review, finding 8, on the ticket's form.
  it('what a refused USDC claim said ("XLM is selected") is gone once the guest enters another address and chooses USDC', async () => {
    mockApi({
      [TICKET_URL]: { body: makeTicket() },
      'GET /api/qr/payout-options': {
        body: {
          options: [{ asset: 'XLM', available: true }, { asset: 'USDC', available: true, estimateAtomic: '66123456', minReceiveAtomic: '65462221' }],
          usdc: { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
          pricesAreTestnet: true,
        },
      },
      'POST /api/qr/claim': { status: 400, body: { error: 'usdc_trustline_required', reason: 'no_trustline' } },
    });
    const user = userEvent.setup();
    renderPage();
    const field = await screen.findByTestId('wallet-address-input');
    await user.type(field, GUEST_A);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    await user.click(screen.getByTestId('claim-confirm'));
    expect(await screen.findByTestId('claim-error')).toHaveTextContent('XLM is selected, so you can confirm again.');

    await user.clear(field);
    await user.type(field, GUEST_B);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    expect(screen.getByTestId('claim-confirm')).toHaveTextContent(/^Claim 3 XLM as USDC$/);
    expect(document.body.textContent).not.toContain('XLM is selected');
    expect(screen.queryByTestId('claim-error')).not.toBeInTheDocument();
  });

  it('tells a third guest the ticket is held for someone else', async () => {
    mockApi({ [TICKET_URL]: { body: makeTicket({ active: false, status: 'RESERVED', reserved: true }) } });
    renderPage();
    expect(await screen.findByTestId('ticket-reserved')).toHaveTextContent(/saved their spot/);
    expect(screen.queryByTestId('claim-confirm')).not.toBeInTheDocument();
  });

  it('shows the receipt on a repeat scan of a used ticket', async () => {
    mockApi({ [TICKET_URL]: { body: makeTicket({ active: false, status: 'USED', payout: confirmedPayout() }) } });
    renderPage();
    expect(await screen.findByTestId('ticket-used')).toBeInTheDocument();
    expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('b'.repeat(64));
    // Anyone who opens a used ticket sees the receiving wallet shortened (Docker review).
    const payoutTo = confirmedPayout().destination;
    expect(screen.getByTestId('receipt-address')).toHaveTextContent(shortAddress(payoutTo));
    expect(screen.getByTestId('claim-receipt')).not.toHaveTextContent(payoutTo);
  });

  // Outside review, finding 10: a screen reader hears what changes inside a status line that is already on the page.
  it.each([
    ['confirmed', confirmedPayout(), /^Paid: 3 XLM$/],
    ['not gone through', makePayout({ status: 'failed' }), /^Payment did not go through$/],
  ])('a used ticket whose payment is %s while the page is open: the status line that was there says it', async (_how, payout, said) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const used = (now: ReturnType<typeof makePayout>) => ({ body: makeTicket({ active: false, status: 'USED', payout: now }) });
    mockApi({ [TICKET_URL]: [used(makePayout()), used(payout)] });
    renderPage();
    const line = within(await screen.findByTestId('claim-receipt')).getByRole('status');
    await act(() => vi.advanceTimersByTimeAsync(4_100));
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', payout.status));
    expect(line, 'the same line, not a new one').toBeInTheDocument();
    expect(line).toHaveTextContent(said);
    expect(within(screen.getByTestId('claim-receipt')).getAllByRole('status')).toEqual([line]);
  });

  it.each([['simulated', true], ['testnet', false]] as const)('a saved spot on %s: whether it says that the email stays on this computer: %s', async (network, said) => {
    const api = mockApi({ ...onLedger(network), [TICKET_URL]: { body: makeTicket() }, 'POST /api/qr/passes/issue': { body: { success: true } } });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByTestId('save-my-spot'));
    await user.type(screen.getByTestId('save-my-spot-email'), 'b@example.com');
    await user.click(screen.getByTestId('save-my-spot-submit'));
    expect(await screen.findByTestId('spot-saved')).toHaveTextContent('A Claim Pass was sent to b@example.com');
    await waitFor(() => expect(api.mock.calls.some(([url]) => String(url).endsWith('/api/qr/settings'))).toBe(true));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryAllByText('This is the local simulation: its emails stay in an inbox on the computer that runs it.')).toHaveLength(said ? 1 : 0);
  });

  it('Save My Spot sends the scanned code with the email, and the proof of the opened ticket', async () => {
    const api = mockApi({
      [TICKET_URL]: { body: makeTicket({ ticketProof: 'opened-proof' }) },
      'POST /api/qr/passes/issue': { body: { success: true } },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByTestId('save-my-spot'));
    await user.type(screen.getByTestId('save-my-spot-email'), 'b@example.com');
    await user.click(screen.getByTestId('save-my-spot-submit'));

    expect(await screen.findByTestId('spot-saved')).toHaveTextContent('b@example.com');
    expect(requestsOf(api).find((r) => r.key === 'POST /api/qr/passes/issue')?.body).toEqual({
      projectId: 'proj_1',
      code: 'TICKET1',
      email: 'b@example.com',
    });
    const saved = api.mock.calls.find(([input]) => String(input).includes('/api/qr/passes/issue'));
    expect(new Headers(saved?.[1]?.headers).get('X-Ticket-Proof')).toBe('opened-proof');
  });

  // Outside review, finding 9: "held for you" was true when the spot was saved.
  describe('Save My Spot, and the guest comes back to this page later', () => {
    const reserved = { body: makeTicket({ active: false, status: 'RESERVED', reserved: true }) };
    const reads = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key === TICKET_URL).length;
    const away = async (ms: number) => {
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      await act(() => vi.advanceTimersByTimeAsync(ms));
      hidden.mockRestore();
      // A browser says it twice when a tab comes back: shown, and in use.
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      act(() => void window.dispatchEvent(new Event('focus')));
      await act(() => vi.advanceTimersByTimeAsync(50));
    };
    async function saveSpot(after: Parameters<typeof mockApi>[0][string]) {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const api = mockApi({ [TICKET_URL]: [{ body: makeTicket() }, ...[after].flat()], 'POST /api/qr/passes/issue': { body: { success: true } } });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      renderPage();
      await user.click(await screen.findByTestId('save-my-spot'));
      await user.type(screen.getByTestId('save-my-spot-email'), 'b@example.com');
      await user.click(screen.getByTestId('save-my-spot-submit'));
      expect(await screen.findByTestId('spot-saved')).toHaveTextContent('This ticket is now held for you.');
      return api;
    }

    it('collected from the email meanwhile: the ticket is read once and shown as used, with its payment', async () => {
      const api = await saveSpot({ body: makeTicket({ active: false, status: 'USED', payout: confirmedPayout() }) });
      expect(reads(api), 'saving a spot reads nothing').toBe(1);
      await away(120_000);
      expect(reads(api)).toBe(2);
      expect(screen.queryByTestId('spot-saved')).not.toBeInTheDocument();
      expect(document.body.textContent).not.toContain('held for you');
      expect(screen.getByTestId('ticket-used')).toHaveTextContent('This ticket was already claimed.');
      expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    });

    it('still held: the confirmation stays; released since: the ticket can be claimed again, and is not called held for this guest any more', async () => {
      const api = await saveSpot([reserved, { body: makeTicket() }, reserved]);
      await away(60_000);
      expect(reads(api)).toBe(2);
      expect(screen.getByTestId('spot-saved')).toHaveTextContent('This ticket is now held for you.');
      await away(1_000);
      expect(reads(api), 'a guest who switches to and fro does not ask each time').toBe(2);
      await away(60_000);
      expect(reads(api)).toBe(3);
      expect(screen.queryByTestId('spot-saved')).not.toBeInTheDocument();
      expect(screen.getByTestId('wallet-address-input')).toBeEnabled();
      await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
      expect(reads(api), 'only when the guest comes back').toBe(3);
    });
  });

  // Round 4 (C1 and C1b on the server): the page shows the server's own sentence for these two answers.
  const REFUSED = 'We could not send the email, so your spot was not saved. Check the address and try again.';
  const TIMED_OUT = 'The email service did not answer in time, so your spot was not saved. If an email arrives anyway, its link will not work. Please try again.';
  it.each([
    ['refused', REFUSED],
    ['timed out', TIMED_OUT],
  ])('Save My Spot, email_not_sent (502, %s): the server sentence as it is; the guest keeps the email and can try again', async (_case, sentence) => {
    const api = mockApi({
      [TICKET_URL]: { body: makeTicket() },
      'POST /api/qr/passes/issue': [{ status: 502, body: { error: 'email_not_sent', message: sentence } }, { body: { success: true } }],
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByTestId('save-my-spot'));
    await user.type(screen.getByTestId('save-my-spot-email'), 'b@example.com');
    await user.click(screen.getByTestId('save-my-spot-submit'));
    expect((await screen.findByTestId('claim-error')).textContent).toBe(sentence);
    expect(screen.queryByTestId('spot-saved')).toBeNull();
    expect(screen.getByTestId('save-my-spot-email')).toHaveValue('b@example.com');
    expect(screen.getByTestId('save-my-spot-submit')).toBeEnabled();
    await user.click(screen.getByTestId('save-my-spot-submit'));
    expect(await screen.findByTestId('spot-saved')).toHaveTextContent('b@example.com');
    expect(requestsOf(api).filter((r) => r.key === 'POST /api/qr/passes/issue')).toHaveLength(2);
  });

  it('Save My Spot, the first email failed after the host made a newer link: the server sentence as it is, and nothing is sent by itself', async () => {
    const REPLACED = 'Your spot is saved, but the link in this first email does not work any more: the host has made you a newer one. If no link that you receive opens your spot, ask the host for help.';
    const api = mockApi({
      [TICKET_URL]: { body: makeTicket() },
      'POST /api/qr/passes/issue': [
        { status: 502, body: { error: 'email_not_sent', message: REPLACED } },
        { status: 400, body: { error: 'pass_exists', message: 'A Claim Pass for this email already exists. Ask the host for a new link.' } },
      ],
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByTestId('save-my-spot'));
    await user.type(screen.getByTestId('save-my-spot-email'), 'b@example.com');
    await user.click(screen.getByTestId('save-my-spot-submit'));
    expect((await screen.findByTestId('claim-error')).textContent).toBe(REPLACED);
    expect(screen.queryByTestId('spot-saved')).toBeNull();
    expect(requestsOf(api).filter((r) => r.key === 'POST /api/qr/passes/issue')).toHaveLength(1);
    await user.click(screen.getByTestId('save-my-spot-submit'));
    await waitFor(() => expect(screen.getByTestId('claim-error').textContent).toBe('A Claim Pass for this email already exists. Check your inbox, or ask the host for a new link.'));
  });

  it.each([
    ['it was not saved', makeTicket()],
    ['it was saved', makeTicket({ active: false, status: 'RESERVED', reserved: true })],
  ])('Save My Spot, a server failure without a reason: the page looks at the ticket again, claims nothing either way, and sends nothing by itself (%s)', async (_case, found) => {
    const api = mockApi({
      [TICKET_URL]: [{ body: makeTicket() }, { body: found }],
      'POST /api/qr/passes/issue': { status: 500, body: { error: 'internal_server_error', message: 'Something went wrong on our side. Please try again.' } },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByTestId('save-my-spot'));
    await user.type(screen.getByTestId('save-my-spot-email'), 'b@example.com');
    await user.click(screen.getByTestId('save-my-spot-submit'));
    if (found.reserved) {
      expect(await screen.findByTestId('ticket-reserved')).toBeInTheDocument();
    } else {
      expect((await screen.findByTestId('claim-error')).textContent).toBe('We could not confirm whether your spot was saved. Look at your ticket again, and in your email for a Claim Pass, before you try once more.');
      expect(screen.getByTestId('save-my-spot-email')).toHaveValue('b@example.com');
    }
    expect(screen.queryByTestId('spot-saved')).toBeNull();
    await waitFor(() => expect(requestsOf(api).filter((r) => r.key === TICKET_URL)).toHaveLength(2));
    expect(requestsOf(api).filter((r) => r.key === 'POST /api/qr/passes/issue')).toHaveLength(1);
  });

  it('Save My Spot, pass_ended (409): the server sentence as it is', async () => {
    const ended = 'The spot saved for this email has ended and cannot be saved again for this event. Ask the host if you need help.';
    mockApi({ [TICKET_URL]: { body: makeTicket() }, 'POST /api/qr/passes/issue': { status: 409, body: { error: 'pass_ended', message: ended } } });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByTestId('save-my-spot'));
    await user.type(screen.getByTestId('save-my-spot-email'), 'b@example.com');
    await user.click(screen.getByTestId('save-my-spot-submit'));
    expect((await screen.findByTestId('claim-error')).textContent).toBe(ended);
    expect(screen.getByTestId('save-my-spot-email')).toHaveValue('b@example.com');
  });

  it('Save My Spot, pass_exists (409) keeps its own message', async () => {
    mockApi({ [TICKET_URL]: { body: makeTicket() }, 'POST /api/qr/passes/issue': { status: 400, body: { error: 'pass_exists', message: 'A Claim Pass for this email already exists. Ask the host for a new link.' } } });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByTestId('save-my-spot'));
    await user.type(screen.getByTestId('save-my-spot-email'), 'b@example.com');
    await user.click(screen.getByTestId('save-my-spot-submit'));
    expect((await screen.findByTestId('claim-error')).textContent).toBe('A Claim Pass for this email already exists. Check your inbox, or ask the host for a new link.');
  });

  it.each([
    [{ status: 400, body: { error: 'budget_exhausted' } }, /Every gift for this event is claimed or held at the moment/],
    [{ status: 400, body: { error: 'invalid_wallet' } }, /not a valid Stellar address/],
    [{ status: 429, body: { error: 'too_many_requests' } }, /^Too many attempts\. Please wait\.$/],
  ])('explains a failed claim in plain words (%o)', async (reply, message) => {
    mockApi({ [TICKET_URL]: { body: makeTicket() }, 'POST /api/qr/claim': reply });
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    await user.click(screen.getByTestId('claim-confirm'));
    expect(await screen.findByTestId('claim-error')).toHaveTextContent(message);
    expect(screen.getByTestId('wallet-address-input')).toHaveValue(GUEST_A);
  });

  it('switches to the held view when the ticket was reserved meanwhile', async () => {
    mockApi({
      [TICKET_URL]: [{ body: makeTicket() }, { body: makeTicket({ active: false, status: 'RESERVED', reserved: true }) }],
      'POST /api/qr/claim': { status: 409, body: { error: 'code_reserved' } },
    });
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    await user.click(screen.getByTestId('claim-confirm'));
    expect(await screen.findByTestId('ticket-reserved')).toBeInTheDocument();
  });

  it('a connected dev wallet only fills the field, is labelled, and can be replaced', async () => {
    mockApi({ [TICKET_URL]: { body: makeTicket() } });
    wallet.state.walletType = 'dev-wallet';
    wallet.state.connected = true;
    wallet.state.publicKey = GUEST_B;
    wallet.state.restore = async () => ({ connected: true, publicKey: GUEST_B });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Use my connected wallet' }));
    await waitFor(() => expect(screen.getByTestId('wallet-address-input')).toHaveValue(GUEST_B));
    expect(screen.getByText(/throwaway test wallet/)).toBeInTheDocument();

    await user.clear(screen.getByTestId('wallet-address-input'));
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    expect(screen.getByText('You are claiming').parentElement).toHaveTextContent(GUEST_A);
    expect(screen.queryByText(/throwaway test wallet/)).not.toBeInTheDocument();
  });

  it('explains an unknown ticket', async () => {
    mockApi({ [TICKET_URL]: { status: 404, body: { error: 'code_not_found' } } });
    renderPage();
    expect(await screen.findByTestId('claim-error')).toHaveTextContent(/could not find this ticket/);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  });

  it('explains up front that a small gift cannot open a brand-new wallet, and shows the server refusal as written (bug bash m3)', async () => {
    const refusal =
      'This wallet does not exist on Stellar yet, and a new wallet needs at least 3 XLM to open. This gift is 1 XLM, so it cannot open it. Use a wallet that has already received XLM, or ask the sender for a gift of at least 3 XLM.';
    mockApi({
      [TICKET_URL]: { body: { ...makeTicket(), amount: '1', newWalletMinAtomic: '30000000' } },
      'POST /api/qr/claim': { status: 400, body: { error: 'wallet_not_activated', message: refusal, newWalletMinAtomic: '30000000' } },
    });
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByTestId('claim-new-wallet-note')).toHaveTextContent(
      'This gift is 1 XLM. A brand-new Stellar wallet needs at least 3 XLM to open, so use a wallet that has already received XLM.',
    );
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    await user.click(screen.getByTestId('claim-confirm'));
    expect(await screen.findByText(refusal)).toBeInTheDocument();
  });

  it('shows no new-wallet note when the gift can open a new wallet', async () => {
    mockApi({ [TICKET_URL]: { body: { ...makeTicket(), newWalletMinAtomic: '30000000' } } });
    renderPage();
    await screen.findByTestId('claim-amount');
    expect(screen.queryByTestId('claim-new-wallet-note')).toBeNull();
  });
});

describe('QrClaimPage: the server refuses NovaGift\'s own payout address', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says why, drops "Address looks good." and the payment summary for that address, and restores them for another', async () => {
    mockApi({
      [TICKET_URL]: { body: makeTicket() },
      'POST /api/qr/claim': { status: 400, body: { error: 'destination_is_distribution', message: 'refused' } },
    });
    const user = userEvent.setup();
    renderPage();
    const input = await screen.findByTestId('wallet-address-input');
    await user.type(input, GUEST_A);
    expect(screen.getByText('Address looks good.')).toBeInTheDocument();
    await user.click(screen.getByTestId('claim-confirm'));

    expect(await screen.findByTestId('claim-error')).toHaveTextContent(messageForError('destination_is_distribution', 400, 'refused'));
    expect(screen.queryByText('Address looks good.')).not.toBeInTheDocument();
    expect(screen.getByText('This address cannot receive the gift. Enter the address of your own Stellar wallet.')).toBeInTheDocument();
    expect(screen.queryByTestId('claim-review')).not.toBeInTheDocument();
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();

    await user.clear(input);
    await user.type(input, GUEST_B);
    expect(screen.getByText('Address looks good.')).toBeInTheDocument();
    expect(screen.getByTestId('claim-review')).toHaveTextContent(GUEST_B);
    expect(screen.getByTestId('claim-confirm')).toBeEnabled();
  });
});
