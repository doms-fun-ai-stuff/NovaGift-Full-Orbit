/**
 * Funding from USDC, not on offer: the funding panel is exactly the base's.
 *
 * The snapshot beside this file was written by running these cases on the base's own panel and deposit hook
 * (0a4f1e5), before anything of the USDC route was on it. Every case must keep producing that markup, and a payment
 * must keep making the base's requests, in the base's order. Do not update the snapshot to make a change pass: a
 * difference here means that the panel changed for people who were never offered USDC funding.
 *
 * Renewed once, on purpose and for everybody (walk 3.7, 24 December 2026): the block with the details for paying by hand and
 * their two warnings moved below "Fund with wallet", because that is the one button most hosts need. FundingPanel.byHand.test.tsx
 * proves that nothing but their place changed. The rule above stays for everything else.
 *
 * Renewed again on purpose (review 6, 24 December 2026): the card of an ended event has the form for a transaction hash as well,
 * and one sentence more stands beside the details for paying by hand. FundingPanel.byHand.test.tsx proves that nothing else changed.
 *
 * Renewed a third time on purpose (30 December 2026): the sentence of a payment being confirmed. FundingPanel.byHand.test.tsx
 * proves that nothing else changed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ComponentProps } from 'react';
import { HOST, makeFunding, mockApi, requestsOf, TEST_SETTINGS, SETTINGS_KEY, TX_HASH } from '@/test/apiMocks';
import { makeConversion } from '@/test/conversionMocks';
import { PREPARE, prepared, walletSigns } from '@/test/preparedDeposit';
import type { Funding } from '@/api/funding.api';

const mocks = vi.hoisted(() => ({ sendPreparedXlm: vi.fn(), liveAddress: vi.fn() }));
vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: { getState: () => ({ connected: true, publicKey: HOST, connect: vi.fn(), liveAddress: mocks.liveAddress }) },
}));
vi.mock('@/services/xlm', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/services/xlm')>()), sendPreparedXlm: mocks.sendPreparedXlm }));

import { FundingPanel } from './FundingPanel';
import { forgetPaymentLocksForTest } from './paymentLock';
import { storePendingDeposit } from './pendingDeposit';

type PanelProps = ComponentProps<typeof FundingPanel>;
const STATES: Array<[string, Partial<PanelProps>, (() => void)?]> = [
  ['not funded', { funding: makeFunding() }],
  ['partially funded', { funding: makeFunding({ funded: 3 }) }],
  ['funded', { funding: makeFunding({ funded: 6 }) }],
  ['no distribution account', { funding: { ...makeFunding(), deposit: null } }],
  ['loading', { funding: null }],
  ['ended', { funding: makeFunding({ funded: 6, paid: 3 }), closed: 'This event has ended, so it takes no more funding.' }],
  ['a payment being confirmed', { funding: makeFunding() }, () => storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: null })],
  ['an unresolved payment', { funding: makeFunding() }, () => storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: null, unresolved: true })],
];

/**
 * The ways in which the panel is asked for and must stay the base's. usdcOption is the Studio event page's prop;
 * conversion is what the server adds to the funding answer (nothing at all while its flag is off).
 */
type Way = { usdcOption?: boolean; conversion?: unknown; flagInSettings?: boolean };
const WAYS: Array<[string, Way]> = [
  ["as the base's pages ask for it", {}],
  ['a Studio event, the server flag off (no conversion in the funding answer)', { usdcOption: true }],
  ['a Studio event whose funding answer says conversion: null', { usdcOption: true, conversion: null }],
  ['a Studio event whose funding answer has no conversion although the public settings say the flag is on', { usdcOption: true, flagInSettings: true }],
  ['not a Studio event page (Standard gifts), whatever the funding answer carries', { conversion: makeConversion() }],
];

