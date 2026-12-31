import { describe, expect, it } from 'vitest';
import {
  decide,
  isStillToSend,
  maySend,
  type Action,
  type DecideInput,
  type DeploymentFacts,
  type Facts,
  type Reserved,
  type RowFacts,
  type SendGateInput,
} from '../decide.js';
import type { MintFacts, MintRefused, TxLookup } from '../ledger.js';

const AT = new Date('2026-12-27T20:00:00Z');
const after = (seconds: number) => new Date(AT.getTime() + seconds * 1000);

const GUEST = 'GUEST-WALLET';
const SOMEONE = 'SOMEONE-ELSE';
const URI = 'https://novapass.invalid/after-hours/7';
const MIN_TIME = after(-30);
const MAX_TIME = after(60);

const deployment: DeploymentFacts = {
  configured: true,
  named: true,
  reachable: true,
  state: 'ACTIVE',
  collection: 'after-hours-pilot',
  issuer: 'ISSUER',
  baseUri: 'https://novapass.invalid/after-hours/',
};
/** What the reserved bytes are when nothing is wrong with them. */
const bytes: MintFacts = {
  hash: 'hash-1',
  collection: deployment.collection,
  source: deployment.issuer,
  to: GUEST,
  tokenNumber: 7,
  minTime: MIN_TIME,
  maxTime: MAX_TIME,
};
const reserved: Reserved = { txHash: 'hash-1', described: bytes, maxTime: MAX_TIME, copied: true };
const requested: RowFacts = {
  status: 'REQUESTED',
  tokenNumber: 7,
  destination: GUEST,
  attempts: 0,
  txHash: null,
  reserved: null,
  others: [],
  lastSentAt: null,
  issuedAt: null,
  issuedLedger: null,
};
const submitted: RowFacts = {
  ...requested,
  status: 'SUBMITTED',
  attempts: 1,
  txHash: 'hash-1',
  reserved,
  lastSentAt: after(-30),
};
const issued: RowFacts = { ...submitted, issuedAt: after(-5), issuedLedger: 500 };

/** Where the transaction itself is: never the ledger the answer was given at. */
const OWN = { ledger: 395, closedAt: after(-20) };
const lookup = (
  status: TxLookup['status'],
  latestLedger = 400,
  latestLedgerClosedAt = AT,
  oldestLedgerClosedAt = after(-86_400)
): TxLookup => ({
  status,
  latestLedger,
  latestLedgerClosedAt,
  oldestLedgerClosedAt,
  ...(status === 'not_found' ? {} : OWN),
});
const expired = lookup('not_found', 400, after(61));
/** Expired too, but the node remembers nothing from the transaction's first second. */
const forgotten = lookup('not_found', 400, after(61), after(-29));
const attempt = (txHash: string, status: TxLookup['status'], latestLedger = 450, outcome = 'sent') => ({
  txHash,
  outcome,
  ...lookup(status, latestLedger),
});

const collection = { exists: true as const, issuer: 'ISSUER', baseUri: deployment.baseUri, name: 'After Hours', symbol: 'AFTR' };
const preparedTx = { unsignedXdr: 'unsigned-2', txHash: 'hash-2', maxTime: after(90), ledgerClosedAt: AT };
const prepared = { ...preparedTx, described: { ...bytes, hash: 'hash-2', minTime: AT, maxTime: after(90) } };
const notIssued = { issued: false, ledger: 450 };
const isIssued = { issued: true, ledger: 450 };
/** Everything a reservation needs, all in order. */
const ready: Facts = { issued: notIssued, permission: 'yes', collection, prepared };

type Where = Partial<DeploymentFacts> & Partial<Pick<DecideInput, 'signing' | 'maxAttempts'>>;
/** With the bound the settings have when nothing is set: three transactions. */
const next = (row: RowFacts, facts: Facts = {}, { signing = true, maxAttempts = 3, ...where }: Where = {}): Action =>
  decide({ row, deployment: { ...deployment, ...where }, signing, maxAttempts, facts, at: AT });

