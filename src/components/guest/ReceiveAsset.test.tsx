import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { GUEST_A, GUEST_B, mockApi, requestsOf, TEST_SETTINGS } from '@/test/apiMocks';
import { WalletAddressStep } from './WalletAddressStep';
import { usePayoutOptions } from './usePayoutOptions';

vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({}) } }));

const OPTIONS = 'GET /api/qr/payout-options';
const ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const options = (usdc: Record<string, unknown>, pricesAreTestnet = true) => ({
  body: { options: [{ asset: 'XLM', available: true }, { asset: 'USDC', ...usdc }], usdc: { code: 'USDC', issuer: ISSUER }, pricesAreTestnet },
});
const AVAILABLE = options({ available: true, estimateAtomic: '66123456', minReceiveAtomic: '65462221', quotedAt: '2026-12-19T15:00:00Z' });

// The chooser reads the public settings (usdcPayouts) through React Query.
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;

function renderStep(onConfirm = vi.fn(), resetAssetSignal = 0) {
  const view = render(
    <WalletAddressStep amount="3" assetCode="XLM" gift={{ code: 'TICKET1' }} busy={false} resetAssetSignal={resetAssetSignal} confirmLabel="Claim 3 XLM" onConfirm={onConfirm} />,
    { wrapper },
  );
  return { onConfirm, view };
}

