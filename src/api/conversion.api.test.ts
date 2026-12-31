import { describe, it, expect, afterEach, vi } from 'vitest';
import { HOST, makeFunding, mockApi, requestsOf } from '@/test/apiMocks';
import { DEPOSIT_HASH, EXPIRES_AT, fundingWithConversion, makeAttempt, makeConversion, makeUsdcPayment, PASSPHRASE, SERVER_TIME, SIM_HORIZON, USDC_ISSUER, WINDOW_KEY } from '@/test/conversionMocks';
import * as api from './conversion.api';
import {
  CONVERSION_UNREADABLE,
  confirmConversion,
  isStroops,
  prepareConversion,
  readAttempt,
  readConversion,
  readUsdcHistory,
  refusalAttempt,
  refusalFunding,
  refusalNeeded,
  refusalOtherProject,
  refusalReason,
  refusalRecorded,
  requestQuote,
  sendMaxFor,
  withHeldConversion,
} from './conversion.api';
import { fetchSettings } from './settings.api';

vi.mock('@/lib/session', () => ({ authHeaders: () => ({ Authorization: 'Bearer test' }), getSessionToken: () => 'test' }));

const C = '/api/qr/projects/proj_1/funding/conversions';
const QUOTE = { expectedDueAtomic: '60000000', sourceAsset: { code: 'USDC' as const, issuer: USDC_ISSUER } };
const headersOf = (fetchMock: ReturnType<typeof mockApi>, call: number) => (fetchMock.mock.calls[call][1]?.headers ?? {}) as Record<string, string>;

afterEach(() => vi.unstubAllGlobals());

it('none of these sentences says that no money moved: a refusal of the server is no word from the ledger', () => {
  const claim = /nothing (was|is) (signed|sent|submitted|converted|paid)|nothing left|nothing moved|no (USDC|XLM|money|funds) (left|moved|was)|is in your wallet|stays in your wallet/i;
  expect([...Object.values(api.CONVERSION_MESSAGES), CONVERSION_UNREADABLE].filter((sentence) => claim.test(sentence))).toEqual([]);
});

describe('stroop amounts', () => {
  it.each(['0', '1', '60000000', '9223372036854775807'])('accepts %s', (v) => expect(isStroops(v)).toBe(true));
  it.each(['', '00', '06', '-1', '1.5', '1e7', ' 1', '9223372036854775808', 6, null, undefined])('refuses %j', (v) => expect(isStroops(v)).toBe(false));
});

describe('sendMaxFor: the estimate plus the allowance, rounded up once', () => {
  it("is the owner's example: 1.2 USDC with 0.50% is at most 1.206 USDC", () => {
    expect(sendMaxFor('12000000', 50)).toBe(12060000n);
  });
  it('rounds a fraction of a stroop up, never down', () => {
    // 1 stroop * 1.005 = 1.005 stroops: the cap is 2 stroops, not 1.
    expect(sendMaxFor('1', 50)).toBe(2n);
    expect(sendMaxFor('200', 50)).toBe(201n);
    expect(sendMaxFor('199', 50)).toBe(200n); // 199.995 rounds up
  });
  it('with no allowance the cap is the estimate', () => {
    expect(sendMaxFor('12000000', 0)).toBe(12000000n);
  });
  it('stays exact where a floating-point number would not', () => {
    // 9007199254740993 is not representable as a double.
    expect(sendMaxFor('9007199254740993', 0)).toBe(9007199254740993n);
    expect(sendMaxFor('90071992547409930000', 50)).toBe(90522352510146979650n);
  });
});

