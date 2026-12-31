import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ClaimPass } from '@/api/guest.api';
import { noteReplySent, readReplyKey, replyKeyName, replySentAt, storeReplyKey } from '@/api/thanks.api';
import { ClaimPassPage } from '@/pages/ClaimPassPage';
import { confirmedPayout, GUEST_B, makePayout, mockApi, requestsOf, TEST_SETTINGS } from '@/test/apiMocks';
import { dayHere } from '@/test/dates';
import { renderRoute } from '@/test/renderRoute';

// Nothing on this screen may reach for a wallet: every wallet action is a spy that must stay unused.
const wallet = vi.hoisted(() => ({ connect: vi.fn(), restore: vi.fn(), signXdr: vi.fn(), liveAddress: vi.fn() }));
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => wallet } }));

/** The email credential is the token in the gift link. Revision 2: it is never sent to a thank-you route. */
const CREDENTIAL = 'gift123';
/** The reply key the redeem answer gave this browser. It may only ever travel in the Authorization header. */
const KEY = 'ab54c0de'.repeat(8);
const OTHER_KEY = '0f1e2d3c'.repeat(8);
const PASS = `GET /api/qr/passes/${CREDENTIAL}`;
const THANKS_GET = 'GET /api/thanks/gifts/job_gift';
const THANKS_POST = 'POST /api/thanks/gifts/job_gift';
const AT = '2026-12-22T15:00:00.000Z';
const HEART = 'You made my day 💙';
const ELSEWHERE = 'A thank-you can only be sent from the browser that collected this gift.';
const SEVERAL = 'A thank-you can only be sent when a gift goes to one person alone. This one was sent together with others.';

const paidGift = (payout: ClaimPass['payout'] = confirmedPayout({ id: 'job_gift', kind: 'GIFT', destination: GUEST_B, recipientId: 'rec_1' })): ClaimPass => ({
  kind: 'GIFT',
  status: 'REDEEMED',
  amount: '3',
  assetCode: 'XLM',
  projectName: 'Gift for bob@example.test',
  senderName: 'Alice',
  note: 'Happy birthday, Bob!',
  presentation: { version: 1, assetVersion: 2, skin: 'emerald', wrap: 'present', reveal: 'unfold', celebration: 'confetti' },
  walletAddress: GUEST_B,
  payout,
});

const open = { body: { senderName: 'Alice', reply: null } };
// Revision 2: the saved text never comes back on the recipient side, only when it was saved.
const saved = { body: { senderName: 'Alice', reply: { createdAt: AT } } };
// The answer to the Send that stored the note (contract section 6): only this one lets the typed words be shown as sent.
const stored = { body: { senderName: 'Alice', reply: { createdAt: AT }, created: true } };
const UNKNOWN_WORDS = 'A thank-you is saved for this gift. This page cannot tell whether its words are the ones written here.';
const STORED_NOTHING = 'A thank-you had already been saved for this gift, so this send stored nothing.';
const unauthorized = { status: 401, body: { error: 'invalid_credential' } };
const sim = { 'GET /api/qr/settings': { body: { ...TEST_SETTINGS, network: 'simulated' } } };

type Routes = Parameters<typeof mockApi>[0];
/** Renders the gift link in the browser that redeemed it (it holds the reply key) unless `key` is null. */
const renderGift = (routes: Routes, pass: ClaimPass = paidGift(), key: string | null = KEY) => {
  if (key) storeReplyKey(CREDENTIAL, key);
  const api = mockApi({ [PASS]: { body: pass }, ...routes });
  renderRoute(<ClaimPassPage />, { path: '/claim-pass/:token', url: `/claim-pass/${CREDENTIAL}` });
  return api;
};
const renderGiftAgain = (routes: Routes) => {
  storeReplyKey(CREDENTIAL, KEY);
  mockApi({ [PASS]: { body: paidGift() }, ...routes });
  return renderRoute(<ClaimPassPage />, { path: '/claim-pass/:token', url: `/claim-pass/${CREDENTIAL}` });
};
/** Every request's URL and headers, for "never in a URL, never the credential". */
const wire = (api: ReturnType<typeof mockApi>) =>
  api.mock.calls.map(([input, init]) => ({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string>, body: String(init?.body ?? '') }));
const thanksWire = (api: ReturnType<typeof mockApi>) => wire(api).filter((r) => r.url.includes('/api/thanks/'));

/** Makes the next matching request fail without an answer, as a dropped connection does. */
function loseNext(api: ReturnType<typeof mockApi>, key: string) {
  const answer = api.getMockImplementation()!;
  let lost = false;
  api.mockImplementation(async (input, init) => {
    if (!lost && `${init?.method ?? 'GET'} ${new URL(String(input), 'http://localhost').pathname}` === key) {
      lost = true;
      throw new TypeError('Failed to fetch');
    }
    return answer(input, init);
  });
}

const thanksCalls = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key.includes('/api/thanks/'));
const posts = (api: ReturnType<typeof mockApi>) => thanksCalls(api).filter((r) => r.key === THANKS_POST);
const startNote = async () => fireEvent.click(await screen.findByTestId('thanks-open'));
const choose = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const receiptIsComplete = () => {
  const receipt = screen.getByTestId('claim-receipt');
  expect(receipt).toHaveAttribute('data-status', 'confirmed');
  expect(receipt).toHaveTextContent('Paid: 3 XLM');
  expect(receipt).toHaveTextContent('b'.repeat(64));
};
/** Gives a request that should not happen the time to happen. */
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
const noSuccessWording = () => expect(screen.queryByText(/thank-you sent/i)).toBeNull();

