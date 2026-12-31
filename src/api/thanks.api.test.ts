import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { fakeSessionToken } from '@/test/auraFixture';
import { mockApi, requestsOf } from '@/test/apiMocks';
import {
  fetchGiftThanks, fetchThankYous, forgetReplyKey, isNotYours, isThankYou, noteLength, noteProblem, noteReplySent, openThankYou,
  noteReplyRefused, readReplyKey, replyKeyName, replyRefused, replySentAt, sendGiftThanks, sha256Hex, storeReplyKey, THANK_YOU_PAGE, thanksFailure,
} from './thanks.api';

/** The email credential (the token in the gift link). It must never reach a thank-you route or a storage name. */
const CREDENTIAL = 'claim-credential-for-tests';
/** A reply key as the redeem answer carries it: 64 lowercase hex. */
const KEY = '0123456789abcdef'.repeat(4);
// Revision 2: the saved text never comes back to the recipient side.
const saved = { senderName: 'Alice', reply: { createdAt: '2026-12-22T15:00:00.000Z' } };
const call = (api: ReturnType<typeof mockApi>, index = 0) => {
  const [input, init] = api.mock.calls[index];
  return { url: String(input), init: init as RequestInit, headers: (init?.headers ?? {}) as Record<string, string> };
};

describe('counting and checking a note the way the contract does', () => {
  it('counts Unicode code points after trimming', () => {
    expect(noteLength('  hello  ')).toBe(5);
    expect(noteLength('💙')).toBe(1); // two UTF-16 units, one code point
    expect(noteLength('You made my day 💙')).toBe(17);
    expect(noteLength('   ')).toBe(0);
  });

  it('accepts 1 to 240 code points and nothing else', () => {
    expect(noteProblem('a')).toBeNull();
    expect(noteProblem('💙'.repeat(240))).toBeNull(); // 480 UTF-16 units, 240 code points
    expect(noteProblem(` ${'a'.repeat(240)} `)).toBeNull();
    expect(noteProblem('a'.repeat(241))).toMatch(/240/);
    expect(noteProblem('   ')).not.toBeNull();
    expect(noteProblem('')).not.toBeNull();
  });

  it('refuses NUL and unpaired surrogates', () => {
    expect(noteProblem('a\u0000b')).not.toBeNull();
    expect(noteProblem('a\uD83Db')).not.toBeNull(); // a high surrogate on its own
    expect(noteProblem('a\uDC99b')).not.toBeNull(); // a low surrogate on its own
    expect(noteProblem('a\uD83D\uDC99b')).toBeNull(); // the pair is 💙
  });
});

describe('the reply key (contract revision 2, section 3)', () => {
  afterEach(() => localStorage.clear());

  it('digests text exactly as SHA-256 does, without needing a secure context', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    for (const text of ['x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(1000), 'héllo 💙 שלום']) {
      expect(sha256Hex(text), `${text.length} characters`).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
    }
  });

  it('keeps the key in localStorage under a digest, never under or beside the email credential', () => {
    expect(readReplyKey(CREDENTIAL)).toBeNull();
    expect(storeReplyKey(CREDENTIAL, KEY)).toBe(true);
    expect(readReplyKey(CREDENTIAL)).toBe(KEY);
    expect(readReplyKey('another-credential')).toBeNull(); // one key per gift link
    const stored = Object.entries({ ...localStorage });
    expect(stored).toEqual([[replyKeyName(CREDENTIAL), KEY]]);
    expect(replyKeyName(CREDENTIAL)).toMatch(/^ng\.reply\.[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(CREDENTIAL);
    expect(JSON.stringify({ ...sessionStorage })).toBe('{}');
  });

  it.each([
    ['missing', undefined],
    ['upper case', KEY.toUpperCase()],
    ['too short', KEY.slice(1)],
    ['too long', `${KEY}0`],
    ['not hex', `${KEY.slice(1)}g`],
    ['not text', 42],
    ['the email credential itself', CREDENTIAL],
  ])('stores nothing when the key in the answer is %s', (_what, value) => {
    expect(storeReplyKey(CREDENTIAL, value)).toBe(false);
    expect(localStorage.length).toBe(0);
  });

  it('reads nothing back when what is stored is not a key', () => {
    localStorage.setItem(replyKeyName(CREDENTIAL), 'not-a-key');
    expect(readReplyKey(CREDENTIAL)).toBeNull();
  });

  it('forgets the key, and what it noted about a sent reply, together', () => {
    storeReplyKey(CREDENTIAL, KEY);
    noteReplySent(CREDENTIAL, saved.reply.createdAt);
    expect(replySentAt(CREDENTIAL)).toBe(saved.reply.createdAt);
    forgetReplyKey(CREDENTIAL);
    expect(readReplyKey(CREDENTIAL)).toBeNull();
    expect(replySentAt(CREDENTIAL)).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('works without browser storage: nothing is kept and nothing throws', () => {
    const broken = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage is off');
    });
    const unreadable = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage is off');
    });
    try {
      expect(storeReplyKey(CREDENTIAL, KEY)).toBe(false);
      expect(readReplyKey(CREDENTIAL)).toBeNull();
      expect(() => forgetReplyKey(CREDENTIAL)).not.toThrow();
    } finally {
      broken.mockRestore();
      unreadable.mockRestore();
    }
  });
});

