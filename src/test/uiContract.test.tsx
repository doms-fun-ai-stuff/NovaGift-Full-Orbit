/**
 * The browser end-to-end spec (tests/rig) finds every Studio and guest control
 * by these data-testid values, so they are a public interface of the UI. This
 * test renders every screen state that carries them and fails if one disappears.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ProjectDetails from '@/pages/studio/projects/ProjectDetails';
import ProjectsIndex from '@/pages/studio/projects/ProjectsIndex';
import { QrClaimPage } from '@/pages/QrClaimPage';
import SkinStudio from '@/components/SkinStudio/SkinStudio';
import { UnifiedHeaderPill } from '@/components/ui/UnifiedHeaderPill';
import { MarketPrices } from '@/components/ui/MarketPrices';
import { CIRCLE_TESTNET_USDC_ISSUER } from '@/lib/marketHoldings';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { fakeSessionToken, makeAura } from '@/test/auraFixture';
import {
  confirmedPayout,
  GUEST_A,
  HOST,
  makeFunding,
  makePayout,
  makeProjectResponse,
  makeRecipientRow,
  makeStandardProjectResponse,
  makeTicket,
  mockApi,
} from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';

type Wallet = { connected: boolean; publicKey: string };
const auth = vi.hoisted(() => ({ hasSession: true, wallet: { connected: false, publicKey: '' } as Wallet }));
vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: Wallet) => unknown) => select(auth.wallet), {
    getState: () => ({}),
    subscribe: () => () => {},
  }),
}));
// The header pill's market and balance data stay out of this check.
vi.mock('@/hooks/usePrices', () => ({
  usePrices: () => ({ isLoading: false, isError: false, prices: [], network: null, note: null, priceOf: () => undefined }),
}));
// The bell stays out of this check; the rest of the module is the real one (the gift page's thank-you panel follows the session with it).
vi.mock('@/hooks/useNotifications', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useNotifications')>()),
  useNotifications: () => ({ summary: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: [] } }),
}));
vi.mock('@/hooks/useBalances', () => ({ useBalances: () => ({ xlm: '0', balances: [], loading: false }) }));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: auth.hasSession, authError: null, retry: vi.fn() }),
}));

const STUDIO_IDS = [
  'funding-status', 'funding-destination', 'funding-memo', 'funding-amount-due', 'fund-with-wallet',
  'deposit-hash-input', 'deposit-hash-submit', 'funding-error', 'activate-project',
  'studio-funded', 'studio-paid', 'studio-reserved', 'studio-available', 'studio-fee-float',
  'qr-download-png', 'ticket-row', 'invite-ticket-select', 'invite-email-input', 'invite-send', 'payout-row',
  'connect-wallet', 'demo-shortcut', 'wizard-open', 'wizard-submit',
  'studio-refunded', 'refund-unspent', 'end-event', 'refund-status',
  'payout-retry', 'refund-retry', 'draft-unfinished', 'draft-finish', 'wizard-draft-note',
];
const STANDARD_IDS = [
  'recipients-mode-csv', 'recipients-mode-manual', 'recipients-mode-contacts', 'csv-input', 'csv-preview-row',
  'csv-row-error', 'manual-name', 'manual-email', 'manual-amount', 'manual-add', 'recipients-submit',
  'standard-total-due', 'standard-prepare-funding', 'standard-send', 'standard-expiry-minutes',
  'recipient-row', 'recipient-status', 'recipient-tx',
];
const MARKET_IDS = [
  'market-prices', 'market-row', 'market-balance', 'market-price', 'market-value', 'market-source', 'market-total', 'market-note',
];
const AURA_IDS = [
  'aura-points', 'aura-connect', 'aura-detail', 'aura-next-unlock',
  'skin-card', 'skin-lock-reason', 'skin-unlock-progress', 'skin-newly-unlocked', 'wizard-skin',
];
const GUEST_IDS = [
  'claim-amount', 'wallet-address-input', 'claim-confirm', 'claim-success', 'claim-receipt',
  'ticket-reserved', 'ticket-used', 'save-my-spot', 'save-my-spot-email', 'save-my-spot-submit',
  'spot-saved', 'claim-error',
  'receive-asset', 'receive-asset-xlm', 'receive-asset-usdc', 'receive-estimate', 'receive-usdc-hint',
  'receive-testnet-note', 'receipt-delivered',
];

const seen = new Set<string>();
const collect = () => document.querySelectorAll('[data-testid]').forEach((el) => seen.add(el.getAttribute('data-testid')!));


async function studioStates() {
  mockApi({
    'GET /api/qr/projects/proj_1': { body: makeProjectResponse() },
    'GET /api/qr/projects/proj_1/funding': { body: { funding: makeFunding({ funded: 3, paid: 3 }) } },
    'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [confirmedPayout()] } },
  });
  const user = userEvent.setup();
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
  const payout = await screen.findByTestId('payout-row');
  expect(payout).toHaveAttribute('data-status', 'confirmed');
  expect(within(payout).getByRole('link')).toHaveAttribute('href', expect.stringContaining('stellar.expert'));
  expect(screen.getAllByTestId('ticket-row').map((r) => r.getAttribute('data-status'))).toEqual(['used', 'active']);
  expect(await screen.findByTestId('studio-paid')).toHaveTextContent('3 XLM');
  collect();

  await user.type(screen.getByTestId('deposit-hash-input'), 'not-a-hash');
  await user.click(screen.getByTestId('deposit-hash-submit'));
  await screen.findByTestId('funding-error');
  collect();
  cleanup();
}

/** Signed out: one Connect wallet button. Signed in with the demo flag: the shortcut and the wizard. */
async function entryStates() {
  auth.hasSession = false;
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
  await screen.findByTestId('connect-wallet');
  collect();
  cleanup();
  auth.hasSession = true;

  vi.stubEnv('VITE_DEMO_SHORTCUT', 'true');
  mockApi({ 'GET /api/qr/projects': { body: { projects: [] } } });
  renderRoute(<ProjectsIndex />, { path: '/studio/projects', url: '/studio/projects' });
  await screen.findByTestId('wizard-open');
  await userEvent.click(screen.getByTestId('demo-shortcut'));
  await screen.findByTestId('wizard-submit');
  collect();
  cleanup();
  vi.unstubAllEnvs();
}