describe('readAttempt: an attempt is read strictly or not at all', () => {
  it.each(['QUOTED', 'PREPARED', 'CONVERTED', 'FAILED', 'EXPIRED', 'COMPLETE', 'CLOSED'] as const)('reads a %s attempt', (state) => {
    expect(readAttempt(makeAttempt(state))).toEqual(makeAttempt(state));
  });

  it.each([
    ['an unknown state', { state: 'PENDING' }],
    ['an amount as a number', { destAtomic: 60000000 }],
    ['an amount with decimals', { estimatedSourceAtomic: '1.2' }],
    ['nothing bought', { destAtomic: '0' }],
    ['a cap that is not the estimate plus the allowance', { sendMaxAtomic: '12060001' }],
    ['a cap below the contract arithmetic', { sendMaxAtomic: '12000000' }],
    ['another asset code', { sourceAsset: { type: 'credit_alphanum4', code: 'USDT', issuer: USDC_ISSUER } }],
    ['a malformed issuer', { sourceAsset: { type: 'credit_alphanum4', code: 'USDC', issuer: 'GNOTANACCOUNT' } }],
    ['no expiry', { expiresAt: 'soon' }],
    ['a simulated flag that is not a boolean', { simulated: 'yes' }],
    // Contract v2, section 4: the fee of the second approval comes with the attempt, so the card can show both fees.
    ['no fee for the second approval', { depositNetworkFeeAtomic: undefined }],
    ['a fee for the second approval as a number', { depositNetworkFeeAtomic: 100 }],
    ['a fee for the second approval with decimals', { depositNetworkFeeAtomic: '0.00001' }],
  ])('refuses %s', (_what, over) => {
    expect(readAttempt({ ...makeAttempt('QUOTED'), ...over })).toBeNull();
  });

  it('refuses a prepared attempt without its transaction hash or time limit', () => {
    expect(readAttempt(makeAttempt('PREPARED', { txHash: null }))).toBeNull();
    expect(readAttempt(makeAttempt('PREPARED', { validUntil: null }))).toBeNull();
  });

  it('refuses a converted attempt that does not say what was spent, or says more than the cap', () => {
    expect(readAttempt(makeAttempt('CONVERTED', { actualSourceAtomic: null }))).toBeNull();
    expect(readAttempt(makeAttempt('CONVERTED', { actualSourceAtomic: '12060001' }))).toBeNull();
    expect(readAttempt(makeAttempt('CONVERTED', { actualSourceAtomic: '12060000' }))).not.toBeNull();
  });

  // Contract v2, ruling 11.5: a deposit's hash goes only to the window that prepared it, never into this view.
  it('the deposit that follows carries its state, amount and time limit, and no hash; only a converted attempt can carry one', () => {
    const deposit = { validUntil: EXPIRES_AT, amountAtomic: '60000000', state: 'PREPARED' as const };
    expect(readAttempt(makeAttempt('PREPARED', { deposit }))).toBeNull();
    expect(readAttempt(makeAttempt('CONVERTED', { deposit }))?.deposit).toEqual(deposit);
    const withHash = readAttempt({ ...makeAttempt('CONVERTED'), deposit: { ...deposit, txHash: DEPOSIT_HASH } });
    expect(withHash?.deposit, 'a hash that is sent all the same is not carried into the page').toEqual(deposit);
    expect(readAttempt({ ...makeAttempt('CONVERTED'), deposit: { ...deposit, state: 'EXPIRED' } })).toBeNull();
    expect(readAttempt({ ...makeAttempt('CONVERTED'), deposit: { ...deposit, amountAtomic: '6.0' } })).toBeNull();
  });
});

describe('previous: the converted attempt a further conversion was made in spite of', () => {
  const previous = { id: 'att_0', state: 'CONVERTED', destAtomic: '60000000', actualSourceAtomic: '11990000' };
  it('is read as sent; none is none, also from a server that does not say', () => {
    expect(readAttempt({ ...makeAttempt('PREPARED'), previous })?.previous).toEqual(previous);
    expect(readAttempt({ ...makeAttempt('PREPARED'), previous: null })?.previous).toBeNull();
    expect(readAttempt({ ...makeAttempt('PREPARED'), previous: undefined })?.previous).toBeNull();
  });
  it.each([
    ['no id', { ...previous, id: '' }],
    ['an unknown state', { ...previous, state: 'SOMETHING' }],
    ['an amount that is not whole stroops', { ...previous, destAtomic: '6.0' }],
    ['a cost that is not whole stroops', { ...previous, actualSourceAtomic: 1.2 }],
    ['not an object', 'att_0'],
  ])('one that cannot be read (%s) makes the attempt unreadable: a purchase is never passed over', (_what, sent) => {
    expect(readAttempt({ ...makeAttempt('PREPARED'), previous: sent })).toBeNull();
  });
});

