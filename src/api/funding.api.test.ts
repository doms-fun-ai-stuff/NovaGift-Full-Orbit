import { describe, it, expect, vi, afterEach } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { makeFunding, mockApi, TX_HASH } from '@/test/apiMocks';
import { prepared as preparedAnswer } from '@/test/preparedDeposit';
import {
  expiredAttemptLimit,
  fundingStatus,
  isPayoutSettled,
  lookRetryAfterMs,
  prepareDeposit,
  preparedServerTime,
  prepareRefusal,
  PrepareUnreadableError,
  reconcileDeposits,
  reconcileRefusal,
  ReconcileUnreadableError,
  refusalServerTime,
  recordDepositWhenSeen,
  timeLimitOf,
} from './funding.api';

const DEPOSITS = 'POST /api/qr/projects/proj_1/deposits';
const ok = { body: { deposit: {}, funding: makeFunding({ funded: 6 }), alreadyRecorded: false } };
const notFound = { status: 404, body: { error: 'deposit_not_found' } };

describe('recordDepositWhenSeen', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('retries while the ledger has not shown the deposit yet', async () => {
    const api = mockApi({ [DEPOSITS]: [notFound, notFound, ok] });
    const wait = vi.fn().mockResolvedValue(undefined);
    await expect(recordDepositWhenSeen('proj_1', TX_HASH, { wait })).resolves.toMatchObject({ alreadyRecorded: false });
    expect(api).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
  });

  it('gives up after the last attempt', async () => {
    mockApi({ [DEPOSITS]: notFound });
    await expect(recordDepositWhenSeen('proj_1', TX_HASH, { attempts: 2, wait: async () => {} })).rejects.toMatchObject({
      code: 'deposit_not_found',
    });
  });

  it('does not retry a final refusal and maps it to plain words', async () => {
    const api = mockApi({ [DEPOSITS]: { status: 422, body: { error: 'deposit_wrong_destination' } } });
    const error = await recordDepositWhenSeen('proj_1', TX_HASH, { wait: async () => {} }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toMatch(/different address/);
    expect(api).toHaveBeenCalledTimes(1);
  });
});

describe('fundingStatus and isPayoutSettled', () => {
  it('names the three funding states', () => {
    expect(fundingStatus(makeFunding({ funded: 0 }))).toBe('Not funded');
    expect(fundingStatus(makeFunding({ funded: 3 }))).toBe('Partially funded');
    expect(fundingStatus(makeFunding({ funded: 6 }))).toBe('Funded');
  });

  it('treats confirmed and failed payouts as settled', () => {
    expect(isPayoutSettled(null)).toBe(false);
    expect(isPayoutSettled({ status: 'queued' } as never)).toBe(false);
    expect(isPayoutSettled({ status: 'confirmed' } as never)).toBe(true);
    expect(isPayoutSettled({ status: 'failed' } as never)).toBe(true);
  });
});

