import { afterEach, describe, expect, it, vi } from 'vitest';
import { GUEST_A, GUEST_B, HOST, mockApi, requestsOf } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import {
  addBoundRecipients, cancelBoundGift, collectBoundGift, expectedWithBound, fetchBoundGift, fetchBoundReply, fetchSentBoundGifts, GIFT_WAITING, isLocator,
  isSignInRequired, sendBoundGifts, sendBoundReply, telegramShareUrl, TELEGRAM_SHARE_TEXT,
} from './boundGift.api';
import { addRecipients } from './recipients.api';
import { readPresentation } from '@/lib/presentation';
import { getSessionToken } from '@/lib/session';

const NETWORK = 'Test SDF Network ; September 2015';

describe('making a gift to a wallet (the sender\'s calls)', () => {
  const expectedDesign = { note: '', senderName: 'Jules', presentation: readPresentation(null) };

  afterEach(() => {
    signOutHost();
    vi.unstubAllGlobals();
  });

  it('uses body-only retry times on a refused named addition and send', async () => {
    signInHost(HOST);
    const gift = { wallet: GUEST_A, network: NETWORK, username: 'Maya_2' };
    mockApi({
      'POST /api/recipients/bulk': { status: 429, body: { error: 'lookup_limit', retryAfterSeconds: 12 } },
      'POST /api/qr/projects/proj_1/standard/send': { status: 503, body: { error: 'not_checked', retryAfterSeconds: 5 } },
    });
    await expect(addBoundRecipients('proj_1', [{ ...gift, name: 'Maya', amount: '3' }])).rejects.toMatchObject({
      code: 'lookup_limit', message: expect.stringMatching(/12 seconds/),
    });
    await expect(sendBoundGifts('proj_1', [{ ...gift, email: '', amountAtomic: '30000000' }], expectedDesign, 60)).rejects.toMatchObject({
      code: 'not_checked', message: expect.stringMatching(/5 seconds/),
    });
  });

  it('adds the recipient with its wallet and network, and nothing the server would refuse as unknown', async () => {
    signInHost(HOST);
    const api = mockApi({ 'POST /api/recipients/bulk': { body: { created: 1, recipients: [] } } });
    await expect(addBoundRecipients('proj_1', [{ name: 'Maya (test persona)', amount: '3', wallet: GUEST_A, network: NETWORK }])).resolves.toEqual({ created: 1 });
    expect(requestsOf(api).filter((r) => r.key.startsWith('POST'))).toEqual([
      { key: 'POST /api/recipients/bulk', body: { projectId: 'proj_1', recipients: [{ name: 'Maya (test persona)', amount: '3', wallet: GUEST_A, network: NETWORK }] } },
    ]);
  });

  it('never asks the server to add more recipients by wallet than one request may carry (10): refused here, in the server\'s words, with no request', async () => {
    signInHost(HOST);
    const api = mockApi({ 'POST /api/recipients/bulk': { body: { created: 10, recipients: [] } } });
    const wallets = (count: number) => Array.from({ length: count }, (_, n) => ({ name: 'Wallet ' + n, amount: '3', wallet: GUEST_A, network: NETWORK }));
    await expect(addBoundRecipients('proj_1', wallets(11))).rejects.toMatchObject({
      code: 'too_many_wallet_recipients', message: 'At most 10 recipients can be added by wallet in one request. Add the others in a further request.',
    });
    expect(requestsOf(api).filter((r) => r.key.startsWith('POST'))).toEqual([]);
    await expect(addBoundRecipients('proj_1', wallets(10))).resolves.toEqual({ created: 10 });
    expect(requestsOf(api).filter((r) => r.key.startsWith('POST'))).toHaveLength(1);
    // And the server's own refusal, should a request reach it, reads the same.
    mockApi({ 'POST /api/recipients/bulk': { status: 400, body: { error: 'too_many_wallet_recipients', message: 'server wording', limit: 10 } } });
    await expect(addBoundRecipients('proj_1', wallets(1))).rejects.toMatchObject({ code: 'too_many_wallet_recipients', message: 'At most 10 recipients can be added by wallet in one request. Add the others in a further request.' });
  });

  it('the list ways of Add recipients (CSV, by hand, contacts) never bind: a wallet goes as a note, with no network, so the server asks the ledger nothing for them', async () => {
    signInHost(HOST);
    const api = mockApi({ 'POST /api/recipients/bulk': { body: { created: 12, recipients: [] } } });
    const rows = Array.from({ length: 12 }, (_, n) => ({ name: 'Row ' + n, email: 'row' + n + '@inbox.test', amount: '3', wallet: GUEST_B, network: NETWORK }));
    await addRecipients('proj_1', rows);
    const [sent] = requestsOf(api).filter((r) => r.key === 'POST /api/recipients/bulk');
    const body = sent.body as { recipients: Array<Record<string, unknown>> };
    expect(body.recipients).toHaveLength(12);
    for (const recipient of body.recipients) expect(Object.keys(recipient).sort()).toEqual(['amount', 'email', 'name', 'wallet']);
  });

  it('gives the server\'s reason for a refusal in plain words', async () => {
    signInHost(HOST);
    const refusals: Array<[number, string, string]> = [
      [400, 'recipient_is_sender', 'A gift cannot be sent to your own wallet.'],
      [400, 'too_many_username_recipients', 'Add up to 2 recipients by username at a time.'],
      [400, 'wallet_required', 'A gift sent to a wallet needs that wallet: a Stellar account address. It starts with G and is 56 characters long.'],
      [400, 'network_mismatch', 'That network is not the one this server pays on, so the gift cannot be bound to this wallet from here.'],
      [403, 'bound_gifts_disabled', 'Gifts sent to a wallet are switched off on this server.'],
      [409, 'duplicate_wallet', 'Two recipients of this gift share a wallet. Each wallet can receive one gift of a project.'],
    ];
    for (const [status, error, words] of refusals) {
      mockApi({ 'POST /api/recipients/bulk': { status, body: { error, message: 'server wording' } } });
      await expect(addBoundRecipients('proj_1', [{ name: 'x', amount: '3', wallet: GUEST_A, network: NETWORK }])).rejects.toMatchObject({ code: error, message: words });
    }
  });

  it('lists what the sender is looking at: a bound recipient with its wallet and network, an ordinary one with neither', () => {
    expect(expectedWithBound([
      { email: 'a@inbox.test', amount: '5', wallet: GUEST_B },
      { amount: '3', wallet: GUEST_A, boundNetwork: NETWORK },
      { email: 'c@inbox.test', amount: '3', wallet: GUEST_B, boundNetwork: NETWORK },
    ])).toEqual([
      { email: 'a@inbox.test', amountAtomic: '50000000' },
      { email: '', amountAtomic: '30000000', wallet: GUEST_A, network: NETWORK },
      { email: 'c@inbox.test', amountAtomic: '30000000', wallet: GUEST_B, network: NETWORK },
    ]);
  });

  it('sends through the existing send route, and words its refusals for the sender', async () => {
    signInHost(HOST);
    const expected = expectedWithBound([{ amount: '3', wallet: GUEST_A, boundNetwork: NETWORK }]);
    const api = mockApi({ 'POST /api/qr/projects/proj_1/standard/send': { body: { sent: 1, expiresAt: '2026-12-30T12:00:00.000Z', funding: {} } } });
    await expect(sendBoundGifts('proj_1', expected, expectedDesign, 60)).resolves.toMatchObject({ sent: 1, expiresAt: '2026-12-30T12:00:00.000Z' });
    expect(requestsOf(api).filter((r) => r.key.startsWith('POST'))).toEqual([
      { key: 'POST /api/qr/projects/proj_1/standard/send', body: { expiresInMinutes: 60, expectedDesign, expected: [{ email: '', amountAtomic: '30000000', wallet: GUEST_A, network: NETWORK }] } },
    ]);
    // The server names the amounts itself when the wallet is not on the ledger and the gift is too small to open it.
    const serverWords = 'This wallet does not exist on Stellar yet, and a new wallet needs at least 3 XLM to open. Send at least 3 XLM, or ask the recipient to use a wallet that has already received XLM.';
    mockApi({ 'POST /api/qr/projects/proj_1/standard/send': { status: 400, body: { error: 'wallet_not_activated', message: serverWords } } });
    await expect(sendBoundGifts('proj_1', expected, expectedDesign, 60)).rejects.toMatchObject({ code: 'wallet_not_activated', message: serverWords });
    mockApi({ 'POST /api/qr/projects/proj_1/standard/send': { status: 400, body: { error: 'destination_requires_memo', message: 'x' } } });
    await expect(sendBoundGifts('proj_1', expected, expectedDesign, 60)).rejects.toMatchObject({
      message: 'This wallet only accepts payments with a memo (usually an exchange account). Ask the recipient for a personal Stellar wallet.',
    });
    mockApi({ 'POST /api/qr/projects/proj_1/standard/send': { status: 503, body: { error: 'horizon_unavailable', message: 'x' } } });
    await expect(sendBoundGifts('proj_1', expected, expectedDesign, 60)).rejects.toMatchObject({
      message: 'The Stellar network could not be reached to check this wallet. Nothing was held or sent: try again shortly.',
    });
  });
});