describe('readUsdcHistory: what the event was already paid with from USDC', () => {
  const sent = (usdcHistory: unknown) => ({ ...makeFunding(), usdcHistory }) as never;

  it('an answer that does not speak of any says nothing, and nothing is unreadable', () => {
    for (const funding of [null, undefined, makeFunding(), sent(null), sent([])]) expect(readUsdcHistory(funding)).toEqual({ payments: [], unreadable: false });
  });

  it('reads each payment as sent, in the order sent, and carries nothing else into the page', () => {
    const [later, first] = [makeUsdcPayment({ id: 'att_2', simulated: false, deposit: { amountAtomic: '40000000', txHash: DEPOSIT_HASH } }), makeUsdcPayment()];
    expect(readUsdcHistory(sent([{ ...later, unsignedXdr: 'AAAA' }, first]))).toEqual({ payments: [later, first], unreadable: false });
    // Beside the block of a running conversion, and without changing what is read of it.
    expect(readConversion({ ...fundingWithConversion(), usdcHistory: [first] })).toEqual({ conversion: makeConversion(), unreadable: false });
  });

  it.each([
    ['no id', { id: '' }],
    ['no word on which ledger it was', { simulated: undefined }],
    ['an amount spent as a number', { actualSourceAtomic: 12000000 }],
    ['nothing spent', { actualSourceAtomic: '0' }],
    ['an amount bought with decimals', { destAtomic: '6.0' }],
    ['no transaction of the conversion', { txHash: null }],
    ['a transaction number that is none', { txHash: 'javascript:alert(1)' }],
    ['no deposit', { deposit: null }],
    ['a deposit without its transaction', { deposit: { amountAtomic: '60000000' } }],
    ['a deposit of nothing', { deposit: { amountAtomic: '0', txHash: DEPOSIT_HASH } }],
    ['no time', { completedAt: 'recently' }],
  ])('one that cannot be read (%s) makes the whole record unreadable: no part of it passes for all of it', (_what, over) => {
    expect(readUsdcHistory(sent([makeUsdcPayment(), { ...makeUsdcPayment({ id: 'att_2' }), ...over }]))).toEqual({ payments: [], unreadable: true });
  });

  it('something else than a list is unreadable', () => {
    for (const raw of ['paid', {}, [null], 1]) expect(readUsdcHistory(sent(raw))).toEqual({ payments: [], unreadable: true });
  });
});

describe('readConversion', () => {
  it('no conversion in the funding answer: nothing to offer', () => {
    expect(readConversion(makeFunding())).toEqual({ conversion: null, unreadable: false });
    expect(readConversion({ ...makeFunding(), conversion: null })).toEqual({ conversion: null, unreadable: false });
    expect(readConversion(null)).toEqual({ conversion: null, unreadable: false });
  });

  it('reads what the server sends for the owner', () => {
    expect(readConversion(fundingWithConversion())).toEqual({ conversion: makeConversion(), unreadable: false });
  });

  it('a conversion it cannot read is unreadable, and says so in one sentence', () => {
    const broken = { ...makeFunding(), conversion: { ...makeConversion(), attempt: { ...makeAttempt('PREPARED'), sendMaxAtomic: 'lots' } } } as never;
    expect(readConversion(broken)).toEqual({ conversion: null, unreadable: true });
    expect(CONVERSION_UNREADABLE).toMatch(/could not read the status of a USDC conversion/);
  });

  it('funding.conversion never carries a quote or a finished attempt', () => {
    for (const state of ['QUOTED', 'FAILED', 'EXPIRED', 'COMPLETE', 'CLOSED'] as const) {
      expect(readConversion({ ...makeFunding(), conversion: { ...makeConversion(), attempt: makeAttempt(state) } }).unreadable).toBe(true);
    }
  });

  // Contract v2, section 4: FundingConversion is the prototype's type without policy.depositNetworkFeeAtomic.
  it('the policy is the quote lifetime and the allowance, and nothing else is carried', () => {
    const sent = { ...makeFunding(), conversion: { ...makeConversion(), policy: { quoteSeconds: 30, toleranceBps: 50, depositNetworkFeeAtomic: '100' } } };
    expect(readConversion(sent as never).conversion?.policy).toEqual({ quoteSeconds: 30, toleranceBps: 50 });
  });

  it("reads the server's reason for an ended event (project_closed)", () => {
    const ended = readConversion(fundingWithConversion({ eligible: false, reason: 'project_closed' }));
    expect(ended.conversion?.reason).toBe('project_closed');
    expect(readConversion({ ...makeFunding(), conversion: { ...makeConversion(), reason: 'something_new' } } as never).unreadable).toBe(true);
  });

  it('reads the simulator address the server verified; an empty one is "none verified", not unreadable', () => {
    expect(readConversion(fundingWithConversion()).conversion?.network.horizonUrl).toBe(SIM_HORIZON);
    const none = readConversion({ ...makeFunding(), conversion: { ...makeConversion({ enabled: false, eligible: false, reason: 'disabled', sourceAsset: null }), network: { label: 'Local simulation', passphrase: PASSPHRASE, horizonUrl: '' } } } as never);
    expect(none.unreadable).toBe(false);
    expect(none.conversion?.network.horizonUrl).toBeNull();
  });

  it.each([42, {}, ['http://127.0.0.1:8000'], true])('an address that is sent and is not text (%j) makes the status unreadable, never guessed', (horizonUrl) => {
    const sent = { ...makeFunding(), conversion: { ...makeConversion(), network: { label: 'Local simulation', passphrase: PASSPHRASE, horizonUrl } } };
    expect(readConversion(sent as never)).toEqual({ conversion: null, unreadable: true });
  });

  it('reads the failed payments of an attempt; a list that cannot be read makes the attempt unreadable', () => {
    const failure = { txHash: DEPOSIT_HASH, feeChargedAtomic: '100', resultCode: 'tx_failed' };
    expect(readAttempt(makeAttempt('CONVERTED', { depositFailures: [failure] }))?.depositFailures).toEqual([failure]);
    expect(readAttempt({ ...makeAttempt('CONVERTED'), depositFailures: [{ ...failure, feeChargedAtomic: 100 }] })).toBeNull();
    expect(readAttempt({ ...makeAttempt('CONVERTED'), depositFailures: 'none' })).toBeNull();
  });
});

