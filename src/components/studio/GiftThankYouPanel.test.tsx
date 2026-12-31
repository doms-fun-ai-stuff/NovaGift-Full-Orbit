/**
 * Queued item 7: the gift's own page in Studio shows the sender's note to the recipient and whether a thank-you
 * arrived, with a way to open it (the existing private dialog).
 *
 * The server names a thank-you's gift only in the private answer to opening it, so the page knows of one once the
 * sender has opened it in this tab. It never opens one by itself (that would mark it read), and when none is
 * known it says only what is true.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@/test-utils';
import type { ProjectDetail } from '@/api/projects.api';
import { ThankYouDetailDialog } from '@/components/thanks/ThankYouDetailDialog';
import { forgetThankYous } from '@/components/thanks/thankYouIndex';
import { formatDateTime } from '@/lib/formatTime';
import { GUEST_A, GUEST_B, HOST, confirmedPayout, makePayout, mockApi, requestsOf } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { GiftThankYouPanel } from './GiftThankYouPanel';

const AT = '2026-12-22T15:00:00.000Z';
const PRIVATE = 'You made my day 💙 (private words)';
const OWN_NOTE = 'Happy birthday, Bob!\nFrom all of us.';
const LIST = 'GET /api/notifications';
const OPEN = 'POST /api/thanks/notifications/n_ty_1/open';
const detail = { text: PRIVATE, recipientLabel: 'Bob', createdAt: AT, read: true, gift: { projectId: 'proj_gift', amount: '3', assetCode: 'XLM', presentation: null } };
const row = (id: string, read: boolean) => ({ id, type: 'thank_you', title: 'Thank-you', message: 'You received a thank-you', timestamp: Date.parse(AT), read });
const list = (rows: unknown[]) => ({ body: { ok: true, data: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: rows } } });

type Status = 'draft' | 'issued' | 'opened' | 'expired';
function gift(status: Status, { payout = 'confirmed', note = OWN_NOTE as string | null, senderName = 'Alice' as string | null, recipients = 1 } = {}): ProjectDetail {
  const paid = payout === 'confirmed' ? confirmedPayout({ id: 'job_gift', kind: 'GIFT', destination: GUEST_B }) : makePayout({ id: 'job_gift', kind: 'GIFT', destination: GUEST_B });
  return {
    id: 'proj_gift',
    name: 'Gift for bob@example.test',
    kind: 'STANDARD',
    status: 'ACTIVE',
    ownerWallet: HOST,
    funding: null,
    qrEvent: { id: 'evt_1', note, senderName },
    recipients: Array.from({ length: recipients }, (_, i) => ({
      id: `rec_${i}`, name: 'Bob', email: i === 0 ? 'bob@example.test' : `other${i}@example.test`, amount: '3', asset: 'XLM', channel: 'email', status,
      gift: status === 'draft' ? null : { expiresAt: AT, redeemedAt: status === 'opened' ? AT : null, destination: status === 'opened' ? GUEST_B : null, payout: status === 'opened' ? paid : null },
    })),
  } as unknown as ProjectDetail;
}
const state = () => screen.getByTestId('gift-thank-you-state');
const calls = (api: ReturnType<typeof mockApi>, key: string) => requestsOf(api).filter((r) => r.key === key);

beforeEach(() => forgetThankYous());
afterEach(() => {
  cleanup();
  signOutHost();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("the gift's own page: the sender's note", () => {
  it('shows the note the sender wrote, as text, with who it went to and how it was signed', () => {
    signInHost();
    mockApi({ [LIST]: list([]) });
    render(<GiftThankYouPanel project={gift('issued', { note: 'For <b>Bob</b> & co.\nSecond line' })} />);
    const note = screen.getByTestId('gift-own-note');
    expect(note.textContent).toBe('For <b>Bob</b> & co.\nSecond line');
    expect(note.querySelector('b'), 'rendered as text, never as HTML').toBeNull();
    expect(note).toHaveAttribute('dir', 'auto');
    expect(screen.getByTestId('gift-thank-you')).toHaveTextContent('Your note to bob@example.test, signed Alice');
  });

  it('shows nothing about a note when the gift was sent without one, and makes no request for one', () => {
    signInHost();
    const api = mockApi({ [LIST]: list([]) });
    render(<GiftThankYouPanel project={gift('issued', { note: null })} />);
    expect(screen.queryByTestId('gift-own-note')).toBeNull();
    expect(screen.getByTestId('gift-thank-you')).not.toHaveTextContent('Your note');
    expect(requestsOf(api)).toEqual([]); // the note comes with the project; an uncollected gift asks nothing about thank-yous either
  });

  it('a draft without a note shows no panel at all', () => {
    signInHost();
    mockApi({});
    render(<GiftThankYouPanel project={gift('draft', { note: null })} />);
    expect(screen.queryByTestId('gift-thank-you')).toBeNull();
  });

  it('a project with several recipients shows the shared note and says nothing of a thank-you (only a gift to one person can be thanked for)', () => {
    signInHost();
    const api = mockApi({ [LIST]: list([row('n_ty_1', false)]) });
    render(<GiftThankYouPanel project={gift('opened', { recipients: 3 })} />);
    expect(screen.getByTestId('gift-own-note')).toHaveTextContent('Happy birthday, Bob!');
    expect(screen.getByTestId('gift-thank-you')).toHaveTextContent('Your note to the recipients');
    expect(screen.queryByTestId('gift-thank-you-state')).toBeNull();
    expect(requestsOf(api)).toEqual([]);
  });
});

describe("the gift's own page: whether a thank-you arrived", () => {
  it.each([
    ['issued', 'confirmed', 'No thank-you yet: the gift has not been collected.'],
    ['expired', 'confirmed', 'The gift was not collected, so no thank-you can arrive.'],
    ['opened', 'queued', 'A thank-you can arrive once the payment to the recipient is confirmed.'],
  ] as const)('a gift that is %s (payout %s) cannot have one: says so and asks nothing', async (status, payout, words) => {
    signInHost();
    const api = mockApi({ [LIST]: list([row('n_ty_1', false)]) });
    render(<GiftThankYouPanel project={gift(status, { payout })} />);
    expect(state()).toHaveTextContent(words);
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    expect(requestsOf(api)).toEqual([]);
  });

  it('a paid gift, and the wallet has received no thank-you at all: "No thank-you has arrived for this gift yet."', async () => {
    signInHost();
    const api = mockApi({ [LIST]: list([]) });
    render(<GiftThankYouPanel project={gift('opened')} />);
    expect(state()).toHaveTextContent('Checking for a thank-you…');
    await waitFor(() => expect(state()).toHaveTextContent('No thank-you has arrived for this gift yet.'));
    expect(calls(api, LIST)).toHaveLength(1);
    expect(String(api.mock.calls.find(([input]) => String(input).includes('/api/notifications'))?.[0])).toContain('type=thank_you');
  });

  it('a paid gift, and the wallet has unopened thank-yous: says one may be for this gift, links to them, and opens none by itself', async () => {
    signInHost();
    const api = mockApi({ [LIST]: list([row('n_ty_1', false), row('n_ty_2', false), row('n_ty_3', true)]), [OPEN]: { body: detail } });
    render(<GiftThankYouPanel project={gift('opened')} />);
    await waitFor(() => expect(state()).toHaveAttribute('data-state', 'maybe'));
    expect(state()).toHaveTextContent('You have 2 thank-yous you have not opened yet. It may be for this gift: a thank-you shows which gift it answers when you open it.');
    expect(within(state()).getByRole('link', { name: 'See your thank-yous' })).toHaveAttribute('href', '/activity#thank-yous');
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    expect(calls(api, OPEN), 'nothing is opened (and marked read) to find out').toEqual([]);
    expect(document.body.textContent).not.toContain(PRIVATE);
    expect(screen.queryByText('No thank-you has arrived for this gift yet.'), 'never claims there is none').toBeNull();
  });

  it('a paid gift, and every thank-you was opened before (elsewhere): does not claim there is none', async () => {
    signInHost();
    mockApi({ [LIST]: list([row('n_ty_9', true)]) });
    render(<GiftThankYouPanel project={gift('opened')} />);
    await waitFor(() => expect(state()).toHaveAttribute('data-state', 'maybe'));
    expect(state()).toHaveTextContent('A thank-you shows which gift it answers when you open it. Open your thank-yous to see whether one is for this gift.');
  });

  it('the list could not be read: says so, and claims nothing', async () => {
    signInHost();
    mockApi({ [LIST]: { status: 500, body: { ok: false, error: 'Failed to fetch notifications' } } });
    render(<GiftThankYouPanel project={gift('opened')} />);
    await waitFor(() => expect(state()).toHaveTextContent('Could not check for a thank-you right now.'));
  });

  it('once the sender has opened the thank-you in this tab, the gift page says it arrived and opens the same private dialog', async () => {
    signInHost();
    const api = mockApi({ [LIST]: list([row('n_ty_1', false)]), [OPEN]: { body: detail } });
    // Opened from the bell or the list: the private answer names the gift.
    const bell = render(<ThankYouDetailDialog notificationId="n_ty_1" wallet={HOST} onClose={vi.fn()} />);
    await screen.findByTestId('thank-you-text');
    bell.unmount();

    render(<GiftThankYouPanel project={gift('opened')} />);
    expect(state()).toHaveAttribute('data-state', 'arrived');
    expect(state()).toHaveTextContent(`A thank-you for this gift arrived on ${formatDateTime(AT)}.`);
    expect(document.body.textContent, 'the words are not on the page until it is opened').not.toContain(PRIVATE);
    expect(calls(api, LIST), 'no list read is needed once it is known').toEqual([]);

    fireEvent.click(screen.getByTestId('gift-thank-you-open'));
    const dialog = await screen.findByTestId('thank-you-detail');
    expect(await within(dialog).findByTestId('thank-you-text')).toHaveTextContent(PRIVATE);
    expect(calls(api, OPEN)).toHaveLength(2);
  });

  it('a thank-you opened for another gift says nothing on this gift\'s page', async () => {
    signInHost();
    mockApi({ [LIST]: list([row('n_ty_1', true)]), [OPEN]: { body: { ...detail, gift: { ...detail.gift, projectId: 'proj_other' } } } });
    const bell = render(<ThankYouDetailDialog notificationId="n_ty_1" wallet={HOST} onClose={vi.fn()} />);
    await screen.findByTestId('thank-you-text');
    bell.unmount();
    render(<GiftThankYouPanel project={gift('opened')} />);
    await waitFor(() => expect(state()).toHaveAttribute('data-state', 'maybe'));
    expect(screen.queryByTestId('gift-thank-you-open')).toBeNull();
  });

  it('what one wallet opened is not shown to another wallet at the same browser', async () => {
    signInHost();
    mockApi({ [LIST]: list([]), [OPEN]: { body: detail } });
    const bell = render(<ThankYouDetailDialog notificationId="n_ty_1" wallet={HOST} onClose={vi.fn()} />);
    await screen.findByTestId('thank-you-text');
    bell.unmount();
    signOutHost();
    signInHost(GUEST_A);
    render(<GiftThankYouPanel project={gift('opened')} />);
    expect(screen.queryByTestId('gift-thank-you-open')).toBeNull();
    await waitFor(() => expect(state()).toHaveAttribute('data-state', 'none'));
  });

  it('signed out: nothing is asked and nothing is said about a thank-you', async () => {
    const api = mockApi({ [LIST]: list([row('n_ty_1', false)]) });
    render(<GiftThankYouPanel project={gift('opened')} />);
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    expect(screen.queryByTestId('gift-thank-you-state')).toBeNull();
    expect(requestsOf(api)).toEqual([]);
  });
});