async function show(props: Partial<PanelProps>, way: Way, routes: Parameters<typeof mockApi>[0] = {}) {
  const funding = props.funding && 'conversion' in way ? ({ ...props.funding, conversion: way.conversion } as Funding) : (props.funding ?? null);
  const api = mockApi({
    [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, ...(way.flagInSettings ? { studioUsdcFunding: true } : {}) } },
    ['GET /accounts/' + HOST]: { body: {} },
    // A pending payment is looked up by itself; it stays "not found" here, so the markup does not move.
    'POST /api/qr/projects/proj_1/deposits': { status: 404, body: { error: 'deposit_not_found' } },
    'POST /api/qr/projects/proj_1/deposits/scan': { status: 429, body: { error: 'scan_throttled', retryAfterSeconds: 15 } },
    ...routes,
  });
  const extra = way.usdcOption === undefined ? {} : { usdcOption: way.usdcOption };
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <FundingPanel projectId="proj_1" ownerWallet={HOST} onRecorded={() => {}} {...props} funding={funding} {...extra} />
    </QueryClientProvider>,
  );
  // The settings and the lookup of the owner's account have answered: the markup is at rest.
  await waitFor(() => expect(requestsOf(api).some((r) => r.key.startsWith('GET /accounts/'))).toBe(true));
  await waitFor(() => expect(api.mock.calls.some(([url]) => String(url).includes('/api/qr/settings'))).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { view, api };
}

describe("without USDC funding on offer the funding panel is the base's", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    forgetPaymentLocksForTest();
    storePendingDeposit('proj_1', null);
    mocks.liveAddress.mockReset().mockResolvedValue(HOST);
    mocks.sendPreparedXlm.mockReset().mockImplementation(walletSigns());
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each(STATES)("%s: the base's markup, in every way of asking", async (_name, props, before) => {
    before?.();
    const seen: Record<string, string> = {};
    for (const [label, way] of WAYS) {
      const { view, api } = await show(props, way);
      seen[label] = view.container.innerHTML;
      expect(mocks.liveAddress, label + ': the wallet is not read by opening the panel').not.toHaveBeenCalled();
      expect(requestsOf(api).filter((r) => r.key.includes('/funding/conversions'))).toEqual([]);
      cleanup();
    }
    // One snapshot per state, shared by every way of asking.
    // Elements, words and states; not the style classes, which the page's look may change at any time.
    expect(seen[WAYS[0][0]].replace(/ class="[^"]*"/g, '')).toMatchSnapshot();
    for (const [label] of WAYS) expect(seen[label], label).toBe(seen[WAYS[0][0]]);
  });

  it.each(WAYS)("one payment makes the base's requests, in the base's order: %s", async (_label, way) => {
    const paid = makeFunding({ funded: 6 });
    const { view, api } = await show({ funding: makeFunding() }, way, {
      'GET /api/qr/projects/proj_1/funding': { body: { funding: makeFunding() } },
      [PREPARE]: prepared(TX_HASH),
      'POST /api/qr/projects/proj_1/deposits': { body: { deposit: paid.deposits[0], funding: paid, alreadyRecorded: false } },
    });
    fireEvent.click(view.getByTestId('fund-with-wallet'));
    await view.findByTestId('funding-verified');
    expect(requestsOf(api)).toEqual([
      { key: 'GET /accounts/' + HOST, body: undefined },
      { key: 'GET /api/qr/projects/proj_1/funding', body: undefined },
      { key: 'GET /accounts/' + HOST, body: undefined },
      { key: PREPARE, body: { expectedDueAtomic: '60000000' } },
      { key: PREPARE, body: { expectedDueAtomic: '60000000' } },
      { key: 'POST /api/qr/projects/proj_1/deposits', body: { txHash: TX_HASH } },
    ]);
    // Once when the press begins, and once more right before the wallet is asked (where the wallet can be read silently).
    expect(mocks.liveAddress, 'the wallet is read as often as on the base').toHaveBeenCalledTimes(2);
  });
});