// The deposit, scan and refund routes answer with the event's money alone; the page shows that answer at once.
describe('withHeldConversion: an answer that says nothing about a conversion does not take one off the page', () => {
  const held = (attempt: ReturnType<typeof makeAttempt> | null) => fundingWithConversion({ attempt });

  it.each([
    ['a prepared conversion', makeAttempt('PREPARED')],
    ['a converted attempt while something is still due', makeAttempt('CONVERTED')],
    ['no attempt: the route stays on offer until the next read', null],
  ])('keeps what was last read beside the new figures: %s', (_what, attempt) => {
    const fresh = makeFunding({ funded: 3 });
    const kept = withHeldConversion(fresh, held(attempt));
    expect(kept).toEqual({ ...fresh, conversion: held(attempt).conversion });
  });

  it('a prepared conversion is kept also when nothing is due any more: it can still land', () => {
    expect(withHeldConversion(makeFunding({ funded: 6 }), held(makeAttempt('PREPARED'))).conversion?.attempt?.state).toBe('PREPARED');
  });

  it('a converted attempt is not kept once nothing is due: the payment it was for is in the event', () => {
    const paid = makeFunding({ funded: 6 });
    expect(withHeldConversion(paid, held(makeAttempt('CONVERTED')))).toBe(paid);
  });

  it('unless a payment prepared from it is still unresolved: another payment has covered the event, and that one can still land', () => {
    const waiting = makeAttempt('CONVERTED', { deposit: { state: 'PREPARED', amountAtomic: '60000000', validUntil: EXPIRES_AT } });
    expect(withHeldConversion(makeFunding({ funded: 6 }), held(waiting)).conversion?.attempt?.deposit?.state).toBe('PREPARED');
  });

  it('a status that could not be read is kept: something unfinished may be behind it', () => {
    const unreadable = { ...makeFunding(), conversion: { enabled: true } } as unknown as Parameters<typeof withHeldConversion>[0];
    expect(readConversion(withHeldConversion(makeFunding(), unreadable)).unreadable).toBe(true);
  });

  it('an answer that does speak of a conversion is shown as it is, null included; and where none was known nothing is added', () => {
    const settled = { ...makeFunding(), conversion: null };
    expect(withHeldConversion(settled, held(makeAttempt('PREPARED')))).toBe(settled);
    const fresh = makeFunding();
    expect(withHeldConversion(fresh, makeFunding())).toBe(fresh);
    expect(withHeldConversion(fresh, null)).toBe(fresh);
    expect(withHeldConversion(fresh, undefined)).toBe(fresh);
  });
});