const WAIT = { do: 'wait' };
const read = (what: string) => ({ do: 'read', what });
const record = (txHash = 'hash-1') => ({ do: 'record', txHash, ...OWN });
const closing = (outcome: string) => ({ closing: { txHash: 'hash-1', outcome } });
const close = (outcome: string) => ({ do: 'close', ...closing(outcome) });
const MISMATCH = { do: 'block', failure: 'stored_tx_mismatch' };
const NOT_WHOLE = 'attempt_record_mismatch';
/** An attempt whose record is not whole, one case for everything it needs. */
const damaged: Array<[string, Reserved]> = [
  ['unreadable bytes', { ...reserved, described: null }],
  ['another hash', { ...reserved, described: { ...bytes, hash: 'hash-9' } }],
  ['another contract', { ...reserved, described: { ...bytes, collection: 'other' } }],
  ['another source account', { ...reserved, described: { ...bytes, source: 'other' } }],
  ['another destination', { ...reserved, described: { ...bytes, to: SOMEONE } }],
  ['another number', { ...reserved, described: { ...bytes, tokenNumber: 8 } }],
  ['a later latest valid time stored than in the bytes', { ...reserved, maxTime: after(61) }],
  ['an earlier one', { ...reserved, maxTime: after(1) }],
  ['no latest valid time in the bytes', { ...reserved, described: { ...bytes, maxTime: null } }],
  ['an earliest valid time that is not before the latest', { ...reserved, described: { ...bytes, minTime: MAX_TIME } }],
];
/** Whatever could have been read about it. */
const ANY_READING: Facts[] = [
  {},
  { tx: lookup('success', 420) },
  { tx: lookup('failed'), issued: notIssued },
  { tx: lookup('not_found') },
  { tx: expired, issued: notIssued },
  { tx: lookup('not_found', 900_000, after(8_640_000)), issued: { issued: false, ledger: 900_001 } },
  { justReserved: true },
];
/** The settings name another contract, on the same ledger and network. */
const UNNAMED: Where = { configured: false, named: false };
/** On another kind of ledger or another network. */
const ELSEWHERE: Where = { ...UNNAMED, reachable: false };

type Case = [name: string, row: RowFacts, facts: Facts, expected: object, where?: Where];

function table(cases: Case[]): void {
  it.each(cases)('%s', (_name, row, facts, expected, where) => {
    expect(next(row, facts, where)).toEqual(expected);
  });
}

describe('step 0: whose turn it is', () => {
  table([
    ...(['SAVED', 'MOVED', 'FAILED', 'BLOCKED', 'SUSPENDED'] as const).map(
      (status): Case => [`${status} is final`, { ...issued, status }, {}, { do: 'done' }]
    ),
    ['the right contract with other settings waits: a mistake ends nobody', requested, {}, WAIT, { configured: false }],
    ['also with a transaction that is dead', submitted, { tx: expired, issued: notIssued }, WAIT, { configured: false }],
    ['on another ledger or network than the settings name: wait', submitted, { tx: expired }, WAIT, ELSEWHERE],
    ['a lost deployment suspends', submitted, {}, { do: 'suspend', failure: 'deployment_lost' }, { state: 'LOST' }],
    ['an out-of-step deployment suspends', requested, {}, { do: 'suspend', failure: 'out_of_step' }, { state: 'OUT_OF_STEP' }],
  ]);
});

describe('an open request of a contract the settings no longer name', () => {
  const suspend = { do: 'suspend', failure: 'deployment_not_configured' };
  table([
    ['nothing reserved: suspended, and is_issued is not even read', requested, {}, suspend, UNNAMED],
    ['issuance recorded: suspended', issued, {}, suspend, UNNAMED],
    ['a reserved transaction is looked up first', submitted, {}, read('tx'), UNNAMED],
    ['unreadable: wait', submitted, { tx: 'unavailable' }, WAIT, UNNAMED],
    ['it may still land: wait, and never send', submitted, { tx: lookup('not_found') }, WAIT, UNNAMED],
    ['landed: recorded', submitted, { tx: lookup('success', 420) }, record(), UNNAMED],
    ['failed: closed and suspended in one step', submitted, { tx: lookup('failed') }, { ...suspend, ...closing('failed_on_ledger') }, UNNAMED],
    ['can never land any more: the same', submitted, { tx: expired }, { ...suspend, ...closing('expired') }, UNNAMED],
    ['the same with its time forgotten', submitted, { tx: forgotten }, { ...suspend, ...closing('expired_unseen') }, UNNAMED],
    ['copies that differ: blocked', { ...submitted, reserved: { ...reserved, copied: false } }, { tx: expired }, MISMATCH, UNNAMED],
  ]);
});

