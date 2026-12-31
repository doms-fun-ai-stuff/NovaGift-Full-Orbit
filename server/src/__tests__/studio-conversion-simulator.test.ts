import { afterEach, describe, expect, it, vi } from 'vitest';
import { Account, Asset, Keypair, Memo, Operation, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import { NETWORK, XLM, config } from './helpers/conversion-sim.js';
import { memoryDb } from './helpers/deposit-attempt-sim.js';
import { prepareDeposit, reconcileProject } from '../lib/deposit-attempt.js';
import { confirmConversion, ownerFunding, prepareConversion, quoteConversion } from '../lib/studio-conversion.js';
// @ts-expect-error The rig publishes this JavaScript fixture without declarations.
import { conversionFixture } from '../../../scripts/rig/lib/conversion-fixture.mjs';

// Funding from USDC against the repository's own simulated Horizon: the simulator's engine behind the
// simulator's request handler (lib/conversion-fixture.mjs), in process. Nothing of the ledger is
// substituted here: the server reads through the reader and the fetch it uses in production, and
// every answer it relies on (health, the account with its ledger, the price, the fee, the
// transaction's record and its operations, the history, a ledger's close time) is the simulator's
// own. The database is the in-memory stand-in; studio-conversion-simulator.db.test.ts runs the same
// path on PostgreSQL.

interface Fixture {
  base: string;
  host: Keypair;
  distribution: Keypair;
  issuer: string;
  ledger: {
    submit(envelope: string): { kind: string; code?: string; record?: { successful: boolean; ledger: number; hash: string } };
    account(address: string): { sequence: string; ledger: number } | null;
    latest: { sequence: number; closedAt: string };
  };
  request(path: string, init?: { method?: string; body?: unknown }): Promise<Response>;
  control(name: string, body?: unknown): Promise<Record<string, any>>;
  dispose(): void;
}

let open: Fixture | null = null;
afterEach(() => {
  open?.dispose();
  open = null;
});

/** A draft that needs 6 XLM, owned by the simulator's host (100 XLM, 250 USDC), at 1 XLM = 0.2 USDC. */
function world() {
  const time = { now: Math.floor(Date.now() / 1000) * 1000 };
  const f: Fixture = conversionFixture({ now: () => time.now });
  open = f;
  const owner = f.host.publicKey();
  // The server's settings name this simulator: its address, its issuer, and the account the project is paid to.
  config.USDC_ISSUER = f.issuer;
  config.HORIZON_URL = f.base;
  vi.stubEnv('HORIZON_URL', f.base);
  vi.stubEnv('SIM_ASSETS_URL', f.base + '/__sim/assets');
  vi.stubEnv('USDC_ISSUER', f.issuer);
  vi.stubEnv('DISTRIBUTION_SECRET', f.distribution.secret());
  /** Every request the server makes, in order: they all go to the simulator's own handler. */
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: { method?: string }) => {
    const url = String(input);
    expect(url.startsWith(f.base + '/')).toBe(true);
    expect(init?.method ?? 'GET').toBe('GET'); // the server never submits anything
    asked.push(url.slice(f.base.length));
    return f.request(url);
  }));
  const db = memoryDb();
  const project = db.seedProject({ ownerWallet: owner, createdAt: new Date(time.now - 60_000) });
  const deps = () => ({ db: db.client, clock: () => time.now, lookIntervalMs: 0, heldLookupIntervalMs: 0 });
  const scope = () => {
    const raw = db.raw();
    return {
      project: structuredClone(raw.projects.find((p) => p.id === project.projectId)) as never,
      event: structuredClone(raw.events.find((e) => e.id === project.eventId)) as never,
      wallet: owner,
    };
  };
  const projectScope = () => ({
    project: { id: project.projectId, ownerWallet: owner, createdAt: project.createdAt }, eventId: project.eventId, distributionAddress: f.distribution.publicKey(),
  });
  const quote = (key = 'quote-key-0001', expectedDueAtomic = XLM(6)) =>
    quoteConversion({ ...scope(), key, body: { expectedDueAtomic: expectedDueAtomic.toString(), sourceAsset: { code: 'USDC', issuer: f.issuer } } }, deps());
  const prepare = (attemptId: string, key = 'window-A-key') => prepareConversion({ ...scope(), attemptId, key, body: {} }, deps());
  const confirm = (attemptId: string, key?: string) => confirmConversion({ ...scope(), attemptId, key, body: {} }, deps());
  const depositPrepare = (key = 'window-A-key', expectedDueAtomic = XLM(6)) => prepareDeposit({ ...projectScope(), idempotencyKey: key, expectedDueAtomic }, deps());
  const check = (key?: string) => reconcileProject({ ...projectScope(), idempotencyKey: key }, deps());
  const funding = () => {
    const s = scope();
    return ownerFunding(db.client, s.project, s.event, owner) as Promise<Record<string, any>>;
  };
  /** The wallet signs and submits; the simulated ledger checks signature, sequence, time limit, fee and balances. */
  const submit = (xdrText: string) => {
    const tx = TransactionBuilder.fromXDR(xdrText, NETWORK) as Transaction;
    tx.sign(f.host);
    return f.ledger.submit(tx.toEnvelope().toXDR('base64'));
  };
  /** A payment the owner makes on their own, outside the app. */
  const payOutside = (to: string, xlm: string, memo?: string) => {
    const builder = new TransactionBuilder(new Account(owner, f.ledger.account(owner)!.sequence), { fee: '100', networkPassphrase: NETWORK })
      .addOperation(Operation.payment({ destination: to, asset: Asset.native(), amount: xlm }))
      .setTimebounds(0, Math.floor(time.now / 1000) + 60);
    if (memo) builder.addMemo(Memo.text(memo));
    const tx = builder.build();
    tx.sign(f.host);
    const outcome = f.ledger.submit(tx.toEnvelope().toXDR('base64'));
    expect(outcome.kind).toBe('included');
    return outcome.record!;
  };
  const since = () => asked.splice(0, asked.length);
  const paths = (list: string[]) => list.filter((path) => path.startsWith('/paths/')).length;
  const history = (list: string[]) => list.filter((path) => path.startsWith('/accounts/' + owner + '/transactions')).length;
  return { f, db, project, owner, time, asked, since, paths, history, quote, prepare, confirm, depositPrepare, check, funding, submit, payOutside };
}