describe('the sender\'s record of a gift to a wallet, its link and its cancelling', () => {
  afterEach(() => {
    signOutHost();
    vi.unstubAllGlobals();
  });

  const LINK = 'http://127.0.0.1:30873/gift/0123456789abcdef0123456789abcdef';
  const gift = {
    recipientId: 'rec_w', name: 'Maya (test persona)', wallet: GUEST_A, network: NETWORK, email: null, amount: '3', assetCode: 'XLM', status: 'ISSUED',
    expiresAt: '2026-12-30T12:00:00.000Z', link: LINK, redeemedAt: null, payout: null, reply: null,
  };

  it('reads the record with the sender\'s session, from the record route only', async () => {
    signInHost(HOST);
    const api = mockApi({ 'GET /api/bound-gifts/sent/proj_1': { body: { gifts: [gift] } } });
    await expect(fetchSentBoundGifts('proj_1')).resolves.toEqual([gift]);
    const call = api.mock.calls.find(([url]) => String(url).includes('/api/bound-gifts/sent/proj_1'));
    expect((call?.[1]?.headers as Record<string, string>).Authorization).toMatch(/^Bearer /);
    // An answer without a list (an older server) reads as no record, not as an error.
    mockApi({ 'GET /api/bound-gifts/sent/proj_1': { body: {} } });
    await expect(fetchSentBoundGifts('proj_1')).resolves.toEqual([]);
  });

  it('makes Telegram\'s share link from the gift\'s link and one generic sentence, with nothing private in it', () => {
    const url = new URL(telegramShareUrl(LINK));
    expect(url.origin + url.pathname).toBe('https://t.me/share/url');
    expect([...url.searchParams.keys()].sort()).toEqual(['text', 'url']);
    expect(url.searchParams.get('url')).toBe(LINK);
    expect(url.searchParams.get('text')).toBe(TELEGRAM_SHARE_TEXT);
    expect(TELEGRAM_SHARE_TEXT).toBe('A gift is waiting for you on NovaGift. Open the link and sign in with the wallet it was sent to.');
    // No amount, asset, note, name or wallet can be in it: the sentence is a constant.
    expect(TELEGRAM_SHARE_TEXT).not.toMatch(/\d|XLM|USDC|G[A-Z2-7]{55}/);
  });

  it('cancels through the existing release route, and words its refusals for a gift', async () => {
    signInHost(HOST);
    const api = mockApi({ 'POST /api/qr/projects/proj_1/claim-passes/pass_9/revoke': { body: { success: true } } });
    await expect(cancelBoundGift('proj_1', 'pass_9')).resolves.toMatchObject({ success: true });
    expect(requestsOf(api).filter((r) => r.key.startsWith('POST')).map((r) => r.key)).toEqual(['POST /api/qr/projects/proj_1/claim-passes/pass_9/revoke']);
    mockApi({ 'POST /api/qr/projects/proj_1/claim-passes/pass_9/revoke': { status: 400, body: { error: 'pass_redeemed', message: 'Cannot revoke a redeemed pass' } } });
    await expect(cancelBoundGift('proj_1', 'pass_9')).rejects.toMatchObject({ message: 'This gift was already collected, so it can no longer be cancelled.' });
  });
});