describe("the recipient's receipt for a paid gift", () => {
  let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
  beforeEach(() => {
    consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level));
  });
  afterEach(() => {
    try {
      // Nothing reached for a wallet, and the credential never reached browser storage.
      for (const action of Object.values(wallet)) expect(action).not.toHaveBeenCalled();
      const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
      expect(stored).not.toContain(CREDENTIAL);
      // A key is in localStorage only, and only as the value under a digest name.
      expect(JSON.stringify({ ...sessionStorage })).not.toMatch(/[0-9a-f]{64}/);
      for (const [name, value] of Object.entries({ ...localStorage })) {
        if (/^[0-9a-f]{64}$/.test(String(value))) expect(name).toMatch(/^ng\.reply\.[0-9a-f]{64}$/);
      }
      // Neither key was written to the console, at any level.
      const printed = JSON.stringify(consoleSpies.flatMap((spy) => spy.mock.calls));
      for (const secret of [KEY, OTHER_KEY]) expect(printed).not.toContain(secret);
      // No request carried a key in its URL or body; no thank-you request carried the email credential
      // anywhere, a query string, or anything but the reply key in its Authorization header.
      const fetched = (globalThis.fetch as unknown as { mock?: { calls: Array<[unknown, RequestInit | undefined]> } }).mock?.calls ?? [];
      // Review T5: every thank-you request tells the browser to send no Referer (the page's address holds the credential).
      for (const [input, init] of fetched) {
        if (String(input).includes('/api/thanks/gifts/')) expect(init?.referrerPolicy).toBe('no-referrer');
      }
      for (const [input, init] of fetched) {
        const url = String(input);
        expect(url).not.toContain(KEY);
        expect(String(init?.body ?? '')).not.toContain(KEY);
        if (!url.includes('/api/thanks/')) continue;
        expect(url).not.toContain('?');
        expect(url).not.toContain(CREDENTIAL);
        expect(JSON.stringify(init?.headers ?? {}) + String(init?.body ?? '')).not.toContain(CREDENTIAL);
        expect((init?.headers as Record<string, string>).Authorization).toBe(`GiftReply ${KEY}`);
      }
    } finally {
      consoleSpies.forEach((spy) => spy.mockRestore());
      cleanup();
      vi.unstubAllGlobals();
      localStorage.clear();
    }
  });

  it('says what was received, names the network, and offers Send a thank-you, View receipt and Done', async () => {
    const api = renderGift({ [THANKS_GET]: open, ...sim });
    expect(await screen.findByTestId('thanks-open')).toHaveTextContent('Send a thank-you');
    expect(screen.getByTestId('thanks-received')).toHaveTextContent(/^This gift was paid: 3 XLM$/);
    await waitFor(() => expect(screen.getByTestId('thanks-network')).toHaveTextContent(/^Local simulation$/));
    expect(screen.getByTestId('thanks-network')).toBeVisible();
    expect(screen.getByRole('button', { name: 'View receipt' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Done' })).toBeVisible();
    receiptIsComplete();
    // The eligibility read carries the reply key in the header, and nowhere else; the email credential not at all.
    expect(thanksWire(api)).toEqual([{ url: '/api/thanks/gifts/job_gift', headers: { Authorization: `GiftReply ${KEY}` }, body: '' }]);
    expect(thanksCalls(api)).toEqual([{ key: THANKS_GET, body: undefined }]);
  });

  it('names Stellar Testnet when that is where the app runs', async () => {
    renderGift({ [THANKS_GET]: open });
    await screen.findByTestId('thanks-open');
    expect(screen.getByTestId('thanks-network')).toHaveTextContent(/^Stellar Testnet$/);
    expect(screen.queryByText('Local simulation')).toBeNull();
  });

  // E6. The badge is the server's answer and nothing else. Until the settings are read the app only knows which
  // network it was built for, and on the local simulation that guess ("Stellar Testnet") is wrong.
  it("names no network while the settings are on their way, and the server's own once they are read", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    storeReplyKey(CREDENTIAL, KEY);
    const api = mockApi({ [PASS]: { body: paidGift() }, [THANKS_GET]: open, ...sim });
    const answer = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      if (String(input).includes('/api/qr/settings')) await held;
      return answer(input, init);
    });
    renderRoute(<ClaimPassPage />, { path: '/claim-pass/:token', url: `/claim-pass/${CREDENTIAL}` });
    expect(await screen.findByTestId('thanks-open')).toBeVisible(); // the page does not wait for the settings
    expect(screen.queryByTestId('thanks-network')).toBeNull();
    expect(screen.getByTestId('gift-thanks')).not.toHaveTextContent(/Stellar Testnet|Stellar Mainnet|Local simulation/);
    // The badge's place is held, empty and out of a screen reader's way, so the buttons do not move when the name arrives.
    const place = screen.getByTestId('thanks-network-place');
    expect(place).toHaveClass('invisible');
    expect(place).toHaveAttribute('aria-hidden', 'true');
    expect(place.textContent?.trim()).toBe('');
    await act(async () => release());
    expect(await screen.findByTestId('thanks-network')).toHaveTextContent(/^Local simulation$/);
    expect(screen.getByTestId('thanks-network')).toBeVisible();
    expect(screen.queryByTestId('thanks-network-place')).toBeNull();
  });

  it('names no network when the settings cannot be read', async () => {
    const api = renderGift({ [THANKS_GET]: open, 'GET /api/qr/settings': { status: 503, body: { error: 'unavailable' } } });
    await screen.findByTestId('thanks-open');
    // The shared settings read is tried twice (useAppSettings). Neither failure may leave a name behind.
    await waitFor(() => expect(api.mock.calls.filter(([input]) => String(input).includes('/api/qr/settings'))).toHaveLength(2), { timeout: 3000 });
    await settle();
    expect(screen.queryByTestId('thanks-network')).toBeNull();
    expect(screen.getByTestId('gift-thanks')).not.toHaveTextContent(/Stellar Testnet|Stellar Mainnet|Local simulation/);
    expect(screen.getByTestId('thanks-network-place').textContent?.trim()).toBe('');
    receiptIsComplete();
  });

  // Settings can be read and still name no network: the client keeps only "testnet" and "simulated" (settings.api.ts).
  // The build's guess is not the server's answer then either.
  it.each([
    ['no network', undefined],
    ['a network this build does not know', 'futurenet'],
  ])('names no network when the settings arrive with %s', async (_what, network) => {
    const api = renderGift({ [THANKS_GET]: open, 'GET /api/qr/settings': { body: { ...TEST_SETTINGS, network } } });
    await screen.findByTestId('thanks-open');
    const settingsCall = () => api.mock.calls.findIndex(([input]) => String(input).includes('/api/qr/settings'));
    await waitFor(() => expect(settingsCall()).toBeGreaterThanOrEqual(0));
    await api.mock.results[settingsCall()].value; // the settings were answered
    await settle();
    expect(screen.queryByTestId('thanks-network')).toBeNull();
    expect(screen.getByTestId('gift-thanks')).not.toHaveTextContent(/Stellar Testnet|Stellar Mainnet|Local simulation/);
    expect(screen.getByTestId('thanks-network-place').textContent?.trim()).toBe('');
    receiptIsComplete();
  });

  it('says the amount and asset that were really delivered when the gift was paid as USDC', async () => {
    const usdc = confirmedPayout({ id: 'job_gift', kind: 'GIFT', destination: GUEST_B, requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '66100000' });
    renderGift({ [THANKS_GET]: open }, paidGift(usdc));
    expect(await screen.findByTestId('thanks-received')).toHaveTextContent(/^This gift was paid: 6.61 USDC$/);
    expect(screen.getByText('6.61 USDC', { selector: 'strong' })).toBeVisible();
    expect(screen.queryByText('3 XLM', { selector: 'strong' })).toBeNull();
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('Paid: 6.61 USDC');
  });

  it('shows no invented delivery on the gift, thank-you or receipt for an incomplete conversion', async () => {
    const missing = confirmedPayout({ id: 'job_gift', kind: 'GIFT', destination: GUEST_B, requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: null });
    renderGift({ [THANKS_GET]: open }, paidGift(missing));
    expect(await screen.findByTestId('thanks-received')).toHaveTextContent('Delivery details unavailable');
    expect(screen.queryByText(/3 (XLM|USDC)/, { selector: 'strong' })).toBeNull();
    expect(screen.getByTestId('claim-receipt')).not.toHaveTextContent('Paid:');
  });

  it('opens the note as a small card with the gift artwork, and sends a preset exactly once on a double click', async () => {
    const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: stored });
    await startNote();
    const card = screen.getByTestId('thanks-compose');
    expect(card).toHaveTextContent('Send a thank-you to Alice');
    expect(within(card).getByTestId('thanks-art')).toHaveAttribute('data-skin', 'emerald');
    expect(within(card).getByTestId('thanks-art').querySelector('img')).not.toBeNull(); // the still artwork, no 3D
    for (const name of [HEART, 'That was so thoughtful', 'Write my own']) expect(within(card).getByRole('button', { name })).toBeVisible();
    expect(screen.getByTestId('thanks-send')).toBeDisabled(); // nothing chosen yet

    choose(HEART);
    const send = screen.getByTestId('thanks-send');
    fireEvent.click(send);
    fireEvent.click(send);

    const sent = await screen.findByTestId('thanks-sent');
    expect(sent).toHaveTextContent('Thank-you sent to Alice');
    // The words shown are the ones just chosen, held in memory: the answer carries no text.
    expect(screen.getByTestId('thanks-sent-text')).toHaveTextContent(HEART);
    expect(sent.querySelector('time')).toHaveAttribute('datetime', AT);
    expect(within(sent).getByTestId('thanks-art')).toHaveAttribute('data-skin', 'emerald');
    expect(posts(api)).toEqual([{ key: THANKS_POST, body: { text: HEART } }]);
    const post = thanksWire(api).find((r) => r.body)!;
    expect(post).toEqual({ url: '/api/thanks/gifts/job_gift', headers: { 'Content-Type': 'application/json', Authorization: `GiftReply ${KEY}` }, body: JSON.stringify({ text: HEART }) });
    // The note itself is nowhere in browser storage.
    expect(JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })).not.toContain(HEART);
    // Sent once: the offer is gone, the receipt is still whole.
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    expect(screen.queryByTestId('thanks-compose')).toBeNull();
    receiptIsComplete();
  });

  it('sends the second preset through the same field', async () => {
    const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: stored });
    await startNote();
    choose('That was so thoughtful');
    fireEvent.click(screen.getByTestId('thanks-send'));
    await screen.findByTestId('thanks-sent');
    expect(posts(api)).toEqual([{ key: THANKS_POST, body: { text: 'That was so thoughtful' } }]);
  });

  it('counts a note of my own by code points after trimming, to 240, and sends it as plain text', async () => {
    const own = 'Thanks <b>so</b> much 💙';
    const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: stored });
    await startNote();
    choose('Write my own');
    const note = screen.getByTestId('thanks-note');
    expect(note.tagName).toBe('TEXTAREA');
    expect(screen.getByTestId('thanks-count')).toHaveTextContent('0/240');
    expect(screen.getByTestId('thanks-send')).toBeDisabled();

    fireEvent.change(note, { target: { value: '  💙💙  ' } });
    expect(screen.getByTestId('thanks-count')).toHaveTextContent('2/240'); // code points, spaces outside trimmed

    fireEvent.change(note, { target: { value: '💙'.repeat(241) } });
    expect(screen.getByTestId('thanks-count')).toHaveTextContent('241/240');
    expect(note).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('thanks-send')).toBeDisabled();
    fireEvent.click(screen.getByTestId('thanks-send'));
    expect(posts(api)).toEqual([]);

    fireEvent.change(note, { target: { value: '💙'.repeat(240) } });
    expect(screen.getByTestId('thanks-send')).toBeEnabled();

    fireEvent.change(note, { target: { value: ` ${own} ` } });
    fireEvent.click(screen.getByTestId('thanks-send'));
    await screen.findByTestId('thanks-sent');
    expect(posts(api)).toEqual([{ key: THANKS_POST, body: { text: own } }]);
    // Shown as the text it is: no element is made from it.
    expect(screen.getByTestId('thanks-sent-text').textContent).toBe(own);
    expect(screen.getByTestId('thanks-sent-text').querySelector('b')).toBeNull();
  });

  it('after a reload says "Thank-you sent" with the date and no text, and offers nothing more', async () => {
    const routes = { [THANKS_GET]: saved };
    const first = renderGift(routes);
    const sent = await screen.findByTestId('thanks-sent');
    expect(sent).toHaveTextContent('Thank-you sent to Alice');
    expect(sent.querySelector('time')).toHaveAttribute('datetime', AT);
    expect(sent.querySelector('time')).toHaveTextContent(dayHere(AT));
    expect(screen.queryByTestId('thanks-sent-text')).toBeNull(); // the text is not kept and not returned
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    expect(posts(first)).toEqual([]);
    receiptIsComplete();
  });

  it('sent and then reloaded: the typed words are gone from the page, the date stays', async () => {
    const own = 'Only in memory';
    const view = renderGiftAgain({ [THANKS_GET]: [open, saved], [THANKS_POST]: stored });
    await startNote();
    choose('Write my own');
    fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: own } });
    fireEvent.click(screen.getByTestId('thanks-send'));
    expect(await screen.findByTestId('thanks-sent-text')).toHaveTextContent(own);
    view.unmount(); // a reload: memory is gone, browser storage stays
    renderRoute(<ClaimPassPage />, { path: '/claim-pass/:token', url: `/claim-pass/${CREDENTIAL}` });
    expect(await screen.findByTestId('thanks-sent')).toHaveTextContent('Thank-you sent to Alice');
    expect(screen.queryByTestId('thanks-sent-text')).toBeNull();
    expect(document.body.textContent).not.toContain(own);
    expect(JSON.stringify({ ...localStorage })).not.toContain(own);
  });

  it('uses a generic name when the sender left none', async () => {
    renderGift({ [THANKS_GET]: { body: { senderName: null, reply: null } }, [THANKS_POST]: { body: { senderName: null, reply: { createdAt: AT } } } });
    await startNote();
    expect(screen.getByTestId('thanks-compose')).toHaveTextContent('Send a thank-you to the sender');
    choose(HEART);
    fireEvent.click(screen.getByTestId('thanks-send'));
    expect(await screen.findByTestId('thanks-sent')).toHaveTextContent(/^Thank-you sent/);
  });

  it.each([
    ['the feature is absent (404)', { status: 404, body: { error: 'not_found' } }],
    ['the gift is not eligible (409)', { status: 409, body: { error: 'gift_unavailable' } }],
    ['the service is down (500)', { status: 500, body: { error: 'thanks_unavailable' } }],
  ])('hides the offer quietly when %s, and the receipt stays complete', async (_why, refusal) => {
    const api = renderGift({ [THANKS_GET]: refusal });
    await screen.findByTestId('claim-receipt');
    await waitFor(() => expect(thanksCalls(api)).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Done' })).toBeVisible());
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    expect(screen.queryByText(/thank-you/i)).toBeNull(); // no offer, no error, no mention
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('thanks-received')).toHaveTextContent('This gift was paid: 3 XLM');
    expect(screen.getByRole('button', { name: 'View receipt' })).toBeVisible();
    receiptIsComplete();
  });

  // Reported in the first probe: a first read that failed could only be retried by reloading the page.
  describe('a first read that fails without a clear refusal', () => {
    const down = { status: 503, body: {} };
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
    afterEach(() => vi.useRealTimers());

    it('is tried once more a few seconds later, in place, and the offer then appears', async () => {
      const api = renderGift({ [THANKS_GET]: [down, open] });
      await waitFor(() => expect(thanksCalls(api)).toHaveLength(1));
      await wait(1000);
      expect(thanksCalls(api)).toHaveLength(1); // not at once
      expect(screen.queryByTestId('thanks-open')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      await wait(4000);
      expect(await screen.findByTestId('thanks-open')).toBeVisible();
      expect(thanksCalls(api)).toHaveLength(2);
    });

    it('is tried once only: a service that stays down is left alone, and the receipt stays complete', async () => {
      const api = renderGift({ [THANKS_GET]: [down, down, open] });
      await waitFor(() => expect(thanksCalls(api)).toHaveLength(1));
      await wait(60_000);
      expect(thanksCalls(api)).toHaveLength(2);
      expect(screen.queryByTestId('thanks-open')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      receiptIsComplete();
    });

    it.each([
      ['a refusal (409)', { status: 409, body: { error: 'gift_unavailable' } }],
      ['a missing route (404)', { status: 404, body: { error: 'not_found' } }],
      ['a refused key (401)', unauthorized],
    ])('is not tried again after %s', async (_what, refusal) => {
      const api = renderGift({ [THANKS_GET]: [refusal, open] });
      await waitFor(() => expect(thanksCalls(api)).toHaveLength(1));
      await wait(60_000);
      expect(thanksCalls(api)).toHaveLength(1);
      expect(screen.queryByTestId('thanks-open')).toBeNull();
    });
  });

  // Reported in the first probe: when the offer arrived late, "View receipt" moved sideways under the finger.
  it('holds the place of "Send a thank-you" while the first answer is on its way, so the other buttons do not move when it arrives', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const api = renderGift({ [THANKS_GET]: open });
    const answer = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      if (String(input).includes('/api/thanks/')) await held;
      return answer(input, init);
    });
    const place = await screen.findByTestId('thanks-open-place');
    expect(place).toHaveAttribute('aria-hidden', 'true');
    expect(place.tagName).not.toBe('BUTTON'); // nothing to press or to reach with Tab
    expect(place).toHaveClass('invisible');
    expect(screen.getByRole('button', { name: 'View receipt' })).toBeVisible();
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    await act(async () => release());
    expect(await screen.findByTestId('thanks-open')).toBeVisible();
    expect(screen.queryByTestId('thanks-open-place')).toBeNull();
  });

  it('holds no place when this browser has no key: there will be no offer', async () => {
    renderGift({ [THANKS_GET]: open }, paidGift(), null);
    await screen.findByTestId('claim-receipt');
    expect(await screen.findByRole('button', { name: 'View receipt' })).toBeVisible();
    expect(screen.queryByTestId('thanks-open-place')).toBeNull();
    expect(screen.getByTestId('thanks-elsewhere')).toHaveTextContent(ELSEWHERE); // said instead, in its own line under the buttons
  });

  it('hides the offer when the request cannot be made at all', async () => {
    const api = renderGift({}); // no thank-you route: the read fails like an unreachable server
    await screen.findByTestId('claim-receipt');
    await waitFor(() => expect(api.mock.calls.some(([input]) => String(input).includes('/api/thanks/'))).toBe(true));
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    receiptIsComplete();
  });

  it('keeps the draft and says so when the server calls the note invalid', async () => {
    const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: { status: 400, body: { error: 'invalid_note' } } });
    await startNote();
    choose('Write my own');
    fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'Thank you so much' } });
    fireEvent.click(screen.getByTestId('thanks-send'));
    expect(await screen.findByTestId('thanks-problem')).toHaveTextContent('This note cannot be sent as written');
    expect(screen.getByTestId('thanks-note')).toHaveValue('Thank you so much');
    noSuccessWording();
    expect(posts(api)).toHaveLength(1);
    receiptIsComplete();
  });

  // Contract section 3: a timeout, a lost connection, a 5xx or a gateway error "may have been saved".
  const unclearSends: Array<[string, (api: ReturnType<typeof mockApi>) => void, Routes[string]]> = [
    ['a lost connection', (api) => loseNext(api, THANKS_POST), stored],
    ['a 500', () => {}, [{ status: 500, body: { error: 'thanks_unavailable' } }, stored]],
    ['a 502 from a gateway', () => {}, [{ status: 502, body: {} }, stored]],
    ['a 504 from a gateway', () => {}, [{ status: 504, body: {} }, stored]],
  ];

  // Review T1: a reply found by the check may be another tab's (its Send committed, its answer was lost, so it left
  // no note for this tab). Nothing proves these are the words that were saved: the date is shown, the words are not.
  it.each(unclearSends)('after %s on Send, reads the saved reply before saying anything, finds it, sends nothing again, and attributes no words', async (_what, arrange, postRoute) => {
    const api = renderGift({ [THANKS_GET]: [open, saved], [THANKS_POST]: postRoute });
    await startNote();
    arrange(api);
    choose(HEART);
    fireEvent.click(screen.getByTestId('thanks-send'));
    const sent = await screen.findByTestId('thanks-sent');
    expect(sent).toHaveTextContent('Thank-you sent to Alice');
    expect(screen.queryByTestId('thanks-sent-text')).toBeNull();
    expect(sent).not.toHaveTextContent(HEART);
    expect(screen.getByTestId('thanks-sent-unknown')).toHaveTextContent(UNKNOWN_WORDS);
    expect(sent.querySelector('time')).toHaveAttribute('datetime', AT);
    expect(screen.queryByTestId('thanks-problem')).toBeNull(); // nothing was said in between
    // One send, then a read; never a second send, and never anything but the two thank-you routes.
    expect(thanksCalls(api).map((r) => r.key)).toEqual([THANKS_GET, THANKS_POST, THANKS_GET]);
    expect(requestsOf(api).filter((r) => !r.key.includes('/api/thanks/')).map((r) => r.key)).toEqual([PASS]);
  });

  // Review T1: the lost Send may still be stored after the check found nothing, so the screen never says "not sent".
  it.each(unclearSends)('after %s on Send with nothing saved yet, keeps the draft, stays uncertain, and retries only the message', async (_what, arrange, postRoute) => {
    const own = 'I will treasure this';
    const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: postRoute });
    await startNote();
    arrange(api);
    choose('Write my own');
    fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: own } });
    fireEvent.click(screen.getByTestId('thanks-send'));

    const problem = await screen.findByTestId('thanks-problem');
    expect(problem).toHaveTextContent('We could not confirm whether your thank-you was sent. It had not been saved when this page checked, but it may still be. Your note is still here: try again in a moment.');
    expect(problem).not.toHaveTextContent(/was not sent/);
    expect(screen.getByTestId('thanks-note')).toHaveValue(own);
    noSuccessWording();
    expect(thanksCalls(api).map((r) => r.key)).toEqual([THANKS_GET, THANKS_POST, THANKS_GET]);

    // The retry is answered "stored by this request": only now are these the words that were sent.
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('thanks-sent-text')).toHaveTextContent(own);
    expect(posts(api)).toEqual([{ key: THANKS_POST, body: { text: own } }, { key: THANKS_POST, body: { text: own } }]);
    // The retry is the message alone: no claim, no redeem, no payment route was ever called.
    expect(requestsOf(api).filter((r) => !r.key.includes('/api/thanks/')).map((r) => r.key)).toEqual([PASS]);
    receiptIsComplete();
  });

  it('when Send is unclear and the check cannot be made either, says only that it could not be confirmed, then checks before sending again', async () => {
    const own = 'First words';
    const api = renderGift({
      [THANKS_GET]: [open, { status: 503, body: {} }, saved],
      [THANKS_POST]: { status: 500, body: { error: 'thanks_unavailable' } },
    });
    await startNote();
    choose('Write my own');
    fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: own } });
    fireEvent.click(screen.getByTestId('thanks-send'));

    const problem = await screen.findByTestId('thanks-problem');
    expect(problem).toHaveTextContent('We could not confirm whether your thank-you was sent');
    expect(problem).not.toHaveTextContent(/not sent|not been sent/); // it may have been saved
    expect(screen.getByTestId('thanks-send')).toHaveTextContent('Try again');
    noSuccessWording();
    expect(screen.getByTestId('thanks-note')).toHaveValue(own);

    // The next press checks first. A note was saved after all: that and its date are shown, nothing is sent again,
    // and the words are not attributed (the check does not say whose request stored it).
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    const sent = await screen.findByTestId('thanks-sent');
    expect(sent.querySelector('time')).toHaveAttribute('datetime', AT);
    expect(screen.queryByTestId('thanks-sent-text')).toBeNull();
    expect(sent).not.toHaveTextContent(own);
    expect(screen.getByTestId('thanks-sent-unknown')).toHaveTextContent(UNKNOWN_WORDS);
    expect(thanksCalls(api).map((r) => r.key)).toEqual([THANKS_GET, THANKS_POST, THANKS_GET, THANKS_GET]);
    expect(posts(api)).toHaveLength(1);
  });

  it('a reply found by the check after the note was changed: neither the first words nor the changed ones are shown as sent', async () => {
    const api = renderGift({
      [THANKS_GET]: [open, { status: 503, body: {} }, saved],
      [THANKS_POST]: { status: 500, body: { error: 'thanks_unavailable' } },
    });
    await startNote();
    choose('Write my own');
    fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'First words' } });
    fireEvent.click(screen.getByTestId('thanks-send'));
    await screen.findByTestId('thanks-problem');
    // The person changes the note before checking again; the first attempt is the one that was saved.
    fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'Second words' } });
    fireEvent.click(screen.getByTestId('thanks-send')); // it reads "Send" again once the note was changed; it still checks first
    const sent = await screen.findByTestId('thanks-sent');
    expect(sent).toHaveTextContent('Thank-you sent to Alice');
    expect(screen.queryByTestId('thanks-sent-text')).toBeNull();
    expect(sent).not.toHaveTextContent('First words');
    expect(sent).not.toHaveTextContent('Second words');
    expect(screen.getByTestId('thanks-sent-unknown')).toHaveTextContent(UNKNOWN_WORDS);
    expect(posts(api)).toEqual([{ key: THANKS_POST, body: { text: 'First words' } }]); // the changed note was never sent
  });

  // Contract addendum (section 6): POST 200 says whether this request stored the note (`created`).
  describe('Send answers that a note already existed (created: false)', () => {
    const existed = { body: { senderName: 'Alice', reply: { createdAt: AT }, created: false } };

    it('created: true shows the words that were typed', async () => {
      renderGift({ [THANKS_GET]: open, [THANKS_POST]: stored });
      await startNote();
      choose(HEART);
      fireEvent.click(screen.getByTestId('thanks-send'));
      expect(await screen.findByTestId('thanks-sent-text')).toHaveTextContent(HEART);
      expect(screen.queryByTestId('thanks-sent-earlier')).toBeNull();
    });

    // Contract section 6: "Screens must treat a missing field as unknown". (Corrected in review round 3, T1: the
    // earlier decision here showed the typed words.) A thank-you is saved, and when; whose words is not known.
    it('no "created" in the answer: says a thank-you was saved and when, and shows no words as the ones sent', async () => {
      const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: saved });
      await startNote();
      choose('Write my own');
      fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'Typed here, sent from here' } });
      fireEvent.click(screen.getByTestId('thanks-send'));
      const sent = await screen.findByTestId('thanks-sent');
      expect(sent).toHaveTextContent('Thank-you sent to Alice');
      expect(sent.querySelector('time')).toHaveAttribute('datetime', AT);
      expect(screen.queryByTestId('thanks-sent-text')).toBeNull();
      expect(sent).not.toHaveTextContent('Typed here, sent from here');
      expect(screen.getByTestId('thanks-sent-unknown')).toHaveTextContent(UNKNOWN_WORDS);
      expect(screen.queryByTestId('thanks-sent-earlier')).toBeNull();
      expect(posts(api)).toHaveLength(1);
    });

    it('with no earlier send from this tab: says a thank-you had already been sent, and never shows this tab\'s words as the ones sent', async () => {
      const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: existed });
      await startNote();
      choose('Write my own');
      fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'Not the one that was saved' } });
      fireEvent.click(screen.getByTestId('thanks-send'));
      const sent = await screen.findByTestId('thanks-sent');
      expect(sent).toHaveTextContent('Thank-you sent to Alice');
      expect(screen.queryByTestId('thanks-sent-text')).toBeNull();
      expect(sent).not.toHaveTextContent('Not the one that was saved');
      expect(screen.getByTestId('thanks-sent-earlier')).toHaveTextContent(STORED_NOTHING);
      expect(sent.querySelector('time')).toHaveAttribute('datetime', AT);
      expect(screen.queryByTestId('thanks-compose')).toBeNull();
      expect(posts(api)).toHaveLength(1);
      receiptIsComplete();
    });

    // Review T1: "stored nothing" is all that created: false says. The saved note may be this tab's lost first try
    // or another tab's (whose own answer was lost too, so it left no note here): no words are shown either way.
    it('a first send that looked lost, then something was saved: trying the same note again says this send stored nothing, and shows no words', async () => {
      // The first POST gets no answer, the check finds nothing yet, and a note is stored a moment later.
      const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: [{ status: 504, body: {} }, existed] });
      await startNote();
      choose('Write my own');
      fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'Same words both times' } });
      fireEvent.click(screen.getByTestId('thanks-send'));
      expect(await screen.findByTestId('thanks-problem')).toHaveTextContent('We could not confirm whether your thank-you was sent');
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      const sent = await screen.findByTestId('thanks-sent');
      expect(screen.queryByTestId('thanks-sent-text')).toBeNull();
      expect(sent).not.toHaveTextContent('Same words both times');
      expect(screen.getByTestId('thanks-sent-earlier')).toHaveTextContent(`${STORED_NOTHING} It may be the note you tried to send a moment ago: this page cannot tell.`);
      expect(sent.querySelector('time')).toHaveAttribute('datetime', AT);
      expect(posts(api)).toHaveLength(2);
    });

    it('a first send that looked lost, then something was saved, and a changed note: neither note is shown as the one sent', async () => {
      const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: [{ status: 504, body: {} }, existed] });
      await startNote();
      choose('Write my own');
      fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'First words' } });
      fireEvent.click(screen.getByTestId('thanks-send'));
      await screen.findByTestId('thanks-problem');
      fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'Second words' } });
      fireEvent.click(screen.getByTestId('thanks-send'));
      const sent = await screen.findByTestId('thanks-sent');
      expect(screen.queryByTestId('thanks-sent-text')).toBeNull();
      expect(sent).not.toHaveTextContent('First words');
      expect(sent).not.toHaveTextContent('Second words');
      expect(screen.getByTestId('thanks-sent-earlier')).toHaveTextContent(STORED_NOTHING);
      expect(posts(api).map((r) => r.body)).toEqual([{ text: 'First words' }, { text: 'Second words' }]);
    });

    it('another tab sent while this one was sending: no words from this tab, even after an earlier unclear try of its own', async () => {
      const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: [{ status: 504, body: {} }, existed] });
      await startNote();
      choose('Write my own');
      fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'Mine, perhaps' } });
      fireEvent.click(screen.getByTestId('thanks-send'));
      await screen.findByTestId('thanks-problem');
      // The other tab's note is saved while this tab's second send is on its way.
      const answer = api.getMockImplementation()!;
      api.mockImplementation(async (input, init) => {
        if (init?.method === 'POST') noteReplySent(CREDENTIAL, AT);
        return answer(input, init);
      });
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      const sent = await screen.findByTestId('thanks-sent');
      expect(screen.queryByTestId('thanks-sent-text')).toBeNull(); // whose words were saved is not known here
      expect(sent).not.toHaveTextContent('Mine, perhaps');
      expect(screen.getByTestId('thanks-sent-earlier')).toHaveTextContent(STORED_NOTHING);
    });
  });

  it('keeps the draft after a 429, says it was not sent without a check, and sends when tried again', async () => {
    const own = 'Thank you, truly';
    const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: [{ status: 429, body: { error: 'rate_limited' } }, stored] });
    await startNote();
    choose('Write my own');
    fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: own } });
    fireEvent.click(screen.getByTestId('thanks-send'));

    expect(await screen.findByTestId('thanks-problem')).toHaveTextContent('Your thank-you was not sent. Your note is still here');
    expect(screen.getByTestId('thanks-note')).toHaveValue(own);
    noSuccessWording();
    expect(screen.queryByTestId('thanks-sent')).toBeNull();
    expect(thanksCalls(api).map((r) => r.key)).toEqual([THANKS_GET, THANKS_POST]);
    receiptIsComplete();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('thanks-sent-text')).toHaveTextContent(own);
    expect(posts(api)).toHaveLength(2);
  });

  it('withdraws the offer without claiming success when the gift stops qualifying at send time', async () => {
    const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: { status: 409, body: { error: 'gift_unavailable' } } });
    await startNote();
    choose(HEART);
    fireEvent.click(screen.getByTestId('thanks-send'));
    expect(await screen.findByTestId('thanks-closed')).toHaveTextContent('A thank-you can no longer be sent for this gift.');
    expect(screen.queryByTestId('thanks-compose')).toBeNull();
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    noSuccessWording();
    expect(posts(api)).toHaveLength(1);
    receiptIsComplete();
  });

  describe('the reply key', () => {
    // Queued item 6: this browser used to show the receipt and, silently, no offer. It now says in one sentence
    // where a thank-you can be sent from. It still asks the thank-you routes nothing.
    it('no key in this browser: the receipt, one sentence saying where a thank-you can be sent from, no offer, and no thank-you request at all', async () => {
      const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: stored }, paidGift(), null);
      await screen.findByTestId('claim-receipt');
      await settle();
      expect(screen.getByTestId('thanks-received')).toHaveTextContent('This gift was paid: 3 XLM');
      expect(screen.getByRole('button', { name: 'View receipt' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Done' })).toBeVisible();
      expect(screen.queryByTestId('thanks-open')).toBeNull();
      expect(screen.getByTestId('thanks-elsewhere')).toHaveTextContent(ELSEWHERE);
      expect(screen.getAllByText(/thank-you/i), 'that sentence is the only mention of a thank-you').toHaveLength(1);
      expect(thanksCalls(api)).toEqual([]);
      receiptIsComplete();
    });

    it('the sentence is there from the first look, and never in the browser that holds the key', async () => {
      renderGift({ [THANKS_GET]: open }, paidGift(), null);
      expect((await screen.findByTestId('thanks-elsewhere')).textContent).toBe(ELSEWHERE);
      cleanup();
      // The collecting browser: watched from its first render, the sentence is never on the page.
      let shown = false;
      const watcher = new MutationObserver(() => {
        if (document.querySelector('[data-testid="thanks-elsewhere"]')) shown = true;
      });
      watcher.observe(document.body, { subtree: true, childList: true });
      renderGift({ [THANKS_GET]: open });
      await screen.findByTestId('thanks-open');
      await settle();
      watcher.disconnect();
      expect(shown, 'never shown, not even before the first answer').toBe(false);
      expect(screen.queryByTestId('thanks-elsewhere')).toBeNull();
    });

    // Walk 2.1: 6 of 6 gifts of a project with several recipients were told to look for "the browser that collected".
    it('a gift that was sent together with others: the true reason, right after the claim and on a later visit, and no request', async () => {
      const shared = { ...paidGift(), sentToSeveral: true };
      const api = mockApi({
        [PASS]: [{ body: { ...shared, status: 'ISSUED', walletAddress: null, payout: null, canRedeem: true } }, { body: shared }],
        [`POST /api/qr/passes/${CREDENTIAL}/redeem`]: { body: { success: true, amount: '3', assetCode: 'XLM', message: 'claimed' } },
        [THANKS_GET]: open,
      });
      renderRoute(<ClaimPassPage />, { path: '/claim-pass/:token', url: `/claim-pass/${CREDENTIAL}` });
      fireEvent.change(await screen.findByTestId('wallet-address-input'), { target: { value: GUEST_B } });
      fireEvent.click(screen.getByTestId('claim-confirm'));
      expect(await screen.findByTestId('thanks-several')).toHaveTextContent(SEVERAL);
      expect(screen.getByTestId('thanks-received')).toHaveTextContent('You received 3 XLM');
      expect(screen.queryByText(ELSEWHERE)).toBeNull();
      expect(screen.queryByTestId('thanks-open')).toBeNull();
      expect(thanksCalls(api)).toEqual([]);
      cleanup();
      renderGift({ [THANKS_GET]: open }, shared, null);
      expect(await screen.findByTestId('thanks-several')).toHaveTextContent(SEVERAL);
      expect(screen.queryByText(ELSEWHERE)).toBeNull();
    });

    it('the sentence goes when the person presses Done, with the rest of the offer area', async () => {
      renderGift({ [THANKS_GET]: open }, paidGift(), null);
      await screen.findByTestId('thanks-elsewhere');
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      expect(screen.queryByTestId('thanks-elsewhere')).toBeNull();
      receiptIsComplete();
    });

    it('a gift that is not paid yet says nothing about a thank-you, with or without a key', async () => {
      renderGift({ [THANKS_GET]: open }, paidGift(makePayout({ id: 'job_gift', kind: 'GIFT', destination: GUEST_B })), null);
      await screen.findByTestId('claim-receipt');
      await settle();
      expect(screen.queryByTestId('thanks-elsewhere')).toBeNull();
      expect(screen.queryByText(/thank-you/i)).toBeNull();
    });

    it('a second browser with the same link, after the note was sent: receipt only, no request, no note', async () => {
      // Browser one sends.
      const first = renderGiftAgain({ [THANKS_GET]: open, [THANKS_POST]: stored });
      await startNote();
      choose(HEART);
      fireEvent.click(screen.getByTestId('thanks-send'));
      await screen.findByTestId('thanks-sent');
      first.unmount();
      // Browser two: the same link, its own empty storage.
      localStorage.clear();
      const api = mockApi({ [PASS]: { body: paidGift() }, [THANKS_GET]: saved, [THANKS_POST]: stored });
      renderRoute(<ClaimPassPage />, { path: '/claim-pass/:token', url: `/claim-pass/${CREDENTIAL}` });
      await screen.findByTestId('claim-receipt');
      await settle();
      expect(thanksCalls(api)).toEqual([]);
      // It cannot know a note was sent (it asks nothing): it only says where one can be sent from.
      expect(screen.getByTestId('thanks-elsewhere')).toHaveTextContent(ELSEWHERE);
      expect(screen.getAllByText(/thank-you/i)).toHaveLength(1);
      expect(screen.queryByTestId('thanks-sent')).toBeNull();
      expect(document.body.textContent).not.toContain(HEART);
      receiptIsComplete();
    });

    it('a key for another gift link in this browser is not used for this one', async () => {
      storeReplyKey('another-link', OTHER_KEY);
      const api = renderGift({ [THANKS_GET]: open }, paidGift(), null);
      await screen.findByTestId('claim-receipt');
      await settle();
      expect(thanksCalls(api)).toEqual([]);
      expect(readReplyKey('another-link')).toBe(OTHER_KEY);
    });

    it('401 on the first read removes the stored key and leaves the receipt alone', async () => {
      const api = renderGift({ [THANKS_GET]: unauthorized });
      await screen.findByTestId('claim-receipt');
      await waitFor(() => expect(readReplyKey(CREDENTIAL)).toBeNull());
      expect(localStorage.getItem(replyKeyName(CREDENTIAL))).toBeNull();
      expect(screen.queryByTestId('thanks-open')).toBeNull();
      expect(screen.queryByText(/thank-you/i)).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      await settle();
      expect(thanksCalls(api)).toHaveLength(1); // and it is not asked again
      receiptIsComplete();
    });

    it('after a refused key (401 on the first read), a reload does not send this browser to look for another one', async () => {
      const first = (() => {
        storeReplyKey(CREDENTIAL, KEY);
        mockApi({ [PASS]: { body: paidGift() }, [THANKS_GET]: unauthorized });
        return renderRoute(<ClaimPassPage />, { path: '/claim-pass/:token', url: `/claim-pass/${CREDENTIAL}` });
      })();
      await screen.findByTestId('claim-receipt');
      await waitFor(() => expect(readReplyKey(CREDENTIAL)).toBeNull());
      expect(screen.queryByTestId('thanks-elsewhere')).toBeNull();
      first.unmount();
      // The same browser opens the link again: it holds no key now, but it is the browser that collected the gift.
      const api = renderGift({ [THANKS_GET]: open }, paidGift(), null);
      await screen.findByTestId('claim-receipt');
      await settle();
      expect(screen.queryByTestId('thanks-elsewhere')).toBeNull();
      expect(screen.queryByText(/thank-you/i)).toBeNull();
      expect(thanksCalls(api)).toEqual([]);
      receiptIsComplete();
    });

    it('after a refused key (401 on Send), a reload does not send this browser to look for another one', async () => {
      const first = renderGiftAgain({ [THANKS_GET]: open, [THANKS_POST]: unauthorized });
      await startNote();
      choose(HEART);
      fireEvent.click(screen.getByTestId('thanks-send'));
      await screen.findByTestId('thanks-closed');
      expect(screen.queryByTestId('thanks-elsewhere')).toBeNull();
      first.unmount();
      const api = renderGift({ [THANKS_GET]: open }, paidGift(), null);
      await screen.findByTestId('claim-receipt');
      await settle();
      expect(screen.queryByTestId('thanks-elsewhere')).toBeNull();
      expect(thanksCalls(api)).toEqual([]);
    });

    it('401 on Send removes the stored key, withdraws the offer and claims nothing', async () => {
      const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: unauthorized });
      await startNote();
      choose(HEART);
      fireEvent.click(screen.getByTestId('thanks-send'));
      expect(await screen.findByTestId('thanks-closed')).toHaveTextContent('A thank-you can no longer be sent for this gift.');
      // The sentence stays: it is not wiped a moment later by the page reading its (now empty) key store again.
      // (Found by the rig's contract spec; without this wait the line was seen in the instant before it vanished.)
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
      expect(screen.getByTestId('thanks-closed')).toHaveTextContent('A thank-you can no longer be sent for this gift.');
      expect(readReplyKey(CREDENTIAL)).toBeNull();
      expect(replySentAt(CREDENTIAL)).toBeNull();
      expect(screen.queryByTestId('thanks-open')).toBeNull();
      noSuccessWording();
      expect(posts(api)).toHaveLength(1);
      receiptIsComplete();
    });

    it('401 on the check after an unclear Send removes the stored key and claims nothing', async () => {
      const api = renderGift({ [THANKS_GET]: [open, unauthorized], [THANKS_POST]: { status: 500, body: {} } });
      await startNote();
      choose(HEART);
      fireEvent.click(screen.getByTestId('thanks-send'));
      await screen.findByTestId('thanks-closed');
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
      expect(screen.getByTestId('thanks-closed'), 'the sentence stays').toBeInTheDocument();
      expect(readReplyKey(CREDENTIAL)).toBeNull();
      noSuccessWording();
      expect(thanksCalls(api).map((r) => r.key)).toEqual([THANKS_GET, THANKS_POST, THANKS_GET]);
    });

    // Review T6: the person left the page before the answer came. The key was refused all the same, so it goes.
    it('a 401 that arrives after the page was left still removes the refused key', async () => {
      storeReplyKey(CREDENTIAL, KEY);
      let answer!: (response: Response) => void;
      const held = new Promise<Response>((resolve) => { answer = resolve; });
      const api = mockApi({ [PASS]: { body: paidGift() } });
      const others = api.getMockImplementation()!;
      api.mockImplementation((input, init) => (String(input).includes('/api/thanks/') ? held : others(input, init)));
      const view = renderRoute(<ClaimPassPage />, { path: '/claim-pass/:token', url: `/claim-pass/${CREDENTIAL}` });
      await screen.findByTestId('claim-receipt');
      await waitFor(() => expect(thanksCalls(api)).toHaveLength(1));
      view.unmount();
      answer(new Response(JSON.stringify({ error: 'invalid_credential' }), { status: 401, headers: { 'Content-Type': 'application/json' } }));
      await waitFor(() => expect(readReplyKey(CREDENTIAL)).toBeNull());
    });

    it('a late 401 for an earlier key leaves a newer key alone', async () => {
      storeReplyKey(CREDENTIAL, KEY);
      let answer!: (response: Response) => void;
      const held = new Promise<Response>((resolve) => { answer = resolve; });
      const api = mockApi({ [PASS]: { body: paidGift() } });
      const others = api.getMockImplementation()!;
      api.mockImplementation((input, init) => (String(input).includes('/api/thanks/') ? held : others(input, init)));
      const view = renderRoute(<ClaimPassPage />, { path: '/claim-pass/:token', url: `/claim-pass/${CREDENTIAL}` });
      await waitFor(() => expect(thanksCalls(api)).toHaveLength(1));
      view.unmount();
      storeReplyKey(CREDENTIAL, OTHER_KEY);
      answer(new Response(JSON.stringify({ error: 'invalid_credential' }), { status: 401, headers: { 'Content-Type': 'application/json' } }));
      await settle();
      expect(readReplyKey(CREDENTIAL)).toBe(OTHER_KEY);
    });

    it('a 409 keeps the key: the gift stopped qualifying, the key was not refused', async () => {
      renderGift({ [THANKS_GET]: { status: 409, body: { error: 'gift_unavailable' } } });
      await screen.findByTestId('claim-receipt');
      await settle();
      expect(readReplyKey(CREDENTIAL)).toBe(KEY);
    });
  });

  describe('two tabs of the browser that redeemed', () => {
    const otherTabSends = () => {
      noteReplySent(CREDENTIAL, AT); // what the other tab writes when its note is saved
      act(() => void window.dispatchEvent(new StorageEvent('storage', { key: `${replyKeyName(CREDENTIAL)}.sent`, newValue: AT, storageArea: localStorage })));
    };

    const existed = { body: { senderName: 'Alice', reply: { createdAt: AT }, created: false } };

    it('a tab still writing keeps its note card when another tab sends; its own Send is answered "already existed" and none of its words are shown as sent', async () => {
      const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: existed });
      await startNote();
      choose('Write my own');
      fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'Written in the second tab' } });
      otherTabSends();
      await settle();
      // Nothing is taken from under their hands, and nothing is asked on their behalf.
      expect(screen.getByTestId('thanks-note')).toHaveValue('Written in the second tab');
      expect(thanksCalls(api)).toHaveLength(1);
      fireEvent.click(screen.getByTestId('thanks-send'));
      const sent = await screen.findByTestId('thanks-sent');
      expect(sent).toHaveTextContent('Thank-you sent to Alice');
      expect(screen.getByTestId('thanks-sent-earlier')).toHaveTextContent(STORED_NOTHING);
      expect(screen.queryByTestId('thanks-sent-text')).toBeNull(); // not this tab's words: they were not the ones saved
      expect(sent).not.toHaveTextContent('Written in the second tab');
      expect(screen.queryByTestId('thanks-compose')).toBeNull();
      expect(posts(api)).toHaveLength(1);
    });

    it('the server does not say who stored the note (no "created"), but this browser knows another tab sent: this tab\'s words are not shown as sent', async () => {
      const api = renderGift({ [THANKS_GET]: open, [THANKS_POST]: saved });
      await startNote();
      choose(HEART);
      noteReplySent(CREDENTIAL, AT); // no storage event reached this tab
      fireEvent.click(screen.getByTestId('thanks-send'));
      await screen.findByTestId('thanks-sent');
      expect(screen.queryByTestId('thanks-sent-text')).toBeNull();
      expect(screen.getByTestId('thanks-sent-unknown')).toHaveTextContent(UNKNOWN_WORDS);
      expect(posts(api)).toHaveLength(1);
    });

    // Review T1, the reviewer's own sequence: tab A's Send committed and its answer was lost (so A wrote no note for
    // the other tabs); tab B's Send then fails unclearly and its check finds a reply. It is A's, not B's.
    it("another tab's note was saved without leaving a mark here: this tab's unclear Send and check show no words of its own", async () => {
      const api = renderGift({ [THANKS_GET]: [open, saved], [THANKS_POST]: { status: 504, body: {} } });
      await startNote();
      choose('Write my own');
      fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'Written in tab B' } });
      expect(replySentAt(CREDENTIAL)).toBeNull(); // tab A left no mark
      fireEvent.click(screen.getByTestId('thanks-send'));
      const sent = await screen.findByTestId('thanks-sent');
      expect(screen.queryByTestId('thanks-sent-text')).toBeNull();
      expect(sent).not.toHaveTextContent('Written in tab B');
      expect(document.body.textContent).not.toContain('Written in tab B');
      expect(screen.getByTestId('thanks-sent-unknown')).toHaveTextContent(UNKNOWN_WORDS);
      expect(posts(api)).toHaveLength(1);
    });

    // Review T6: a refusal of the key is acted on whoever asked. This read is the one a tab makes to follow another tab.
    it('a 401 on the read that follows another tab removes the stored key and withdraws the offer', async () => {
      const api = renderGift({ [THANKS_GET]: [open, unauthorized] });
      await screen.findByTestId('thanks-open');
      otherTabSends();
      await waitFor(() => expect(readReplyKey(CREDENTIAL)).toBeNull());
      await waitFor(() => expect(screen.queryByTestId('thanks-open')).toBeNull());
      expect(replySentAt(CREDENTIAL)).toBeNull();
      expect(screen.queryByTestId('thanks-elsewhere')).toBeNull(); // this is the browser that collected: not sent elsewhere
      expect(thanksCalls(api).map((r) => r.key)).toEqual([THANKS_GET, THANKS_GET]);
      receiptIsComplete();
    });

    it('a tab that has written nothing follows at once: the offer becomes "Thank-you sent" with the date, and it sends nothing', async () => {
      const api = renderGift({ [THANKS_GET]: [open, saved], [THANKS_POST]: stored });
      await screen.findByTestId('thanks-open');
      otherTabSends();
      const sent = await screen.findByTestId('thanks-sent');
      expect(sent).toHaveTextContent('Thank-you sent to Alice');
      expect(sent.querySelector('time')).toHaveAttribute('datetime', AT);
      expect(screen.queryByTestId('thanks-sent-text')).toBeNull();
      expect(screen.queryByTestId('thanks-sent-earlier')).toBeNull(); // nothing was written here
      expect(screen.queryByTestId('thanks-open')).toBeNull();
      expect(posts(api)).toEqual([]);
    });

    it('withdraws the offer when another tab removed the key', async () => {
      const api = renderGift({ [THANKS_GET]: open });
      await screen.findByTestId('thanks-open');
      localStorage.removeItem(replyKeyName(CREDENTIAL));
      act(() => void window.dispatchEvent(new StorageEvent('storage', { key: replyKeyName(CREDENTIAL), newValue: null, storageArea: localStorage })));
      await waitFor(() => expect(screen.queryByTestId('thanks-open')).toBeNull());
      expect(thanksCalls(api)).toHaveLength(1);
      receiptIsComplete();
    });
  });

  it('notes that a reply was sent (when, never what) for the other tabs of this browser', async () => {
    renderGift({ [THANKS_GET]: open, [THANKS_POST]: stored });
    await startNote();
    choose(HEART);
    fireEvent.click(screen.getByTestId('thanks-send'));
    await screen.findByTestId('thanks-sent');
    expect(replySentAt(CREDENTIAL)).toBe(AT);
  });

  it('Skip sends nothing, keeps the draft and leaves the receipt complete', async () => {
    const api = renderGift({ [THANKS_GET]: open });
    await startNote();
    choose('Write my own');
    fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'half a thought' } });
    fireEvent.click(screen.getByTestId('thanks-skip'));
    expect(screen.queryByTestId('thanks-compose')).toBeNull();
    expect(posts(api)).toEqual([]);
    receiptIsComplete();
    await startNote();
    expect(screen.getByTestId('thanks-note')).toHaveValue('half a thought');
  });

  // Review T4: the words stay on screen only until the person says they are done; the dated acknowledgment stays.
  it('Done after sending takes the just-sent words off the page and empties the note card; the date stays', async () => {
    const own = 'For your eyes, then gone';
    renderGift({ [THANKS_GET]: open, [THANKS_POST]: stored });
    await startNote();
    choose('Write my own');
    fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: own } });
    fireEvent.click(screen.getByTestId('thanks-send'));
    expect(await screen.findByTestId('thanks-sent-text')).toHaveTextContent(own);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByTestId('thanks-sent-text')).toBeNull();
    expect(document.body.textContent).not.toContain(own);
    for (const field of Array.from(document.querySelectorAll('textarea, input'))) expect((field as HTMLInputElement).value).not.toContain(own);
    const sent = screen.getByTestId('thanks-sent');
    expect(sent).toHaveTextContent('Thank-you sent to Alice');
    expect(sent.querySelector('time')).toHaveAttribute('datetime', AT);
    receiptIsComplete();
  });

  it('Done on an open offer forgets a note that was started and skipped', async () => {
    const view = renderGiftAgain({ [THANKS_GET]: open });
    await startNote();
    choose('Write my own');
    fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'half a thought' } });
    fireEvent.click(screen.getByTestId('thanks-skip'));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(view.container.innerHTML).not.toContain('half a thought');
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('Done sends nothing and leaves the receipt complete', async () => {
    const api = renderGift({ [THANKS_GET]: open });
    await screen.findByTestId('thanks-open');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    expect(screen.getByTestId('thanks-received')).toHaveTextContent('This gift was paid: 3 XLM');
    expect(thanksCalls(api)).toEqual([{ key: THANKS_GET, body: undefined }]);
    receiptIsComplete();
  });

  it('View receipt moves to the receipt and asks for nothing', async () => {
    const api = renderGift({ [THANKS_GET]: open });
    await screen.findByTestId('thanks-open');
    fireEvent.click(screen.getByRole('button', { name: 'View receipt' }));
    expect(document.activeElement).toContainElement(screen.getByTestId('claim-receipt'));
    expect(thanksCalls(api)).toHaveLength(1);
  });

  it('View receipt marks the receipt, also when it was in view already, until the reader goes on (walk 4.8)', async () => {
    renderGift({ [THANKS_GET]: open });
    await screen.findByTestId('thanks-open');
    const frame = screen.getByTestId('claim-receipt').parentElement!;
    expect(frame).not.toHaveAttribute('data-shown');
    fireEvent.click(screen.getByRole('button', { name: 'View receipt' }));
    expect(frame).toHaveAttribute('data-shown', 'true');
    fireEvent.blur(frame);
    expect(frame).not.toHaveAttribute('data-shown');
  });

  it.each([
    ['queued', makePayout({ id: 'job_gift', kind: 'GIFT', destination: GUEST_B })],
    ['submitted', makePayout({ id: 'job_gift', kind: 'GIFT', destination: GUEST_B, status: 'submitted', txHash: 'c'.repeat(64) })],
    ['failed', makePayout({ id: 'job_gift', kind: 'GIFT', destination: GUEST_B, status: 'failed' })],
    ['not reported yet', null],
  ])('offers nothing and claims nothing while the payout is %s', async (state, payout) => {
    const api = renderGift({ [THANKS_GET]: open }, paidGift(payout));
    const receipt = await screen.findByTestId('claim-receipt');
    expect(receipt).not.toHaveAttribute('data-status', 'confirmed');
    await settle();
    expect(screen.queryByTestId('gift-thanks')).toBeNull();
    expect(screen.queryByText(/You received/)).toBeNull();
    expect(screen.queryByText(/thank-you/i)).toBeNull();
    expect(thanksCalls(api), `no thank-you request while ${state}`).toEqual([]);
  });

  it('adds nothing to a saved spot (a PASS), even a confirmed one', async () => {
    const pass: ClaimPass = { ...paidGift(confirmedPayout({ id: 'job_gift', kind: 'PASS', destination: GUEST_B })), kind: 'PASS' };
    const api = renderGift({ [THANKS_GET]: open }, pass);
    expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    await settle();
    expect(screen.queryByTestId('gift-thanks')).toBeNull();
    expect(thanksCalls(api)).toEqual([]);
  });

  it('plays the card entrance only when motion is welcome', async () => {
    renderGift({ [THANKS_GET]: open });
    await startNote();
    expect(screen.getByTestId('thanks-compose')).toHaveAttribute('data-motion', 'on');
  });

  it('keeps the card still with prefers-reduced-motion', async () => {
    const original = window.matchMedia;
    const reduced = vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({ ...original(query), matches: query.includes('prefers-reduced-motion') }));
    try {
      renderGift({ [THANKS_GET]: open });
      await startNote();
      expect(screen.getByTestId('thanks-compose')).toHaveAttribute('data-motion', 'off');
      expect(within(screen.getByTestId('thanks-compose')).getByTestId('thanks-art').querySelector('img')).not.toBeNull();
    } finally {
      reduced.mockRestore(); // this spy alone: the shared stubs of the test setup stay in place
    }
  });

  it('keeps the card still when motion was switched off on the gift stage', async () => {
    localStorage.setItem('nova.motion', 'off');
    renderGift({ [THANKS_GET]: open });
    await startNote();
    expect(screen.getByTestId('thanks-compose')).toHaveAttribute('data-motion', 'off');
  });

  // Found in the browser: each of these controls disappears when
  // used, and focus fell to the page body, so a keyboard or screen-reader user lost their place.
  it('moves focus with the person: into the note card, to the note field, and to the confirmation', async () => {
    renderGift({ [THANKS_GET]: open, [THANKS_POST]: stored });
    await startNote();
    const card = screen.getByTestId('thanks-compose');
    expect(card).toContainElement(document.activeElement as HTMLElement);
    expect(document.activeElement).toHaveTextContent('Send a thank-you to Alice');

    choose('Write my own');
    await waitFor(() => expect(screen.getByTestId('thanks-note')).toHaveFocus());

    fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: 'Merci' } });
    fireEvent.click(screen.getByTestId('thanks-send'));
    const sent = await screen.findByTestId('thanks-sent');
    await waitFor(() => expect(sent).toContainElement(document.activeElement as HTMLElement));
    expect(document.activeElement).toHaveTextContent('Thank-you sent to Alice');
  });

  it('returns focus to "Send a thank-you" after Skip, and to the receipt after Done', async () => {
    renderGift({ [THANKS_GET]: open });
    await startNote();
    fireEvent.click(screen.getByTestId('thanks-skip'));
    await waitFor(() => expect(screen.getByTestId('thanks-open')).toHaveFocus());
    fireEvent.click(screen.getByTestId('thanks-done'));
    await waitFor(() => expect(document.activeElement).toContainElement(screen.getByTestId('claim-receipt')));
  });

  it('does not take focus on arrival: a saved reply or an open offer leaves focus where the page put it', async () => {
    renderGift({ [THANKS_GET]: saved });
    await screen.findByTestId('thanks-sent');
    expect(document.activeElement).toBe(document.body);
  });

  // Found in the browser: a right-to-left note was laid out left-to-right.
  it('lets the note set its own direction while it is written and once it is sent', async () => {
    const arabic = 'شكراً جزيلاً!';
    renderGift({ [THANKS_GET]: open, [THANKS_POST]: stored });
    await startNote();
    choose('Write my own');
    expect(screen.getByTestId('thanks-note')).toHaveAttribute('dir', 'auto');
    fireEvent.change(screen.getByTestId('thanks-note'), { target: { value: arabic } });
    fireEvent.click(screen.getByTestId('thanks-send'));
    expect(await screen.findByTestId('thanks-sent-text')).toHaveAttribute('dir', 'auto');
  });

  // Found in the rehearsal (thanks-recipient-contract.spec.ts, "exactly one read"; first-exchange B4): the rig serves the
  // development build, where React's StrictMode mounts every effect, cleans it up and mounts it again at once. A gift
  // page that first learned of the payment when it was already confirmed asked for the thank-you state twice, a
  // millisecond apart. One look at the gift is one request, in every build.
  describe('in the development build, where StrictMode mounts every effect twice', () => {
    const renderStrict = (routes: Routes) => {
      storeReplyKey(CREDENTIAL, KEY);
      const api = mockApi({ [PASS]: { body: paidGift() }, ...routes });
      renderRoute(<StrictMode><ClaimPassPage /></StrictMode>, { path: '/claim-pass/:token', url: `/claim-pass/${CREDENTIAL}` });
      return api;
    };

    it('a gift that is already paid at the first look is asked about once, and the offer appears', async () => {
      const api = renderStrict({ [THANKS_GET]: open });
      expect(await screen.findByTestId('thanks-open')).toBeVisible();
      await settle();
      expect(thanksCalls(api)).toEqual([{ key: THANKS_GET, body: undefined }]);
      expect(thanksWire(api)).toEqual([{ url: '/api/thanks/gifts/job_gift', headers: { Authorization: `GiftReply ${KEY}` }, body: '' }]);
    });

    it('a saved reply is asked about once, and "Thank-you sent" shows its date', async () => {
      const api = renderStrict({ [THANKS_GET]: saved });
      expect((await screen.findByTestId('thanks-sent')).querySelector('time')).toHaveAttribute('datetime', AT);
      await settle();
      expect(thanksCalls(api)).toEqual([{ key: THANKS_GET, body: undefined }]);
    });

    it('a first read that fails is still tried once more a few seconds later, and only once', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
        const api = renderStrict({ [THANKS_GET]: [{ status: 503, body: {} }, open, open] });
        await waitFor(() => expect(thanksCalls(api)).toHaveLength(1));
        await wait(1000);
        expect(thanksCalls(api)).toHaveLength(1); // not a second one at once
        expect(screen.queryByTestId('thanks-open')).toBeNull();
        await wait(4000);
        expect(await screen.findByTestId('thanks-open')).toBeVisible();
        await wait(60_000);
        expect(thanksCalls(api)).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