describe('the three conversion requests (contract v2, section 4)', () => {
  it("quote: sends the amount the page shows, the pinned asset and the quote's own key; reads the attempt, the funding and the server's time", async () => {
    const fetchMock = mockApi({ [`POST ${C}/quote`]: { status: 201, body: { attempt: makeAttempt('QUOTED'), funding: fundingWithConversion(), serverTime: SERVER_TIME } } });
    const answer = await requestQuote('proj_1', QUOTE, 'usdc-quote-1');
    expect(answer.attempt.state).toBe('QUOTED');
    expect(answer.serverTime).toBe(Date.parse(SERVER_TIME));
    expect(requestsOf(fetchMock)).toEqual([{ key: `POST ${C}/quote`, body: QUOTE }]);
    expect(headersOf(fetchMock, 0)['Idempotency-Key']).toBe('usdc-quote-1');
    expect(headersOf(fetchMock, 0).Authorization).toBe('Bearer test');
  });

  it('quote: an answer whose attempt cannot be read is refused, not shown', async () => {
    mockApi({ [`POST ${C}/quote`]: { status: 201, body: { attempt: { ...makeAttempt('QUOTED'), sendMaxAtomic: '99' }, funding: fundingWithConversion() } } });
    await expect(requestQuote('proj_1', QUOTE, 'k-12345678')).rejects.toThrow(/could not be read/);
  });

  it('quote: converting again names the attempt that is set aside', async () => {
    const fetchMock = mockApi({ [`POST ${C}/quote`]: { status: 201, body: { attempt: makeAttempt('QUOTED', { id: 'att_2' }), funding: fundingWithConversion() } } });
    await requestQuote('proj_1', { ...QUOTE, acknowledgeConversionId: 'att_1' }, 'usdc-quote-2');
    expect(requestsOf(fetchMock)[0].body).toEqual({ ...QUOTE, acknowledgeConversionId: 'att_1' });
  });

  it("prepare: an empty body and the window's key, every time; the answer is the transaction, where it goes and the server's time", async () => {
    const signable = { xdr: 'AAAA', networkPassphrase: PASSPHRASE, horizonUrl: SIM_HORIZON };
    const fetchMock = mockApi({ [`POST ${C}/att_1/prepare`]: { body: { attempt: makeAttempt('PREPARED'), ...signable, serverTime: SERVER_TIME } } });
    const first = await prepareConversion('proj_1', 'att_1', WINDOW_KEY);
    const again = await prepareConversion('proj_1', 'att_1', WINDOW_KEY);
    expect(first).toEqual({ attempt: makeAttempt('PREPARED'), ...signable, serverTime: Date.parse(SERVER_TIME) });
    expect(again).toEqual(first);
    // Nothing marks a repeat: the same key is what makes the server hand the same bytes out again.
    expect(requestsOf(fetchMock)).toEqual([{ key: `POST ${C}/att_1/prepare`, body: {} }, { key: `POST ${C}/att_1/prepare`, body: {} }]);
    expect(headersOf(fetchMock, 0)['Idempotency-Key']).toBe(WINDOW_KEY);
    expect(headersOf(fetchMock, 1)['Idempotency-Key']).toBe(WINDOW_KEY);
  });

  it.each([
    ['no transaction', { xdr: undefined }],
    ['no network', { networkPassphrase: '' }],
    ['no address', { horizonUrl: 42 }],
    ['an attempt that cannot be read', { attempt: { ...makeAttempt('PREPARED'), txHash: 'cc' } }],
    ['an attempt that is not prepared', { attempt: makeAttempt('QUOTED') }],
  ])('prepare: an answer with %s is refused here, and nothing can be signed on it', async (_what, over) => {
    mockApi({ [`POST ${C}/att_1/prepare`]: { body: { attempt: makeAttempt('PREPARED'), xdr: 'AAAA', networkPassphrase: PASSPHRASE, horizonUrl: SIM_HORIZON, ...over } } });
    await expect(prepareConversion('proj_1', 'att_1', WINDOW_KEY)).rejects.toThrow(/could not be read/);
  });

  it("confirm: an empty body; the window's key when the caller has one and no key otherwise", async () => {
    const fetchMock = mockApi({ [`POST ${C}/att_1/confirm`]: { body: { attempt: makeAttempt('CONVERTED'), funding: fundingWithConversion({ attempt: makeAttempt('CONVERTED') }), serverTime: SERVER_TIME } } });
    const mine = await confirmConversion('proj_1', 'att_1', WINDOW_KEY);
    await confirmConversion('proj_1', 'att_1');
    expect(mine.attempt.state).toBe('CONVERTED');
    expect(mine.serverTime).toBe(Date.parse(SERVER_TIME));
    expect(requestsOf(fetchMock)).toEqual([{ key: `POST ${C}/att_1/confirm`, body: {} }, { key: `POST ${C}/att_1/confirm`, body: {} }]);
    expect(headersOf(fetchMock, 0)['Idempotency-Key']).toBe(WINDOW_KEY);
    expect(headersOf(fetchMock, 1)).not.toHaveProperty('Idempotency-Key');
  });

  it("an answer without the server's time is read with none (null), never with this device's", async () => {
    mockApi({ [`POST ${C}/att_1/confirm`]: { body: { attempt: makeAttempt('CONVERTED'), funding: fundingWithConversion({ attempt: makeAttempt('CONVERTED') }) } } });
    expect((await confirmConversion('proj_1', 'att_1')).serverTime).toBeNull();
  });

  it('there is no deposit route, no search for an uncounted payment and no hold of its own any more', () => {
    for (const gone of ['prepareConversionDeposit', 'findUncounted', 'refusalUncounted', 'conversionHold', 'HOLD_CONVERSION', 'HOLD_DEPOSIT']) {
      expect(api, gone).not.toHaveProperty(gone);
    }
  });
});