// Deposit reservation (contract section 4): the server prepares and reserves the one payment before any wallet is asked.
describe('prepareDeposit', () => {
  afterEach(() => vi.unstubAllGlobals());

  const PREPARE = 'POST /api/qr/projects/proj_1/deposits/prepare';
  const KEY = '0b6f1c1e-7f0a-4c58-9d55-0d2f6f0f6a11';
  const HASH = 'c'.repeat(64);
  const prepared = (over: Record<string, unknown> = {}) => ({
    attempt: { id: 'att_1', route: 'XLM', state: 'PREPARED', txHash: HASH, amountAtomic: '60000000', validUntil: '2026-12-24T10:02:00.000Z' },
    xdr: 'AAAA-unsigned-transaction',
    networkPassphrase: 'Test SDF Network ; September 2015',
    horizonUrl: 'https://horizon-testnet.stellar.org',
    deposit: { destination: 'GDQYNIO73N6NTKGN6NEDYOWSHVATOPQL3QZ5KN6QOIUPXOGUR7ALM46B', memo: 'NG-ABCDEFGHIJ', memoType: 'text', amountAtomic: '60000000', networkFeeAtomic: '100' },
    funding: makeFunding(),
    ...over,
  });
  const refusal = async (status: number, body: Record<string, unknown>) => {
    mockApi({ [PREPARE]: { status, body } });
    const error = await prepareDeposit('proj_1', 60000000n, KEY).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  };

  it('posts the amount the page showed, as a stroop string, with the window key in the Idempotency-Key header', async () => {
    const api = mockApi({ [PREPARE]: { body: prepared() } });
    const answer = await prepareDeposit('proj_1', 60000000n, KEY);
    expect(api).toHaveBeenCalledTimes(1);
    const [url, init] = api.mock.calls[0];
    expect(String(url)).toBe('/api/qr/projects/proj_1/deposits/prepare');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>)['Idempotency-Key']).toBe(KEY);
    expect(JSON.parse(String(init?.body))).toEqual({ expectedDueAtomic: '60000000' });
    expect(answer).toEqual(prepared());
  });

  it('returns the reservation and the transaction as the server named them', async () => {
    mockApi({ [PREPARE]: { body: prepared() } });
    const answer = await prepareDeposit('proj_1', 60000000n, KEY);
    expect(answer.attempt).toMatchObject({ route: 'XLM', state: 'PREPARED', txHash: HASH, amountAtomic: '60000000' });
    expect(answer.xdr).toBe('AAAA-unsigned-transaction');
    expect(answer.horizonUrl).toBe('https://horizon-testnet.stellar.org');
    expect(answer.deposit).toMatchObject({ memo: 'NG-ABCDEFGHIJ', amountAtomic: '60000000', networkFeeAtomic: '100' });
  });

  it.each([
    ['no transaction', { xdr: undefined }],
    ['an empty transaction', { xdr: '' }],
    ['no reservation', { attempt: undefined }],
    ['a reservation without a transaction hash', { attempt: { id: 'att_1', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: '2026-12-24T10:02:00.000Z' } }],
    ['a hash that is not a transaction hash', { attempt: { id: 'att_1', route: 'XLM', state: 'PREPARED', txHash: 'abc', amountAtomic: '60000000', validUntil: '2026-12-24T10:02:00.000Z' } }],
    ['a reservation that is not waiting', { attempt: { id: 'att_1', route: 'XLM', state: 'EXPIRED', txHash: HASH, amountAtomic: '60000000', validUntil: '2026-12-24T10:02:00.000Z' } }],
    ['a route this page does not know', { attempt: { id: 'att_1', route: 'BTC', state: 'PREPARED', txHash: HASH, amountAtomic: '60000000', validUntil: '2026-12-24T10:02:00.000Z' } }],
    ['an amount that is not whole stroops', { attempt: { id: 'att_1', route: 'XLM', state: 'PREPARED', txHash: HASH, amountAtomic: '6.0', validUntil: '2026-12-24T10:02:00.000Z' } }],
    ['no network', { networkPassphrase: undefined }],
    ['no Horizon address', { horizonUrl: 42 }],
    ['no deposit', { deposit: null }],
    ['no funding', { funding: undefined }],
  ])('a 200 answer with %s is unreadable: it is refused here and nothing can be signed on it', async (_what, over) => {
    mockApi({ [PREPARE]: { body: prepared(over) } });
    await expect(prepareDeposit('proj_1', 60000000n, KEY)).rejects.toBeInstanceOf(PrepareUnreadableError);
  });

  it('a 200 answer that is not JSON at all is unreadable too', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>gateway</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })));
    await expect(prepareDeposit('proj_1', 60000000n, KEY)).rejects.toBeInstanceOf(PrepareUnreadableError);
  });

  it('a connection that drops stays the usual network error, and is no refusal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const error = await prepareDeposit('proj_1', 60000000n, KEY).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.isNetworkError).toBe(true);
    expect(prepareRefusal(error)).toBeNull();
  });

  it('funding_in_progress for this project carries the other attempt, with its time limit and never a transaction', async () => {
    const attempt = { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: '2026-12-24T10:02:00.000Z' };
    const error = await refusal(409, { error: 'funding_in_progress', message: 'A payment for this project is already in progress.', attempt });
    expect(error.code).toBe('funding_in_progress');
    expect(prepareRefusal(error)).toEqual({ code: 'funding_in_progress', attempt, otherProjectId: null });
    expect(timeLimitOf(attempt.validUntil)).toBe(Date.parse('2026-12-24T10:02:00.000Z'));
  });

  it('funding_in_progress for another project of this wallet names that project', async () => {
    const error = await refusal(409, { error: 'funding_in_progress', otherProjectId: 'proj_2' });
    expect(prepareRefusal(error)).toEqual({ code: 'funding_in_progress', attempt: null, otherProjectId: 'proj_2' });
  });

  it.each(['nothing_due', 'funding_changed'] as const)('%s carries the funding and how many earlier payments were just recorded', async (code) => {
    const funding = makeFunding({ funded: 4 });
    const error = await refusal(409, { error: code, funding, recorded: 1 });
    expect(prepareRefusal(error)).toEqual({ code, funding, recorded: 1 });
  });

  it('a missing count of recorded payments reads as none', async () => {
    const funding = makeFunding({ funded: 6 });
    expect(prepareRefusal(await refusal(409, { error: 'nothing_due', funding }))).toEqual({ code: 'nothing_due', funding, recorded: 0 });
  });

  it('nothing_due without a readable funding is no refusal this page can act on', async () => {
    expect(prepareRefusal(await refusal(409, { error: 'nothing_due', recorded: 1 }))).toBeNull();
    expect(prepareRefusal(await refusal(409, { error: 'funding_changed', funding: { shortfallAtomic: 'six' }, recorded: 0 }))).toBeNull();
  });

  it('insufficient_xlm carries what the payment needs', async () => {
    const error = await refusal(422, { error: 'insufficient_xlm', neededAtomic: '60000100' });
    expect(prepareRefusal(error)).toEqual({ code: 'insufficient_xlm', neededAtomic: '60000100' });
    expect(prepareRefusal(await refusal(422, { error: 'insufficient_xlm', neededAtomic: 6.00001 }))).toEqual({ code: 'insufficient_xlm', neededAtomic: null });
  });

  it.each([
    [409, 'history_incomplete'],
    [409, 'history_unreachable'],
    [409, 'payment_expired'],
    [422, 'account_not_found'],
    [502, 'horizon_unavailable'],
  ] as const)('%i %s is read as that refusal', async (status, code) => {
    const error = await refusal(status, { error: code });
    expect(error.status).toBe(status);
    expect(prepareRefusal(error)).toEqual({ code });
  });

  // Review B4: not a passing problem. A payment the server reserved is on the ledger and the deposit rules refuse it.
  it('502 attempt_unverifiable is a refusal of its own, with its own sentence, and not "Stellar could not be reached"', async () => {
    const error = await refusal(502, { error: 'attempt_unverifiable', message: 'server words' });
    expect(prepareRefusal(error)).toEqual({ code: 'attempt_unverifiable' });
    expect(error.message).toBe('A payment prepared earlier is on Stellar but could not be matched to this project. NovaGift support is needed.');
  });

  it('503 network_fee_high is one of the named refusals, with words of its own', async () => {
    const error = await refusal(503, { error: 'network_fee_high', message: 'server words' });
    expect(prepareRefusal(error)).toEqual({ code: 'network_fee_high' });
    expect(error.message).toBe('The Stellar network asks for an unusually high fee right now, so no payment was prepared. Try again later.');
  });

  it('every refusal has a plain sentence of its own, whatever the server wrote', async () => {
    for (const code of ['funding_in_progress', 'history_incomplete', 'history_unreachable', 'nothing_due', 'funding_changed', 'payment_expired', 'insufficient_xlm', 'account_not_found', 'horizon_unavailable', 'invalid_idempotency_key']) {
      const error = await refusal(409, { error: code, message: 'server words' });
      expect(error.message, code).not.toBe('server words');
      expect(error.message, code).toMatch(/^[A-Z].+\.$/);
    }
  });

  it('any other refusal keeps its code and message and is not one of the named ones', async () => {
    const error = await refusal(403, { error: 'forbidden' });
    expect(error.message).toBe('You do not have access to this event.');
    expect(prepareRefusal(error)).toBeNull();
    expect(prepareRefusal(new Error('boom'))).toBeNull();
  });

  it('reads a time limit written as an ISO time or as seconds or milliseconds since 1970, and nothing else', () => {
    expect(timeLimitOf('2026-12-24T10:02:00.000Z')).toBe(1798106520000);
    expect(timeLimitOf(1798106520)).toBe(1798106520000);
    expect(timeLimitOf(1798106520000)).toBe(1798106520000);
    expect(timeLimitOf('soon')).toBeNull();
    expect(timeLimitOf(undefined)).toBeNull();
    expect(timeLimitOf(0)).toBeNull();
  });
});

