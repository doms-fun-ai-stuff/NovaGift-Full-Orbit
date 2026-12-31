import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import type { NftConfigOn } from '../config.js';
import { LedgerUnavailable, MintRefused, ledgerFor, type SubmitLimits } from '../ledger.js';

const ISSUER = Keypair.random().publicKey();
const MAYA = Keypair.random().publicKey();
const COLLECTION = 'after-hours-pilot';
const BASE_URI = 'https://novapass.invalid/after-hours/';
const CLOSED_AT = 1_800_000_000; // the stand-in's clock; no driver may compare it with the real time

/** A new address for every test: what one test found out about a stand-in must not reach the next one. */
let simUrl: string;
let addresses = 0;

/** What a ledger driver uses. Where the picture is does not matter here, hence the cast. */
const config = (over: Partial<NftConfigOn> = {}): NftConfigOn =>
  ({
    on: true,
    canSign: true,
    ledger: 'simulated',
    realm: 'simulation',
    simUrl,
    networkPassphrase: 'Test SDF Network ; September 2015',
    collection: COLLECTION,
    issuer: ISSUER,
    baseUri: BASE_URI,
    originHost: '127.0.0.1:33023',
    artworkSha256: '0'.repeat(64),
    maxFeeStroops: 50_000_000,
    ...over,
  }) as NftConfigOn;

/** A permission that lasts longer than the test, on both clocks. */
const inTime = (): SubmitLimits => ({ notAfter: new Date(Date.now() + 60_000), signBefore: performance.now() + 60_000 });

/** The clock that never jumps, from now on moved by the test alone. A whole number, so that sums are exact. */
function monotonicClock() {
  let now = Math.ceil(performance.now());
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  return {
    now: () => now,
    pass: (ms: number) => {
      now += ms;
    },
  };
}

/** The values of one mint, and the bytes that hold such values. */
const fields = {
  v: 1,
  network: 'novapass-simulation',
  collection: COLLECTION,
  source: ISSUER,
  to: MAYA,
  tokenNumber: 1,
  minTime: CLOSED_AT - 90,
  maxTime: CLOSED_AT,
  nonce: 'ab'.repeat(16),
};
const pack = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
const packed = { xdr: pack(fields), hash: createHash('sha256').update(JSON.stringify(fields)).digest('hex') };

/** When the first ledger closed: the oldest one that the stand-in remembers unless it is told to forget. */
const OLDEST_AT = CLOSED_AT - 41;
const stamp = {
  simulated: true,
  latestLedger: 42,
  latestLedgerCloseTime: CLOSED_AT,
  oldestLedgerCloseTime: OLDEST_AT, // the stand-in says this about transactions only
};
/** The health answer of the stand-in: that it is well, and what it is. */
const healthy = { ok: true, kind: 'novapass-keepsake-stand-in-ledger' };
const deployed = { exists: true, issuer: ISSUER, baseUri: BASE_URI, name: 'After Hours', symbol: 'AFTR' };
const unissued = { issued: false, owner: null, uri: null };
const issued = { issued: true, owner: MAYA, uri: BASE_URI + '1' };

type Answer = Record<string, unknown> | (() => Response | Promise<Response>);
let fetchMock: ReturnType<typeof vi.fn>;
/** Every call except the question for the stand-in's health, which is counted apart. */
let calls: Array<{ method: string; path: string; body?: string }>;
let healthChecks: number;

/** The stand-in, healthy and answering each path with this. A path that is not listed is a test mistake. */
function standIn(given: Record<string, Answer>) {
  const routes: Record<string, Answer> = { '/health': healthy, ...given };
  fetchMock.mockImplementation(async (url: string | URL, init: RequestInit = {}) => {
    const { pathname, origin } = new URL(String(url));
    expect(origin).toBe(simUrl);
    expect(init.signal).toBeInstanceOf(AbortSignal); // every call has a time limit
    if (pathname === '/health') healthChecks += 1;
    else calls.push({ method: init.method ?? 'GET', path: pathname, body: init.body as string | undefined });
    const answer = routes[pathname];
    if (!answer) throw new Error('unexpected call: ' + pathname);
    return typeof answer === 'function' ? answer() : Response.json({ ...stamp, ...answer });
  });
}

const collectionPath = '/collections/' + COLLECTION;
const tokenPath = (n: number) => collectionPath + '/tokens/' + n;
const sent = () => calls.filter((call) => call.path === '/tx');

/** Nobody is there, or somebody else is. */
const nobody: Array<[string, () => Response | Promise<Response>]> = [
  ['a network error', () => Promise.reject(new TypeError('fetch failed'))],
  ['a timeout', () => Promise.reject(new DOMException('The operation timed out', 'TimeoutError'))],
  ['an answer that is not JSON', () => new Response('<html>')],
  ['an answer that does not say it is simulated', () => Response.json({ ...deployed, ...unissued, latestLedger: 1 })],
  ['JSON that is not an object', () => Response.json(null)],
];
/** The stand-in itself, with no use to the driver. */
const useless: typeof nobody = [
  ['HTTP 500', () => Response.json({ ...stamp, error: 'bad_request' }, { status: 500 })],
  ['HTTP 404', () => Response.json({ ...stamp, error: 'no_collection' }, { status: 404 })],
  ['an empty answer', () => Response.json({ ...stamp })],
];
const failures = [...nobody, ...useless];
/** Health answers of a program that is well and simulated, and is not the stand-in. */
const another: typeof nobody = [
  ['a simulation that does not say what it is', () => Response.json({ ...stamp, ok: true })],
  ['a simulation of another kind', () => Response.json({ ...stamp, ...healthy, kind: 'another-simulated-ledger' })],
];