describe('step 1: issuance is recorded, only the verification remains', () => {
  const good = { uri: { uri: URI, ledger: 500 }, owner: { owner: GUEST, ledger: 501 } };
  table([
    ['reads the token, and nothing else', issued, {}, read('token')],
    ['the destination owns it: saved, with the ledger of that reading', issued, good, { do: 'settle', status: 'SAVED', observedLedger: 501 }],
    [
      'someone else owns it: moved',
      issued,
      { ...good, owner: { owner: SOMEONE, ledger: 502 } },
      { do: 'settle', status: 'MOVED', observedLedger: 502 },
    ],
    ['the URI was read before the issuance: wait', issued, { ...good, uri: { uri: URI, ledger: 499 } }, WAIT],
    ['the owner was read before the issuance: wait', issued, { ...good, owner: { owner: GUEST, ledger: 499 } }, WAIT],
    ['an unreadable URI: wait, not blocked', issued, { ...good, uri: 'unavailable', collection }, WAIT],
    ['an unreadable owner: wait', issued, { ...good, owner: 'unavailable', collection }, WAIT],
    ['an unreadable owner waits even when the URI differs', issued, { uri: { uri: 'other', ledger: 500 }, owner: 'unavailable', collection }, WAIT],
    [
      'a different URI is blocked even when the owner is the destination',
      issued,
      { ...good, uri: { uri: 'https://elsewhere.example/7', ledger: 500 } },
      { do: 'block', failure: 'uri_mismatch' },
    ],
    [
      'a different URI with another owner is blocked, not moved',
      issued,
      { uri: { uri: `${URI}0`, ledger: 500 }, owner: { owner: SOMEONE, ledger: 500 } },
      { do: 'block', failure: 'uri_mismatch' },
    ],
    ['a positive "no such token" (URI)', issued, { ...good, uri: { uri: null, ledger: 500 } }, { do: 'block', failure: 'success_without_token' }],
    ['a positive "no such token" (owner)', issued, { ...good, owner: { owner: null, ledger: 500 } }, { do: 'block', failure: 'success_without_token' }],
  ]);
});

describe('step 2: a reserved transaction is resolved first', () => {
  table([
    ['looks its hash up', submitted, {}, read('tx')],
    ['an unreadable lookup: wait', submitted, { tx: 'unavailable' }, WAIT],
    ["success is recorded with the transaction's own ledger and time", submitted, { tx: lookup('success', 420) }, record()],
    ['success without its own ledger is doubt', submitted, { tx: { ...lookup('success'), ledger: undefined } }, WAIT],
    ['success without its own close time is doubt', submitted, { tx: { ...lookup('success'), closedAt: undefined } }, WAIT],
    ['still valid and not sent for 30 seconds: send the same bytes again', submitted, { tx: lookup('not_found') }, { do: 'send' }],
    ['reserved but never sent (a crash): send', { ...submitted, lastSentAt: null }, { tx: lookup('not_found') }, { do: 'send' }],
    ['sent 5 seconds ago: wait', { ...submitted, lastSentAt: after(-5) }, { tx: lookup('not_found') }, WAIT],
    ['a ledger closed exactly at the latest valid time: still valid', submitted, { tx: lookup('not_found', 400, MAX_TIME) }, { do: 'send' }],
    ['reserved a moment ago: send without a lookup', { ...submitted, lastSentAt: null }, { justReserved: true }, { do: 'send' }],
  ]);

  const changed: Array<[string, Partial<RowFacts>]> = [
    ['copies that differ from the attempt', { reserved: { ...reserved, copied: false } }],
    ['a hash without an open attempt', { reserved: null }],
    ['an open attempt without a hash', { txHash: null, reserved: { ...reserved, copied: false } }],
  ];
  it.each(changed)('blocks %s, sends nothing and closes nothing, not even right after reserving', (_name, change) => {
    for (const facts of ANY_READING) expect(next({ ...submitted, ...change }, facts)).toEqual(MISMATCH);
  });

  it.each(damaged)('an attempt with %s establishes nothing: blocked without a lookup, and nothing is closed', (_name, attempted) => {
    const blocked = { do: 'block', failure: NOT_WHOLE };
    for (const facts of ANY_READING) {
      expect(next({ ...submitted, reserved: attempted }, facts)).toEqual(blocked);
      // Also when the request's copies differ on top of it, and for a contract the settings no longer name.
      expect(next({ ...submitted, reserved: { ...attempted, copied: false } }, facts)).toEqual(blocked);
      expect(next({ ...submitted, reserved: attempted }, facts, UNNAMED)).toEqual(blocked);
    }
    // One that is closed counts as well: as evidence of a success, and for the next reservation.
    expect(next({ ...submitted, attempts: 2, others: [attempted] }, { tx: lookup('success', 420) })).toEqual(blocked);
    expect(next({ ...requested, attempts: 1, others: [attempted] }, ready)).toEqual(blocked);
  });
  // A rejected submission never reaches decide(): mint.test.ts sends one through advance().
});

