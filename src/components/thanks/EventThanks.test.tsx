import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ClaimPass } from '@/api/guest.api';
import { eventReplyKeyName, eventReplySentAt, eventReplySkipped, noteEventReplySent, readEventReplyKey, skipEventReply, storeEventReplyKey } from '@/api/eventThanks.api';
import { beginAttempt, saveAttempt, ticketKey } from '@/components/guest/ticketRecovery';
import { formatDateTime } from '@/lib/formatTime';
import { ClaimPassPage } from '@/pages/ClaimPassPage';
import { QrClaimPage } from '@/pages/QrClaimPage';
import { confirmedPayout, GUEST_A, GUEST_B, makePayout, makeTicket, mockApi, requestsOf } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';

// Nothing on these screens may reach for a wallet to send a thank-you.
const wallet = vi.hoisted(() => ({ connect: vi.fn(), signXdr: vi.fn() }));
vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: { getState: () => ({ ...wallet, connected: false, publicKey: null, restore: async () => ({ connected: false, publicKey: '' }) }) },
}));

const CODE = 'TICKET1';
const TOKEN = 'spot-token';
const KEY = 'cticket0000000000000000000.' + 'ab54c0de'.repeat(8);
const TICKET = 'GET /api/qr/' + CODE;
const CLAIM = 'POST /api/qr/claim';
const PASS = 'GET /api/qr/passes/' + TOKEN;
const REDEEM = 'POST /api/qr/passes/' + TOKEN + '/redeem';
const SEND = 'POST /api/thanks/event';
const AT = '2036-12-24T15:00:00.000Z';
const HEART = 'You made my day 💙';
const SAFE = 'Your gift is not affected: there is nothing to collect again.';

type Routes = Parameters<typeof mockApi>[0];
const used = (payout = confirmedPayout()) => ({ body: makeTicket({ active: false, status: 'USED', payout }) });
const spot = (over: Partial<ClaimPass> = {}): ClaimPass => ({
  kind: 'PASS', status: 'ISSUED', amount: '3', assetCode: 'XLM', eventName: 'Volunteer Night', projectName: 'Volunteer Night',
  expiresAt: '2036-12-31T00:00:00.000Z', walletAddress: null, canRedeem: true, windowMessage: '', ...over,
});
const collectedSpot = spot({ status: 'REDEEMED', walletAddress: GUEST_B, payout: confirmedPayout({ kind: 'PASS', destination: GUEST_B }) });
const stored = { body: { reply: { createdAt: AT }, created: true } };
const existed = { body: { reply: { createdAt: AT }, created: false } };
const collected = (extra: object = { eventReplyKey: KEY }) => ({ body: { success: true, amount: '3', assetCode: 'XLM', ...extra } });

const openTicket = () => renderRoute(<QrClaimPage />, { path: '/qr-claim', url: '/qr-claim?code=' + CODE });
const openSpot = () => renderRoute(<ClaimPassPage />, { path: '/claim-pass/:token', url: '/claim-pass/' + TOKEN });
/** The paid ticket, reopened in the browser that collected it. */
const reopened = (routes: Routes = {}) => {
  storeEventReplyKey(CODE, KEY);
  saveAttempt(ticketKey(CODE), beginAttempt(ticketKey(CODE), GUEST_A));
  const api = mockApi({ [TICKET]: used(), ...routes });
  openTicket();
  return api;
};
const thanks = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key.includes('/api/thanks'));
const compose = async (note = HEART) => {
  fireEvent.click(await screen.findByTestId('event-thanks-open'));
  fireEvent.click(screen.getByRole('button', { name: note }));
};
const send = () => fireEvent.click(screen.getByTestId('event-thanks-send'));
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
const receiptIsComplete = () => {
  expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
  expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Paid: 3 XLM');
};
/** What another tab of this browser does: it writes, and this one hears of each name it changed, as a browser says it. */
const fromOtherTab = (change: () => void) =>
  act(() => {
    const before = { ...localStorage } as Record<string, string>;
    change();
    const now = { ...localStorage } as Record<string, string>;
    const changed = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((name) => before[name] !== now[name]);
    expect(changed).not.toEqual([]);
    for (const key of changed) window.dispatchEvent(new StorageEvent('storage', { key, oldValue: before[key] ?? null, newValue: now[key] ?? null }));
  });