// The look without a reservation: Check again asks the server to settle and reconcile, and nothing is built or released.
describe('reconcileDeposits', () => {
  afterEach(() => vi.unstubAllGlobals());

  const RECONCILE = 'POST /api/qr/projects/proj_1/deposits/reconcile';
  const KEY = '0b6f1c1e-7f0a-4c58-9d55-0d2f6f0f6a11';
  const attempt = (mine: boolean) => ({ route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: '2026-12-24T10:02:00.000Z', mine });
  const refusal = async (status: number, body: Record<string, unknown>) => {
    mockApi({ [RECONCILE]: { status, body } });
    const error = await reconcileDeposits('proj_1', KEY).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  };

  it('posts an empty body with the window key in the Idempotency-Key header', async () => {
    const api = mockApi({ [RECONCILE]: { body: { funding: makeFunding(), recorded: 0, attempt: null } } });
    await reconcileDeposits('proj_1', KEY);
    expect(api).toHaveBeenCalledTimes(1);
    const [url, init] = api.mock.calls[0];
    expect(String(url)).toBe('/api/qr/projects/proj_1/deposits/reconcile');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>)['Idempotency-Key']).toBe(KEY);
    expect(JSON.parse(String(init?.body))).toEqual({});
  });

  it('returns the funding, how many earlier payments were just recorded, and no reservation when none is unresolved', async () => {
    const funding = makeFunding({ funded: 6 });
    mockApi({ [RECONCILE]: { body: { funding, recorded: 1, attempt: null } } });
    await expect(reconcileDeposits('proj_1', KEY)).resolves.toEqual({ funding, recorded: 1, attempt: null, otherProjectId: null, serverTime: null });
  });

  it.each([true, false])("returns the project's unresolved reservation and whether it is this window's (mine: %s), and never a transaction", async (mine) => {
    mockApi({ [RECONCILE]: { body: { funding: makeFunding(), recorded: 0, attempt: attempt(mine), xdr: 'must not be passed on' } } });
    const answer = await reconcileDeposits('proj_1', KEY);
    expect(answer.attempt).toEqual({ ...attempt(mine), pastLimit: false, txHash: null });
    expect(timeLimitOf(answer.attempt?.validUntil)).toBe(Date.parse('2026-12-24T10:02:00.000Z'));
    expect(Object.keys(answer).sort()).toEqual(['attempt', 'funding', 'otherProjectId', 'recorded', 'serverTime']);
  });

  it.each([true, false])('says whether the reservation is past its time limit by the server\'s clock and not yet proven expired (pastLimit: %s)', async (pastLimit) => {
    mockApi({ [RECONCILE]: { body: { funding: makeFunding(), recorded: 0, attempt: { ...attempt(true), pastLimit }, otherProjectId: null } } });
    expect((await reconcileDeposits('proj_1', KEY)).attempt).toEqual({ ...attempt(true), pastLimit, txHash: null });
  });

  // Review B5: with the reservation's hash the page can tell whether a payment it holds is the reserved one.
  it("passes on the reservation's transaction hash when the server names it, lower case, and null when it does not", async () => {
    const hash = 'AB'.repeat(32);
    mockApi({ [RECONCILE]: [{ body: { funding: makeFunding(), recorded: 0, attempt: { ...attempt(false), txHash: hash } } }, { body: { funding: makeFunding(), recorded: 0, attempt: { ...attempt(false), txHash: 'not a hash' } } }] });
    expect((await reconcileDeposits('proj_1', KEY)).attempt?.txHash).toBe(hash.toLowerCase());
    expect((await reconcileDeposits('proj_1', KEY)).attempt?.txHash).toBeNull();
  });

  it("names this wallet's unresolved reservation on another project", async () => {
    mockApi({ [RECONCILE]: { body: { funding: makeFunding(), recorded: 0, attempt: null, otherProjectId: 'proj_2' } } });
    await expect(reconcileDeposits('proj_1', KEY)).resolves.toEqual({ funding: makeFunding(), recorded: 0, attempt: null, otherProjectId: 'proj_2', serverTime: null });
  });

  it('an answer without pastLimit and otherProjectId (a server build before them) reads as not past the limit and no other project', async () => {
    mockApi({ [RECONCILE]: { body: { funding: makeFunding(), recorded: 0, attempt: attempt(true) } } });
    const answer = await reconcileDeposits('proj_1', KEY);
    expect(answer.attempt?.pastLimit).toBe(false);
    expect(answer.otherProjectId).toBeNull();
  });

  // Until the sixth browser review a missing reservation read as no reservation, and so as proof that nothing was paid.
  it('a missing count reads as none', async () => {
    const funding = makeFunding();
    mockApi({ [RECONCILE]: { body: { funding, attempt: null } } });
    await expect(reconcileDeposits('proj_1', KEY)).resolves.toEqual({ funding, recorded: 0, attempt: null, otherProjectId: null, serverTime: null });
  });

  it.each([
    ['no funding', { recorded: 0, attempt: null }],
    ['a funding that cannot be read', { funding: { shortfallAtomic: 'six' }, recorded: 0, attempt: null }],
    ['no word about a reservation (the server always says null or which one)', { funding: makeFunding(), recorded: 0, otherProjectId: null }],
    ['a reservation without a time limit', { funding: makeFunding(), recorded: 0, attempt: { ...attempt(true), validUntil: undefined } }],
    ['a reservation whose time limit cannot be read', { funding: makeFunding(), recorded: 0, attempt: { ...attempt(true), validUntil: 'soon' } }],
    ['a reservation that is not waiting', { funding: makeFunding(), recorded: 0, attempt: { ...attempt(false), state: 'EXPIRED' } }],
    ['a reservation that does not say whose it is', { funding: makeFunding(), recorded: 0, attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: '2026-12-24T10:02:00.000Z' } }],
    ['a reservation whose owner is not a yes or a no', { funding: makeFunding(), recorded: 0, attempt: { ...attempt(false), mine: 'yes' } }],
    ['a reservation that is not an object', { funding: makeFunding(), recorded: 0, attempt: 'PREPARED' }],
    ['a reservation whose time limit is neither passed nor not', { funding: makeFunding(), recorded: 0, attempt: { ...attempt(true), pastLimit: 'soon' } }],
    ['another project that is not named by an id', { funding: makeFunding(), recorded: 0, attempt: null, otherProjectId: 42 }],
  ])('a 200 answer with %s is unreadable, so the page cannot say anything on it', async (_what, body) => {
    mockApi({ [RECONCILE]: { body } });
    await expect(reconcileDeposits('proj_1', KEY)).rejects.toBeInstanceOf(ReconcileUnreadableError);
  });

  it('a 200 answer that is not JSON at all is unreadable too', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>gateway</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })));
    await expect(reconcileDeposits('proj_1', KEY)).rejects.toBeInstanceOf(ReconcileUnreadableError);
  });

  it.each([
    [409, 'history_incomplete'],
    [409, 'history_unreachable'],
    [502, 'horizon_unavailable'],
  ] as const)('%i %s is read as that refusal, with a plain sentence of its own', async (status, code) => {
    const error = await refusal(status, { error: code, message: 'server words' });
    expect(error.status).toBe(status);
    expect(reconcileRefusal(error)).toEqual({ code });
    expect(error.message).not.toBe('server words');
    expect(error.message).toMatch(/^[A-Z].+\.$/);
  });

  it('502 attempt_unverifiable is one of the named refusals of the look too (review B4)', async () => {
    const error = await refusal(502, { error: 'attempt_unverifiable', message: 'server words' });
    expect(reconcileRefusal(error)).toEqual({ code: 'attempt_unverifiable' });
    expect(error.message).toBe('A payment prepared earlier is on Stellar but could not be matched to this project. NovaGift support is needed.');
  });

  it('any other refusal keeps its code and message and is not one of the named ones; neither is a lost connection', async () => {
    const forbidden = await refusal(403, { error: 'forbidden' });
    expect(forbidden.message).toBe('You do not have access to this event.');
    expect(reconcileRefusal(forbidden)).toBeNull();
    // A refusal that belongs to the paying request only is not one of this request's.
    expect(reconcileRefusal(await refusal(409, { error: 'funding_in_progress' }))).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const dropped = await reconcileDeposits('proj_1', KEY).catch((e) => e);
    expect(dropped).toBeInstanceOf(ApiError);
    expect(dropped.isNetworkError).toBe(true);
    expect(reconcileRefusal(dropped)).toBeNull();
    expect(reconcileRefusal(new Error('boom'))).toBeNull();
  });
});