describe('receiving the gift as USDC', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('quietly offers no USDC choice when the link was checked with too many addresses (429), and asks once', async () => {
    const api = mockApi({ [OPTIONS]: { status: 429, body: { error: 'too_many_addresses', message: 'Too many addresses', retryAfterSeconds: 240 } } });
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    renderStep(onConfirm);
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    await waitFor(() => expect(requestsOf(api).filter((r) => r.key === OPTIONS)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 900)); // past the debounce again: no retry loop
    expect(requestsOf(api).filter((r) => r.key === OPTIONS)).toHaveLength(1);
    expect(screen.queryByTestId('receive-asset')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/too many/i)).not.toBeInTheDocument();
    // Claiming in XLM is unaffected.
    await user.click(screen.getByTestId('claim-confirm'));
    expect(onConfirm).toHaveBeenCalledWith(GUEST_A, 'XLM');
  });

  it('says the prices are simulated in the local simulation, not that they are Testnet prices (Docker review 5)', async () => {
    mockApi({ [OPTIONS]: { body: { ...AVAILABLE.body, network: 'simulated', pricesAreTestnet: false } } });
    const user = userEvent.setup();
    renderStep();
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    expect(await screen.findByTestId('receive-simulated-note')).toHaveTextContent('This is the local simulation: its exchange prices are simulated.');
    expect(screen.queryByTestId('receive-testnet-note')).toBeNull();
  });

  it('offers USDC with an exact estimate and minimum, XLM preselected, for a wallet that can hold it', async () => {
    const api = mockApi({ [OPTIONS]: AVAILABLE });
    const user = userEvent.setup();
    renderStep();
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);

    expect(await screen.findByTestId('receive-asset')).toBeInTheDocument();
    expect(screen.getByTestId('receive-asset-xlm')).toBeChecked();
    expect(screen.getByTestId('receive-estimate')).toHaveTextContent('about 6.6123456 USDC, at least 6.5462221 USDC');
    expect(screen.getByTestId('receive-testnet-note')).toHaveTextContent('prices are not real');
    expect(api.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('payout-options'))).toEqual([
      `/api/qr/payout-options?address=${GUEST_A}&code=TICKET1`,
    ]);
    // Asked once, after the address was complete: no request per keystroke.
    expect(requestsOf(api)).toHaveLength(1);
  });

  it('states the chosen asset and the minimum in the review, and confirms with USDC', async () => {
    mockApi({ [OPTIONS]: AVAILABLE });
    const user = userEvent.setup();
    const { onConfirm } = renderStep();
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    expect(screen.getByTestId('claim-review')).toHaveTextContent('delivered as XLM');

    await user.click(await screen.findByTestId('receive-asset-usdc'));
    expect(screen.getByTestId('claim-review')).toHaveTextContent('delivered as USDC: at least 6.5462221 USDC');
    // Which USDC: the issuer of the quote is named, and it goes with the confirmation.
    expect(screen.getByTestId('claim-usdc-issuer')).toHaveTextContent('USDC issued by ' + ISSUER); // the whole address, not its ends
    // Before confirming, with the amount: what is paid when USDC cannot be delivered.
    expect(screen.getByTestId('claim-usdc-fallback')).toHaveTextContent(
      'If USDC cannot be delivered, or cannot meet that minimum, when the payment is sent, NovaGift will try to pay you 3 XLM instead, and your receipt says so.',
    );
    await user.click(screen.getByTestId('receive-asset-xlm'));
    expect(screen.queryByTestId('claim-usdc-fallback')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('receive-asset-usdc'));
    await user.click(screen.getByTestId('claim-confirm'));
    // With the minimum the review showed, so the server can refuse a claim whose quote now promises less.
    expect(onConfirm).toHaveBeenCalledWith(GUEST_A, 'USDC', '65462221', ISSUER);
  });

  it.each([
    ['names no issuer', { code: 'USDC', issuer: '' }],
    ['names something that is not an address', { code: 'USDC', issuer: 'GBBD…FLA5' }],
    ['has no issuer part at all', undefined],
  ])('an available quote that %s is not an offer: no chooser, XLM only', async (_how, usdc) => {
    const api = mockApi({
      [OPTIONS]: {
        body: {
          options: [{ asset: 'XLM', available: true }, { asset: 'USDC', available: true, estimateAtomic: '66123456', minReceiveAtomic: '65462221' }],
          ...(usdc ? { usdc } : {}),
          pricesAreTestnet: true,
        },
      },
    });
    const user = userEvent.setup();
    const { onConfirm } = renderStep();
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    await waitFor(() => expect(requestsOf(api)).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId('receive-asset')).not.toBeInTheDocument();
    expect(screen.queryByTestId('receive-usdc-hint')).not.toBeInTheDocument();
    expect(screen.getByTestId('claim-review')).toHaveTextContent('delivered as XLM');
    await user.click(screen.getByTestId('claim-confirm'));
    expect(onConfirm).toHaveBeenCalledWith(GUEST_A, 'XLM');
  });

  it('shows one hint, and no chooser, for a wallet without a USDC trustline', async () => {
    mockApi({ [OPTIONS]: options({ available: false, reason: 'no_trustline' }) });
    const user = userEvent.setup();
    const { onConfirm } = renderStep();
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    expect(await screen.findByTestId('receive-usdc-hint')).toHaveTextContent('USDC trustline');
    expect(screen.queryByTestId('receive-asset')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('claim-confirm'));
    expect(onConfirm).toHaveBeenCalledWith(GUEST_A, 'XLM');
  });

  it.each([['no_account'], ['no_path'], ['unavailable']])('shows nothing when USDC is unavailable (%s)', async (reason) => {
    const api = mockApi({ [OPTIONS]: options({ available: false, reason }) });
    const user = userEvent.setup();
    renderStep();
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    await waitFor(() => expect(api).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('receive-asset')).not.toBeInTheDocument();
    expect(screen.queryByTestId('receive-usdc-hint')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('never blocks claiming in XLM while the question is pending or fails', async () => {
    mockApi({ [OPTIONS]: { status: 503, body: { error: 'horizon_unavailable' } } });
    const user = userEvent.setup();
    const { onConfirm } = renderStep();
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    expect(screen.queryByTestId('receive-asset')).not.toBeInTheDocument(); // still loading
    await user.click(screen.getByTestId('claim-confirm'));
    expect(onConfirm).toHaveBeenCalledWith(GUEST_A, 'XLM');
  });

  it('cancels the question when the address changes mid-request and ignores the stale answer', async () => {
    const signals: Record<string, AbortSignal> = {};
    let answerFirst: () => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string, init: RequestInit) => {
        if (input.endsWith('/api/qr/settings')) {
          return Promise.resolve(new Response(JSON.stringify(TEST_SETTINGS), { headers: { 'Content-Type': 'application/json' } }));
        }
        const address = new URL(input, 'http://localhost').searchParams.get('address')!;
        signals[address] = init.signal!;
        const body = address === GUEST_A ? AVAILABLE.body : options({ available: false, reason: 'no_trustline' }).body;
        const reply = () => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
        return address === GUEST_A ? new Promise<Response>((resolve) => (answerFirst = () => resolve(reply()))) : Promise.resolve(reply());
      }),
    );
    const user = userEvent.setup();
    renderStep();
    const input = screen.getByTestId('wallet-address-input');
    await user.type(input, GUEST_A);
    await waitFor(() => expect(signals[GUEST_A]).toBeDefined());

    await user.clear(input);
    await user.type(input, GUEST_B);
    expect(signals[GUEST_A].aborted).toBe(true);
    answerFirst();
    expect(await screen.findByTestId('receive-usdc-hint')).toBeInTheDocument();
    expect(screen.queryByTestId('receive-asset')).not.toBeInTheDocument();
  });

  it('goes back to XLM and asks again when told a USDC claim was refused', async () => {
    const api = mockApi({ [OPTIONS]: AVAILABLE });
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const { view } = renderStep(onConfirm, 0);
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    await user.click(await screen.findByTestId('receive-asset-usdc'));

    view.rerender(
      <WalletAddressStep amount="3" assetCode="XLM" gift={{ code: 'TICKET1' }} busy={false} resetAssetSignal={1} confirmLabel="Claim 3 XLM" onConfirm={onConfirm} />,
    );
    expect(await screen.findByTestId('receive-asset-xlm')).toBeChecked();
    await waitFor(() => expect(requestsOf(api)).toHaveLength(2));
  });

  it('keeps USDC chosen and holds the confirm button while the quote is asked again after a changed quote', async () => {
    const api = mockApi({ [OPTIONS]: [AVAILABLE, options({ available: true, estimateAtomic: '61234567', minReceiveAtomic: '60622221' })] });
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const { view } = renderStep(onConfirm, 0);
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    await user.click(await screen.findByTestId('receive-asset-usdc'));

    view.rerender(
      <WalletAddressStep amount="3" assetCode="XLM" gift={{ code: 'TICKET1' }} busy={false} requoteSignal={1} confirmLabel="Claim 3 XLM" onConfirm={onConfirm} />,
    );
    // Until the new figures are shown, no tap confirms anything: not the old USDC minimum, and not XLM.
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
    await user.click(screen.getByTestId('claim-confirm'));
    expect(onConfirm).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('claim-review')).toHaveTextContent('delivered as USDC: at least 6.0622221 USDC'), { timeout: 3000 });
    expect(screen.getByTestId('receive-asset-usdc')).toBeChecked();
    await user.click(screen.getByTestId('claim-confirm'));
    expect(onConfirm).toHaveBeenCalledWith(GUEST_A, 'USDC', '60622221', ISSUER);
    expect(requestsOf(api)).toHaveLength(2);
  });

  it.each([
    ['fails', { status: 500, body: { error: 'internal_error', message: 'Something went wrong' } }],
    ['comes back without USDC', options({ available: false, reason: 'no_path' })],
  ])('when the quote asked again %s, XLM is never confirmed by the same button: the guest chooses it, with its amount', async (_case, second) => {
    mockApi({ [OPTIONS]: [AVAILABLE, second] });
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const { view } = renderStep(onConfirm, 0);
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    await user.click(await screen.findByTestId('receive-asset-usdc'));

    view.rerender(
      <WalletAddressStep amount="3" assetCode="XLM" gift={{ code: 'TICKET1' }} busy={false} requoteSignal={1} confirmLabel="Claim 3 XLM" onConfirm={onConfirm} />,
    );
    expect(screen.getByTestId('claim-usdc-requoting')).toBeInTheDocument();
    expect(await screen.findByTestId('claim-usdc-withdrawn', undefined, { timeout: 3000 })).toHaveTextContent(
      'USDC is not on offer for this gift right now. Nothing is sent until you choose.',
    );
    expect(screen.getByTestId('claim-review')).not.toHaveTextContent('delivered as');
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
    await user.click(screen.getByTestId('claim-confirm'));
    expect(onConfirm).not.toHaveBeenCalled();

    const chooseXlm = screen.getByTestId('claim-choose-xlm');
    expect(chooseXlm).toHaveTextContent('Receive 3 XLM instead');
    await user.click(chooseXlm);
    expect(screen.getByTestId('claim-review')).toHaveTextContent('delivered as XLM');
    expect(screen.queryByTestId('claim-usdc-withdrawn')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('claim-confirm'));
    expect(onConfirm).toHaveBeenCalledWith(GUEST_A, 'XLM');
  });

  it('stops waiting on a stalled quote after ten seconds without cancelling it: the choice is hidden, and a late answer still lands', async () => {
    vi.useFakeTimers();
    try {
      let answer!: (response: Response) => void;
      const fetchMock = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
      vi.stubGlobal('fetch', fetchMock);
      const { result } = renderHook(() => usePayoutOptions(GUEST_A, { code: 'TICKET1', usdcPayouts: true }), { wrapper });
      expect(result.current.loading).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(400 + 9_990));
      expect(result.current.loading).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(20));
      expect(result.current).toEqual({ usdc: { state: 'hidden' }, loading: false });
      // Asked once, and not cancelled: the server may simply be slow, and its answer is for this same question.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect((fetchMock.mock.calls[0] as unknown as [unknown, RequestInit])[1]?.signal?.aborted).toBe(false);
      await act(async () => {
        answer(new Response(JSON.stringify(AVAILABLE.body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current.usdc).toMatchObject({ state: 'available', estimateAtomic: '66123456', minReceiveAtomic: '65462221' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a quote that arrives after the page stopped waiting brings the chooser back but confirms nothing by itself', async () => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    let answerLate!: (response: Response) => void;
    let asked = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), 'http://localhost').pathname;
        if (path === '/api/qr/settings') return json(TEST_SETTINGS);
        if (path !== '/api/qr/payout-options') throw new Error('Unexpected request: ' + path);
        asked += 1;
        // The first quote answers at once; the one asked again after the refusal stalls until the test lets it go.
        return asked === 1 ? json(AVAILABLE.body) : new Promise<Response>((resolve) => (answerLate = resolve));
      }),
    );
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const { view } = renderStep(onConfirm, 0);
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    await user.click(await screen.findByTestId('receive-asset-usdc'));

    vi.useFakeTimers();
    try {
      view.rerender(
        <WalletAddressStep amount="3" assetCode="XLM" gift={{ code: 'TICKET1' }} busy={false} requoteSignal={1} confirmLabel="Claim 3 XLM" onConfirm={onConfirm} />,
      );
      await act(() => vi.advanceTimersByTimeAsync(400 + 10_010));
      expect(screen.getByTestId('claim-usdc-withdrawn')).toBeInTheDocument();
      expect(screen.getByTestId('claim-choose-xlm')).toBeInTheDocument();

      // Two seconds later the answer arrives after all, with other figures.
      await act(async () => {
        answerLate(json(options({ available: true, estimateAtomic: '61234567', minReceiveAtomic: '60622221' }).body));
        await vi.advanceTimersByTimeAsync(2_000);
      });
      // The chooser is back with neither asset selected, and the button stays off: USDC is not re-armed by itself.
      expect(screen.queryByTestId('claim-usdc-withdrawn')).not.toBeInTheDocument();
      expect(screen.getByTestId('claim-choose-again')).toHaveTextContent('Nothing is sent until you do.');
      expect(screen.getByTestId('receive-asset-xlm')).not.toBeChecked();
      expect(screen.getByTestId('receive-asset-usdc')).not.toBeChecked();
      expect(screen.getByTestId('claim-confirm')).toBeDisabled();
      fireEvent.click(screen.getByTestId('claim-confirm'));
      expect(onConfirm).not.toHaveBeenCalled();

      // Only the guest's own choice arms the button, for the figures now shown.
      fireEvent.click(screen.getByTestId('receive-asset-usdc'));
      expect(screen.getByTestId('claim-review')).toHaveTextContent('delivered as USDC: at least 6.0622221 USDC');
      fireEvent.click(screen.getByTestId('claim-confirm'));
      expect(onConfirm).toHaveBeenCalledWith(GUEST_A, 'USDC', '60622221', ISSUER);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a reset in the same moment as a withdrawal wins: XLM is selected and can be confirmed, nothing is left switched off', async () => {
    // USDC chosen; then an older refusal resets the choice while the quote asked again comes back without USDC.
    mockApi({ [OPTIONS]: [AVAILABLE, options({ available: false, reason: 'unavailable' })] });
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const { view } = renderStep(onConfirm, 0);
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    view.rerender(
      <WalletAddressStep amount="3" assetCode="XLM" gift={{ code: 'TICKET1' }} busy={false} resetAssetSignal={1} confirmLabel="Claim 3 XLM" onConfirm={onConfirm} />,
    );
    await waitFor(() => expect(screen.getByTestId('claim-review')).toHaveTextContent('delivered as XLM'), { timeout: 3000 });
    await waitFor(() => expect(screen.queryByTestId('receive-asset')).not.toBeInTheDocument(), { timeout: 3000 });
    expect(screen.queryByTestId('claim-choose-again')).not.toBeInTheDocument();
    expect(screen.queryByTestId('claim-usdc-withdrawn')).not.toBeInTheDocument();
    expect(screen.getByTestId('claim-confirm')).toBeEnabled();
    await user.click(screen.getByTestId('claim-confirm'));
    expect(onConfirm).toHaveBeenCalledWith(GUEST_A, 'XLM');
  });

  it('a quote fetched again after an attempt that fails, with USDC chosen, withdraws USDC instead of arming XLM', async () => {
    mockApi({ [OPTIONS]: [AVAILABLE, { status: 500, body: { error: 'internal_error', message: 'Something went wrong' } }] });
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const { view } = renderStep(onConfirm, 0);
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    await user.click(await screen.findByTestId('receive-asset-usdc'));
    const step = (busy: boolean) => (
      <WalletAddressStep amount="3" assetCode="XLM" gift={{ code: 'TICKET1' }} busy={busy} confirmLabel="Claim 3 XLM" onConfirm={onConfirm} />
    );
    view.rerender(step(true)); // an attempt is in flight: the question is paused
    view.rerender(step(false)); // it is over: the same question is asked again, and this time it fails
    expect(await screen.findByTestId('claim-usdc-withdrawn', undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByTestId('claim-confirm')).toBeDisabled();
    await user.click(screen.getByTestId('claim-choose-xlm'));
    await user.click(screen.getByTestId('claim-confirm'));
    expect(onConfirm).toHaveBeenCalledWith(GUEST_A, 'XLM');
  });

  it('offers no USDC choice at all, and asks nothing, when USDC payouts are switched off', async () => {
    const api = mockApi({ 'GET /api/qr/settings': { body: { usdcPayouts: false } }, [OPTIONS]: AVAILABLE });
    const user = userEvent.setup();
    renderStep();
    await user.type(screen.getByTestId('wallet-address-input'), GUEST_A);
    await new Promise((resolve) => setTimeout(resolve, 600)); // past the 400 ms pause before asking
    expect(screen.queryByTestId('receive-asset')).toBeNull();
    expect(screen.queryByTestId('receive-usdc-hint')).toBeNull();
    expect(requestsOf(api).map((r) => r.key)).not.toContain(OPTIONS);
    expect(screen.getByTestId('claim-confirm')).toBeEnabled();
  });
});