describe('step 3: is_issued before closing a dead transaction', () => {
  const third: RowFacts = { ...submitted, attempts: 3 };
  const second: RowFacts = { ...submitted, attempts: 2 };
  const failThird = (outcome: string) => ({ do: 'fail', failure: 'three_attempts', ...closing(outcome) });
  const blocked = (failure: string, outcome: string) => ({ do: 'block', failure, ...closing(outcome) });
  const mine = attempt('hash-1', 'not_found');

  /** Proven dead at this ledger, and still to be read as not issued at a later one. */
  const waitFrom = (ledger: number) => ({ do: 'wait', dead: { txHash: 'hash-1', ledger } });
  const unissuedAt = (ledger: number) => ({ issued: { issued: false, ledger } });
  /** Dead again in a later pass, which knows ledger 400 from the first one. */
  const again: Facts = { tx: lookup('not_found', 410, after(70)), deadSince: 400 };
  table([
    ['not issued at the very ledger that proved it dead: wait for a later one', submitted, { tx: expired, ...unissuedAt(400) }, waitFrom(400)],
    ['the same for a failed one', submitted, { tx: lookup('failed'), ...unissuedAt(400) }, waitFrom(400)],
    ['the same for a third one', third, { tx: expired, ...unissuedAt(400) }, waitFrom(400)],
    ['one ledger later is enough', submitted, { tx: expired, ...unissuedAt(401) }, close('expired_unissued')],
    ['a later pass counts from the first proof', submitted, { ...again, ...unissuedAt(410) }, close('expired_unissued')],
    ['but takes no reading older than its own answer', submitted, { ...again, ...unissuedAt(409) }, WAIT],
    [
      'after a network reset the ledgers start again, and so does the count',
      submitted,
      { tx: lookup('not_found', 50, after(61)), deadSince: 400, ...unissuedAt(50) },
      waitFrom(50),
    ],
    ['issued at that very ledger is acted on', submitted, { tx: expired, issued: { issued: true, ledger: 400 } }, read('attempts')],
  ]);

  table([
    ['a failed transaction needs the reading', submitted, { tx: lookup('failed') }, read('issued')],
    ['an expired one needs it too', submitted, { tx: expired }, read('issued')],
    ['not found after expiry and is_issued unreadable: wait', submitted, { tx: expired, issued: 'unavailable', collection }, WAIT],
    ['is_issued read at an older ledger: wait', submitted, { tx: expired, issued: { issued: false, ledger: 399 } }, WAIT],
    ['an old "issued" is not acted on either', submitted, { tx: expired, issued: { issued: true, ledger: 399 } }, WAIT],
    ['not issued: a failed transaction is closed', submitted, { tx: lookup('failed'), issued: notIssued }, close('failed_on_ledger')],
    ['not issued: an expired one is closed', submitted, { tx: expired, issued: notIssued }, close('expired_unissued')],
    ['not issued: also when its time is forgotten, since it would have issued it', submitted, { tx: forgotten, issued: notIssued }, close('expired_unissued')],
    ['a third one that failed ends the request with its closing', third, { tx: lookup('failed'), issued: notIssued }, failThird('failed_on_ledger')],
    ['a third one that expired does too', third, { tx: expired, issued: notIssued }, failThird('expired_unissued')],
    ['issued: every attempt is looked up again', submitted, { tx: expired, issued: isIssued }, read('attempts')],
    ['one attempt cannot be read: wait', submitted, { tx: expired, issued: isIssued, attempts: 'unavailable' }, WAIT],
    [
      'the current transaction did succeed after all: recorded',
      submitted,
      { tx: expired, issued: isIssued, attempts: [attempt('hash-1', 'success', 455)] },
      record(),
    ],
    [
      'a success from an older ledger than the reading is no evidence yet: wait',
      submitted,
      { tx: expired, issued: isIssued, attempts: [attempt('hash-1', 'success', 449)] },
      WAIT,
    ],
    [
      'an earlier attempt succeeded: recorded, not blocked, and the dead one is closed with it',
      second,
      { tx: lookup('failed'), issued: isIssued, attempts: [attempt('hash-0', 'success'), attempt('hash-1', 'failed')] },
      { ...record('hash-0'), ...closing('failed_on_ledger') },
    ],
    [
      'the dead one expired: closed as expired, not as "not issued"',
      second,
      { tx: expired, issued: isIssued, attempts: [attempt('hash-0', 'success'), mine] },
      { ...record('hash-0'), ...closing('expired') },
    ],
    [
      'none succeeded: blocked, whoever owns the token',
      submitted,
      { tx: expired, issued: isIssued, attempts: [mine], owner: { owner: GUEST, ledger: 460 } },
      blocked('issued_without_proof', 'expired'),
    ],
    [
      'none known to have succeeded, but its time is forgotten: blocked as that',
      submitted,
      { tx: forgotten, issued: isIssued, attempts: [mine] },
      blocked('issued_history_gone', 'expired_unseen'),
    ],
    [
      'an earlier one was closed with its time forgotten: blocked as that',
      second,
      { tx: lookup('failed'), issued: isIssued, attempts: [attempt('hash-0', 'not_found', 450, 'expired_unseen'), mine] },
      blocked('issued_history_gone', 'failed_on_ledger'),
    ],
    [
      'an attempt looked up at an older ledger than the reading proves nothing: wait',
      submitted,
      { tx: expired, issued: isIssued, attempts: [attempt('hash-1', 'not_found', 449)] },
      WAIT,
    ],
    ['issued with no attempt at all', requested, { issued: isIssued, attempts: [] }, { do: 'block', failure: 'issued_before_reservation' }],
    [
      'issued between two attempts, none of them ours',
      { ...requested, attempts: 1 },
      { issued: isIssued, attempts: [attempt('hash-1', 'failed')] },
      { do: 'block', failure: 'issued_without_proof' },
    ],
  ]);
});