// Review B6. The server paces its look: prepare or reconcile asked within 15 seconds of the last look for the same
// project and wallet answers 429 look_throttled, with the wait, and releases nothing.
describe("lookRetryAfterMs: how long the server asks the page to wait before it looks again", () => {
  afterEach(() => vi.unstubAllGlobals());

  const PREPARE = 'POST /api/qr/projects/proj_1/deposits/prepare';
  const RECONCILE = 'POST /api/qr/projects/proj_1/deposits/reconcile';
  const KEY = '0b6f1c1e-7f0a-4c58-9d55-0d2f6f0f6a11';
  const throttled = (extras: Record<string, unknown> = {}, headers?: Record<string, string>) => ({
    status: 429,
    body: { error: 'look_throttled', message: 'server words', ...extras },
    ...(headers ? { headers } : {}),
  });
  const refusedAs = (request: Promise<unknown>) =>
    request.then(
      () => {
        throw new Error('the request was not refused');
      },
      (error) => error as ApiError,
    );
  const refusedPrepare = () => refusedAs(prepareDeposit('proj_1', 60000000n, KEY));
  const refusedLook = () => refusedAs(reconcileDeposits('proj_1', KEY));

  it('reads the wait the answer names (retryAfterSeconds), for prepare and for the look', async () => {
    mockApi({ [PREPARE]: throttled({ retryAfterSeconds: 7 }, { 'Retry-After': '7' }), [RECONCILE]: throttled({ retryAfterSeconds: 12 }) });
    expect(lookRetryAfterMs(await refusedPrepare())).toBe(7_000);
    expect(lookRetryAfterMs(await refusedLook())).toBe(12_000);
  });

  it('reads the Retry-After header when the body names no wait', async () => {
    mockApi({ [PREPARE]: throttled({}, { 'Retry-After': '9' }) });
    const wait = lookRetryAfterMs(await refusedPrepare());
    expect(wait).toBeGreaterThan(8_000);
    expect(wait).toBeLessThanOrEqual(9_000);
  });

  it("with neither it is the server's pace: 15 seconds", async () => {
    mockApi({ [RECONCILE]: throttled() });
    expect(lookRetryAfterMs(await refusedLook())).toBe(15_000);
  });

  it('is null for everything else: a general request limit, another refusal, a lost connection', async () => {
    mockApi({ [PREPARE]: [{ status: 429, body: { retryAfterSeconds: 7 } }, { status: 409, body: { error: 'history_incomplete' } }, { status: 429, body: { error: 'scan_throttled', retryAfterSeconds: 7 } }] });
    expect(lookRetryAfterMs(await refusedPrepare())).toBeNull();
    expect(lookRetryAfterMs(await refusedPrepare())).toBeNull();
    expect(lookRetryAfterMs(await refusedPrepare())).toBeNull();
    expect(lookRetryAfterMs(new TypeError('Failed to fetch'))).toBeNull();
    expect(lookRetryAfterMs(null)).toBeNull();
  });

  it('both requests word it plainly, whatever the server wrote', async () => {
    mockApi({ [PREPARE]: throttled({ retryAfterSeconds: 7 }), [RECONCILE]: throttled({ retryAfterSeconds: 7 }) });
    // Never "nothing was paid": a payment approved before may be arriving, and this answer does not know.
    const sentence = 'NovaGift looked for payments on Stellar a moment ago. Try again in a few seconds.';
    expect((await refusedPrepare()).message).toBe(sentence);
    expect((await refusedLook()).message).toBe(sentence);
  });

  it('both word an unreachable Stellar by what NovaGift could not do, never by what was not paid', async () => {
    const unreachable = { status: 502, body: { error: 'horizon_unavailable', message: 'server words' } };
    mockApi({ [PREPARE]: unreachable, [RECONCILE]: unreachable });
    const sentence = 'NovaGift could not reach the Stellar network to check for earlier payments. Try again in a moment.';
    expect((await refusedPrepare()).message).toBe(sentence);
    expect((await refusedLook()).message).toBe(sentence);
  });
});