describe('the recipient calls', () => {
  afterEach(() => {
    clearSessionToken();
    vi.unstubAllGlobals();
  });

  it('reads with the reply key in the Authorization header only: never the wallet session, never the email credential', async () => {
    setSessionToken(fakeSessionToken()); // a signed-in wallet in this browser must not leak into the call
    const api = mockApi({ 'GET /api/thanks/gifts/job%2F1': { body: saved } });
    await expect(fetchGiftThanks('job/1', KEY)).resolves.toEqual(saved);
    const { url, init, headers } = call(api);
    expect(url).toBe('/api/thanks/gifts/job%2F1'); // the id is URL-encoded; no query string
    expect(url).not.toContain(KEY);
    expect(headers).toEqual({ Authorization: `GiftReply ${KEY}` });
    expect(init.body).toBeUndefined();
  });

  it('sends exactly { text }, trimmed, with the same header', async () => {
    const api = mockApi({ 'POST /api/thanks/gifts/job_1': { body: saved } });
    await sendGiftThanks('job_1', KEY, '  Thank you!  ');
    const { url, init, headers } = call(api);
    expect(url).toBe('/api/thanks/gifts/job_1');
    expect(init.body).toBe(JSON.stringify({ text: 'Thank you!' }));
    expect(String(init.body)).not.toContain(KEY);
    expect(headers).toEqual({ 'Content-Type': 'application/json', Authorization: `GiftReply ${KEY}` });
  });

  // Contract addendum (section 6): Send answers whether this request stored the note.
  it.each([
    ['true', { ...saved, created: true }, true],
    ['false', { ...saved, created: false }, false],
    ['missing', saved, null],
    ['not a boolean', { ...saved, created: 'yes' }, null],
  ])('Send reports whether this request stored the note: created %s', async (_what, body, expected) => {
    mockApi({ 'POST /api/thanks/gifts/job_1': { body } });
    const answer = await sendGiftThanks('job_1', KEY, 'Thank you!');
    expect(answer.created).toBe(expected);
    expect(answer.reply).toEqual({ createdAt: saved.reply.createdAt });
  });

  it.each([
    ['the email credential', CREDENTIAL],
    ['an empty key', ''],
    ['a key in upper case', KEY.toUpperCase()],
    ['a key with a line break', `${KEY}\n`],
  ])('asks the server nothing when given %s instead of a reply key', async (_what, value) => {
    const api = mockApi({});
    await expect(fetchGiftThanks('job_1', value)).rejects.toThrow();
    await expect(sendGiftThanks('job_1', value, 'Thank you!')).rejects.toThrow();
    expect(requestsOf(api)).toEqual([]);
  });

  it('tells apart a key the server no longer accepts, a refusal, an invalid note, an unclear failure and a plain "not saved"', () => {
    const failure = (status?: number) => thanksFailure(new ApiError({ message: 'x', status, isNetworkError: status === undefined }));
    expect(failure(401)).toBe('unauthorized');
    expect([403, 404, 409].map(failure)).toEqual(['refused', 'refused', 'refused']);
    expect(failure(400)).toBe('invalid');
    expect(failure(429)).toBe('transient'); // refused before it reached the note: nothing was saved
    // Contract: a timeout, a lost connection, a 5xx or a gateway error may have been saved.
    expect([408, 500, 502, 503, 504].map(failure)).toEqual(['unclear', 'unclear', 'unclear', 'unclear', 'unclear']);
    expect(failure(undefined)).toBe('unclear');
    expect(thanksFailure(new TypeError('Failed to fetch'))).toBe('unclear');
    expect(thanksFailure(new SyntaxError('Unexpected token <'))).toBe('unclear'); // a gateway page instead of JSON
  });
});