/** An ACTIVE QR event can be ended. */
async function endState() {
  mockApi({
    'GET /api/qr/projects/proj_1': { body: makeProjectResponse({ status: 'ACTIVE', funding: makeFunding({ funded: 6 }) }) },
    'GET /api/qr/projects/proj_1/funding': { body: { funding: makeFunding({ funded: 6 }) } },
    'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
    'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
  });
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
  await screen.findByTestId('end-event');
  collect();
  cleanup();
}

/** A STANDARD project before funding (with the Add recipients dialog), then funded with claims and a refund. */
async function standardStates() {
  const user = userEvent.setup();
  const std = 'GET /api/qr/projects/proj_std';
  mockApi({ [std]: { body: makeStandardProjectResponse() }, 'GET /api/outbox/projects/proj_std/payouts': { body: { payouts: [] } } });
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_std' });
  await screen.findByTestId('standard-prepare-funding');
  await user.click(screen.getByTestId('add-recipients'));
  await user.click(screen.getByTestId('csv-input'));
  await user.paste('name,email,amount\nKim,kim@example.test,0.5');
  await screen.findByTestId('csv-row-error');
  collect();
  await user.click(screen.getByTestId('recipients-mode-manual'));
  collect();
  cleanup();

  vi.stubEnv('VITE_DEMO_SHORTCUT', 'true');
  const funding = makeFunding({ required: 9, funded: 9, paid: 3 });
  const paid = confirmedPayout({ kind: 'GIFT', recipientId: 'rec_2' });
  // An earlier refund went through; more has become available since, so Take back shows again.
  const refund = confirmedPayout({ id: 'job_r', kind: 'REFUND', codeId: null, destination: HOST, amountAtomic: '30000000' });
  mockApi({
    [std]: {
      body: makeStandardProjectResponse({
        status: 'ACTIVE',
        funding,
        recipients: [
          makeRecipientRow(1),
          makeRecipientRow(2, { status: 'OPENED', pass: { status: 'REDEEMED', expiresAt: null, redeemedAt: null, walletAddress: GUEST_A, payout: paid } }),
        ],
      }),
    },
    'GET /api/qr/projects/proj_std/funding': { body: { funding } },
    'GET /api/outbox/projects/proj_std/payouts': { body: { payouts: [refund, paid] } },
    [`GET /accounts/${HOST}`]: { body: {} },
  });
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_std' });
  await screen.findByTestId('refund-status');
  collect();
  cleanup();
  vi.unstubAllEnvs();
}