const logs = ['log', 'info', 'warn', 'error', 'debug'] as const;

beforeEach(() => {
  addresses += 1;
  simUrl = 'http://127.0.0.1:' + (20_000 + addresses);
  calls = [];
  healthChecks = 0;
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  for (const level of logs) vi.spyOn(console, level).mockImplementation(() => {});
});

afterEach(() => {
  for (const level of logs) expect(console[level]).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('simulated ledger: ready', () => {
  it('asks for the health of the stand-in once for all driver objects, and again after a doubt', async () => {
    standIn({ '/health': () => Promise.reject(new TypeError('fetch failed')) });
    await expect(ledgerFor(config()).ready()).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(ledgerFor(config()).ready()).rejects.toBeInstanceOf(LedgerUnavailable);
    expect(healthChecks).toBe(2); // neither failure was remembered

    standIn({ [collectionPath]: deployed, [tokenPath(1)]: unissued, '/tx': { status: 'PENDING', hash: packed.hash } });
    // Two driver objects at the same moment share the one question.
    await Promise.all([ledgerFor(config()).ready(), ledgerFor(config({ canSign: false })).isIssued(1)]);
    expect(healthChecks).toBe(3);

    await ledgerFor(config()).ready();
    await ledgerFor(config()).prepareMint(MAYA, 1, 90);
    await expect(ledgerFor(config()).submit(packed.xdr, packed.hash, inTime())).resolves.toBe('accepted');
    expect(healthChecks).toBe(3);
  });

  it.each([
    ...failures,
    ...another,
    ['a stand-in that is not well', () => Response.json({ ...stamp, ...healthy, ok: false })],
  ] as typeof failures)(
    '%s is not ready, and then nothing else is asked, prepared or sent',
    async (_what, health) => {
      standIn({ '/health': health });
      const ledger = ledgerFor(config());
      const reads = [
        () => ledger.ready(),
        () => ledger.collection(),
        () => ledger.isIssued(1),
        () => ledger.ownerOf(1),
        () => ledger.tokenUri(1),
        () => ledger.lookup(packed.hash),
        () => ledger.prepareMint(MAYA, 1, 90),
      ];
      for (const run of reads) await expect(run()).rejects.toBeInstanceOf(LedgerUnavailable);
      await expect(ledger.submit(packed.xdr, packed.hash, inTime())).resolves.toBe('not_sent');
      expect(calls).toEqual([]);
    }
  );

  it.each(another)('%s is sent no transaction and no token, although it would answer everything else', async (_what, health) => {
    standIn({
      '/health': health,
      [collectionPath]: deployed,
      [tokenPath(1)]: unissued,
      '/tx': { status: 'PENDING', hash: packed.hash },
    });
    const ledger = ledgerFor(config({ simToken: 'f'.repeat(64) }));
    await expect(ledger.ready()).rejects.toThrow('sim_answer');
    await expect(ledger.prepareMint(MAYA, 1, 90)).rejects.toThrow('sim_answer');
    await expect(ledger.submit(packed.xdr, packed.hash, inTime())).resolves.toBe('not_sent');
    // Two questions for its health, neither with a header, and nothing else.
    expect(fetchMock.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init.headers])).toEqual([
      ['/health', undefined],
      ['/health', undefined],
    ]);
  });

  it.each(another)('%s ends what was known at its address at once, for every driver object', async (_what, health) => {
    standIn({ '/tx': { status: 'PENDING', hash: packed.hash } });
    const before = ledgerFor(config());
    await before.ready();
    standIn({ '/health': health, '/tx': { status: 'PENDING', hash: packed.hash } });
    // Another network, so that this driver has to ask.
    await expect(ledgerFor(config({ networkPassphrase: 'only in this test' })).ready()).rejects.toThrow('sim_answer');
    await expect(before.submit(packed.xdr, packed.hash, inTime())).resolves.toBe('not_sent');
    expect(sent()).toEqual([]);
  });

  it('is known for 60 seconds: after that a read asks again, and a send does not', async () => {
    const clock = monotonicClock();
    standIn({ [tokenPath(1)]: unissued, '/tx': { status: 'PENDING', hash: packed.hash } });
    const ledger = ledgerFor(config());
    await ledger.ready();
    clock.pass(59_999);
    await ledger.ready();
    await expect(ledger.submit(packed.xdr, packed.hash, inTime())).resolves.toBe('accepted');
    expect(healthChecks).toBe(1);

    clock.pass(1);
    await expect(ledger.submit(packed.xdr, packed.hash, inTime())).resolves.toBe('not_sent');
    expect(healthChecks).toBe(1);
    expect(sent()).toHaveLength(1);
    await ledger.isIssued(1);
    expect(healthChecks).toBe(2);
    await expect(ledger.submit(packed.xdr, packed.hash, inTime())).resolves.toBe('accepted');
  });

  it.each(nobody)('%s ends what was known at once, for every driver object', async (_what, answer) => {
    standIn({ [tokenPath(1)]: answer, '/tx': { status: 'PENDING', hash: packed.hash } });
    await expect(ledgerFor(config()).isIssued(1)).rejects.toBeInstanceOf(LedgerUnavailable);
    const other = ledgerFor(config());
    await expect(other.submit(packed.xdr, packed.hash, inTime())).resolves.toBe('not_sent');
    expect(sent()).toEqual([]);

    await other.ready();
    expect(healthChecks).toBe(2);
    await expect(other.submit(packed.xdr, packed.hash, inTime())).resolves.toBe('accepted');
  });

  it('a send that was cut ends it too', async () => {
    standIn({ '/tx': () => Promise.reject(new TypeError('fetch failed')) });
    const ledger = ledgerFor(config());
    await ledger.ready();
    await expect(ledger.submit(packed.xdr, packed.hash, inTime())).resolves.toBe('unknown');
    await expect(ledger.submit(packed.xdr, packed.hash, inTime())).resolves.toBe('not_sent');
    expect(sent()).toHaveLength(1);
  });

  it.each(useless)('%s is still an answer of the stand-in, which stays known', async (_what, answer) => {
    standIn({ [tokenPath(1)]: answer, '/tx': { status: 'PENDING', hash: packed.hash } });
    const ledger = ledgerFor(config());
    await expect(ledger.isIssued(1)).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(ledger.submit(packed.xdr, packed.hash, inTime())).resolves.toBe('accepted');
    expect(healthChecks).toBe(1);
  });
});