/** A quote that succeeds, and a conversion prepared from it. */
async function prepared(w: ReturnType<typeof world>) {
  const quote = await w.quote();
  expect([quote.status, quote.body.error]).toEqual([201, undefined]);
  const attempt = quote.body.attempt as Record<string, any>;
  const answer = await w.prepare(attempt.id);
  expect([answer.status, answer.body.error]).toEqual([200, undefined]);
  return { attempt, body: answer.body as Record<string, any> };
}

describe("funding from USDC against the repository's simulated Horizon, through the real reader", () => {
  it('the simulator answers as the server expects it: health, the account with its ledger, the fee and one price', async () => {
    const w = world();
    const quote = await w.quote();
    expect([quote.status, quote.body.error]).toEqual([201, undefined]);
    const attempt = quote.body.attempt as Record<string, any>;
    // 6 XLM at 0.2 USDC each, plus 50 basis points; both fees are the simulator's base fee.
    expect(attempt).toMatchObject({
      state: 'QUOTED', sourceAsset: { code: 'USDC', issuer: w.f.issuer }, destAtomic: '60000000', estimatedSourceAtomic: '12000000', sendMaxAtomic: '12060000',
      networkFeeAtomic: '100', depositNetworkFeeAtomic: '100',
    });
    const asked = w.since();
    expect(asked[0]).toBe('/health');
    expect(asked[1]).toBe('/accounts/' + w.owner); // the account before the history
    expect(asked.filter((path) => path === '/health').length).toBe(1);
    expect(asked.filter((path) => path === '/fee_stats').length).toBe(1);
    expect(w.paths(asked)).toBe(1);
    expect(asked.find((path) => path.startsWith('/paths/'))).toBe(
      '/paths/strict-receive?source_assets=USDC%3A' + w.f.issuer + '&destination_amount=6.0000000&destination_asset_type=native');
    expect((await w.f.control('path-requests')).counts['strict-receive']).toBe(1);
    // The pair for the skip: the account's sequence number, and 0 ("never skip"). The fixture writes this account
    // straight into the ledger, so its history has no record to show how far the look read. (With a record the
    // ledger its answer named is stored: see the last_modified_ledger test below.)
    const [conversion] = w.db.conversions();
    expect([conversion.lookSequence, conversion.lookLedger]).toEqual([41n, 0]);
    // The funding block names this simulator and nothing else.
    expect((await w.funding()).conversion).toMatchObject({
      enabled: true, eligible: true, network: { passphrase: NETWORK, horizonUrl: w.f.base }, sourceAsset: { code: 'USDC', issuer: w.f.issuer },
    });
  });

  it('both approvals: the conversion the simulator applies is settled from its own record and operation, the deposit after it credits the event once, and the conversion is COMPLETE', async () => {
    const w = world();
    const { attempt, body } = await prepared(w);
    w.since();
    const usdcBefore = BigInt((await (await w.f.request('/accounts/' + w.owner)).json()).balances.find((b: any) => b.asset_code === 'USDC').balance.replace('.', ''));

    const converted = w.submit(body.xdr);
    expect([converted.kind, converted.record?.successful, converted.record?.hash]).toEqual(['included', true, body.attempt.txHash]);
    const confirmed = await w.confirm(attempt.id, 'window-A-key');
    expect(confirmed.body.attempt).toMatchObject({
      state: 'CONVERTED', actualSourceAtomic: '12000000', feeChargedAtomic: '100', ledger: converted.record!.ledger, failureCode: null,
    });
    // One lookup of the hash, then its one operation: what was actually spent.
    expect(w.since()).toEqual(['/transactions/' + body.attempt.txHash, '/transactions/' + body.attempt.txHash + '/operations']);
    const usdcAfter = BigInt((await (await w.f.request('/accounts/' + w.owner)).json()).balances.find((b: any) => b.asset_code === 'USDC').balance.replace('.', ''));
    expect(usdcBefore - usdcAfter).toBe(12_000_000n); // the simulator took exactly what the server recorded
    expect([w.db.deposits().length, w.db.event(w.project.eventId).fundedAtomic]).toEqual([0, 0n]); // a conversion never credits

    // The second approval is the ordinary deposit. The simulated ledger accepts it; the look records it.
    w.time.now += 10_000;
    const deposit = await w.depositPrepare('window-A-key');
    expect([deposit.status, (deposit.body.attempt as Record<string, any>).route]).toEqual([200, 'USDC']);
    const paid = w.submit(deposit.body.xdr as string);
    expect([paid.kind, paid.record?.successful]).toEqual(['included', true]);
    w.time.now += 10_000;
    const checked = await w.check('window-A-key');
    expect([checked.status, checked.body.recorded, checked.body.attempt]).toEqual([200, 1, null]);
    expect(w.db.deposits().map((d) => [d.txHash, d.amountAtomic])).toEqual([[paid.record!.hash, XLM(6)]]);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
    expect(w.db.attempts().map((a) => [a.kind, a.state])).toEqual([['CONVERSION', 'VERIFIED'], ['DEPOSIT', 'VERIFIED']]);
    expect(w.db.conversions()[0].state).toBe('COMPLETE');
    // One price request in the whole flow, and each transaction submitted once.
    expect((await w.f.control('path-requests')).counts['strict-receive']).toBe(1);
    expect(Object.values((await w.f.control('submissions')).counts)).toEqual([1, 1]);
  });

  it('a landed conversion in the owner\'s history is never credited, whoever looks: a quote, Check again or a deposit\'s prepare; also with the project\'s memo on it, or paid to the project\'s own destination', async () => {
    // What keeps this true is the deposit rule itself (verifyDeposit, lib/funding.ts): one plain payment and
    // nothing else, so a path payment is refused for its shape before its memo or destination is read. The
    // pin on imports in studio-conversion.test.ts cannot show that: a quote's look does record deposits.
    const w = world();
    const convert = (destination: string, memo?: string) => {
      const builder = new TransactionBuilder(new Account(w.owner, w.f.ledger.account(w.owner)!.sequence), { fee: '100', networkPassphrase: NETWORK })
        .addOperation(Operation.pathPaymentStrictReceive({
          sendAsset: new Asset('USDC', w.f.issuer), sendMax: '1.2060000', destination, destAsset: Asset.native(), destAmount: '6.0000000', path: [],
        }))
        .setTimebounds(0, Math.floor(w.time.now / 1000) + 60);
      if (memo) builder.addMemo(Memo.text(memo));
      const tx = builder.build();
      tx.sign(w.f.host);
      const outcome = w.f.ledger.submit(tx.toEnvelope().toXDR('base64'));
      expect([outcome.kind, outcome.record?.successful]).toEqual(['included', true]);
      return outcome.record!.hash;
    };
    const uncredited = async () => {
      const funding = await w.funding();
      expect([w.db.deposits(), w.db.event(w.project.eventId).fundedAtomic, funding.fundedAtomic, funding.shortfallAtomic]).toEqual([[], 0n, '0', '60000000']);
    };
    const landed = [
      convert(w.owner), // as the app builds it: to the owner, no memo
      convert(w.owner, w.project.memo), // the same with the project's deposit memo
      convert(w.f.distribution.publicKey(), w.project.memo), // XLM that does reach the project's destination, by path payment
    ];

    // Check again reads the whole history, all three in it, and records none.
    w.since();
    const checked = await w.check();
    expect([checked.status, checked.body.recorded]).toEqual([200, 0]);
    expect(w.history(w.since())).toBeGreaterThan(0);
    const listed = (await (await w.f.request('/accounts/' + w.owner + '/transactions?order=desc&limit=10')).json())._embedded.records.map((t: any) => t.hash);
    expect(landed.every((hash) => listed.includes(hash))).toBe(true);
    await uncredited();

    // The app's own conversion lands too; then a quote's look, and a deposit's prepare, over the same history.
    w.time.now += 10_000;
    const { attempt, body } = await prepared(w);
    await uncredited();
    expect(w.submit(body.xdr).record?.successful).toBe(true);
    expect((await w.confirm(attempt.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'CONVERTED' });
    await uncredited();
    w.time.now += 10_000;
    const again = await w.quote('quote-key-0002');
    expect([again.status, again.body.error]).toEqual([409, 'conversion_awaiting_deposit']);
    await uncredited();
    const deposit = await w.depositPrepare('window-A-key');
    // The whole amount is still due: nothing that landed was taken for a deposit.
    expect([deposit.status, (deposit.body.attempt as Record<string, any>).amountAtomic]).toEqual([200, '60000000']);
    await uncredited();
  });

  it('the skip at prepare rests on the simulator\'s own account answers: equal sequence and a ledger not behind, no history read; a payment in between, a look', async () => {
    const equal = world();
    equal.payOutside(equal.f.distribution.publicKey(), '1.0000000'); // a record in the history, so that the quote's look can show how far it read
    const first = await equal.quote();
    equal.since();
    expect((await equal.prepare((first.body.attempt as Record<string, any>).id)).status).toBe(200);
    const read = equal.since();
    expect(read).toEqual(['/health', '/accounts/' + equal.owner]);

    // The owner pays the project by hand after the quote: the sequence number is higher, so prepare looks,
    // finds the deposit, records it once, and releases nothing.
    const higher = world();
    const second = await higher.quote();
    const byHand = higher.payOutside(higher.f.distribution.publicKey(), '6.0000000', higher.project.memo);
    higher.since();
    const answer = await higher.prepare((second.body.attempt as Record<string, any>).id);
    expect([answer.status, answer.body.error, answer.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(higher.history(higher.since())).toBeGreaterThan(0);
    expect(higher.db.deposits().map((d) => d.txHash)).toEqual([byHand.hash]);
    expect(higher.db.attempts().length).toBe(0);
  });

  it('the account\'s last_modified_ledger is honoured: the pair is stored for the skip when the history that was read reaches it', async () => {
    const w = world();
    // An unrelated payment by the owner before the quote: the account last changed in that ledger, and the
    // simulator's history lists it.
    const earlier = w.payOutside(w.f.distribution.publicKey(), '1.0000000');
    const account = await (await w.f.request('/accounts/' + w.owner)).json();
    expect(account.last_modified_ledger).toBe(earlier.ledger);
    expect((await w.quote()).status).toBe(201);
    const [conversion] = w.db.conversions();
    expect([conversion.lookSequence, conversion.lookLedger]).toEqual([BigInt(account.sequence), w.f.ledger.latest.sequence]);
    expect(BigInt(w.db.cursor(w.project.eventId)!) >> 32n).toBeGreaterThanOrEqual(BigInt(earlier.ledger));
  });

  it('a conversion that was never signed is over only when the simulator closes a ledger more than 5 seconds after its limit: an idle close ends it', async () => {
    const w = world();
    const { attempt, body } = await prepared(w);
    const limit = Date.parse(body.attempt.validUntil);
    const states = () => [w.db.attempts().map((a) => a.state), w.db.conversions()[0].state];

    // The server's clock is past the limit and its margin; the ledger has not closed since. Nothing is proven.
    w.time.now = limit + 5_000;
    const tickAtEdge = await w.f.control('tick', {});
    expect([tickAtEdge.simulated, tickAtEdge.released, tickAtEdge.ledger.sequence]).toEqual([true, false, w.f.ledger.latest.sequence]);
    w.time.now = limit + 60_000;
    expect((await w.confirm(attempt.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'PREPARED' });
    expect(states()).toEqual([['PREPARED'], 'PREPARED']); // a ledger closed exactly 5 seconds after the limit proves nothing

    // The next idle close, one second later on the ledger: over.
    w.time.now = limit + 6_000;
    const tick = await w.f.control('tick', {});
    expect([tick.released, Date.parse(tick.ledger.closed_at)]).toEqual([false, limit + 6_000]);
    w.time.now = limit + 60_000;
    w.since();
    const over = await w.confirm(attempt.id, 'window-A-key');
    expect(over.body.attempt).toMatchObject({ state: 'EXPIRED', txHash: body.attempt.txHash });
    expect(states()).toEqual([['EXPIRED'], 'EXPIRED']);
    // The proof's three reads: the hash, the account with the ledger its answer names, and that ledger.
    expect(w.since()).toEqual(['/transactions/' + body.attempt.txHash, '/accounts/' + w.owner, '/ledgers/' + tick.ledger.sequence]);
    // And the simulated ledger refuses that transaction too.
    expect(w.submit(body.xdr)).toMatchObject({ kind: 'rejected', code: 'tx_too_late' });
  });

  it('a conversion over its maximum fails on the simulator with op_over_source_max: FAILED with its fee, under Horizon\'s own name, and nothing is credited', async () => {
    const w = world();
    const { attempt, body } = await prepared(w);
    await w.f.control('market', { usdcPerXlm: '0.3' }); // the price moved above the allowance after the quote
    const failed = w.submit(body.xdr);
    expect([failed.kind, failed.record?.successful]).toEqual(['included', false]);
    const record = await (await w.f.request('/transactions/' + body.attempt.txHash)).json();
    expect(record.successful).toBe(false);
    const confirmed = await w.confirm(attempt.id, 'window-A-key');
    expect(confirmed.body.attempt).toMatchObject({ state: 'FAILED', failureCode: 'op_over_source_max', feeChargedAtomic: '100', actualSourceAtomic: null, ledger: failed.record!.ledger });
    expect(w.db.attempts().map((a) => [a.kind, a.state, a.feeChargedAtomic, a.resultCode])).toEqual([['CONVERSION', 'FAILED', 100n, 'op_over_source_max']]);
    expect([w.db.deposits().length, w.db.event(w.project.eventId).fundedAtomic]).toEqual([0, 0n]);
  });

  it('a wallet the simulator would refuse is refused before any price: a frozen USDC line, and too little USDC for the cap', async () => {
    const frozen = world();
    await frozen.f.control('trustline', { account: frozen.owner, frozen: true });
    const refused = await frozen.quote();
    expect([refused.status, refused.body.error]).toEqual([422, 'not_authorized']);
    expect(frozen.paths(frozen.since())).toBe(0);

    const dear = world();
    await dear.f.control('market', { usdcPerXlm: '50' }); // 6 XLM would cost 300 USDC; the host holds 250
    const short = await dear.quote();
    expect([short.status, short.body.error, short.body.neededAtomic]).toEqual([422, 'insufficient_usdc', '3015000000']);
  });
});