describe('a contract that cannot be read', () => {
  const gone = { exists: false as const };
  table([
    ['asks whether it still exists', submitted, { tx: expired, issued: 'unavailable' }, read('collection')],
    ['that cannot be read either: wait', submitted, { tx: expired, issued: 'unavailable', collection: 'unavailable' }, WAIT],
    ['the ledger says it is gone: the deployment is lost', submitted, { tx: expired, issued: 'unavailable', collection: gone }, { do: 'mark_lost' }],
    ['gone before the verification', issued, { uri: 'unavailable', owner: 'unavailable', collection: gone }, { do: 'mark_lost' }],
  ]);
});

describe('step 4: reserving', () => {
  const refused = (code: MintRefused['code']): Facts => ({ ...ready, prepared: { refused: code } });
  const refusedAsIssued = refused('already_issued');
  table([
    ['needs its own is_issued reading first', requested, {}, read('issued')],
    ['unreadable is_issued: wait', requested, { issued: 'unavailable', collection }, WAIT],
    ['then the permission', requested, { issued: notIssued }, read('permission')],
    ['HOLD, switched off or a bad key: wait', requested, { ...ready, permission: 'pause' }, WAIT],
    ['DENY with nothing outstanding: failed', requested, { ...ready, permission: 'denied' }, { do: 'fail', failure: 'admission_denied' }],
    ['then the contract', requested, { issued: notIssued, permission: 'yes' }, read('collection')],
    ['unreadable contract: wait', requested, { ...ready, collection: 'unavailable' }, WAIT],
    ['the contract is gone', requested, { ...ready, collection: { exists: false } }, { do: 'mark_lost' }],
    ['another issuer', requested, { ...ready, collection: { ...collection, issuer: 'x' } }, { do: 'block', failure: 'collection_mismatch' }],
    ['another base URI', requested, { ...ready, collection: { ...collection, baseUri: 'x' } }, { do: 'block', failure: 'collection_mismatch' }],
    ['then the unsigned transaction', requested, { issued: notIssued, permission: 'yes', collection }, read('prepared')],
    ['which could not be prepared: wait', requested, { ...ready, prepared: 'unavailable' }, WAIT],
    ['refused for good: blocked with that code', requested, refused('not_issuer'), { do: 'block', failure: 'not_issuer' }],
    ['a fee over the ceiling: blocked with that code', requested, refused('fee_over_ceiling'), { do: 'block', failure: 'fee_over_ceiling' }],
    ['all in order: reserve exactly those bytes', requested, ready, { do: 'reserve', prepared: preparedTx }],
    ['a third attempt is allowed', { ...requested, attempts: 2 }, ready, { do: 'reserve', prepared: preparedTx }],
    ['a fourth never is', { ...requested, attempts: 3 }, ready, { do: 'fail', failure: 'three_attempts' }],
  ]);

  // The reading from before the refusal said "not issued", at ledger 450.
  const issuedNow = { ...refusedAsIssued, issuedAfterRefusal: { issued: true, ledger: 470 } };
  const earlier: RowFacts = { ...requested, attempts: 1 };
  table([
    ['already issued, says the contract: is_issued is read again first', requested, refusedAsIssued, read('issued_after_refusal')],
    ['which cannot be read: wait', requested, { ...refusedAsIssued, issuedAfterRefusal: 'unavailable' }, WAIT],
    ['which contradicts the refusal: wait', requested, { ...refusedAsIssued, issuedAfterRefusal: { issued: false, ledger: 470 } }, WAIT],
    ['issued indeed: the attempts decide', requested, issuedNow, read('attempts')],
    ['with no attempt of ours', requested, { ...issuedNow, attempts: [] }, { do: 'block', failure: 'issued_before_reservation' }],
    ['by an earlier attempt of ours', earlier, { ...issuedNow, attempts: [attempt('hash-1', 'success', 470)] }, record()],
    ['a success looked up before that reading: wait', earlier, { ...issuedNow, attempts: [attempt('hash-1', 'success', 469)] }, WAIT],
    ['an attempt looked up before that reading proves nothing', earlier, { ...issuedNow, attempts: [attempt('hash-1', 'failed', 469)] }, WAIT],
    [
      'an attempt looked up at that reading does',
      earlier,
      { ...issuedNow, attempts: [attempt('hash-1', 'failed', 470)] },
      { do: 'block', failure: 'issued_without_proof' },
    ],
  ]);

  /** A preparation whose validity runs from one ledger close to a latest valid time. */
  const valid = (from: Date, until: Date): Facts => ({
    ...ready,
    prepared: { ...prepared, ledgerClosedAt: from, maxTime: until, described: { ...prepared.described, minTime: from, maxTime: until } },
  });
  it.each([
    ["far ahead of the server's clock", 5_000],
    ["far behind the server's clock", -5_000],
  ])("measures a transaction's lifetime on the ledger's clock, also when that is %s", (_name, offset) => {
    expect(next(requested, valid(after(offset), after(offset + 90))).do).toBe('reserve');
    expect(next(requested, valid(after(offset), after(offset + 300))).do).toBe('reserve');
    expect(next(requested, valid(after(offset), after(offset + 301)))).toEqual(MISMATCH);
    expect(next(requested, valid(after(offset), after(offset)))).toEqual(MISMATCH);
  });

  const wrong: Array<[string, Partial<typeof prepared>]> = [
    ['bytes that cannot be described', { described: undefined }],
    ['another destination', { described: { ...prepared.described, to: SOMEONE } }],
    ['another number', { described: { ...prepared.described, tokenNumber: 8 } }],
    ['another hash', { txHash: 'hash-9' }],
    ['another latest valid time than the bytes carry', { maxTime: after(80) }],
  ];
  it.each(wrong)('never reserves %s', (_name, change) => {
    const described = 'described' in change ? (change.described ?? null) : prepared.described;
    const facts: Facts = { ...ready, prepared: { ...prepared, ...change, described } };
    expect(next(requested, facts)).toEqual(MISMATCH);
  });

  it('owning the token is never enough: without a successful reserved transaction nothing settles', () => {
    const owned: Facts = { owner: { owner: GUEST, ledger: 900 }, uri: { uri: URI, ledger: 900 } };
    const seen = [
      next(requested, { ...owned, issued: isIssued, attempts: [] }),
      next(submitted, { ...owned, tx: lookup('not_found') }),
      next(submitted, { ...owned, tx: expired, issued: isIssued, attempts: [attempt('hash-1', 'not_found')] }),
      next(submitted, { ...owned, tx: forgotten, issued: isIssued, attempts: [attempt('hash-1', 'not_found')] }),
      next(submitted, { ...owned, tx: lookup('failed'), issued: isIssued, attempts: [attempt('hash-1', 'failed')] }),
    ];
    for (const action of seen) expect(action.do).not.toBe('settle');
  });
});