describe('simulated ledger: reads', () => {
  it('is the simulated driver and needs a URL', () => {
    expect(ledgerFor(config()).mode).toBe('simulated');
    expect(() => ledgerFor(config({ simUrl: undefined }))).toThrow('nft_sim_ledger_not_configured');
  });

  it('reads the collection, and "does not exist" only from a positive answer', async () => {
    standIn({ [collectionPath]: deployed });
    await expect(ledgerFor(config({ simUrl: simUrl + '/' })).collection()).resolves.toEqual(deployed);
    standIn({ [collectionPath]: { exists: false } });
    await expect(ledgerFor(config()).collection()).resolves.toEqual({ exists: false });
    standIn({ [collectionPath]: { ...deployed, issuer: 7 } });
    await expect(ledgerFor(config()).collection()).rejects.toBeInstanceOf(LedgerUnavailable);
  });

  it('reads a token together with the ledger it was read at', async () => {
    const ledger = ledgerFor(config());
    standIn({ [tokenPath(1)]: issued, [tokenPath(2)]: unissued });
    await expect(ledger.isIssued(1)).resolves.toEqual({ issued: true, ledger: 42 });
    await expect(ledger.ownerOf(1)).resolves.toEqual({ owner: MAYA, ledger: 42 });
    await expect(ledger.tokenUri(1)).resolves.toEqual({ uri: BASE_URI + '1', ledger: 42 });
    await expect(ledger.isIssued(2)).resolves.toEqual({ issued: false, ledger: 42 });
    await expect(ledger.ownerOf(2)).resolves.toEqual({ owner: null, ledger: 42 });
    await expect(ledger.tokenUri(2)).resolves.toEqual({ uri: null, ledger: 42 });
  });

  it.each(failures)('%s is never an answer', async (_what, answer) => {
    standIn({ [collectionPath]: answer, [tokenPath(1)]: answer, ['/tx/' + 'a'.repeat(64)]: answer });
    const ledger = ledgerFor(config());
    await expect(ledger.collection()).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(ledger.isIssued(1)).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(ledger.ownerOf(1)).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(ledger.tokenUri(1)).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(ledger.lookup('a'.repeat(64))).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(ledger.prepareMint(MAYA, 1, 90)).rejects.toBeInstanceOf(LedgerUnavailable);
  });

  it.each([
    ['issued without an owner', { ...issued, owner: null }],
    ['issued without an address', { ...issued, uri: null }],
    ['an owner of a number that was not issued', { ...issued, issued: false }],
    ['no ledger sequence', { ...unissued, latestLedger: null }],
  ])('a token answer that contradicts itself is doubt: %s', async (_what, answer) => {
    standIn({ [tokenPath(1)]: answer });
    await expect(ledgerFor(config()).isIssued(1)).rejects.toBeInstanceOf(LedgerUnavailable);
  });

  it('does not check the kind of account', async () => {
    await expect(ledgerFor(config()).accountControl(MAYA)).resolves.toBe('not_checked');
    expect(calls).toEqual([]);
  });
});