// Review B9. To say that a reservation has been past its time limit for a long while, the page compares the limit
// the server states with the server's own time in the same answer, when it states one (serverTime, an ISO time).
describe("the server's own time in an answer about a reservation", () => {
  afterEach(() => vi.unstubAllGlobals());

  const PREPARE = 'POST /api/qr/projects/proj_1/deposits/prepare';
  const RECONCILE = 'POST /api/qr/projects/proj_1/deposits/reconcile';
  const KEY = '0b6f1c1e-7f0a-4c58-9d55-0d2f6f0f6a11';
  const NOW = '2026-12-24T10:20:00.000Z';
  const refusedPrepare = () =>
    prepareDeposit('proj_1', 60000000n, KEY).then(
      () => {
        throw new Error('the request was not refused');
      },
      (error) => error as ApiError,
    );

  it("the look's answer passes it on in milliseconds, and null when the server states none or one that cannot be read", async () => {
    const body = { funding: makeFunding(), recorded: 0, attempt: null };
    mockApi({ [RECONCILE]: [{ body: { ...body, serverTime: NOW } }, { body }, { body: { ...body, serverTime: 'now' } }] });
    expect((await reconcileDeposits('proj_1', KEY)).serverTime).toBe(Date.parse(NOW));
    expect((await reconcileDeposits('proj_1', KEY)).serverTime).toBeNull();
    expect((await reconcileDeposits('proj_1', KEY)).serverTime).toBeNull();
  });

  it('refusalServerTime reads it from a refusal, and is null when there is none, or no refusal', async () => {
    mockApi({
      [PREPARE]: [
        { status: 409, body: { error: 'funding_in_progress', attempt: { route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: '2026-12-24T10:02:00.000Z' }, serverTime: NOW } },
        { status: 409, body: { error: 'payment_expired' } },
      ],
    });
    expect(refusalServerTime(await refusedPrepare())).toBe(Date.parse(NOW));
    expect(refusalServerTime(await refusedPrepare())).toBeNull();
    expect(refusalServerTime(new TypeError('Failed to fetch'))).toBeNull();
  });

  it("expiredAttemptLimit reads the expired reservation's time limit from a payment_expired refusal that states it, and from no other", async () => {
    mockApi({
      [PREPARE]: [
        { status: 409, body: { error: 'payment_expired', attempt: { validUntil: '2026-12-24T10:02:00.000Z' } } },
        { status: 409, body: { error: 'payment_expired', validUntil: '2026-12-24T10:03:00.000Z' } },
        { status: 409, body: { error: 'payment_expired' } },
        { status: 409, body: { error: 'history_incomplete', validUntil: '2026-12-24T10:03:00.000Z' } },
      ],
    });
    expect(expiredAttemptLimit(await refusedPrepare())).toBe(Date.parse('2026-12-24T10:02:00.000Z'));
    expect(expiredAttemptLimit(await refusedPrepare())).toBe(Date.parse('2026-12-24T10:03:00.000Z'));
    expect(expiredAttemptLimit(await refusedPrepare())).toBeNull();
    expect(expiredAttemptLimit(await refusedPrepare())).toBeNull();
  });
});