describe('a lower bound on the transactions of a request (maxAttempts)', () => {
  const one: Where = { maxAttempts: 1 };
  const two: Where = { maxAttempts: 2 };
  const fail = (failure: string, outcome?: string) => ({ do: 'fail', failure, ...(outcome ? closing(outcome) : {}) });
  /** The request after its transaction was closed. */
  const closed: RowFacts = { ...requested, attempts: 1, others: [reserved] };
  const recent: RowFacts = { ...submitted, lastSentAt: after(-5) };

  // `ready` is in the facts wherever a next reservation has to be refused although nothing else is in its way.
  table([
    ['one: the first is reserved as always', requested, ready, { do: 'reserve', prepared: preparedTx }, one],
    ['one: while it is open it is looked up', submitted, {}, read('tx'), one],
    ['one: it may still land: wait', recent, { ...ready, tx: lookup('not_found') }, WAIT, one],
    ['one: or send the same bytes again', submitted, { ...ready, tx: lookup('not_found') }, { do: 'send' }, one],
    ['one: landed: recorded', submitted, { ...ready, tx: lookup('success', 420) }, record(), one],
    ['one: failed: ends the request with its closing', submitted, { ...ready, tx: lookup('failed') }, fail('one_attempt', 'failed_on_ledger'), one],
    ['one: expired: the same', submitted, { ...ready, tx: expired }, fail('one_attempt', 'expired_unissued'), one],
    ['one: expired and forgotten: the same', submitted, { ...ready, tx: forgotten }, fail('one_attempt', 'expired_unissued'), one],
    ['one: the same when only reading', submitted, { tx: expired, issued: notIssued }, fail('one_attempt', 'expired_unissued'), { ...one, signing: false }],
    [
      'one: still only by a reading from a later ledger',
      submitted,
      { tx: expired, issued: { issued: false, ledger: 400 } },
      { do: 'wait', dead: { txHash: 'hash-1', ledger: 400 } },
      one,
    ],
    ['one: with the number issued the attempts still decide', submitted, { tx: expired, issued: isIssued }, read('attempts'), one],
    ['two: the first dead one is closed', submitted, { ...ready, tx: expired }, close('expired_unissued'), two],
    ['two: and followed by a second', closed, ready, { do: 'reserve', prepared: preparedTx }, two],
    ['two: which ends the request', { ...submitted, attempts: 2 }, { ...ready, tx: expired }, fail('two_attempts', 'expired_unissued'), two],
    // Closed while the bound was higher. The word says how many there were.
    ['lowered to one after one was closed: ends', closed, ready, fail('one_attempt'), one],
    ['lowered to one after two were', { ...closed, attempts: 2 }, ready, fail('two_attempts'), one],
    ['lowered to one after three were', { ...closed, attempts: 3 }, ready, fail('three_attempts'), one],
    ['lowered to one while a second is open: it is followed', { ...submitted, attempts: 2 }, { tx: lookup('not_found') }, { do: 'send' }, one],
  ]);

  it('one: after a reservation nothing leads to another one, whatever was read', () => {
    const unprepared: Facts = { ...ready, prepared: undefined };
    for (const row of [submitted, recent, closed]) {
      for (const readings of [ready, unprepared]) {
        for (const facts of ANY_READING) {
          const step = next(row, { ...readings, ...facts }, one);
          expect(['close', 'reserve']).not.toContain(step.do);
          expect(step).not.toEqual(read('prepared'));
        }
      }
    }
  });
});