describe('simulated ledger: preparing a mint', () => {
  it('makes the canonical bytes, valid on the clock of the stand-in, and sends nothing', async () => {
    standIn({ [collectionPath]: deployed, [tokenPath(1)]: unissued });
    const ledger = ledgerFor(config());
    const prepared = await ledger.prepareMint(MAYA, 1, 90);

    const bytes = Buffer.from(prepared.unsignedXdr, 'base64');
    const { nonce } = JSON.parse(bytes.toString('utf8')) as { nonce: string };
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(bytes.toString('utf8')).toBe(
      `{"v":1,"network":"novapass-simulation","collection":"${COLLECTION}","source":"${ISSUER}","to":"${MAYA}",` +
        `"tokenNumber":1,"minTime":${CLOSED_AT},"maxTime":${CLOSED_AT + 90},"nonce":"${nonce}"}`
    );
    expect(prepared.txHash).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(prepared.maxTime).toEqual(new Date((CLOSED_AT + 90) * 1000));
    expect(prepared.ledgerClosedAt).toEqual(new Date(CLOSED_AT * 1000));
    expect(ledger.describe(prepared.unsignedXdr)).toEqual({
      hash: prepared.txHash,
      collection: COLLECTION,
      source: ISSUER,
      to: MAYA,
      tokenNumber: 1,
      minTime: prepared.ledgerClosedAt,
      maxTime: prepared.maxTime,
    });
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it.each([
    ['years behind', 1_500_000_000],
    ['years ahead of', 4_000_000_000],
  ])('is valid from the close time of the newest ledger, also when its clock is %s this server', async (_what, closedAt) => {
    standIn({ [collectionPath]: deployed, [tokenPath(1)]: { ...unissued, latestLedgerCloseTime: closedAt } });
    const ledger = ledgerFor(config());
    const prepared = await ledger.prepareMint(MAYA, 1, 90);
    const { minTime, maxTime } = JSON.parse(Buffer.from(prepared.unsignedXdr, 'base64').toString('utf8')) as typeof fields;
    expect([minTime, maxTime]).toEqual([closedAt, closedAt + 90]);
    expect(prepared.ledgerClosedAt).toEqual(new Date(closedAt * 1000));
    expect(ledger.describe(prepared.unsignedXdr)).toMatchObject({
      minTime: new Date(closedAt * 1000),
      maxTime: new Date((closedAt + 90) * 1000),
    });
  });

  it('makes a new transaction every time', async () => {
    standIn({ [collectionPath]: deployed, [tokenPath(1)]: unissued });
    const ledger = ledgerFor(config());
    const [first, second] = [await ledger.prepareMint(MAYA, 1, 90), await ledger.prepareMint(MAYA, 1, 90)];
    expect(first.txHash).not.toBe(second.txHash);
  });

  it.each([
    ['already_issued', { [collectionPath]: deployed, [tokenPath(1)]: issued }, 1],
    ['not_issuer', { [collectionPath]: { ...deployed, issuer: MAYA }, [tokenPath(1)]: unissued }, 1],
    ['invalid_number', { [collectionPath]: deployed }, 0],
    ['invalid_number', { [collectionPath]: deployed }, 4_294_967_296],
  ])('is refused as the contract would refuse it: %s', async (code, routes, tokenNumber) => {
    standIn(routes);
    const refused = ledgerFor(config()).prepareMint(MAYA, tokenNumber, 90);
    await expect(refused).rejects.toBeInstanceOf(MintRefused);
    await expect(refused).rejects.toMatchObject({ code });
  });

  it('refuses a destination that is not an account, and a validity without an end', async () => {
    const ledger = ledgerFor(config());
    await expect(ledger.prepareMint('GNOBODY', 1, 90)).rejects.toMatchObject({ code: 'other' });
    await expect(ledger.prepareMint(MAYA, 1, 0)).rejects.toMatchObject({ code: 'other' });
    expect(calls).toEqual([]);
  });

  it('waits when the collection is gone: that is for collection() to say', async () => {
    standIn({ [collectionPath]: { exists: false } });
    await expect(ledgerFor(config()).prepareMint(MAYA, 1, 90)).rejects.toBeInstanceOf(LedgerUnavailable);
  });
});

describe('simulated ledger: describe', () => {
  const { nonce, ...withoutNonce } = fields;

  it('accepts the canonical bytes, and reads both valid times from them', () => {
    expect(ledgerFor(config()).describe(packed.xdr)).toEqual({
      hash: packed.hash,
      collection: COLLECTION,
      source: ISSUER,
      to: MAYA,
      tokenNumber: 1,
      minTime: new Date((CLOSED_AT - 90) * 1000),
      maxTime: new Date(CLOSED_AT * 1000),
    });
  });

  it.each([
    ['nothing', ''],
    ['no JSON', Buffer.from('mint please').toString('base64')],
    ['a list', pack([fields])],
    ['another version', pack({ ...fields, v: 2 })],
    ['another network', pack({ ...fields, network: 'Test SDF Network ; September 2015' })],
    ['a missing key', pack(withoutNonce)],
    ['an extra key', pack({ ...fields, memo: 'hello' })],
    ['another key order', pack({ nonce, ...withoutNonce })],
    ['a number as text', pack({ ...fields, tokenNumber: '1' })],
    ['a number out of range', pack({ ...fields, tokenNumber: 4_294_967_296 })],
    ['no latest valid time', pack({ ...fields, maxTime: 0 })],
    ['no earliest valid time: the earlier form of these bytes', pack({ ...fields, minTime: undefined })],
    ['an earliest valid time of 0', pack({ ...fields, minTime: 0 })],
    ['an earliest valid time that is the latest one', pack({ ...fields, minTime: fields.maxTime })],
    ['an earliest valid time after the latest one', pack({ ...fields, minTime: fields.maxTime + 1 })],
    ['a short nonce', pack({ ...fields, nonce: 'ab' })],
    ['other spacing', Buffer.from(JSON.stringify(fields, null, 1)).toString('base64')],
    ['loose base64', pack(fields) + '\n'],
  ])('throws for %s', (_what, xdr) => {
    expect(() => ledgerFor(config()).describe(xdr)).toThrow(/^not_a_simulated_mint/);
  });
});

describe('simulated ledger: submit', () => {
  /** A prepared mint, and a driver for it. The preparation has made the stand-in known, as it does in the worker. */
  async function prepared(over: Partial<NftConfigOn> = {}) {
    standIn({ [collectionPath]: deployed, [tokenPath(1)]: unissued });
    const mint = await ledgerFor(config()).prepareMint(MAYA, 1, 90);
    calls = [];
    return { mint, ledger: ledgerFor(config(over)) };
  }

  it.each([
    ['PENDING', 'accepted'],
    ['DUPLICATE', 'accepted'],
    ['ERROR', 'rejected'],
    ['TRY_AGAIN_LATER', 'unknown'],
  ])('%s is %s, and exactly the prepared bytes are posted', async (status, result) => {
    const { mint, ledger } = await prepared();
    standIn({ '/tx': { status, hash: mint.txHash } });
    await expect(ledger.submit(mint.unsignedXdr, mint.txHash, inTime())).resolves.toBe(result);
    expect(sent()).toEqual([{ method: 'POST', path: '/tx', body: JSON.stringify({ xdr: mint.unsignedXdr }) }]);
  });

  it('carries the token of the stand-in with a transaction and with nothing else, and no such header without one', async () => {
    const tokenText = 'f'.repeat(64);
    const { mint, ledger } = await prepared({ simToken: tokenText });
    standIn({ '/tx': { status: 'PENDING', hash: mint.txHash }, [collectionPath]: deployed });
    fetchMock.mockClear();
    await expect(ledger.submit(mint.unsignedXdr, mint.txHash, inTime())).resolves.toBe('accepted');
    await ledger.collection();
    await expect(ledgerFor(config()).submit(mint.unsignedXdr, mint.txHash, inTime())).resolves.toBe('accepted');
    const json = { 'content-type': 'application/json' };
    expect(fetchMock.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init.headers])).toEqual([
      ['/tx', { ...json, 'x-pass-nft-sim-token': tokenText }],
      [collectionPath, undefined],
      ['/tx', json],
    ]);
  });

  it('waits for nothing before the request leaves', async () => {
    const { mint, ledger } = await prepared();
    standIn({ '/tx': { status: 'PENDING', hash: mint.txHash } });
    const result = ledger.submit(mint.unsignedXdr, mint.txHash, inTime());
    expect(sent()).toHaveLength(1); // not awaited yet: it left in the same turn as the call itself
    await expect(result).resolves.toBe('accepted');
  });

  it('sends nothing once the wall clock has reached notAfter, to the millisecond', async () => {
    const { mint, ledger } = await prepared();
    standIn({ '/tx': { status: 'PENDING', hash: mint.txHash } });
    const now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const submit = (notAfter: Date) => ledger.submit(mint.unsignedXdr, mint.txHash, { ...inTime(), notAfter });
    for (const notAfter of [new Date(now), new Date(now - 1), new Date(Number.NaN)]) {
      await expect(submit(notAfter)).resolves.toBe('not_sent');
    }
    expect(calls).toEqual([]);
    await expect(submit(new Date(now + 1))).resolves.toBe('accepted');
  });

  it('sends nothing once the clock that never jumps has reached signBefore, to the millisecond', async () => {
    const { mint, ledger } = await prepared();
    standIn({ '/tx': { status: 'PENDING', hash: mint.txHash } });
    const clock = monotonicClock();
    const submit = (signBefore: number) => ledger.submit(mint.unsignedXdr, mint.txHash, { ...inTime(), signBefore });
    const signBefore = clock.now() + 2_000;
    clock.pass(2_000);
    for (const limit of [signBefore, signBefore - 1, Number.NaN]) {
      await expect(submit(limit)).resolves.toBe('not_sent');
    }
    expect(calls).toEqual([]);
    await expect(submit(signBefore + 1)).resolves.toBe('accepted');
  });

  it('has a fee of 0, under every ceiling', async () => {
    const { mint, ledger } = await prepared({ maxFeeStroops: 1 });
    standIn({ '/tx': { status: 'PENDING', hash: mint.txHash } });
    await expect(ledger.submit(mint.unsignedXdr, mint.txHash, inTime())).resolves.toBe('accepted');
  });

  it.each(failures)('%s is unknown, never an exception', async (_what, answer) => {
    const { mint, ledger } = await prepared();
    standIn({ '/tx': answer });
    await expect(ledger.submit(mint.unsignedXdr, mint.txHash, inTime())).resolves.toBe('unknown');
  });

  it('an answer about another transaction is unknown', async () => {
    const { mint, ledger } = await prepared();
    standIn({ '/tx': { status: 'PENDING', hash: 'b'.repeat(64) } });
    await expect(ledger.submit(mint.unsignedXdr, mint.txHash, inTime())).resolves.toBe('unknown');
  });

  it('sends nothing when the hash of the bytes is not the expected one', async () => {
    const { mint, ledger } = await prepared();
    await expect(ledger.submit(mint.unsignedXdr, 'b'.repeat(64), inTime())).resolves.toBe('unknown');
    expect(calls).toEqual([]);
    // The other way round: the expected hash, but the bytes of another mint.
    const { mint: other } = await prepared();
    await expect(ledger.submit(other.unsignedXdr, mint.txHash, inTime())).resolves.toBe('unknown');
    expect(calls).toEqual([]);
  });

  it('sends nothing when signing is switched off', async () => {
    const { mint, ledger } = await prepared({ canSign: false });
    await expect(ledger.submit(mint.unsignedXdr, mint.txHash, inTime())).resolves.toBe('unknown');
    expect(calls).toEqual([]);
  });

  it('sends nothing for another issuer, another collection or unreadable bytes', async () => {
    const { mint } = await prepared();
    const { unsignedXdr, txHash } = mint;
    await expect(ledgerFor(config({ issuer: MAYA })).submit(unsignedXdr, txHash, inTime())).resolves.toBe('unknown');
    await expect(ledgerFor(config({ collection: 'other' })).submit(unsignedXdr, txHash, inTime())).resolves.toBe('unknown');
    await expect(ledgerFor(config()).submit('????', txHash, inTime())).resolves.toBe('unknown');
    expect(calls).toEqual([]);
  });
});