// Review N2. prepare's 200 answer says the server's time (serverTime, as in the refusals), so the page can tell how
// much of the reservation's time limit is left before it asks the wallet.
describe("preparedServerTime: the server's time in prepare's 200 answer", () => {
  afterEach(() => vi.unstubAllGlobals());

  const PREPARE = 'POST /api/qr/projects/proj_1/deposits/prepare';
  const KEY = '0b6f1c1e-7f0a-4c58-9d55-0d2f6f0f6a11';
  const answer = (over: Record<string, unknown> = {}) => ({
    attempt: { id: 'att_1', route: 'XLM', state: 'PREPARED', txHash: 'c'.repeat(64), amountAtomic: '60000000', validUntil: '2026-12-24T10:02:00.000Z' },
    xdr: 'AAAA-unsigned-transaction',
    networkPassphrase: 'Test SDF Network ; September 2015',
    horizonUrl: 'https://horizon-testnet.stellar.org',
    deposit: { destination: 'GDQYNIO73N6NTKGN6NEDYOWSHVATOPQL3QZ5KN6QOIUPXOGUR7ALM46B', memo: 'NG-ABCDEFGHIJ', memoType: 'text', amountAtomic: '60000000', networkFeeAtomic: '100' },
    funding: makeFunding(),
    ...over,
  });

  it('is read in milliseconds when the answer states it, and the answer is still read as a prepared payment', async () => {
    mockApi({ [PREPARE]: { body: answer({ serverTime: '2026-12-24T10:00:10.000Z' }) } });
    const prepared = await prepareDeposit('proj_1', 60000000n, KEY);
    expect(preparedServerTime(prepared)).toBe(Date.parse('2026-12-24T10:00:10.000Z'));
    expect(prepared.attempt.txHash).toBe('c'.repeat(64));
  });

  it('is null when the answer states none (an older server) or one that cannot be read', async () => {
    mockApi({ [PREPARE]: [{ body: answer() }, { body: answer({ serverTime: 'now' }) }, { body: answer({ serverTime: null }) }] });
    expect(preparedServerTime(await prepareDeposit('proj_1', 60000000n, KEY))).toBeNull();
    expect(preparedServerTime(await prepareDeposit('proj_1', 60000000n, KEY))).toBeNull();
    expect(preparedServerTime(await prepareDeposit('proj_1', 60000000n, KEY))).toBeNull();
  });
});