/** A refund and a gift whose payments failed for good: each offers Try again. */
async function failedPayoutStates() {
  const funding = makeFunding({ required: 9, funded: 9, paid: 3 });
  const failed = { status: 'failed' as const };
  mockApi({
    'GET /api/qr/projects/proj_std': { body: makeStandardProjectResponse({ status: 'ACTIVE', funding }) },
    'GET /api/qr/projects/proj_std/funding': { body: { funding } },
    'GET /api/outbox/projects/proj_std/payouts': {
      body: {
        payouts: [
          makePayout({ id: 'job_r', kind: 'REFUND', codeId: null, destination: HOST, ...failed }),
          makePayout({ id: 'job_g', kind: 'GIFT', codeId: null, recipientId: 'rec_2', ...failed }),
        ],
      },
    },
    [`GET /accounts/${HOST}`]: { body: {} },
  });
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_std' });
  await screen.findByTestId('refund-retry');
  expect(screen.getAllByTestId('payout-retry')).toHaveLength(2);
  collect();
  cleanup();
}

/** A QR event whose creation stopped after the project was saved: one draft, finished from its page. */
async function draftStates() {
  const draft = makeProjectResponse({ funding: null });
  mockApi({
    'GET /api/qr/projects/proj_1': { body: { ...draft, project: { ...draft.project, qrEvent: null } } },
    'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
  });
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
  await userEvent.click(await screen.findByTestId('draft-finish'));
  await screen.findByTestId('wizard-draft-note');
  collect();
  cleanup();
}

/** Market prices for a wallet holding XLM and Circle's USDC, priced by Reflector and the USD peg. */
async function marketStates() {
  const prices = [
    { symbol: 'XLM', priceUsd: '0.1188', source: 'reflector' as const, asOf: '2026-12-19T19:58:00Z', stale: false },
    { symbol: 'USDC', priceUsd: '1.00', source: 'pegged' as const, asOf: null, stale: false },
  ];
  const market = { isLoading: false, isError: false, network: 'testnet' as const, note: null, priceOf: (s: string) => prices.find((p) => p.symbol === s) };
  renderRoute(
    <MarketPrices
      market={market}
      wallet={{ publicKey: HOST }}
      xlm="45.1234567"
      balances={[{ code: 'USDC', issuer: CIRCLE_TESTNET_USDC_ISSUER, balance: '10.0000000' }]}
      balanceLoading={false}
      balanceError={null}
      onConnect={vi.fn()}
    />,
    { path: '/', url: '/' },
  );
  expect(screen.getByTestId('market-total')).toHaveTextContent('$15.36');
  collect();
  cleanup();
}

/** The header pill signed out and signed in, and Gift Studio for a host whose first gift was delivered. */
async function auraStates() {
  const pill = (wallet: Wallet | null) => (
    <UnifiedHeaderPill wallet={wallet} onConnect={vi.fn()} onDisconnect={vi.fn()} />
  );
  renderRoute(pill(null), { path: '/', url: '/' });
  await screen.findByTestId('aura-connect');
  collect();
  cleanup();

  auth.wallet = { connected: true, publicKey: HOST };
  setSessionToken(fakeSessionToken());
  mockApi({ 'GET /api/aura': { body: makeAura(1) } });
  renderRoute(pill(auth.wallet), { path: '/', url: '/' });
  await screen.findByTestId('aura-points');
  await userEvent.click(screen.getByRole('button', { name: /XLM price/ }));
  await screen.findByTestId('aura-next-unlock');
  collect();
  cleanup();

  renderRoute(<SkinStudio />, { path: '/skins', url: '/skins' });
  await screen.findByTestId('skin-newly-unlocked');
  await screen.findAllByTestId('skin-unlock-progress');
  collect();
  cleanup();
  auth.wallet = { connected: false, publicKey: '' };
  clearSessionToken();
  localStorage.clear();
}