describe('simulated ledger: lookup', () => {
  const hash = 'c'.repeat(64);
  const known = {
    latestLedger: 42,
    latestLedgerClosedAt: new Date(CLOSED_AT * 1000),
    oldestLedgerClosedAt: new Date(OLDEST_AT * 1000),
  };
  /** The transaction's own ledger, older than the newest one. */
  const own = { hash, ledger: 30, closedAt: CLOSED_AT - 12 };
  const applied = { ...known, ledger: 30, closedAt: new Date((CLOSED_AT - 12) * 1000) };

  it.each([
    [{ status: 'SUCCESS', ...own }, { status: 'success', ...applied }],
    [{ status: 'FAILED', code: 'forced', ...own }, { status: 'failed', failureCode: 'forced', ...applied }],
    [{ status: 'FAILED', code: 'Free text, <b>not</b> a code', ...own }, { status: 'failed', ...applied }],
    [{ status: 'NOT_FOUND', hash }, { status: 'not_found', ...known }],
  ])('maps %o, with its own ledger apart from the newest and the oldest one', async (answer, expected) => {
    standIn({ ['/tx/' + hash]: answer });
    await expect(ledgerFor(config()).lookup(hash)).resolves.toEqual(expected);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['the hash of another transaction', { hash: 'd'.repeat(64) }],
    ['no hash', { hash: undefined }],
    ['no ledger', { ledger: undefined }],
    ['no close time', { closedAt: undefined }],
    ['a ledger that has not closed yet', { ledger: 43 }],
    ['a close time after the newest one', { closedAt: CLOSED_AT + 1 }],
  ])('an outcome with %s is doubt, never success and never failure', async (_what, over) => {
    for (const status of ['SUCCESS', 'FAILED']) {
      standIn({ ['/tx/' + hash]: { status, ...own, ...over } });
      const refused = ledgerFor(config()).lookup(hash);
      await expect(refused).rejects.toBeInstanceOf(LedgerUnavailable);
      await expect(refused).rejects.toThrow('tx_identity');
    }
  });

  it.each([
    ['another hash', { hash: 'd'.repeat(64) }],
    ['no hash', { hash: undefined }],
    ['a ledger', { ledger: 30 }],
    ['a close time', { closedAt: CLOSED_AT - 12 }],
    ['a result', { code: 'forced' }],
  ])('"not found" with %s is doubt too: it could end a transaction that can still land', async (_what, over) => {
    standIn({ ['/tx/' + hash]: { status: 'NOT_FOUND', hash, ...over } });
    const refused = ledgerFor(config()).lookup(hash);
    await expect(refused).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(refused).rejects.toThrow('tx_identity');
  });

  const everyStatus = [
    { status: 'SUCCESS', ...own },
    { status: 'FAILED', ...own },
    { status: 'NOT_FOUND', hash },
  ];

  it.each([
    ['missing', undefined],
    ['0', 0],
    ['written as text', String(OLDEST_AT)],
    ['later than the newest one', CLOSED_AT + 1],
  ])('an oldest close time that is %s is doubt, whatever the status', async (_what, oldestLedgerCloseTime) => {
    for (const answer of everyStatus) {
      standIn({ ['/tx/' + hash]: { ...answer, oldestLedgerCloseTime } });
      const refused = ledgerFor(config()).lookup(hash);
      await expect(refused).rejects.toBeInstanceOf(LedgerUnavailable);
      await expect(refused).rejects.toThrow('sim_answer');
    }
  });

  it('the oldest ledger may be the newest one: everything before it is forgotten', async () => {
    standIn({ ['/tx/' + hash]: { status: 'NOT_FOUND', hash, oldestLedgerCloseTime: CLOSED_AT } });
    await expect(ledgerFor(config()).lookup(hash)).resolves.toEqual({
      status: 'not_found',
      ...known,
      oldestLedgerClosedAt: known.latestLedgerClosedAt,
    });
  });

  it('an unknown status, a missing close time or a malformed hash is doubt', async () => {
    const ledger = ledgerFor(config());
    standIn({ ['/tx/' + hash]: { status: 'PENDING', hash } });
    await expect(ledger.lookup(hash)).rejects.toBeInstanceOf(LedgerUnavailable);
    standIn({ ['/tx/' + hash]: { status: 'NOT_FOUND', hash, latestLedgerCloseTime: undefined } });
    await expect(ledger.lookup(hash)).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(ledger.lookup('../health')).rejects.toBeInstanceOf(LedgerUnavailable);
  });
});