// An event that has ended (the host's End) is no longer offered a payment: deposits/prepare, also for the preparing
// window asking again after the wallet answered, answers 409 not_eligible with reason 'event_ended' and no transaction.
describe('prepareDeposit refused because the project may not be funded now (409 not_eligible)', () => {
  afterEach(() => vi.unstubAllGlobals());

  const PREPARE = 'POST /api/qr/projects/proj_1/deposits/prepare';
  const KEY = '0b6f1c1e-7f0a-4c58-9d55-0d2f6f0f6a11';
  const refused = () =>
    prepareDeposit('proj_1', 60000000n, KEY).then(
      () => {
        throw new Error('the request was not refused');
      },
      (error) => error as ApiError,
    );

  it("is a refusal of its own that carries the server's reason, and null when the server gives none or one that is not text", async () => {
    mockApi({
      [PREPARE]: [
        { status: 409, body: { error: 'not_eligible', reason: 'event_ended', message: 'server words', serverTime: '2026-12-24T10:00:00.000Z' } },
        { status: 409, body: { error: 'not_eligible' } },
        { status: 409, body: { error: 'not_eligible', reason: 7 } },
      ],
    });
    expect(prepareRefusal(await refused())).toEqual({ code: 'not_eligible', reason: 'event_ended' });
    expect(prepareRefusal(await refused())).toEqual({ code: 'not_eligible', reason: null });
    expect(prepareRefusal(await refused())).toEqual({ code: 'not_eligible', reason: null });
  });

  it('the request words it plainly, whatever the server wrote', async () => {
    mockApi({ [PREPARE]: { status: 409, body: { error: 'not_eligible', reason: 'event_ended', message: 'server words' } } });
    expect((await refused()).message).toBe('This project cannot be funded right now.');
  });
});