describe('refusals keep their code, a plain sentence and what they carry', () => {
  const quote = () => requestQuote('proj_1', QUOTE, 'k-12345678').catch((e) => e);

  it('needed amount, attempt in the way, fresh funding', async () => {
    mockApi({
      [`POST ${C}/quote`]: [
        { status: 422, body: { error: 'insufficient_usdc', message: 'server words', neededAtomic: '12060000' } },
        { status: 409, body: { error: 'conversion_pending', message: 'server words', attempt: makeAttempt('PREPARED') } },
        { status: 409, body: { error: 'funding_changed', message: 'server words', funding: fundingWithConversion({}, makeFunding({ funded: 2 })), recorded: 1 } },
      ],
    });
    const first = await quote();
    expect(first.code).toBe('insufficient_usdc');
    expect(first.message).toMatch(/enough USDC/);
    expect(refusalNeeded(first)).toBe('12060000');
    const second = await quote();
    expect(refusalAttempt(second)?.state).toBe('PREPARED');
    const third = await quote();
    expect(refusalFunding(third)?.shortfallAtomic).toBe('40000000');
    expect(refusalRecorded(third)).toBe(1);
  });

  it('refusalRecorded: how many earlier payments the server recorded while answering; 0 when it says nothing readable', async () => {
    mockApi({
      [`POST ${C}/quote`]: [
        { status: 409, body: { error: 'nothing_due', funding: makeFunding({ funded: 3 }), recorded: 2 } },
        { status: 409, body: { error: 'nothing_due', funding: makeFunding({ funded: 3 }) } },
        { status: 409, body: { error: 'nothing_due', funding: makeFunding({ funded: 3 }), recorded: '2' } },
        { status: 409, body: { error: 'nothing_due', funding: makeFunding({ funded: 3 }), recorded: -1 } },
        { status: 409, body: { error: 'nothing_due', funding: makeFunding({ funded: 3 }), recorded: 1.5 } },
      ],
    });
    expect(refusalRecorded(await quote())).toBe(2);
    for (let i = 0; i < 4; i++) expect(refusalRecorded(await quote())).toBe(0);
    expect(refusalRecorded(new Error('not a refusal'))).toBe(0);
  });

  it("another project's attempt is named by that project's id only, and never by an id that could not be one", async () => {
    mockApi({
      [`POST ${C}/quote`]: [
        { status: 409, body: { error: 'conversion_pending', message: 'server words', otherProjectId: 'proj_2' } },
        { status: 409, body: { error: 'conversion_pending', message: 'server words', otherProjectId: '../../admin?x=1' } },
        { status: 409, body: { error: 'conversion_pending', message: 'server words', otherProjectId: null } },
      ],
    });
    const elsewhere = await quote();
    expect(refusalOtherProject(elsewhere)).toBe('proj_2');
    expect(refusalAttempt(elsewhere)).toBeNull();
    expect(refusalOtherProject(await quote())).toBeNull();
    expect(refusalOtherProject(await quote())).toBeNull();
  });

  it("another project's mere quote comes with its end; without one, or with one that cannot be read, it is a conversion that is being checked", async () => {
    const sent = (quoteExpiresAt?: unknown) => ({ status: 409, body: { error: 'conversion_pending', message: 'server words', otherProjectId: 'proj_2', quoteExpiresAt } });
    mockApi({ [`POST ${C}/quote`]: [sent(EXPIRES_AT), sent(), sent('soon')] });
    expect(api.refusalQuoteEnd(await quote())).toBe(Date.parse(EXPIRES_AT));
    expect(api.refusalQuoteEnd(await quote())).toBeNull();
    expect(api.refusalQuoteEnd(await quote())).toBeNull();
  });

  // An ended event: the refusal's reason is 'event_ended', the same field and word as deposits/prepare sends; a
  // second field, eligibilityReason, carries the funding answer's word for it (project_closed).
  it('not_eligible carries its reason: event_ended is the ended event, and so is project_closed', async () => {
    mockApi({
      [`POST ${C}/quote`]: [
        { status: 409, body: { error: 'not_eligible', reason: 'event_ended', eligibilityReason: 'project_closed' } },
        { status: 409, body: { error: 'not_eligible', reason: 'project_closed' } },
        { status: 409, body: { error: 'not_eligible', eligibilityReason: 'project_closed' } },
        { status: 409, body: { error: 'not_eligible', reason: 'unresolved_attempt' } },
        { status: 409, body: { error: 'not_eligible', reason: 'whatever' } },
        { status: 409, body: { error: 'not_eligible' } },
      ],
    });
    expect(refusalReason(await quote())).toBe('event_ended');
    expect(refusalReason(await quote())).toBe('project_closed');
    expect(refusalReason(await quote())).toBe('project_closed');
    expect(refusalReason(await quote())).toBe('unresolved_attempt');
    expect(refusalReason(await quote())).toBeNull();
    expect(refusalReason(await quote())).toBeNull();
  });

  it.each([
    ['funding_in_progress', 409, 'A payment for this event is already in progress, so nothing was started.'],
    ['conversion_settled', 409, 'This conversion has already reached Stellar, so there is nothing more to approve for it.'],
    ['history_incomplete', 409, "NovaGift is still reading this wallet's earlier payments on Stellar, so no price was asked for and your wallet was not asked."],
    ['history_unreachable', 409, "NovaGift cannot read far enough back in this wallet's earlier payments on Stellar to check them, so no price was asked for and your wallet was not asked."],
    ['look_throttled', 429, 'NovaGift looked at Stellar for this event a moment ago, so nothing was started. Press again in a few seconds.'],
    // Worded as the deposit hook words its own (useEventDeposit.ts, cannotBeMatched).
    [
      'attempt_unverifiable',
      502,
      'A payment or conversion prepared earlier for this event is on Stellar, but NovaGift could not match it to this event, so nothing was started and your wallet was not asked. This needs NovaGift support: nothing more can be paid for it from here until that is settled.',
    ],
    ['network_fee_high', 503, 'The Stellar network asks for an unusually high fee right now, so no conversion was prepared and your wallet was not asked. Try again later.'],
    ['quote_expired', 409, 'This quote has expired, so your wallet was not asked. Ask for a new quote to continue.'],
    ['conversion_disabled', 403, 'Paying from USDC is switched off right now, so nothing was started. You can pay with XLM.'],
  ])('%s is said plainly, whatever the server wrote', async (error, status, sentence) => {
    mockApi({ [`POST ${C}/quote`]: { status, body: { error, message: 'server words' } } });
    expect((await quote()).message).toBe(sentence);
  });
});

describe('the server flag in the public settings', () => {
  it.each([
    [true, true],
    [false, false],
    ['true', false],
    [1, false],
    [undefined, false],
  ])('studioUsdcFunding %j reads as %j', async (sent, read) => {
    mockApi({ 'GET /api/qr/settings': { body: { network: 'simulated', studioUsdcFunding: sent } } });
    expect((await fetchSettings()).studioUsdcFunding).toBe(read);
  });
});

it('fixtures name the owner', () => expect(makeConversion().ownerWallet).toBe(HOST));