/** What this file uses of scripts/pass-nft/sim-ledger.mjs, which has no type declarations. */
interface StandInModule {
  startSimLedger(options: {
    stateFile: string;
    clock: () => number;
    autoClose: boolean;
    controls: boolean;
    token?: string;
  }): Promise<{
    url: string;
    close(): Promise<void>;
  }>;
}

describe('simulated ledger: against the stand-in itself', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-pass-nft-driver-'));
  const file = new URL('../../../../../../scripts/pass-nft/sim-ledger.mjs', import.meta.url).href;
  let files = 0;
  let sim: Awaited<ReturnType<StandInModule['startSimLedger']>>;

  const control = async (path: string, body: Record<string, unknown>) => {
    const res = await fetch(sim.url + '/__sim/' + path, { method: 'POST', body: JSON.stringify(body) });
    expect(res.status).toBe(200);
  };
  const advance = (advanceSeconds: number) => control('clock', { advanceSeconds });
  const ledger = () => ledgerFor(config({ simUrl: sim.url }));
  const at = (seconds: number) => new Date((CLOSED_AT + seconds) * 1000);

  /** An empty ledger with the collection, with the controls these tests use and, when one is given, a token. */
  const start = async (over: { token?: string } = {}) => {
    const { startSimLedger } = (await import(/* @vite-ignore */ file)) as StandInModule;
    files += 1;
    const stateFile = join(dir, 'ledger-' + files + '.json');
    // Its real time stands still at CLOSED_AT: only advance() moves its ledgers.
    sim = await startSimLedger({ stateFile, clock: () => CLOSED_AT * 1000, autoClose: false, controls: true, ...over });
    const { issuer, baseUri, name, symbol } = deployed;
    await control('collections', { collection: COLLECTION, issuer, baseUri, name, symbol });
  };

  beforeEach(async () => {
    vi.unstubAllGlobals(); // the real fetch
    await start();
  });

  afterEach(async () => {
    await sim.close();
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('prepares, sends and confirms, and reports the ledger the mint is in however late it is looked up', async () => {
    const mint = await ledger().prepareMint(MAYA, 1, 90);
    await expect(ledger().submit(mint.unsignedXdr, mint.txHash, inTime())).resolves.toBe('accepted');
    await expect(ledger().lookup(mint.txHash)).resolves.toMatchObject({ status: 'not_found', latestLedgerClosedAt: at(0) });
    await advance(1);
    const issuedIn = (await ledger().lookup(mint.txHash)).latestLedger;
    await advance(100);
    await expect(ledger().lookup(mint.txHash)).resolves.toEqual({
      status: 'success',
      ledger: issuedIn,
      closedAt: at(1),
      latestLedger: issuedIn + 100,
      latestLedgerClosedAt: at(101),
      oldestLedgerClosedAt: at(0),
    });
    await expect(ledger().ownerOf(1)).resolves.toMatchObject({ owner: MAYA });
    await expect(ledger().tokenUri(1)).resolves.toMatchObject({ uri: BASE_URI + '1' });
  });

  it('a stand-in with a token takes a mint from the driver that has it and from no other, and answers every read', async () => {
    await sim.close();
    const tokenText = 'f'.repeat(64);
    await start({ token: tokenText });
    const mint = await ledger().prepareMint(MAYA, 1, 90);
    const submitWith = (token?: string) =>
      ledgerFor(config({ simUrl: sim.url, simToken: token })).submit(mint.unsignedXdr, mint.txHash, inTime());
    for (const token of [undefined, 'e'.repeat(64)]) await expect(submitWith(token)).resolves.toBe('unknown');
    await advance(1);
    await expect(ledger().lookup(mint.txHash)).resolves.toMatchObject({ status: 'not_found' });

    await expect(submitWith(tokenText)).resolves.toBe('accepted');
    await advance(1);
    await expect(ledger().lookup(mint.txHash)).resolves.toMatchObject({ status: 'success' });
  });

  it('a mint that landed in a ledger since forgotten is not found, and the answer says how far back it reaches', async () => {
    const mint = await ledger().prepareMint(MAYA, 1, 90);
    await expect(ledger().submit(mint.unsignedXdr, mint.txHash, inTime())).resolves.toBe('accepted');
    await advance(1);
    await expect(ledger().lookup(mint.txHash)).resolves.toMatchObject({ status: 'success', closedAt: at(1) });

    await advance(100); // past its latest valid time
    const { latestLedger } = await ledger().lookup(mint.txHash);
    await control('forget', { beforeLedger: latestLedger });
    await expect(ledger().lookup(mint.txHash)).resolves.toEqual({
      status: 'not_found',
      latestLedger,
      latestLedgerClosedAt: at(101),
      oldestLedgerClosedAt: at(101), // after the ledger the mint is in, and after all the time it was valid
    });
    await expect(ledger().isIssued(1)).resolves.toMatchObject({ issued: true });
  });

  it.each(['FAILED', 'SUCCESS'])('an answer about another transaction (%s) is doubt, and the next one is right', async (status) => {
    const mint = await ledger().prepareMint(MAYA, 1, 90);
    await control('faults', { next: 'wrong-tx', status });
    await expect(ledger().lookup(mint.txHash)).rejects.toThrow('tx_identity');
    await expect(ledger().lookup(mint.txHash)).resolves.toMatchObject({ status: 'not_found' });
  });

  it('counts the validity on the clock of the stand-in, however far that clock has been moved', async () => {
    const first = await ledger().prepareMint(MAYA, 1, 90);
    expect([first.ledgerClosedAt, first.maxTime]).toEqual([at(0), at(90)]);
    await advance(1_000);
    const later = await ledger().prepareMint(MAYA, 1, 90);
    expect([later.ledgerClosedAt, later.maxTime]).toEqual([at(1_000), at(1_090)]);
    // The first one is over by that clock, the later one is not.
    await expect(ledger().submit(first.unsignedXdr, first.txHash, inTime())).resolves.toBe('rejected');
    await expect(ledger().submit(later.unsignedXdr, later.txHash, inTime())).resolves.toBe('accepted');
  });

  it('a mint that is not valid yet is rejected and not kept, and is taken once a ledger has closed at its earliest time', async () => {
    const bytes = JSON.stringify({ ...fields, minTime: CLOSED_AT + 5, maxTime: CLOSED_AT + 95 });
    const early = { xdr: Buffer.from(bytes).toString('base64'), hash: createHash('sha256').update(bytes).digest('hex') };
    await ledger().ready();
    await advance(4);
    await expect(ledger().submit(early.xdr, early.hash, inTime())).resolves.toBe('rejected');
    await advance(1);
    await expect(ledger().lookup(early.hash)).resolves.toMatchObject({ status: 'not_found', latestLedgerClosedAt: at(5) });
    await expect(ledger().submit(early.xdr, early.hash, inTime())).resolves.toBe('accepted');
    await advance(1);
    await expect(ledger().lookup(early.hash)).resolves.toMatchObject({ status: 'success', closedAt: at(6) });
  });

  it('"not sent" means that nothing arrived: before the stand-in is known, and after the time is up', async () => {
    const arrived = async () => {
      const state = (await (await fetch(sim.url + '/__sim/state')).json()) as { calls: { sends: number } };
      return state.calls.sends;
    };
    // A passphrase of this test alone: the port may be one that an earlier test has already made known.
    const unknown = ledgerFor(config({ simUrl: sim.url, networkPassphrase: 'only in this test' }));
    await control('faults', { next: 'offline' });
    await expect(unknown.ready()).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(unknown.submit(packed.xdr, packed.hash, inTime())).resolves.toBe('not_sent');
    await control('faults', { next: 'clear' });
    await expect(unknown.submit(packed.xdr, packed.hash, inTime())).resolves.toBe('not_sent'); // still not known
    await unknown.ready();
    const submit = (limits: SubmitLimits) => unknown.submit(packed.xdr, packed.hash, limits);
    await expect(submit({ ...inTime(), notAfter: new Date(Date.now()) })).resolves.toBe('not_sent');
    await expect(submit({ ...inTime(), signBefore: performance.now() })).resolves.toBe('not_sent');
    expect(await arrived()).toBe(0);
    await expect(unknown.submit(packed.xdr, packed.hash, inTime())).resolves.toBe('accepted');
    expect(await arrived()).toBe(1);
  });

  it('gives up on a stalled call instead of waiting for it, and the mint may still land', async () => {
    const mint = await ledger().prepareMint(MAYA, 1, 90);
    await control('faults', { next: 'stall', call: 'send' });
    await expect(ledger().submit(mint.unsignedXdr, mint.txHash, inTime())).resolves.toBe('unknown'); // after its 3 seconds
    await control('faults', { next: 'clear' });
    await vi.waitFor(async () => {
      await advance(1);
      await expect(ledger().lookup(mint.txHash)).resolves.toMatchObject({ status: 'success' });
    });
  }, 10_000);

  it('a network reset is a positive "no such collection"', async () => {
    await control('reset', {});
    await expect(ledger().collection()).resolves.toEqual({ exists: false });
    await expect(ledger().isIssued(1)).rejects.toBeInstanceOf(LedgerUnavailable);
  });
});