// The USDC funding port: deposits/prepare and deposits/reconcile are unchanged
// except that an attempt in the way may be a conversion (kind), and a prepared deposit's route may be 'USDC' (it
// follows a conversion; the payment itself is the same XLM payment).
describe('the deposit requests beside USDC funding', () => {
  afterEach(() => vi.unstubAllGlobals());

  const PREPARE = 'POST /api/qr/projects/proj_1/deposits/prepare';
  const RECONCILE = 'POST /api/qr/projects/proj_1/deposits/reconcile';
  const KEY = '0b6f1c1e-7f0a-4c58-9d55-0d2f6f0f6a11';
  const held = { route: 'USDC', state: 'PREPARED', amountAtomic: '60000000', validUntil: '2026-12-24T10:02:00.000Z' };
  const prepared = (route: string) => ({
    attempt: { id: 'att_1', kind: 'DEPOSIT', route, state: 'PREPARED', txHash: 'c'.repeat(64), amountAtomic: '60000000', validUntil: '2026-12-24T10:02:00.000Z' },
    xdr: 'AAAA-unsigned-transaction',
    networkPassphrase: 'Test SDF Network ; September 2015',
    horizonUrl: 'https://horizon-testnet.stellar.org',
    deposit: { destination: 'GDQYNIO73N6NTKGN6NEDYOWSHVATOPQL3QZ5KN6QOIUPXOGUR7ALM46B', memo: 'NG-ABCDEFGHIJ', memoType: 'text', amountAtomic: '60000000', networkFeeAtomic: '100' },
    funding: makeFunding(),
  });
  const refused = () =>
    prepareDeposit('proj_1', 60000000n, KEY).then(
      () => {
        throw new Error('the request was not refused');
      },
      (error) => error as ApiError,
    );

  it("a prepared deposit whose route is 'USDC' (it follows a conversion) is read like any other; an unknown route is not", async () => {
    mockApi({ [PREPARE]: [{ body: prepared('USDC') }, { body: prepared('XLM') }, { body: prepared('BTC') }] });
    expect((await prepareDeposit('proj_1', 60000000n, KEY)).attempt.route).toBe('USDC');
    expect((await prepareDeposit('proj_1', 60000000n, KEY)).attempt.route).toBe('XLM');
    await expect(prepareDeposit('proj_1', 60000000n, KEY)).rejects.toBeInstanceOf(PrepareUnreadableError);
  });

  it('funding_in_progress says when the attempt in the way is a conversion (kind), and says nothing more for a deposit', async () => {
    mockApi({
      [PREPARE]: [
        { status: 409, body: { error: 'funding_in_progress', attempt: { ...held, kind: 'CONVERSION' } } },
        { status: 409, body: { error: 'funding_in_progress', attempt: { ...held, route: 'XLM', kind: 'DEPOSIT' } } },
      ],
    });
    expect(prepareRefusal(await refused())).toEqual({ code: 'funding_in_progress', attempt: { ...held, kind: 'CONVERSION' }, otherProjectId: null });
    expect(prepareRefusal(await refused())).toEqual({ code: 'funding_in_progress', attempt: { ...held, route: 'XLM' }, otherProjectId: null });
  });

  it("the look's answer says when the unresolved attempt is a conversion", async () => {
    const attempt = { ...held, mine: false, pastLimit: false };
    mockApi({ [RECONCILE]: [{ body: { funding: makeFunding(), recorded: 0, attempt: { ...attempt, kind: 'CONVERSION' } } }, { body: { funding: makeFunding(), recorded: 0, attempt: { ...attempt, kind: 'DEPOSIT' } } }] });
    expect((await reconcileDeposits('proj_1', KEY)).attempt).toMatchObject({ kind: 'CONVERSION', route: 'USDC' });
    expect((await reconcileDeposits('proj_1', KEY)).attempt).not.toHaveProperty('kind');
  });
});

// Ninth review, S33. The page compares what came in and what was requested back before it asks a wallet (B3), and the
// front page subtracts one from the other: an answer without them passed as a funding, and drawing it threw.
describe('a funding answer without one of its counters is unreadable (review 9, S33)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const KEY = 'window-key-0001';

  it.each(['requiredAtomic', 'fundedAtomic', 'paidAtomic', 'reservedAtomic', 'availableAtomic', 'excessAtomic', 'refundedAtomic', 'shortfallAtomic', 'isFullyFunded'] as const)(
    'without %s: nothing is prepared, looked up or refused on it',
    async (counter) => {
      const funding = { ...makeFunding(), [counter]: undefined };
      const asPrepared = preparedAnswer(TX_HASH).body;
      mockApi({
        'POST /api/qr/projects/proj_1/deposits/prepare': [{ body: { ...asPrepared, funding } }, { status: 409, body: { error: 'funding_changed', funding, recorded: 0 } }, { body: asPrepared }],
        'POST /api/qr/projects/proj_1/deposits/reconcile': { body: { funding, recorded: 0, attempt: null, otherProjectId: null } },
      });
      await expect(prepareDeposit('proj_1', 60000000n, KEY)).rejects.toBeInstanceOf(PrepareUnreadableError);
      expect(prepareRefusal(await prepareDeposit('proj_1', 60000000n, KEY).catch((error) => error))).toBeNull();
      await expect(reconcileDeposits('proj_1', KEY)).rejects.toBeInstanceOf(ReconcileUnreadableError);
      await expect(prepareDeposit('proj_1', 60000000n, KEY), 'the same answer with every counter is read').resolves.toMatchObject({ attempt: { txHash: TX_HASH } });
    },
  );
});