describe("the owner's list of thank-yous", () => {
  afterEach(() => {
    clearSessionToken();
    vi.unstubAllGlobals();
  });
  const row = (n: number, over: Record<string, unknown> = {}) => ({
    id: `n${n}`, type: 'thank_you', title: 'Thank-you', message: 'You received a thank-you', timestamp: 1_800_000_000_000 - n, read: n % 2 === 0, ...over,
  });
  const page = (rows: unknown[]) => ({ body: { ok: true, data: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: rows } } });

  it('asks for thank-yous only, one page and one more, with the wallet session', async () => {
    setSessionToken(fakeSessionToken());
    const api = mockApi({ 'GET /api/notifications': page(Array.from({ length: THANK_YOU_PAGE + 1 }, (_, n) => row(n))) });
    const first = await fetchThankYous(0);
    const { url, headers } = call(api);
    expect(url).toBe(`/api/notifications?type=thank_you&limit=${THANK_YOU_PAGE + 1}&offset=0`);
    expect(headers.Authorization).toMatch(/^Bearer /);
    expect(first.items).toHaveLength(THANK_YOU_PAGE);
    expect(first.hasMore).toBe(true);
    // Only what the list shows is kept: no title, no message, nothing that could carry the note.
    expect(first.items[0]).toEqual({ id: 'n0', timestamp: 1_800_000_000_000, read: true });
  });

  it('says there is no more when the page is not full, and asks for the next page by offset', async () => {
    setSessionToken(fakeSessionToken());
    const api = mockApi({ 'GET /api/notifications': page([row(10), row(11)]) });
    const next = await fetchThankYous(THANK_YOU_PAGE);
    expect(call(api).url).toContain(`offset=${THANK_YOU_PAGE}`);
    expect(next).toEqual({ items: [{ id: 'n10', timestamp: 1_800_000_000_000 - 10, read: true }, { id: 'n11', timestamp: 1_800_000_000_000 - 11, read: false }], hasMore: false });
  });

  it('leaves out anything that is not a thank-you (a server that does not filter yet)', async () => {
    setSessionToken(fakeSessionToken());
    mockApi({ 'GET /api/notifications': page([row(1), row(2, { type: 'envelope_received' }), { nonsense: true }, null]) });
    expect((await fetchThankYous(0)).items.map((item) => item.id)).toEqual(['n1']);
  });
});

describe('the sender call', () => {
  afterEach(() => {
    clearSessionToken();
    vi.unstubAllGlobals();
  });

  it('opens with the wallet session and an empty JSON object', async () => {
    setSessionToken(fakeSessionToken());
    const detail = { text: 'Thank you!', recipientLabel: 'Bob', createdAt: saved.reply.createdAt, read: true };
    const api = mockApi({ 'POST /api/thanks/notifications/n%201/open': { body: detail } });
    await expect(openThankYou('n 1')).resolves.toEqual(detail);
    const { url, init, headers } = call(api);
    expect(url).toBe('/api/thanks/notifications/n%201/open');
    expect(init.body).toBe('{}');
    expect(headers.Authorization).toMatch(/^Bearer /);
  });

  it('reads 401, 403 and 404 as "not yours", and nothing else', () => {
    const error = (status: number) => new ApiError({ message: 'x', status });
    expect([401, 403, 404].map((s) => isNotYours(error(s)))).toEqual([true, true, true]);
    expect([429, 500].map((s) => isNotYours(error(s)))).toEqual([false, false]);
    expect(isNotYours(new ApiError({ message: 'x', isNetworkError: true }))).toBe(false);
  });

  it('recognises the thank-you item by its type', () => {
    expect(isThankYou({ type: 'thank_you' })).toBe(true);
    expect(isThankYou({ type: 'envelope_received' })).toBe(false);
  });
});

// Queued item 6: a browser without a key is told a thank-you can be sent from the browser that collected the gift.
// A browser whose key the server refused did collect it, and must not be told that after a reload.
describe('a refused reply key is remembered as refused', () => {
  afterEach(() => localStorage.clear());

  it('notes the refusal under the digest name, holding no key and no credential, and reads it back', () => {
    expect(replyRefused(CREDENTIAL)).toBe(false);
    storeReplyKey(CREDENTIAL, KEY);
    forgetReplyKey(CREDENTIAL);
    noteReplyRefused(CREDENTIAL);
    expect(replyRefused(CREDENTIAL)).toBe(true);
    expect(replyRefused('another-link')).toBe(false);
    expect(readReplyKey(CREDENTIAL)).toBeNull();
    const stored = JSON.stringify({ ...localStorage });
    expect(Object.keys(localStorage)).toEqual([`${replyKeyName(CREDENTIAL)}.refused`]);
    expect(stored).not.toContain(KEY);
    expect(stored).not.toContain(CREDENTIAL);
  });

  it('a key stored later for the same link (a new redemption answer) clears the note', () => {
    noteReplyRefused(CREDENTIAL);
    expect(storeReplyKey(CREDENTIAL, KEY)).toBe(true);
    expect(replyRefused(CREDENTIAL)).toBe(false);
  });

  it('works without browser storage', () => {
    const broken = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage is off');
    });
    const unreadable = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage is off');
    });
    expect(() => noteReplyRefused(CREDENTIAL)).not.toThrow();
    expect(replyRefused(CREDENTIAL)).toBe(false);
    broken.mockRestore();
    unreadable.mockRestore();
  });
});