const usdcOptions = (usdc: Record<string, unknown>) => ({
  body: {
    options: [{ asset: 'XLM', available: true }, { asset: 'USDC', ...usdc }],
    usdc: { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
    pricesAreTestnet: true,
  },
});

/** The USDC chooser for a wallet with a trustline, and the one-line hint for a wallet without. */
async function receiveAssetStates() {
  const user = userEvent.setup();
  const states = [
    { options: usdcOptions({ available: true, estimateAtomic: '66123456', minReceiveAtomic: '65462221' }), shows: 'receive-asset' },
    { options: usdcOptions({ available: false, reason: 'no_trustline' }), shows: 'receive-usdc-hint' },
  ];
  for (const state of states) {
    mockApi({ 'GET /api/qr/TICKET1': { body: makeTicket() }, 'GET /api/qr/payout-options': state.options });
    renderTicket();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    await screen.findByTestId(state.shows);
    collect();
    cleanup();
  }
}

const renderTicket = () => renderRoute(<QrClaimPage />, { path: '/qr-claim', url: '/qr-claim?code=TICKET1' });

async function guestStates() {
  const user = userEvent.setup();
  const ticketStates = [
    makeTicket({ active: false, status: 'RESERVED', reserved: true }),
    makeTicket({ active: false, status: 'USED', payout: confirmedPayout() }),
  ];
  for (const ticket of ticketStates) {
    mockApi({ 'GET /api/qr/TICKET1': { body: ticket } });
    renderTicket();
    await screen.findByTestId(ticket.status === 'USED' ? 'ticket-used' : 'ticket-reserved');
    collect();
    cleanup();
  }

  mockApi({ 'GET /api/qr/TICKET1': { status: 404, body: { error: 'code_not_found' } } });
  renderTicket();
  await screen.findByTestId('claim-error');
  collect();
  cleanup();

  mockApi({
    'GET /api/qr/TICKET1': [{ body: makeTicket() }, { body: makeTicket({ active: false, status: 'USED', payout: makePayout() }) }],
    'POST /api/qr/claim': { body: { success: true } },
  });
  renderTicket();
  await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
  collect();
  await user.click(screen.getByTestId('claim-confirm'));
  await screen.findByTestId('claim-success');
  collect();
  cleanup();

  // The next fixture reuses the code for a new, unclaimed ticket on a different device.
  localStorage.clear();
  sessionStorage.clear();
  mockApi({ 'GET /api/qr/TICKET1': { body: makeTicket() }, 'POST /api/qr/passes/issue': { body: { success: true } } });
  renderTicket();
  await user.click(await screen.findByTestId('save-my-spot'));
  await user.type(screen.getByTestId('save-my-spot-email'), 'b@example.com');
  collect();
  await user.click(screen.getByTestId('save-my-spot-submit'));
  await screen.findByTestId('spot-saved');
  collect();
  cleanup();
}

describe('data-testid interface used by the browser spec', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('renders every Studio, guest and Aura data-testid the browser spec relies on', async () => {
    await studioStates();
    await entryStates();
    await endState();
    await standardStates();
    await failedPayoutStates();
    await draftStates();
    await guestStates();
    await receiveAssetStates();
    await auraStates();
    await marketStates();
    const missing = [...STUDIO_IDS, ...STANDARD_IDS, ...GUEST_IDS, ...AURA_IDS, ...MARKET_IDS].filter((id) => !seen.has(id));
    expect(missing).toEqual([]);
  }, 20_000); // Ten screens in a row: about 2.5 s alone, more than the default 5 s on a busy or slow computer.
});