let consoles: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level));
});
afterEach(() => {
  const said = JSON.stringify(consoles.map((spy) => spy.mock.calls));
  consoles.forEach((spy) => spy.mockRestore());
  const kept = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  expect(wallet.connect).not.toHaveBeenCalled();
  expect(wallet.signXdr).not.toHaveBeenCalled();
  // The key is never said, and neither the ticket's code nor a word of the note is kept.
  expect(said).not.toContain(KEY.split('.')[1]);
  expect(kept).not.toContain(CODE);
  expect(kept).not.toContain(TOKEN);
  expect(kept).not.toContain(HEART);
});

describe('a guest who scanned a ticket', () => {
  it('is offered a thank-you and Skip once the payment is confirmed, never before, at no request more', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi({ [TICKET]: [{ body: makeTicket() }, used(makePayout()), used()], [CLAIM]: collected() });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    openTicket();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    await user.click(screen.getByTestId('claim-confirm'));
    await screen.findByText('Payment on its way');
    expect(readEventReplyKey(CODE)).toBe(KEY);
    expect(screen.queryByTestId('event-thanks')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(4_100));
    expect(await screen.findByTestId('event-thanks-open')).toHaveTextContent('Send a thank-you');
    expect(screen.getByTestId('event-thanks-skip')).toHaveTextContent('Skip');
    expect(screen.getByTestId('event-thanks')).toHaveTextContent('the host of Volunteer Night');
    // It stands after everything the receipt had before, so nothing on it moved to make room.
    const home = screen.getByRole('button', { name: 'Create a gift of your own' });
    expect(home.compareDocumentPosition(screen.getByTestId('event-thanks')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(thanks(api)).toEqual([]);
  });

  it.each([
    ['has no payment yet', { payout: null }],
    ['is queued', { payout: makePayout() }],
    ['is signed', { payout: makePayout({ status: 'submitted', txHash: 'c'.repeat(64) }) }],
    ['did not go through', { payout: makePayout({ status: 'failed' }) }],
    ['is confirmed without its hash', { payout: makePayout({ status: 'confirmed' }) }],
  ])('is offered nothing while the gift %s', async (_state, over) => {
    storeEventReplyKey(CODE, KEY);
    mockApi({ [TICKET]: { body: makeTicket({ active: false, status: 'USED', ...over }) } });
    openTicket();
    await screen.findByTestId('ticket-used');
    expect(screen.queryByTestId('event-thanks')).toBeNull();
  });

  // At an event the phone is often borrowed: whoever gets it back reads that a thank-you was sent, and when.
  it('leaves no word of the note on the page once it is sent', async () => {
    reopened({ [SEND]: stored });
    fireEvent.click(await screen.findByTestId('event-thanks-open'));
    fireEvent.click(screen.getByRole('button', { name: 'Write my own' }));
    fireEvent.change(screen.getByTestId('event-thanks-note'), { target: { value: 'Only for the host' } });
    send();
    const sent = await screen.findByTestId('event-thanks-sent');
    expect(sent).toHaveTextContent('Thank-you sent to the host of Volunteer Night');
    expect(sent).toHaveTextContent(formatDateTime(AT));
    expect(document.documentElement.innerHTML).not.toContain('Only for the host');
    receiptIsComplete();
  });

  it('sends the chosen note once, says so, and shows the date after a reload', async () => {
    const api = reopened({ [SEND]: stored });
    await compose();
    expect(screen.getByTestId('event-thanks-compose')).toHaveTextContent('The host reads it with the number of your ticket');
    send();
    send();
    const sent = await screen.findByTestId('event-thanks-sent');
    expect(sent).toHaveTextContent('Thank-you sent to the host of Volunteer Night');
    expect(sent).not.toHaveTextContent(HEART);
    expect(sent).toHaveTextContent(formatDateTime(AT));
    expect(screen.queryByTestId('event-thanks-open')).toBeNull();
    expect(thanks(api)).toEqual([{ key: SEND, body: { text: HEART } }]);
    const [url, init] = api.mock.calls.find(([input]) => String(input).includes('/api/thanks'))!;
    expect(String(url)).toBe('/api/thanks/event');
    expect((init?.headers as Record<string, string>).Authorization).toBe('EventReply ' + KEY);
    expect(init?.referrerPolicy).toBe('no-referrer');
    receiptIsComplete();

    cleanup();
    const again = mockApi({ [TICKET]: used(), [SEND]: stored });
    openTicket();
    const later = await screen.findByTestId('event-thanks-sent');
    expect(later).toHaveTextContent(formatDateTime(AT));
    expect(thanks(again)).toEqual([]);
  });

  it('writes their own words, counted like the personal thank-you: 240 at most', async () => {
    const api = reopened({ [SEND]: stored });
    fireEvent.click(await screen.findByTestId('event-thanks-open'));
    fireEvent.click(screen.getByRole('button', { name: 'Write my own' }));
    const note = screen.getByTestId('event-thanks-note');
    await waitFor(() => expect(note).toHaveFocus());
    expect(screen.getByTestId('event-thanks-send')).toBeDisabled();
    fireEvent.change(note, { target: { value: '💙'.repeat(241) } });
    expect(screen.getByTestId('event-thanks-count')).toHaveTextContent('241/240 · Keep it to 240 characters or fewer.');
    expect(screen.getByTestId('event-thanks-send')).toBeDisabled();
    fireEvent.change(note, { target: { value: '💙'.repeat(240) } });
    send();
    await screen.findByTestId('event-thanks-sent');
    expect(thanks(api)).toEqual([{ key: SEND, body: { text: '💙'.repeat(240) } }]);
  });

  it('reads "already sent" when one was saved before, and is not told that these words were sent', async () => {
    reopened({ [SEND]: existed });
    await compose();
    send();
    const sent = await screen.findByTestId('event-thanks-sent');
    expect(sent).toHaveTextContent('A thank-you was already sent for this ticket, so this one was not saved.');
    expect(sent).toHaveTextContent(formatDateTime(AT));
    expect(sent).not.toHaveTextContent(HEART);
  });

  it('after a lost answer keeps the note, never says "not sent" and never asks for another collection; Try again ends in one', async () => {
    const api = reopened({ [SEND]: [{ status: 502, body: {} }, existed] });
    await compose();
    send();
    const problem = await screen.findByTestId('event-thanks-problem');
    expect(problem).toHaveTextContent('We could not confirm whether your thank-you was sent.');
    expect(problem).toHaveTextContent(SAFE);
    expect(problem).not.toHaveTextContent(/not sent\./);
    expect(eventReplySentAt(CODE)).toBeNull();
    expect(screen.getByRole('button', { name: HEART })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('event-thanks-send')).toHaveTextContent('Try again');
    receiptIsComplete();
    send();
    const sent = await screen.findByTestId('event-thanks-sent');
    expect(sent).toHaveTextContent('It may be the one you tried to send a moment ago.');
    expect(thanks(api)).toHaveLength(2);
    expect(requestsOf(api).some((r) => r.key === CLAIM)).toBe(false);
  });

  it('says plainly that it was not sent when too many arrive at once, and can try again', async () => {
    reopened({ [SEND]: [{ status: 429, body: 'Too many requests' }, stored] });
    await compose();
    send();
    const problem = await screen.findByTestId('event-thanks-problem');
    expect(problem).toHaveTextContent('Your thank-you was not sent. Your note is still here: try again in a moment. ' + SAFE);
    send();
    expect(await screen.findByTestId('event-thanks-sent')).toHaveTextContent('Thank-you sent');
  });

  // The first send may have been saved: no later refusal can say that nothing was sent.
  it.each([
    ['too many at once', { status: 429, body: 'Too many requests' }],
    ['a payment that is not confirmed yet', { status: 409, body: { error: 'payment_not_confirmed' } }],
  ])('keeps saying that it could not confirm, when a send without an answer is followed by a refusal: %s', async (_why, refusal) => {
    reopened({ [SEND]: [{ status: 502, body: {} }, refusal, existed] });
    await compose();
    send();
    const first = (await screen.findByTestId('event-thanks-problem')).textContent;
    expect(first).toContain('We could not confirm whether your thank-you was sent.');
    send();
    await waitFor(() => expect(screen.getByTestId('event-thanks-send')).toBeEnabled());
    expect(screen.getByTestId('event-thanks-problem').textContent).toBe(first);
    send();
    expect(await screen.findByTestId('event-thanks-sent')).toHaveTextContent('It may be the one you tried to send a moment ago.');
  });

  it('closes the offer after a send without an answer without saying that none was sent', async () => {
    reopened({ [SEND]: [{ status: 502, body: {} }, { status: 409, body: { error: 'gift_unavailable' } }] });
    await compose();
    send();
    await screen.findByTestId('event-thanks-problem');
    send();
    expect(await screen.findByTestId('event-thanks-closed')).toHaveTextContent('An earlier try may have been sent. Another thank-you cannot be sent for this gift. ' + SAFE);
  });

  it.each([
    ['the server does not know the key', { status: 401, body: { error: 'invalid_credential' } }, null],
    ['the gift takes no thank-you', { status: 409, body: { error: 'gift_unavailable', message: 'A thank-you cannot be sent for this gift.' } }, KEY],
  ])('closes the offer when %s, and says the gift is not affected', async (_why, answer, kept) => {
    reopened({ [SEND]: answer });
    await compose();
    send();
    const closed = await screen.findByTestId('event-thanks-closed');
    expect(closed).toHaveTextContent('A thank-you cannot be sent for this gift. ' + SAFE);
    expect(closed).toHaveFocus();
    expect(screen.queryByTestId('event-thanks-send')).toBeNull();
    expect(readEventReplyKey(CODE)).toBe(kept);
    receiptIsComplete();
  });

  it('keeps the note when the server says that the payment is not confirmed yet', async () => {
    reopened({ [SEND]: [{ status: 409, body: { error: 'payment_not_confirmed', message: 'x' } }, stored] });
    await compose();
    send();
    expect(await screen.findByTestId('event-thanks-problem')).toHaveTextContent('The payment of this gift is not confirmed yet. Your note is still here: try again in a moment. ' + SAFE);
    send();
    expect(await screen.findByTestId('event-thanks-sent')).toHaveTextContent('Thank-you sent');
  });

  it('Skip puts the offer away for good in this browser and asks nobody', async () => {
    const api = reopened();
    fireEvent.click(await screen.findByTestId('event-thanks-skip'));
    const skipped = screen.getByTestId('event-thanks-skipped');
    expect(skipped).toHaveTextContent('Skipped. No thank-you was sent.');
    expect(skipped).toHaveFocus();
    receiptIsComplete();
    cleanup();
    openTicket();
    await screen.findByTestId('claim-receipt');
    expect(screen.queryByTestId('event-thanks')).toBeNull();
    expect(thanks(api)).toEqual([]);
  });

  it('Skip is there while a note is being written too, and drops it', async () => {
    const api = reopened();
    await compose();
    fireEvent.click(screen.getByTestId('event-thanks-skip'));
    expect(screen.getByTestId('event-thanks-skipped')).toBeVisible();
    expect(screen.queryByTestId('event-thanks-compose')).toBeNull();
    expect(thanks(api)).toEqual([]);
  });

  // The server may have saved that send: "No thank-you was sent" would be a claim nobody can make.
  it('Skip after a send without a clear answer does not say that nothing was sent', async () => {
    const api = reopened({ [SEND]: { status: 502, body: {} } });
    await compose();
    send();
    await screen.findByTestId('event-thanks-problem');
    fireEvent.click(screen.getByTestId('event-thanks-skip'));
    const skipped = screen.getByTestId('event-thanks-skipped');
    expect(skipped).toHaveTextContent(/^Skipped\. An earlier try may have been sent\.$/);
    expect(skipped).toHaveFocus();
    expect(thanks(api)).toHaveLength(1);
    cleanup();
    openTicket();
    await screen.findByTestId('claim-receipt');
    expect(screen.queryByTestId('event-thanks')).toBeNull();
  });

  it('Skip in a tab that is still writing, after another tab sent one, shows that it was sent and skips nothing', async () => {
    const api = reopened();
    await compose();
    fromOtherTab(() => noteEventReplySent(CODE, AT));
    fireEvent.click(screen.getByTestId('event-thanks-skip'));
    const sent = screen.getByTestId('event-thanks-sent');
    expect(sent).toHaveTextContent('Thank-you sent to the host of Volunteer Night');
    expect(sent).toHaveTextContent(formatDateTime(AT));
    expect(sent).not.toHaveTextContent(HEART);
    expect(screen.getByText('Thank-you sent to the host of Volunteer Night')).toHaveFocus();
    expect(screen.queryByTestId('event-thanks-skipped')).toBeNull();
    expect(eventReplySkipped(CODE)).toBe(false);
    expect(thanks(api)).toEqual([]);
  });

  it('a second tab follows what the first one did, but never takes a note away while it is being written', async () => {
    reopened();
    await screen.findByTestId('event-thanks-open');
    fromOtherTab(() => noteEventReplySent('ANOTHER1', AT)); // the thank-you for another ticket
    expect(screen.getByTestId('event-thanks-open')).toBeVisible();
    fromOtherTab(() => noteEventReplySent(CODE, AT));
    expect(await screen.findByTestId('event-thanks-sent')).toHaveTextContent(formatDateTime(AT));
    cleanup();
    localStorage.clear();

    reopened();
    await screen.findByTestId('event-thanks-open');
    fromOtherTab(() => skipEventReply(CODE));
    expect(screen.queryByTestId('event-thanks')).toBeNull();
    cleanup();
    localStorage.clear();

    reopened({ [SEND]: existed });
    await compose();
    fromOtherTab(() => noteEventReplySent(CODE, AT));
    expect(screen.getByTestId('event-thanks-compose')).toBeVisible();
    send();
    expect(await screen.findByTestId('event-thanks-sent')).toHaveTextContent('already sent');
  });

  it('is offered nothing, and told nothing, in a browser that did not collect it', async () => {
    const api = mockApi({ [TICKET]: used() });
    openTicket();
    await screen.findByTestId('ticket-used');
    await settle();
    expect(screen.queryByTestId('event-thanks')).toBeNull();
    expect(document.body.textContent).not.toMatch(/thank/i);
    expect(thanks(api)).toEqual([]);
  });

  // The key travels once, in the answer to the collection. Without it the page has nothing to offer, and says nothing.
  it('reads nothing about a thank-you when the answer to the collection was lost, and nothing is ever offered to be refused', async () => {
    const api = mockApi({ [TICKET]: [{ body: makeTicket() }, used(confirmedPayout({ destination: GUEST_A }))] });
    const answer = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      if (init?.method === 'POST' && String(input).endsWith('/api/qr/claim')) throw new TypeError('Failed to fetch');
      return answer(input, init);
    });
    const user = userEvent.setup();
    openTicket();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    await user.click(screen.getByTestId('claim-confirm'));
    expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    await settle();
    expect(screen.queryByTestId('event-thanks')).toBeNull();
    expect(document.body.textContent).not.toMatch(/thank/i);
    expect(thanks(api)).toEqual([]);
  });

  it('is offered nothing in a tab whose own claim lost to another', async () => {
    storeEventReplyKey(CODE, KEY); // the tab that won is in the same browser
    saveAttempt(ticketKey(CODE), { ...beginAttempt(ticketKey(CODE), GUEST_B), refused: true });
    mockApi({ [TICKET]: used() });
    openTicket();
    expect(await screen.findByTestId('ticket-used')).toHaveTextContent('We can’t verify a payment to your wallet');
    expect(screen.queryByTestId('event-thanks')).toBeNull();
  });

  it('can still thank on a later day, when the page no longer knows which wallet it was', async () => {
    storeEventReplyKey(CODE, KEY);
    mockApi({ [TICKET]: used(), [SEND]: stored });
    openTicket();
    await screen.findByTestId('ticket-used');
    await compose();
    send();
    expect(await screen.findByTestId('event-thanks-sent')).toHaveTextContent('Thank-you sent');
  });

  // Nothing about the thank-you may cost a guest the receipt of a gift that was collected and paid.
  it.each([
    ['the name of the key cannot be made', () => {
      vi.stubGlobal('TextEncoder', class { constructor() { throw new Error('no encoder'); } });
      return [];
    }],
    ['the storage refuses', () => [
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); }),
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); }),
    ]],
  ])('collects and shows the receipt as always when %s: only the offer is missing', async (_why, breakIt) => {
    const api = mockApi({ [TICKET]: [{ body: makeTicket() }, used()], [CLAIM]: collected() });
    const user = userEvent.setup();
    openTicket();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    const spies = breakIt();
    try {
      await user.click(screen.getByTestId('claim-confirm'));
      expect(await screen.findByTestId('claim-success')).toBeInTheDocument();
      await waitFor(receiptIsComplete);
      expect(screen.queryByTestId('event-thanks')).toBeNull();
      expect(requestsOf(api).filter((r) => r.key === CLAIM)).toHaveLength(1);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  it('keeps nothing that is not a key', () => {
    for (const value of [undefined, null, 7, '', 'x', 'ab54c0de'.repeat(8), KEY + '0', KEY.toUpperCase()]) {
      expect(storeEventReplyKey(CODE, value)).toBe(false);
    }
    expect(localStorage).toHaveLength(0);
    expect(storeEventReplyKey(CODE, KEY)).toBe(true);
    expect(eventReplyKeyName(CODE)).toMatch(/^ng\.event-reply\.[0-9a-f]{64}$/);
  });
});

describe('a guest who saved their spot', () => {
  it('is offered the same after collecting it, and thanks once', async () => {
    const api = mockApi({ [PASS]: [{ body: spot() }, { body: collectedSpot }], [REDEEM]: collected(), [SEND]: stored });
    const user = userEvent.setup();
    openSpot();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_B);
    await user.click(screen.getByTestId('claim-confirm'));
    await compose('That was so thoughtful');
    send();
    expect(await screen.findByTestId('event-thanks-sent')).toHaveTextContent('Thank-you sent to the host of Volunteer Night');
    expect(thanks(api)).toEqual([{ key: SEND, body: { text: 'That was so thoughtful' } }]);
    expect(screen.queryByTestId('gift-thanks')).toBeNull(); // the thank-you of a gift to one person stays apart
  });

  it('a forwarded link of a collected spot offers nothing', async () => {
    mockApi({ [PASS]: { body: collectedSpot } });
    openSpot();
    await screen.findByTestId('claim-receipt');
    expect(screen.queryByTestId('event-thanks')).toBeNull();
  });
});

it('asks once in React\'s development build too', async () => {
  storeEventReplyKey(CODE, KEY);
  const api = mockApi({ [TICKET]: used(), [SEND]: stored });
  renderRoute(<StrictMode><QrClaimPage /></StrictMode>, { path: '/qr-claim', url: '/qr-claim?code=' + CODE });
  await compose();
  send();
  await screen.findByTestId('event-thanks-sent');
  expect(thanks(api)).toHaveLength(1);
});
