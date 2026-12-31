/**
 * The sender's Studio record of gifts to a wallet (feature 04; rules G5, G11, G13; checks B-3 and B-22): status,
 * expiry, the link with its share actions, the reply when it arrives, and cancelling a gift that is not collected.
 * Nothing here reads the public settings: these gifts exist.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { confirmedPayout, GUEST_A, HOST, makeFunding, makePayout, mockApi, requestsOf, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { dayHere } from '@/test/dates';
import type { Funding } from '@/api/funding.api';
import { signInHost, signOutHost } from '@/test/auraFixture';
import type { ProjectDetail } from '@/api/projects.api';
import { BoundGiftsPanel } from './BoundGiftsPanel';

const NETWORK = 'Test SDF Network ; September 2015';
const LINK = 'http://127.0.0.1:30873/gift/0123456789abcdef0123456789abcdef';
const SENT = 'GET /api/bound-gifts/sent/proj_std';
const REVOKE = 'POST /api/qr/projects/proj_std/claim-passes/pass_w/revoke';
const record = (over: Record<string, unknown> = {}) => ({
  recipientId: 'rec_w', name: 'Maya (test persona)', wallet: GUEST_A, network: NETWORK, email: null, amount: '3', assetCode: 'XLM', status: 'ISSUED',
  expiresAt: '2026-12-30T12:00:00.000Z', link: LINK, redeemedAt: null, payout: null, reply: null, ...over,
});
const project = (status: 'draft' | 'issued' | 'opened' | 'expired' = 'issued') =>
  ({
    id: 'proj_std', ownerWallet: HOST,
    recipients: [{ id: 'rec_w', name: 'Maya (test persona)', amount: '3', asset: 'XLM', status, wallet: GUEST_A, boundNetwork: NETWORK, passId: status === 'draft' ? undefined : 'pass_w', gift: null }],
  }) as unknown as ProjectDetail;
const show = (p = project(), onChanged = vi.fn(), funding?: Funding) => {
  render(<BoundGiftsPanel project={p} funding={funding} onChanged={onChanged} />);
  return onChanged;
};

describe('the sender\'s record of gifts to a wallet', () => {
  afterEach(() => {
    cleanup();
    signOutHost();
    vi.unstubAllGlobals();
  });

  it('shows nothing, and asks nothing, for a project with no gift to a wallet that was sent', () => {
    signInHost(HOST);
    const api = mockApi({});
    const { container } = render(<BoundGiftsPanel project={{ ...project('draft') }} onChanged={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
    expect(requestsOf(api).filter((r) => r.key.includes('/api/bound-gifts/'))).toEqual([]);
  });

  it('a gift waiting to be collected: the recipient, the wallet in full, the network, the expiry, the link and both share actions', async () => {
    signInHost(HOST);
    mockApi({ [SENT]: { body: { gifts: [record()] } } });
    show();
    const row = await screen.findByTestId('bound-record');
    expect(row).toHaveAttribute('data-status', 'ISSUED');
    expect(row).toHaveTextContent('Maya (test persona)');
    expect(row).toHaveTextContent('3 XLM');
    expect(within(row).getByTestId('bound-record-wallet')).toHaveTextContent(GUEST_A);
    expect(row).toHaveTextContent('Stellar Testnet');
    expect(within(row).getByTestId('bound-record-status')).toHaveTextContent('Invitation created, waiting to be collected');
    expect(within(row).getByTestId('bound-record-expiry')).toHaveTextContent(new RegExp('Expires .*' + dayHere('2026-12-30T12:00:00.000Z')));
    expect(within(row).getByTestId('bound-share-link')).toHaveTextContent(LINK);
    expect(new URL(within(row).getByTestId('bound-share-telegram').getAttribute('href') ?? '').searchParams.get('url')).toBe(LINK);
    expect(within(row).getByTestId('bound-share-copy')).toBeInTheDocument();
    expect(within(row).getByTestId('bound-record-cancel')).toBeInTheDocument();
    expect(within(row).queryByTestId('bound-record-reply')).toBeNull();
  });

  it('a collected gift: payment processing, then paid with its transaction; no share actions, no cancel', async () => {
    signInHost(HOST);
    mockApi({ [SENT]: { body: { gifts: [record({ status: 'REDEEMED', redeemedAt: '2026-12-24T10:00:00.000Z', payout: makePayout({ kind: 'GIFT', destination: GUEST_A }) })] } } });
    show(project('opened'));
    const row = await screen.findByTestId('bound-record');
    expect(within(row).getByTestId('bound-record-status')).toHaveTextContent('Collected: payment processing');
    expect(within(row).queryByTestId('bound-share-telegram')).toBeNull();
    expect(within(row).queryByTestId('bound-record-cancel')).toBeNull();
    // The link still opens the receipt for the recipient, so it stays readable.
    expect(within(row).getByTestId('bound-record-link')).toHaveTextContent(LINK);
    cleanup();

    mockApi({ [SENT]: { body: { gifts: [record({ status: 'REDEEMED', redeemedAt: '2026-12-24T10:00:00.000Z', payout: confirmedPayout({ kind: 'GIFT', destination: GUEST_A }) })] } } });
    show(project('opened'));
    const paid = await screen.findByTestId('bound-record');
    expect(within(paid).getByTestId('bound-record-status')).toHaveTextContent('Collected and paid');
    expect(paid).toHaveTextContent('b'.repeat(64));
  });

  it('shows the reply when it arrives, with when it was written', async () => {
    signInHost(HOST);
    const collected = record({ status: 'REDEEMED', redeemedAt: '2026-12-24T10:00:00.000Z', payout: confirmedPayout({ kind: 'GIFT', destination: GUEST_A }) });
    mockApi({
      [SENT]: [
        { body: { gifts: [collected] } },
        { body: { gifts: [{ ...collected, reply: { text: 'You made my day', createdAt: '2026-12-24T11:00:00.000Z', notificationId: 'ntf_1' } }] } },
      ],
    });
    const user = userEvent.setup();
    show(project('opened'));
    const row = await screen.findByTestId('bound-record');
    expect(within(row).queryByTestId('bound-record-reply')).toBeNull();
    expect(within(row).getByTestId('bound-record-no-reply')).toHaveTextContent('No thank-you yet.');
    await user.click(screen.getByTestId('bound-records-refresh'));
    const reply = await screen.findByTestId('bound-record-reply');
    expect(reply).toHaveTextContent('You made my day');
    expect(reply).toHaveTextContent(dayHere('2026-12-24T11:00:00.000Z'));
  });

  it('D2: in a project with several recipients no thank-you can arrive, and the record says so instead of promising one', async () => {
    signInHost(HOST);
    const collected = record({ status: 'REDEEMED', redeemedAt: '2026-12-24T10:00:00.000Z', payout: confirmedPayout({ kind: 'GIFT', destination: GUEST_A }) });
    mockApi({ [SENT]: { body: { gifts: [collected] } } });
    const two = project('opened');
    two.recipients.push({ ...two.recipients[0], id: 'rec_x', name: 'Ari (test persona)', passId: 'pass_x' });
    show(two);
    const rows = await screen.findAllByTestId('bound-record');
    expect(within(rows[0]).getByTestId('bound-record-reply-not-offered')).toHaveTextContent(
      'No thank-you can arrive for this gift: the recipient is offered one only when a project holds a single gift, and this project has 2 recipients.',
    );
    expect(within(rows[0]).queryByTestId('bound-record-no-reply')).toBeNull();
    expect(rows[0]).not.toHaveTextContent('The recipient can write one');
  });

  it.each([
    [makePayout({ kind: 'REFUND' }), 'The refund of 3 XLM is on its way.'],
    [confirmedPayout({ kind: 'REFUND' }), 'The refund of 3 XLM was confirmed on Stellar.'],
    [makePayout({ kind: 'REFUND', status: 'failed' }), 'The refund of 3 XLM failed. Use Try again in Studio.'],
    [makePayout({ kind: 'REFUND', status: 'failed', txHash: 'a'.repeat(64) }), 'Try again in Studio checks Stellar first.'],
    [confirmedPayout({ kind: 'REFUND', amountAtomic: '10000000' }), 'A refund of 3 XLM was requested.'],
  ] as const)('reports the refund job, not the request counter (%#)', async (job, text) => {
    signInHost(HOST);
    mockApi({ [SENT]: { body: { gifts: [record({ status: 'ENDED' })] } } });
    render(<BoundGiftsPanel project={project('expired')} payouts={[job]} onChanged={vi.fn()}
      funding={makeFunding({ required: 3, funded: 3, refunded: 3 })} />);
    expect(await screen.findByTestId('bound-record-expiry')).toHaveTextContent(text);
  });

  // Nothing simulated is presented as real: on the local simulation this refund "was confirmed on Stellar".
  it('names the ledger the refund is on once the settings have named it: the local simulation, and none before', async () => {
    signInHost(HOST);
    let settings!: () => void;
    const answered = new Promise<void>((resolve) => (settings = resolve));
    const api = mockApi({ [SENT]: { body: { gifts: [record({ status: 'ENDED' })] } }, [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, network: 'simulated' } } });
    const answers = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/qr/settings')) await answered;
      return answers(input, init);
    });
    render(<BoundGiftsPanel project={project('expired')} payouts={[confirmedPayout({ kind: 'REFUND' })]} onChanged={vi.fn()}
      funding={makeFunding({ required: 3, funded: 3, refunded: 3 })} />);
    const line = await screen.findByTestId('bound-record-expiry');
    expect(line).toHaveTextContent('The refund of 3 XLM was confirmed.');
    settings();
    await waitFor(() => expect(line).toHaveTextContent('The refund of 3 XLM was confirmed on the local simulation.'));
    expect(line).not.toHaveTextContent('Stellar');
  });

  it('D5: what an expired or cancelled gift says about its money follows the project: something to take back, already taken back, or not known', async () => {
    signInHost(HOST);
    const gone = { body: { gifts: [record({ status: 'ENDED' })] } };
    // 3 XLM paid in, nothing held: it can be taken back.
    mockApi({ [SENT]: gone });
    show(project('expired'), vi.fn(), makeFunding({ required: 3, funded: 3 }));
    expect(await screen.findByTestId('bound-record-expiry')).toHaveTextContent(
      'You cancelled it before its expiry. Its amount is no longer held. This project has 3 XLM that you can take back under Take back unspent funds.',
    );
    cleanup();
    // Taken back: nothing is left, and the record does not say it can be taken back.
    mockApi({ [SENT]: gone });
    show(project('expired'), vi.fn(), { ...makeFunding({ required: 3, funded: 3, refunded: 3 }), shortfallAtomic: '30000000', isFullyFunded: false });
    const after = await screen.findByTestId('bound-record-expiry');
    expect(after).toHaveTextContent('You cancelled it before its expiry. Its amount is no longer held. A refund of 3 XLM was requested.');
    expect(after).not.toHaveTextContent('you can take');
    cleanup();
    // The page has no funding to read: only what is certain.
    mockApi({ [SENT]: { body: { gifts: [record({ status: 'EXPIRED', expiresAt: '2026-12-20T12:00:00.000Z' })] } } });
    show(project('expired'));
    const unknown = await screen.findByTestId('bound-record-expiry');
    expect(unknown).toHaveTextContent(new RegExp('^Expired .*' + dayHere('2026-12-20T12:00:00.000Z') + '.*\\. Its amount is no longer held\\.$'));
  });

  it('an expired gift and a cancelled one say so, and point to taking the money back', async () => {
    signInHost(HOST);
    mockApi({ [SENT]: { body: { gifts: [record({ status: 'EXPIRED', expiresAt: '2026-12-20T12:00:00.000Z' })] } } });
    show(project('expired'), vi.fn(), makeFunding({ required: 3, funded: 3 }));
    const expired = await screen.findByTestId('bound-record');
    expect(within(expired).getByTestId('bound-record-status')).toHaveTextContent('Expired, not collected');
    expect(expired).toHaveTextContent('Its amount is no longer held. This project has 3 XLM that you can take back under Take back unspent funds.');
    expect(within(expired).queryByTestId('bound-record-cancel')).toBeNull();
    expect(within(expired).queryByTestId('bound-share-telegram')).toBeNull();
    cleanup();

    mockApi({ [SENT]: { body: { gifts: [record({ status: 'ENDED' })] } } });
    show(project('expired'));
    const ended = await screen.findByTestId('bound-record');
    expect(within(ended).getByTestId('bound-record-status')).toHaveTextContent('Cancelled, not collected');
    expect(within(ended).queryByTestId('bound-record-cancel')).toBeNull();
  });

  it('cancels a gift that is not collected, after one more press, through the existing release route, once', async () => {
    signInHost(HOST);
    const api = mockApi({
      [SENT]: [{ body: { gifts: [record()] } }, { body: { gifts: [record({ status: 'ENDED' })] } }],
      [REVOKE]: { body: { success: true, message: 'Claim Pass revoked successfully' } },
    });
    const user = userEvent.setup();
    const onChanged = show();
    await user.click(await screen.findByTestId('bound-record-cancel'));
    // Nothing happens on the first press: the sender is told what cancelling does.
    expect(requestsOf(api).filter((r) => r.key === REVOKE)).toEqual([]);
    const ask = screen.getByRole('alertdialog', { name: 'Cancel this gift?' });
    expect(ask).toHaveTextContent('If you cancel, the 3 XLM will return to the project. The link stops working for Maya (test persona), who is not told.');
    await user.dblClick(within(ask).getByTestId('bound-record-cancel-confirm'));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(requestsOf(api).filter((r) => r.key === REVOKE)).toHaveLength(1);
    await waitFor(() => expect(screen.getByTestId('bound-record-status')).toHaveTextContent('Cancelled, not collected'));
  });

  it('Keep it closes the question and cancels nothing', async () => {
    signInHost(HOST);
    const api = mockApi({ [SENT]: { body: { gifts: [record()] } }, [REVOKE]: { body: { success: true } } });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByTestId('bound-record-cancel'));
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(requestsOf(api).filter((r) => r.key === REVOKE)).toEqual([]);
  });

  it('a gift collected a moment ago cannot be cancelled: the refusal is said in words and the record is read again', async () => {
    signInHost(HOST);
    mockApi({
      [SENT]: [{ body: { gifts: [record()] } }, { body: { gifts: [record({ status: 'REDEEMED', redeemedAt: '2026-12-24T10:00:00.000Z', payout: makePayout({ kind: 'GIFT', destination: GUEST_A }) })] } }],
      [REVOKE]: { status: 400, body: { error: 'pass_redeemed', message: 'Cannot revoke a redeemed pass' } },
    });
    const user = userEvent.setup();
    const onChanged = show();
    await user.click(await screen.findByTestId('bound-record-cancel'));
    await user.click(screen.getByTestId('bound-record-cancel-confirm'));
    expect(await screen.findByRole('alert')).toHaveTextContent('This gift was already collected, so it can no longer be cancelled.');
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(await screen.findByTestId('bound-record-status')).toHaveTextContent('Collected: payment processing');
  });

  it('the record, the share actions and the cancel work whatever the public settings say: the gift exists', async () => {
    signInHost(HOST);
    const api = mockApi({
      [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: false } },
      [SENT]: [{ body: { gifts: [record()] } }, { body: { gifts: [record({ status: 'ENDED' })] } }],
      [REVOKE]: { body: { success: true } },
    });
    const user = userEvent.setup();
    show();
    const row = await screen.findByTestId('bound-record');
    expect(within(row).getByTestId('bound-share-telegram')).toBeInTheDocument();
    expect(within(row).getByTestId('bound-share-copy')).toBeInTheDocument();
    await user.click(within(row).getByTestId('bound-record-cancel'));
    await user.click(screen.getByTestId('bound-record-cancel-confirm'));
    await waitFor(() => expect(requestsOf(api).filter((r) => r.key === REVOKE)).toHaveLength(1));
  });

  it('says so when the record cannot be read, and reads it again on Refresh', async () => {
    signInHost(HOST);
    mockApi({ [SENT]: [{ status: 500, body: { error: 'internal_server_error' } }, { body: { gifts: [record()] } }] });
    const user = userEvent.setup();
    show();
    expect(await screen.findByTestId('bound-records-unread')).toHaveTextContent('The record of these gifts could not be read just now.');
    await user.click(screen.getByTestId('bound-records-refresh'));
    expect(await screen.findByTestId('bound-record')).toBeInTheDocument();
  });
});