describe('a request that is over, with a transaction nobody knows the end of', () => {
  const resolve = (outcome: string) => ({ do: 'resolve', ...closing(outcome) });
  const over: Array<[string, RowFacts, Where]> = [
    ['suspended', { ...submitted, status: 'SUSPENDED' }, { state: 'LOST' }],
    ['blocked', { ...submitted, status: 'BLOCKED' }, {}],
    ['failed, which should not exist', { ...submitted, status: 'FAILED' }, {}],
    ['suspended, of a deployment the settings no longer name', { ...submitted, status: 'SUSPENDED' }, UNNAMED],
    // Whatever the request itself says by now.
    ['blocked, with copies that differ', { ...submitted, status: 'BLOCKED', reserved: { ...reserved, copied: false } }, {}],
    ['blocked, with every copy gone', { ...submitted, status: 'BLOCKED', txHash: null, reserved: { ...reserved, copied: false } }, {}],
  ];
  describe.each(over)('%s', (_name, row, where) => {
    table([
      ['only looks the transaction up', row, {}, read('tx'), where],
      ['unreadable: wait', row, { tx: 'unavailable' }, WAIT, where],
      ['it may still land: wait, and never send', row, { tx: lookup('not_found', 400, MAX_TIME) }, WAIT, where],
      ['landed: recorded', row, { tx: lookup('success', 420) }, record(), where],
      ['failed: closed', row, { tx: lookup('failed') }, resolve('failed_on_ledger'), where],
      ['can never land any more: closed', row, { tx: expired }, resolve('expired'), where],
      ['remembered from its very first moment: the same', row, { tx: lookup('not_found', 400, after(61), MIN_TIME) }, resolve('expired'), where],
      ['remembered from a second later: closed all the same, as unseen', row, { tx: forgotten }, resolve('expired_unseen'), where],
      ['on another ledger or network than the settings name: wait', row, { tx: expired }, WAIT, { ...where, ...ELSEWHERE }],
    ]);
  });

  const noAttempt: RowFacts = { ...submitted, status: 'BLOCKED', reserved: null };
  table([['a hash without an open attempt: a person has to look', noAttempt, { tx: expired }, WAIT]]);

  it.each(damaged)('an attempt with %s is not looked up and never closed, it only gets the code for a person', (_name, attempted) => {
    for (const status of ['SUSPENDED', 'BLOCKED', 'FAILED'] as const) {
      const row: RowFacts = { ...submitted, status, reserved: attempted };
      for (const facts of ANY_READING) {
        expect(next(row, facts)).toEqual({ do: 'flag', failure: NOT_WHOLE });
        expect(next(row, facts, ELSEWHERE)).toEqual(WAIT);
      }
    }
  });
});

