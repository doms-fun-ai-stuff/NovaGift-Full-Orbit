import { readPresentation } from '@/lib/presentation';
/**
 * Screen 1 in Studio (feature 04; rules G1, G9, G13; check B-1): a project with a recipient bound to a wallet is
 * sent only after the sender has confirmed that wallet, and the send lists it. A project without one is as before.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { confirmedPayout, GUEST_A, GUEST_B, HOST, makeFunding, makePayout, makeRecipientRow, makeStandardProjectResponse, mockApi, requestsOf, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { shortAddress } from '@/lib/stellarAddress';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: true }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const NETWORK = 'Test SDF Network ; September 2015';
const PROJECT = 'GET /api/qr/projects/proj_std';
const SEND = 'POST /api/qr/projects/proj_std/standard/send';
/** A recipient row bound to a wallet, as GET /api/qr/projects/:id returns it: no email, the network kept with the row. */
const boundRow = (over: Record<string, unknown> = {}) => ({
  id: 'rec_w', name: 'Maya (test persona)', email: null, wallet: GUEST_A, amount: '3', assetCode: 'XLM', channel: 'EMAIL', status: 'DRAFT',
  claimPassId: null, metadata: { bound: { network: NETWORK } }, pass: null, ...over,
});
const six = (funded: number) => makeFunding({ required: 6, funded });
/** A server that makes gifts to a wallet, and a project paid for in full: the funding is what the recipients add up to. */
const routes = (recipients: unknown[], extra: Record<string, unknown> = {}) => {
  const total = (recipients as { amount: string }[]).reduce((sum, r) => sum + Number(r.amount), 0);
  const funding = makeFunding({ required: total, funded: total });
  return {
    [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true } },
    [PROJECT]: { body: makeStandardProjectResponse({ funding, recipients, status: 'ACTIVE' }) },
    'GET /api/recipients/proj_std': { body: { recipients } },
    'GET /api/qr/projects/proj_std/funding': { body: { funding } },
    'GET /api/outbox/projects/proj_std/payouts': { body: { payouts: [] } },
    [`GET /accounts/${HOST}`]: { body: {} },
    ...extra,
  };
};
/** The same for two recipients, with a list, a record and a balance that show the gifts as out once a send was answered. */
const sendingServer = (recipients: Record<string, unknown>[], sent: number) => {
  const expiresAt = '2026-12-30T12:00:00Z';
  let rows = recipients;
  const out = () => rows !== recipients;
  const funding = () => (out() ? makeFunding({ required: 6, funded: 6, reserved: 6 }) : six(6));
  return mockApi(routes(recipients, {
    [PROJECT]: () => ({ body: makeStandardProjectResponse({ funding: funding(), recipients: rows, status: 'ACTIVE' }) }),
    'GET /api/recipients/proj_std': () => ({ body: { recipients: rows } }),
    'GET /api/qr/projects/proj_std/funding': () => ({ body: { funding: funding() } }),
    'GET /api/bound-gifts/sent/proj_std': () => ({ body: { gifts: !out() ? [] : rows.filter((r) => r.wallet).map((r) => ({
      recipientId: r.id, name: r.name, wallet: r.wallet, network: NETWORK, email: null, amount: '3', assetCode: 'XLM', status: 'ISSUED', expiresAt,
      link: 'http://127.0.0.1:30873/gift/0123456789abcdef0123456789abcdef', redeemedAt: null, payout: null, reply: null,
    })) } }),
    [SEND]: () => {
      rows = recipients.map((r) => ({ ...r, status: 'ISSUED', claimPassId: 'pass_' + r.id, pass: { status: 'ISSUED', expiresAt, redeemedAt: null, walletAddress: null, payout: null } }));
      return { body: { sent, expiresAt, funding: funding() } };
    },
  }));
};
const open = () => renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_std' });

