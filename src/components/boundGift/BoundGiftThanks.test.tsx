/**
 * The one thank-you of a gift to a wallet (rule G10; checks B-11, B-12 in the browser, B-23): offered only after
 * the payment is confirmed, sent once with the recipient's session, and never called "not sent" when it may have
 * been saved.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { confirmedPayout, GUEST_A, makePayout, mockApi, requestsOf } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import type { RecipientGift } from '@/api/boundGift.api';
import { getSessionToken } from '@/lib/session';
import { BoundGiftThanks } from './BoundGiftThanks';

const LOCATOR = '0123456789abcdef0123456789abcdef';
const REPLY_GET = `GET /api/bound-gifts/${LOCATOR}/reply`;
const REPLY_POST = `POST /api/bound-gifts/${LOCATOR}/reply`;
const SENDER = 'Jules (test persona)';
const LATER = 'Keep this link: you can send your thank-you with it later.';
const gift = (over: Partial<RecipientGift> = {}): RecipientGift => ({
  access: 'recipient', status: 'REDEEMED', amount: '3', assetCode: 'XLM', presentation: null, note: null, senderName: SENDER, wallet: GUEST_A,
  network: 'Test SDF Network ; September 2015', expiresAt: '2026-12-30T12:00:00.000Z', canCollect: false, redeemedAt: '2026-12-24T10:00:00.000Z',
  payout: confirmedPayout({ kind: 'GIFT', destination: GUEST_A }), reply: null, ...over,
});
const show = (g = gift()) =>
  render(
    <BoundGiftThanks locator={LOCATOR} gift={g}>
      <div data-testid="the-receipt">receipt</div>
    </BoundGiftThanks>,
  );
const open = { senderName: SENDER, reply: null };
const saved = { senderName: SENDER, reply: { createdAt: '2026-12-24T11:00:00.000Z' } };
async function writeNote(user: ReturnType<typeof userEvent.setup>, words = 'Thank you, Jules') {
  await user.click(await screen.findByTestId('thanks-open'));
  await user.click(screen.getByRole('button', { name: 'Write my own' }));
  await user.type(screen.getByTestId('thanks-note'), words);
}

describe('the thank-you of a gift to a wallet', () => {
  afterEach(() => {
    cleanup();
    act(() => signOutHost());
    vi.unstubAllGlobals();
  });

  it('before the payment is confirmed: the receipt alone, and nothing is asked', async () => {
    signInHost(GUEST_A);
    const api = mockApi({});
    for (const payout of [null, makePayout({ kind: 'GIFT' }), makePayout({ kind: 'GIFT', status: 'submitted' }), makePayout({ kind: 'GIFT', status: 'failed' })]) {
      show(gift({ payout }));
      expect(screen.getByTestId('the-receipt')).toBeInTheDocument();
      expect(screen.queryByTestId('gift-thanks')).toBeNull();
      cleanup();
    }
    expect(requestsOf(api).filter((r) => r.key.includes('/reply'))).toEqual([]);
  });

  it('once confirmed: says what was received and offers one thank-you; Skip puts the offer back and sends nothing', async () => {
    signInHost(GUEST_A);
    const api = mockApi({ [REPLY_GET]: { body: open } });
    const user = userEvent.setup();
    show();
    expect(screen.getByTestId('thanks-received')).toHaveTextContent('You received 3 XLM');
    await user.click(await screen.findByTestId('thanks-open'));
    expect(screen.getByTestId('thanks-send')).toBeDisabled(); // nothing chosen yet
    await user.click(screen.getByTestId('thanks-skip'));
    expect(screen.getByTestId('thanks-open')).toBeInTheDocument();
    expect(requestsOf(api).filter((r) => r.key === REPLY_POST)).toEqual([]);
    expect(screen.getByTestId('the-receipt')).toBeInTheDocument();
  });

  it('while the thank-you is open, says that the link brings it back later; not before, and not once it is sent', async () => {
    signInHost(GUEST_A);
    mockApi({ [REPLY_GET]: { body: open }, [REPLY_POST]: { body: { ...saved, created: true } } });
    const user = userEvent.setup();
    show();
    expect(screen.queryByText(LATER)).toBeNull(); // the server has not answered yet
    await screen.findByTestId('thanks-open');
    expect(screen.getByText(LATER)).toBeVisible();
    await writeNote(user);
    expect(screen.getByText(LATER)).toBeVisible();
    await user.click(screen.getByTestId('thanks-send'));
    await screen.findByTestId('thanks-sent');
    expect(screen.queryByText(LATER)).toBeNull();
  });

  it('promises no later thank-you where none can be sent, or where one may already have been', async () => {
    signInHost(GUEST_A);
    const user = userEvent.setup();
    mockApi({ [REPLY_GET]: { status: 409, body: { error: 'gift_unavailable' } } });
    show();
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(screen.queryByText(LATER)).toBeNull();
    cleanup();
    mockApi({ [REPLY_GET]: { body: open }, [REPLY_POST]: { status: 502, body: {} } });
    show();
    await writeNote(user);
    await user.click(screen.getByTestId('thanks-send'));
    await screen.findByTestId('thanks-problem');
    await user.click(screen.getByTestId('thanks-skip'));
    expect(screen.getByTestId('thanks-open')).toBeInTheDocument();
    expect(screen.queryByText(LATER)).toBeNull();
  });

  it('a note over the limit cannot be sent', async () => {
    signInHost(GUEST_A);
    mockApi({ [REPLY_GET]: { body: open } });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByTestId('thanks-open'));
    await user.click(screen.getByRole('button', { name: 'Write my own' }));
    await user.click(screen.getByTestId('thanks-note'));
    await user.paste('x'.repeat(241));
    expect(screen.getByTestId('thanks-count')).toHaveTextContent('241/240 · Keep it to 240 characters or fewer.');
    expect(screen.getByTestId('thanks-send')).toBeDisabled();
  });

  it('an answer that never came may have been saved: the page reads the reply before it says anything, and never says "not sent"', async () => {
    signInHost(GUEST_A);
    // The send fails without a clear answer; the read that follows finds the note saved.
    mockApi({ [REPLY_GET]: [{ body: open }, { body: saved }], [REPLY_POST]: { status: 502, body: {} } });
    const user = userEvent.setup();
    show();
    await writeNote(user);
    await user.click(screen.getByTestId('thanks-send'));
    expect(await screen.findByTestId('thanks-sent')).toHaveTextContent(`Thank-you sent to ${SENDER}`);
    expect(screen.getByTestId('thanks-sent-unknown')).toHaveTextContent('This page cannot tell whether its words are the ones written here.');
    expect(screen.queryByTestId('thanks-sent-text')).toBeNull();
  });

  it('an unclear send with nothing saved yet keeps the note and lets the person try again; the next press checks first', async () => {
    signInHost(GUEST_A);
    const api = mockApi({
      [REPLY_GET]: [{ body: open }, { body: open }, { body: open }],
      [REPLY_POST]: [{ status: 500, body: {} }, { body: { ...saved, created: true } }],
    });
    const user = userEvent.setup();
    show();
    await writeNote(user);
    await user.click(screen.getByTestId('thanks-send'));
    const problem = await screen.findByTestId('thanks-problem');
    expect(problem).toHaveTextContent('We could not confirm whether your thank-you was sent.');
    expect(problem).not.toHaveTextContent(/was not sent/);
    expect(screen.getByTestId('thanks-note')).toHaveValue('Thank you, Jules');
    await user.click(screen.getByTestId('thanks-send'));
    expect(await screen.findByTestId('thanks-sent-text')).toHaveTextContent('Thank you, Jules');
    expect(requestsOf(api).filter((r) => r.key === REPLY_POST)).toHaveLength(2);
  });

  it('refused before it reached the note (429): plainly not sent, and the note stays', async () => {
    signInHost(GUEST_A);
    mockApi({ [REPLY_GET]: { body: open }, [REPLY_POST]: { status: 429, body: { error: 'rate_limited' } } });
    const user = userEvent.setup();
    show();
    await writeNote(user);
    await user.click(screen.getByTestId('thanks-send'));
    expect(await screen.findByTestId('thanks-problem')).toHaveTextContent('Your thank-you was not sent. Your note is still here: try again in a moment.');
  });

  it('a note the server refuses as written (400) says so; a gift that no longer takes one (409) closes the offer', async () => {
    signInHost(GUEST_A);
    mockApi({ [REPLY_GET]: { body: open }, [REPLY_POST]: [{ status: 400, body: { error: 'invalid_note' } }, { status: 409, body: { error: 'gift_unavailable' } }] });
    const user = userEvent.setup();
    show();
    await writeNote(user);
    await user.click(screen.getByTestId('thanks-send'));
    expect(await screen.findByTestId('thanks-problem')).toHaveTextContent('This note cannot be sent as written. Change it and try again.');
    await user.click(screen.getByTestId('thanks-send'));
    expect(await screen.findByTestId('thanks-closed')).toHaveTextContent('A thank-you can no longer be sent for this gift.');
    expect(screen.queryByTestId('thanks-compose')).toBeNull();
    expect(screen.getByTestId('the-receipt')).toBeInTheDocument();
  });

  it('a sign-in that ended while writing: the send is refused, that session is ended, and nothing is claimed', async () => {
    signInHost(GUEST_A);
    mockApi({ [REPLY_GET]: { body: open }, [REPLY_POST]: { status: 401, body: { error: 'sign_in_required' } } });
    const user = userEvent.setup();
    show();
    await writeNote(user);
    await user.click(screen.getByTestId('thanks-send'));
    await waitFor(() => expect(getSessionToken()).toBeNull());
    expect(screen.queryByTestId('thanks-sent')).toBeNull();
    expect(screen.queryByTestId('thanks-problem')).toBeNull();
  });
});
