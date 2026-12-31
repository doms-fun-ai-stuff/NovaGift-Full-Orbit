/**
 * Screen 2 of feature 04 (rule G11; check B-3): after a gift to a wallet is created the sender sees
 * "Invitation created" with the link read from the sender's record, a Telegram share action and Copy link.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { GUEST_A, GUEST_B, HOST, mockApi, requestsOf, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { dayHere } from '@/test/dates';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { BoundGiftInvitation } from './BoundGiftInvitation';

const NETWORK = 'Test SDF Network ; September 2015';
const LINK = 'http://127.0.0.1:30873/gift/0123456789abcdef0123456789abcdef';
const SENT = 'GET /api/bound-gifts/sent/proj_gift';
const record = (over: Record<string, unknown> = {}) => ({
  recipientId: 'rec_0', name: 'Maya (test persona)', wallet: GUEST_A, network: NETWORK, email: null, amount: '3', assetCode: 'XLM', status: 'ISSUED',
  expiresAt: '2036-12-30T12:00:00.000Z', link: LINK, redeemedAt: null, payout: null, reply: null, ...over,
});
const show = (onAnother = vi.fn()) =>
  render(<BoundGiftInvitation projectId="proj_gift" wallet={GUEST_A} label="Maya (test persona) (GAGD…Q2BS)" amount="3 XLM" designName="Signature" studio="/studio/projects/proj_gift" onAnother={onAnother} />);

describe('Invitation created', () => {
  afterEach(() => {
    cleanup();
    signOutHost();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('says "Invitation created", never that the gift was sent or delivered, with both share actions and the expiry', async () => {
    signInHost(HOST);
    mockApi({ [SENT]: { body: { gifts: [record()] } } });
    show();
    const panel = screen.getByTestId('gift-invitation');
    expect(panel).toHaveTextContent('Invitation created');
    expect(await screen.findByTestId('bound-share-link')).toHaveTextContent(LINK);
    expect(new URL(screen.getByTestId('bound-share-telegram').getAttribute('href') ?? '').searchParams.get('url')).toBe(LINK);
    expect(screen.getByTestId('bound-share-copy')).toHaveTextContent('Copy link');
    expect(screen.getByTestId('gift-invitation-expiry')).toHaveTextContent(new RegExp('^It expires .*' + dayHere('2036-12-30T12:00:00.000Z')));
    expect(panel).toHaveTextContent('3 XLM in Signature is paid and held for Maya (test persona) (GAGD…Q2BS). Only that wallet can open and collect it.');
    // Opening Telegram proves nothing: no word here may claim more than that the invitation exists.
    expect(panel).not.toHaveTextContent(/\b(sent|delivered|emailed)\b/i);
    expect(screen.getByTestId('gift-studio-link')).toHaveAttribute('href', '/studio/projects/proj_gift');
  });

  it('takes the link from the sender\'s record of this gift: the one for this wallet, and nothing is posted to get it', async () => {
    signInHost(HOST);
    const other = record({ recipientId: 'rec_1', wallet: GUEST_B, link: 'http://127.0.0.1:30873/gift/ffffffffffffffffffffffffffffffff' });
    const api = mockApi({ [SENT]: { body: { gifts: [other, record()] } } });
    show();
    expect(await screen.findByTestId('bound-share-link')).toHaveTextContent(LINK);
    expect(requestsOf(api).filter((r) => !r.key.startsWith('GET'))).toEqual([]);
  });

  it('coming back gives the same link and the same expiry', async () => {
    signInHost(HOST);
    mockApi({ [SENT]: { body: { gifts: [record()] } } });
    const first = show();
    const link = (await screen.findByTestId('bound-share-link')).textContent;
    const expiry = screen.getByTestId('gift-invitation-expiry').textContent;
    first.unmount();
    show();
    expect((await screen.findByTestId('bound-share-link')).textContent).toBe(link);
    expect(screen.getByTestId('gift-invitation-expiry').textContent).toBe(expiry);
  });

  it('works whatever the public settings say now: the gift exists', async () => {
    signInHost(HOST);
    mockApi({ [SENT]: { body: { gifts: [record()] } }, [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: false } } });
    show();
    expect(await screen.findByTestId('bound-share-telegram')).toBeVisible();
    expect(screen.getByTestId('bound-share-copy')).toBeVisible();
  });

  it('when the record cannot be read it offers Studio and a retry without promising a link', async () => {
    signInHost(HOST);
    mockApi({ [SENT]: [{ status: 500, body: { error: 'internal_server_error' } }, { body: { gifts: [record()] } }] });
    const user = userEvent.setup();
    show();
    expect(await screen.findByTestId('gift-invitation-unread')).toHaveTextContent("We could not check the invitation just now. Try again or open the gift in Studio.");
    expect(screen.queryByTestId('bound-share-telegram')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('bound-share-link')).toHaveTextContent(LINK);
  });

  it('stops saying that the gift is held, and to share it, at the expiry it shows, however fresh the record is (review 4, S11)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signInHost(HOST);
    const expiresAt = new Date(Date.now() + 3_000).toISOString();
    const api = mockApi({ [SENT]: [{ body: { gifts: [record({ expiresAt })] } }, { body: { gifts: [record({ expiresAt, status: 'EXPIRED', link: null })] } }] });
    show();
    const panel = screen.getByTestId('gift-invitation');
    expect(await screen.findByTestId('bound-share-link')).toBeVisible();
    expect(panel).toHaveTextContent('is paid and held for');
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(panel).not.toHaveTextContent(/held for|Only that wallet can|It expires/);
    expect(screen.queryByTestId('bound-share-link')).toBeNull();
    expect(panel).toHaveTextContent('Refresh the invitation to check whether you can still share it.');
    expect(requestsOf(api).filter((r) => r.key === SENT)).toHaveLength(1);
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(panel).toHaveTextContent('Expired, not collected'));
  });

  it('"Send another gift" tells the form to start afresh', async () => {
    signInHost(HOST);
    mockApi({ [SENT]: { body: { gifts: [record()] } } });
    const onAnother = vi.fn();
    const user = userEvent.setup();
    show(onAnother);
    await user.click(screen.getByRole('button', { name: 'Send another gift' }));
    await waitFor(() => expect(onAnother).toHaveBeenCalledTimes(1));
  });
});