describe('reading only (signing false)', () => {
  const where = { signing: false };
  table([
    ['a transaction that may still land is not sent', submitted, { tx: lookup('not_found') }, WAIT, where],
    ['a success is recorded', submitted, { tx: lookup('success') }, record(), where],
    ['a dead one is closed', submitted, { tx: expired, issued: notIssued }, close('expired_unissued'), where],
    ['the verification goes on', issued, {}, read('token'), where],
    ['nothing is prepared, whatever was read', requested, ready, WAIT, where],
    ['not even the permission is asked for', requested, { issued: notIssued }, WAIT, where],
  ]);
});

describe('DENY while a transaction may still land', () => {
  const denied: Facts = { permission: 'denied' };

  it('does not fail the request, and the gate stops the send', () => {
    expect(next(submitted, { ...denied, tx: lookup('not_found') })).toEqual({ do: 'send' });
    expect(passes(gate({ permission: 'denied' }))).toBe(false);
  });
  it('fails it once the transaction is dead and the number unissued', () => {
    expect(next(submitted, { ...denied, tx: expired, issued: notIssued })).toEqual(close('expired_unissued'));
    const closed: RowFacts = { ...submitted, status: 'REQUESTED', txHash: null, reserved: null, lastSentAt: null };
    expect(next(closed, { issued: notIssued, permission: 'denied' })).toEqual({ do: 'fail', failure: 'admission_denied' });
  });
  it('records the truth when it lands', () => {
    expect(next(submitted, { ...denied, tx: lookup('success', 420) })).toEqual(record());
    const facts: Facts = { permission: 'denied', uri: { uri: URI, ledger: 500 }, owner: { owner: GUEST, ledger: 500 } };
    expect(next(issued, facts)).toEqual({ do: 'settle', status: 'SAVED', observedLedger: 500 });
  });
});

/** Both halves of the send gate: what is checked before the permission is read, and what is checked after it. */
type Gate = SendGateInput & Parameters<typeof maySend>[0];
function passes(input: Gate): boolean {
  return isStillToSend(input) && maySend(input);
}

/** A send gate that passes, with one thing changed. */
function gate(change: Partial<Omit<Gate, 'row'>> & { row?: Partial<Gate['row']> } = {}): Gate {
  const { row, ...rest } = change;
  return {
    row: { ...submitted, version: 12, leaseToken: 'worker-1', ...row },
    held: { leaseToken: 'worker-1', version: 12, txHash: 'hash-1' },
    deployment,
    permission: 'yes',
    leaseUntil: after(20),
    at: AT,
    ...rest,
  };
}

describe('the send gate', () => {
  it('passes only when everything still holds', () => {
    expect(passes(gate())).toBe(true);
    expect(passes(gate({ leaseUntil: after(6) }))).toBe(true);
  });

  const misses: Array<[string, Parameters<typeof gate>[0]]> = [
    ['HOLD, switched off or canSign false', { permission: 'pause' }],
    ['DENY', { permission: 'denied' }],
    ['a deployment the settings no longer name', { deployment: { ...deployment, configured: false } }],
    ['a lost deployment', { deployment: { ...deployment, state: 'LOST' } }],
    ['an out-of-step deployment', { deployment: { ...deployment, state: 'OUT_OF_STEP' } }],
    ['an expired lease', { leaseUntil: after(-1) }],
    ['a lease with only the margin left', { leaseUntil: after(5) }],
    ['no end of the lease', { leaseUntil: null }],
    ['no lease', { row: { leaseToken: null } }],
    ["another worker's lease", { row: { leaseToken: 'worker-2' } }],
    ['another version', { row: { version: 13 } }],
    ['another reserved transaction', { row: { txHash: 'hash-2' } }],
    ['no reserved transaction', { row: { txHash: null, reserved: null } }],
    ['a request suspended meanwhile', { row: { status: 'SUSPENDED' } }],
    ['issuance already recorded', { row: { issuedAt: AT, issuedLedger: 1 } }],
    ...damaged.map(([name, attempted]): [string, Parameters<typeof gate>[0]] => [name, { row: { reserved: attempted } }]),
    ['copies on the request that differ from the attempt', { row: { reserved: { ...reserved, copied: false } } }],
  ];
  it.each(misses)('stops: %s', (_name, change) => {
    expect(passes(gate(change))).toBe(false);
  });
});