describe('a STANDARD project with a recipient bound to a wallet', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  // One 3 XLM invitation, with 2 XLM left over after the host lowered the amount.
  function invitation(missAfterCancel = false) {
    const expiresAt = '2026-12-30T12:00:00.000Z';
    const revoke = 'POST /api/qr/projects/proj_std/claim-passes/pass_w/revoke';
    const refund = 'POST /api/qr/projects/proj_std/refund';
    const first = makePayout({ id: 'first', kind: 'REFUND', codeId: null, amountAtomic: '20000000', destination: HOST });
    const second = makePayout({ id: 'second', kind: 'REFUND', codeId: null, destination: HOST });
    let ended = false;
    let refunds: typeof first[] = [];
    let failNextRead = false;
    const funding = () => makeFunding({
      funded: 5, required: 3, reserved: ended ? 0 : 3, refunded: refunds.length === 2 ? 5 : refunds.length ? 2 : 0,
    });
    const recipients = () => [boundRow({
      status: ended ? 'EXPIRED' : 'ISSUED', claimPassId: 'pass_w',
      pass: { status: ended ? 'EXPIRED' : 'ISSUED', expiresAt, redeemedAt: null, walletAddress: null, payout: null },
    })];
    const api = mockApi(routes(recipients(), {
      [PROJECT]: () => ({ body: makeStandardProjectResponse({ recipients: recipients(), funding: funding(), status: 'ACTIVE' }) }),
      'GET /api/qr/projects/proj_std/funding': () => ({ body: { funding: funding() } }),
      'GET /api/bound-gifts/sent/proj_std': () => ({ body: { gifts: [{
        recipientId: 'rec_w', wallet: GUEST_A, amount: '3', assetCode: 'XLM', network: NETWORK,
        status: ended ? 'ENDED' : 'ISSUED', expiresAt, link: ended ? null : 'http://127.0.0.1/gift/test',
      }] } }),
      'GET /api/outbox/projects/proj_std/payouts': () => {
        if (!failNextRead) return { body: { payouts: refunds } };
        failNextRead = false;
        return { status: 503 };
      },
      [revoke]: () => {
        ended = true;
        failNextRead = missAfterCancel;
        return { body: { success: true } };
      },
      [refund]: () => {
        const payout = refunds.length ? second : first;
        refunds = [payout, ...refunds];
        failNextRead = payout === second;
        return { body: { payout, refundAtomic: payout.amountAtomic, funding: funding() } };
      },
    }));
    open();
    return {
      requests: () => requestsOf(api).filter(r => r.key === refund || r.key === revoke),
      confirmFirst: () => { refunds = [confirmedPayout({ ...first, status: 'confirmed' })]; },
    };
  }

  it('N2 · opening the cancellation question leaves the gift held until the host confirms', async () => {
    const page = invitation();
    await userEvent.click(await screen.findByTestId('bound-record-cancel'));
    expect(screen.getByTestId('studio-reserved')).toHaveTextContent('3 XLM');
    const question = screen.getByRole('alertdialog');
    expect.soft(question.textContent?.includes('is no longer held')).toBe(false);
    expect.soft(question.textContent).toMatch(/if you cancel/i);
    await userEvent.click(within(question).getByText('Keep it'));
    expect(page.requests()).toEqual([]);
    expect(screen.getByTestId('studio-reserved')).toHaveTextContent('3 XLM');
    expect(screen.getByTestId('bound-share-link')).toBeVisible();
  });

  it('N2 · cancellation succeeds but the project refresh fails once, leaving only the wallet record current', async () => {
    invitation(true);
    await userEvent.click(await screen.findByTestId('bound-record-cancel'));
    await userEvent.click(screen.getByTestId('bound-record-cancel-confirm'));
    await waitFor(() => expect(screen.getByTestId('bound-record-status')).toHaveTextContent('Cancelled'));
    expect(screen.queryByTestId('bound-share-link')).toBeNull();
    expect(screen.queryByText(/Every gift is ready/)).toBeNull();
  });

  it('S24 · take back the excess, cancel while it is queued, then take back the released gift', async () => {
    const page = invitation();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));
    expect(await screen.findByTestId('refund-status')).toHaveTextContent('Refund of 2 XLM: on its way');
    await user.click(screen.getByTestId('bound-record-cancel'));
    await user.click(screen.getByTestId('bound-record-cancel-confirm'));
    await waitFor(() => expect(screen.getByTestId('studio-available')).toHaveTextContent('3 XLM'));
    expect(screen.queryByTestId('refund-unspent')).toBeNull();
    expect.soft(screen.getByTestId('bound-record-expiry').textContent).not.toContain('you can take back');
    page.confirmFirst();
    await user.click(screen.getAllByRole('button', { name: 'Refresh' }).find(b => b.dataset.testid !== 'bound-records-refresh')!);
    const again = await screen.findByTestId('refund-unspent');
    expect(again).toHaveTextContent('Take back 3 XLM');
    expect(screen.getByTestId('refund-status')).toHaveTextContent('Refund of 2 XLM: confirmed');
    await user.click(again);
    await user.click(screen.getByTestId('refund-confirm'));
    // The second POST succeeded but the next payouts read failed. The first job is still cached.
    await waitFor(() => expect(page.requests()).toHaveLength(3));
    await waitFor(() => expect(screen.getByTestId('refund-status').textContent).toContain('Refund of 3 XLM: on its way'));
    expect.soft(screen.queryByTestId('refund-unspent')).toBeNull();
    expect.soft(screen.getByTestId('bound-record-expiry').textContent).not.toContain('you can take back');
  });

  it('explains the block on preparing, saving and sending when wallet gifts are off', async () => {
    mockApi(routes([makeRecipientRow(1), boundRow()], { [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: false } } }));
    open();
    expect(await screen.findByText(/Remove the unsent wallet recipients to prepare funding, save the message or send the remaining gifts./)).toBeVisible();
    expect(screen.getByText(/Every recipient sees the same message on their gift./)).toBeVisible();
    expect(screen.queryByText(/Each of the 2 recipients gets an email/)).toBeNull();
    expect(screen.getByTestId('standard-send')).toBeDisabled();
  });

  it('lists the wallet with the recipient, says who can collect, and offers Remove but no Edit for it', async () => {
    mockApi(routes([makeRecipientRow(1), boundRow()]));
    open();
    const rows = await screen.findAllByTestId('recipient-row');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).queryByTestId('recipient-bound')).toBeNull();
    expect(within(rows[0]).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    const bound = within(rows[1]).getByTestId('recipient-bound');
    expect(bound).toHaveTextContent(`Wallet ${shortAddress(GUEST_A)}: only this wallet can open and collect it`);
    expect(within(rows[1]).queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(within(rows[1]).getByRole('button', { name: 'Remove' })).toBeInTheDocument();
  });

  it('a refund during review blocks only Send and leaves Back available', async () => {
    const recipients = [makeRecipientRow(1), boundRow()];
    let funding = six(6);
    const api = mockApi(routes(recipients, {
      'GET /api/recipients/proj_std': { body: { recipients } },
      'GET /api/qr/projects/proj_std/funding': () => ({ body: { funding } }),
    }));
    open();
    await userEvent.click(await screen.findByTestId('standard-send'));
    await waitFor(() => expect(screen.getByTestId('bound-confirm-send')).toBeEnabled());
    funding = { ...six(0), fundedAtomic: '60000000', refundedAtomic: '60000000' };
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    const confirm = screen.getByTestId('bound-confirm-send');
    await waitFor(() => expect(confirm).toBeDisabled());
    expect(confirm).not.toHaveTextContent('Sending…');
    expect(screen.getByTestId('bound-confirm')).toHaveTextContent('This project is not fully funded. Complete funding before sending.');
    expect(screen.getByTestId('bound-confirm-back')).toBeEnabled();
    await userEvent.click(screen.getByTestId('bound-confirm-back'));
    expect(screen.queryByTestId('bound-confirm')).toBeNull();
    expect(requestsOf(api).filter(r => r.key === SEND)).toEqual([]);
  });

  it.each(['failed', 'incomplete'])('blocks sending after a %s username read and retries without reloading', async reason => {
    const recipients = [boundRow({ metadata: { bound: { network: NETWORK, username: 'Maya_2' } } })];
    const read = 'GET /api/recipients/proj_std';
    const api = mockApi(routes(recipients, {
      [read]: [reason === 'failed' ? { status: 503 } : { body: { recipients: [] } }, { body: { recipients } }],
      [SEND]: { body: { sent: 1, expiresAt: '2026-12-30T12:00:00Z', funding: six(6) } },
    }));
    open();
    const start = await screen.findByTestId('standard-send');
    await userEvent.click(start);
    const confirm = screen.queryByTestId('bound-confirm-send');
    if (confirm) await userEvent.click(confirm);
    expect(requestsOf(api).some(r => r.key === SEND)).toBe(false);
    expect(start).toBeDisabled();
    expect(screen.getByText(/could not read the stored usernames/i)).toBeVisible();
    await userEvent.click(screen.getByTestId('standard-retry-usernames'));
    await waitFor(() => expect(start).toBeEnabled());
    expect(requestsOf(api).filter(r => r.key === read)).toHaveLength(2);
    await userEvent.click(start);
    expect(await screen.findByTestId('bound-confirm')).toHaveTextContent('Maya_2');
    await userEvent.click(screen.getByTestId('bound-confirm-send'));
    expect(requestsOf(api).find(r => r.key === SEND)?.body).toMatchObject({ expected: [{ username: 'Maya_2' }] });
  });

  it.each(['email', 'wallet'])('refreshes without a success count or expiry when a %s send issued nothing new', async kind => {
    const recipients = [makeRecipientRow(1), kind === 'wallet' ? boundRow() : makeRecipientRow(2)];
    const api = sendingServer(recipients, 0);
    open();
    await userEvent.click(await screen.findByTestId('standard-send'));
    if (kind === 'wallet') await userEvent.click(await screen.findByTestId('bound-confirm-send'));
    const status = await screen.findByRole('status');
    expect(status).not.toHaveTextContent(/Sent 0 gifts|links expire|Invitation created/);
    expect(status).toHaveTextContent('No new gifts were sent.');
    await waitFor(() => expect(requestsOf(api).filter(r => r.key === PROJECT).length).toBeGreaterThan(1));
  });

  it('disables the final confirmation without claiming to send when the signature changes', async () => {
    const api = mockApi(routes([makeRecipientRow(1), boundRow()]));
    open();
    await userEvent.click(await screen.findByTestId('standard-send'));
    await userEvent.type(screen.getByTestId('standard-sender-name'), 'Jules');
    const confirm = screen.getByTestId('bound-confirm-send');
    expect(confirm).toBeDisabled();
    expect(confirm).not.toHaveTextContent('Sending…');
    expect(screen.getByTestId('bound-confirm-back')).toBeEnabled();
    expect(screen.getByTestId('standard-save-before-send')).toBeVisible();
    expect(requestsOf(api).filter(r => r.key === SEND)).toEqual([]);
  });

  it('asks the sender to confirm the wallet, in full, before anything is sent; then sends once with the wallet listed', async () => {
    const api = sendingServer([makeRecipientRow(1), boundRow()], 2);
    const user = userEvent.setup();
    open();
    expect(await screen.findByTestId('funding-status')).toHaveTextContent('Funded');
    expect(screen.getByText(/A recipient added by wallet gets no email: you share their link yourself/)).toBeInTheDocument();
    await user.click(screen.getByTestId('standard-send'));

    const box = await screen.findByTestId('bound-confirm');
    expect(within(box).getByTestId('bound-confirm-network')).toHaveTextContent('Stellar Testnet');
    expect(within(box).getAllByTestId('bound-confirm-wallet').map((el) => el.textContent)).toEqual([GUEST_A]);
    expect(within(box).getByTestId('bound-confirm-name')).toHaveTextContent('Maya (test persona)');
    expect(within(box).getByTestId('bound-confirm-expiry')).toHaveTextContent(/^This gift expires 7 days after you send it \(about .+\)\.$/);
    expect(within(box).getByTestId('bound-confirm-only')).toHaveTextContent('Only this wallet can open and collect the gift.');
    expect(within(box).getByTestId('bound-confirm-lost')).toHaveTextContent('A recipient who loses access to this wallet cannot collect the gift.');
    expect(requestsOf(api).filter((r) => r.key === SEND)).toEqual([]);

    await user.dblClick(within(box).getByTestId('bound-confirm-send'));
    expect(await screen.findByRole('status')).toHaveTextContent('1 gift emailed. Invitation created for 1 wallet: share its link from the gifts to a wallet on this page.');
    expect(requestsOf(api).filter((r) => r.key === SEND)).toEqual([
      {
        key: SEND,
        body: {
          expectedDesign: { note: '', senderName: '', presentation: readPresentation(null) }, expiresInMinutes: 10080,
          expected: [{ email: 'guest1@example.test', amountAtomic: '30000000' }, { email: '', amountAtomic: '30000000', wallet: GUEST_A, network: NETWORK }],
        },
      },
    ]);
  });

  it('D1: the confirmation at Send gifts cautions when a gift to a wallet is under the new-wallet minimum', async () => {
    mockApi(routes([boundRow({ amount: '1' })]));
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('standard-send'));
    expect(await screen.findByTestId('bound-confirm-caution')).toHaveTextContent(
      'A gift under 3 XLM cannot open a new wallet on Stellar. If a wallet named here is not on Stellar when you send, its gift is refused and nothing is held for it: what you paid stays in this project.',
    );
  });

  it('Back from the confirmation sends nothing', async () => {
    const api = mockApi(routes([boundRow()], { [SEND]: { body: { sent: 1, expiresAt: '2026-12-30T12:00:00Z', funding: six(6) } } }));
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('standard-send'));
    await user.click(await screen.findByTestId('bound-confirm-back'));
    expect(screen.queryByTestId('bound-confirm')).toBeNull();
    expect(screen.getByTestId('standard-send')).toBeEnabled();
    expect(requestsOf(api).filter((r) => r.key === SEND)).toEqual([]);
  });

  it('shows the server\'s refusal of a wallet in the server\'s own words, and sends nothing', async () => {
    const words = 'This wallet does not exist on Stellar yet, and a new wallet needs at least 3 XLM to open. Send at least 3 XLM, or ask the recipient to use a wallet that has already received XLM.';
    mockApi(routes([boundRow({ amount: '1' })], { [SEND]: { status: 400, body: { error: 'wallet_not_activated', message: words, newWalletMinAtomic: '30000000' } } }));
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('standard-send'));
    await user.click(await screen.findByTestId('bound-confirm-send'));
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
  });

  it('after sending, the page shows the record of the gift with its link, and cancelling it goes through the release route', async () => {
    const LINK = 'http://127.0.0.1:30873/gift/0123456789abcdef0123456789abcdef';
    const sentRow = boundRow({ status: 'ISSUED', claimPassId: 'pass_w', pass: { status: 'ISSUED', expiresAt: '2026-12-30T12:00:00.000Z', redeemedAt: null, walletAddress: null, payout: null } });
    const record = (status: string) => ({
      recipientId: 'rec_w', name: 'Maya (test persona)', wallet: GUEST_A, network: NETWORK, email: null, amount: '3', assetCode: 'XLM', status,
      expiresAt: '2026-12-30T12:00:00.000Z', link: LINK, redeemedAt: null, payout: null, reply: null,
    });
    const REVOKE = 'POST /api/qr/projects/proj_std/claim-passes/pass_w/revoke';
    const api = mockApi(routes([sentRow], {
      'GET /api/bound-gifts/sent/proj_std': [{ body: { gifts: [record('ISSUED')] } }, { body: { gifts: [record('ENDED')] } }],
      [REVOKE]: { body: { success: true } },
    }));
    const user = userEvent.setup();
    open();
    const row = await screen.findByTestId('bound-record');
    expect(within(row).getByTestId('bound-record-wallet')).toHaveTextContent(GUEST_A);
    expect(within(row).getByTestId('bound-share-link')).toHaveTextContent(LINK);
    // Nothing was sent to anyone: the list and the send step say what exists, an invitation to share.
    expect(screen.getByTestId('recipient-status')).toHaveTextContent('Invitation created, waiting to be collected');
    expect(screen.getByText('Every gift is ready: a gift to a wallet waits for you to share its link, below.')).toBeInTheDocument();
    expect(screen.queryByText('Every gift has been sent.')).toBeNull();
    expect(screen.queryByText('Sent, waiting for claim')).toBeNull();
    // The list is locked once a gift was sent, as for any project.
    expect(screen.queryByTestId('add-recipients')).toBeNull();
    await user.click(within(row).getByTestId('bound-record-cancel'));
    await user.click(screen.getByTestId('bound-record-cancel-confirm'));
    await waitFor(() => expect(requestsOf(api).filter((r) => r.key === REVOKE)).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId('bound-record-status')).toHaveTextContent('Cancelled, not collected'));
  });

  it('D4: a gift to a wallet has one status, the same in the recipients list and in its record, and step 2 stays true afterwards', async () => {
    const SENT = 'GET /api/bound-gifts/sent/proj_std';
    const WAITING = 'Every gift is ready: a gift to a wallet waits for you to share its link, below.';
    const DONE = 'Nothing is left to send. The record below says what became of each gift to a wallet.';
    const paid = confirmedPayout({ kind: 'GIFT', destination: GUEST_A });
    const row = (status: string, pass: string, payout: unknown = null) =>
      boundRow({ status, claimPassId: 'pass_w', pass: { status: pass, expiresAt: '2026-12-30T12:00:00.000Z', redeemedAt: payout ? '2026-12-24T10:00:00.000Z' : null, walletAddress: payout ? GUEST_A : null, payout } });
    const record = (status: string, payout: unknown = null) => ({
      recipientId: 'rec_w', name: 'Maya (test persona)', wallet: GUEST_A, network: NETWORK, email: null, amount: '3', assetCode: 'XLM', status,
      expiresAt: '2026-12-30T12:00:00.000Z', link: 'http://127.0.0.1:30873/gift/0123456789abcdef0123456789abcdef', redeemedAt: payout ? '2026-12-24T10:00:00.000Z' : null, payout, reply: null,
    });
    const cases: [unknown, unknown, string, string][] = [
      // The project page calls a cancelled gift and an expired one the same thing (EXPIRED); only the record tells them apart.
      [row('EXPIRED', 'EXPIRED'), record('ENDED'), 'Cancelled, not collected', DONE],
      [row('EXPIRED', 'EXPIRED'), record('EXPIRED'), 'Expired, not collected', DONE],
      [row('ISSUED', 'ISSUED'), record('ISSUED'), 'Invitation created, waiting to be collected', WAITING],
      [row('OPENED', 'REDEEMED', paid), record('REDEEMED', paid), 'Collected and paid', DONE],
    ];
    for (const [recipient, gift, words, step] of cases) {
      mockApi(routes([recipient], { [SENT]: { body: { gifts: [gift] } } }));
      open();
      expect(await screen.findByTestId('bound-record-status'), words).toHaveTextContent(words);
      await waitFor(() => expect(screen.getByTestId('recipient-status').textContent, words).toBe(words));
      expect(screen.getByTestId('bound-record-status').textContent).toBe(words);
      expect(screen.getByText(step)).toBeInTheDocument();
      expect(screen.queryByText('Expired, not claimed')).toBeNull();
      cleanup();
    }
    // The record cannot be read: the list says only what is certain, never "expired" for a gift that may have been cancelled.
    mockApi(routes([row('EXPIRED', 'EXPIRED')], { [SENT]: { status: 500, body: { error: 'internal' } } }));
    open();
    expect(await screen.findByTestId('bound-records-unread')).toBeInTheDocument();
    expect(screen.getByTestId('recipient-status').textContent).toBe('Not collected: expired or cancelled');
  });

  it('an emailed gift keeps its words: "Sent, waiting for claim" and "Every gift has been sent."', async () => {
    const emailed = (n: number) => ({ ...makeRecipientRow(n, { status: 'ISSUED', pass: { status: 'ISSUED', expiresAt: '2026-12-30T12:00:00.000Z', redeemedAt: null, walletAddress: null, payout: null } }), claimPassId: `pass_${n}` });
    mockApi(routes([emailed(1), emailed(2)]));
    open();
    expect((await screen.findAllByTestId('recipient-status')).map((cell) => cell.textContent)).toEqual(['Sent, waiting for claim', 'Sent, waiting for claim']);
    expect(screen.getByText('Every gift has been sent.')).toBeInTheDocument();
  });

  it('a project with no such recipient shows no record of gifts to a wallet and asks for none', async () => {
    const api = mockApi(routes([1, 2].map((n) => makeRecipientRow(n))));
    open();
    expect(await screen.findByTestId('funding-status')).toHaveTextContent('Funded');
    expect(screen.queryByTestId('bound-records')).toBeNull();
    expect(requestsOf(api).filter((r) => r.key.includes('/api/bound-gifts/'))).toEqual([]);
  });

  it('a project with no such recipient sends as before: no confirmation, no wallet in what it lists', async () => {
    const api = mockApi({
      ...routes([1, 2].map((n) => makeRecipientRow(n))),
      [SEND]: { body: { sent: 2, expiresAt: '2026-12-30T12:00:00Z', funding: six(6) } },
    });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('standard-send'));
    expect(await screen.findByText(/Sent 2 gifts\./)).toBeInTheDocument();
    expect(screen.queryByTestId('bound-confirm')).toBeNull();
    await waitFor(() => expect(requestsOf(api).filter((r) => r.key === SEND)).toHaveLength(1));
    expect(requestsOf(api).find((r) => r.key === SEND)?.body).toEqual({
      expectedDesign: { note: '', senderName: '', presentation: readPresentation(null) }, expiresInMinutes: 10080,
      expected: [1, 2].map((n) => ({ email: `guest${n}@example.test`, amountAtomic: '30000000' })),
    });
  });

  it('labels stored names without claiming verification after rollback, then reviews only the refused binding without its username', async () => {
    const named = (id: string, wallet: string, username: string) =>
      boundRow({ id, wallet, name: 'Maya', metadata: { bound: { network: NETWORK, username } } });
    const recipients = [named('rec_w', GUEST_A, 'Maya_2'), named('rec_b', GUEST_B, 'Lee_2')];
    const api = mockApi(routes(recipients, {
      'GET /api/recipients/proj_std': { body: { recipients } },
      [SEND]: [
        { status: 409, body: { error: 'username_changed', ids: ['rec_w'] } },
        { body: { sent: 2, expiresAt: '2026-12-30T12:00:00Z', funding: six(6) } },
      ],
    }));
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('standard-send'));
    expect(screen.getByTestId('bound-confirm')).not.toHaveTextContent('Verified name:');
    expect(screen.getByTestId('bound-confirm')).toHaveTextContent('Username: Maya_2');
    expect(screen.getAllByTestId('bound-confirm-username').map(el => el.textContent)).toEqual(['Maya_2', 'Lee_2']);
    await user.click(screen.getByTestId('bound-confirm-send'));
    const first = { email: '', amountAtomic: '30000000', wallet: GUEST_A, network: NETWORK };
    const second = { ...first, wallet: GUEST_B, username: 'Lee_2' };
    const sends = () => requestsOf(api).filter(r => r.key === SEND).map(r => r.body);
    expect(sends()).toEqual([{ expectedDesign: { note: '', senderName: '', presentation: readPresentation(null) }, expiresInMinutes: 10080, expected: [{ ...first, username: 'Maya_2' }, second] }]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Maya_2');
    await user.click(screen.getByTestId('standard-send'));
    expect(screen.getByTestId('bound-confirm')).not.toHaveTextContent('Verified name:');
    expect(screen.getByTestId('bound-confirm')).toHaveTextContent('Username: Maya_2');
    await user.click(screen.getByTestId('bound-confirm-back'));
    await user.click(screen.getByTestId('standard-review-address'));
    expect(screen.getByTestId('bound-confirm')).not.toHaveTextContent('Verified name:');
    expect(screen.getByTestId('bound-confirm-username')).toHaveTextContent('Lee_2');
    expect(screen.getAllByTestId('bound-confirm-wallet').map(el => el.textContent)).toEqual([GUEST_A, GUEST_B]);
    expect(sends()).toHaveLength(1);
    await user.dblClick(screen.getByTestId('bound-confirm-send'));
    expect(sends()[1]).toEqual({ expectedDesign: { note: '', senderName: '', presentation: readPresentation(null) }, expiresInMinutes: 10080, expected: [{ ...first, walletOnly: true }, second] });
    expect(sends()).toHaveLength(2);
  });

  it('shows the original username beside the sent wallet without asking the public directory', async () => {
    const row = boundRow({ status: 'ISSUED', claimPassId: 'pass_w', metadata: { bound: { network: NETWORK, username: 'Maya_2' } } });
    const gift = { recipientId: row.id, name: 'Maya', wallet: row.wallet, network: NETWORK, amount: '3', assetCode: 'XLM',
      status: 'ISSUED', expiresAt: '2026-12-30T12:00:00Z', link: null, redeemedAt: null, payout: null, reply: null };
    const api = mockApi(routes([row], {
      'GET /api/recipients/proj_std': { body: { recipients: [row] } },
      'GET /api/bound-gifts/sent/proj_std': { body: { gifts: [gift] } },
    }));
    open();
    const record = await screen.findByTestId('bound-record');
    expect(await within(record).findByTestId('bound-record-username')).toHaveTextContent('Maya_2');
    expect(within(record).getByTestId('bound-record-wallet')).toHaveTextContent(GUEST_A);
    expect(requestsOf(api).some(r => r.key.includes('/api/names'))).toBe(false);
  });
});