describe('the recipient\'s calls for a gift to a wallet (the link, collect, the reply)', () => {
  afterEach(() => {
    signOutHost();
    vi.unstubAllGlobals();
  });

  const LOCATOR = '0123456789abcdef0123456789abcdef';
  const VIEW = 'GET /api/bound-gifts/' + LOCATOR;
  const COLLECT = 'POST /api/bound-gifts/' + LOCATOR + '/collect';
  const REPLY_GET = 'GET /api/bound-gifts/' + LOCATOR + '/reply';
  const REPLY_POST = 'POST /api/bound-gifts/' + LOCATOR + '/reply';
  const view = {
    access: 'recipient', status: 'ISSUED', amount: '3', assetCode: 'XLM', presentation: null, note: 'Thanks for being part of launch night.',
    senderName: 'Jules (test persona)', wallet: GUEST_A, network: NETWORK, expiresAt: '2026-12-30T12:00:00.000Z', canCollect: true, redeemedAt: null, payout: null, reply: null,
  };
  const authOf = (api: ReturnType<typeof mockApi>, path: string) =>
    (api.mock.calls.find(([url]) => String(url).endsWith(path))?.[1]?.headers as Record<string, string> | undefined)?.Authorization;

  it('knows a locator by its shape: 32 hex characters', () => {
    expect(isLocator(LOCATOR)).toBe(true);
    for (const bad of ['', 'abc', LOCATOR + '0', LOCATOR.toUpperCase(), '../sent/x']) expect(isLocator(bad), bad).toBe(false);
    expect(GIFT_WAITING).toBe('A gift is waiting. Sign in with the wallet it was sent to.');
  });

  it('reads the link with the session: the private view for the recipient, the generic answer for anyone else', async () => {
    signInHost(GUEST_A);
    const api = mockApi({ [VIEW]: [{ body: view }, { body: { access: 'sign_in', message: GIFT_WAITING } }, { body: { something: 'else' } }] });
    await expect(fetchBoundGift(LOCATOR)).resolves.toMatchObject({ access: 'recipient', status: 'ISSUED', wallet: GUEST_A, note: view.note });
    expect(authOf(api, '/api/bound-gifts/' + LOCATOR)).toMatch(/^Bearer /);
    await expect(fetchBoundGift(LOCATOR)).resolves.toEqual({ access: 'sign_in' });
    // Anything that is not the private view reads as the generic answer: nothing else is ever passed on.
    await expect(fetchBoundGift(LOCATOR)).resolves.toEqual({ access: 'sign_in' });
  });

  it('asks nothing at all without a session or for something that is not a locator', async () => {
    const api = mockApi({});
    await expect(fetchBoundGift(LOCATOR)).resolves.toEqual({ access: 'sign_in' });
    signInHost(GUEST_A);
    await expect(fetchBoundGift('not-a-locator')).resolves.toEqual({ access: 'sign_in' });
    expect(requestsOf(api).filter((r) => r.key.includes('/api/bound-gifts'))).toEqual([]);
  });

  it('collects with an empty body (the server pays the stored wallet) and returns the same view', async () => {
    signInHost(GUEST_A);
    const booked = { ...view, status: 'REDEEMED', canCollect: false, redeemedAt: '2026-12-24T10:00:00.000Z', payout: { id: 'job_1', kind: 'GIFT', destination: GUEST_A, amountAtomic: '30000000', status: 'queued', txHash: null, explorerUrl: null, confirmedAt: null } };
    const api = mockApi({ [COLLECT]: { body: booked } });
    await expect(collectBoundGift(LOCATOR)).resolves.toMatchObject({ access: 'recipient', status: 'REDEEMED', payout: { id: 'job_1', status: 'queued' } });
    expect(requestsOf(api).filter((r) => r.key === COLLECT)).toEqual([{ key: COLLECT, body: {} }]);
  });

  it('a refused sign-in on collect ends that session and reads as "sign in again"; other refusals are worded for the recipient', async () => {
    signInHost(GUEST_A);
    mockApi({ [COLLECT]: { status: 401, body: { error: 'sign_in_required', message: 'Sign in with the wallet this gift was sent to.' } } });
    const refused = await collectBoundGift(LOCATOR).catch((error: unknown) => error);
    expect(isSignInRequired(refused)).toBe(true);
    expect(getSessionToken()).toBeNull();

    signInHost(GUEST_A);
    for (const [status, error, words] of [
      [400, 'pass_expired', 'This gift has expired, so it can no longer be collected.'],
      [503, 'horizon_unavailable', 'The Stellar network could not be reached to check your wallet. Nothing was collected: try again in a minute.'],
      [403, 'wallet_mismatch', 'This gift can only be paid to the wallet it was sent to.'],
    ] as const) {
      mockApi({ [COLLECT]: { status, body: { error, message: 'x' } } });
      const failure = await collectBoundGift(LOCATOR).catch((e: unknown) => e);
      expect(failure).toMatchObject({ code: error, message: words });
      expect(isSignInRequired(failure)).toBe(false);
    }
  });

  it('reads and sends the one reply with the session, the text trimmed, and says whether this request stored it', async () => {
    signInHost(GUEST_A);
    const api = mockApi({
      [REPLY_GET]: { body: { senderName: 'Jules (test persona)', reply: null } },
      [REPLY_POST]: [
        { body: { senderName: 'Jules (test persona)', reply: { createdAt: '2026-12-24T11:00:00.000Z' }, created: true } },
        { body: { senderName: 'Jules (test persona)', reply: { createdAt: '2026-12-24T11:00:00.000Z' }, created: false } },
      ],
    });
    await expect(fetchBoundReply(LOCATOR)).resolves.toEqual({ senderName: 'Jules (test persona)', reply: null, created: null });
    await expect(sendBoundReply(LOCATOR, '  You made my day  ')).resolves.toEqual({ senderName: 'Jules (test persona)', reply: { createdAt: '2026-12-24T11:00:00.000Z' }, created: true });
    await expect(sendBoundReply(LOCATOR, 'again')).resolves.toMatchObject({ created: false });
    expect(requestsOf(api).filter((r) => r.key === REPLY_POST).map((r) => r.body)).toEqual([{ text: 'You made my day' }, { text: 'again' }]);
    expect(authOf(api, '/reply')).toMatch(/^Bearer /);
  });
});
