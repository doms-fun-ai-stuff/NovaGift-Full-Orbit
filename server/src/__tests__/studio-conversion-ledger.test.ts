import { describe, expect, it } from 'vitest';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { CIRCLE_TESTNET_USDC, ConversionError, ConversionUnverifiable, bestSource, capFor, decodeConversion, poolSource } from '../lib/studio-conversion-ledger.js';
import { ledgerTransaction } from '../lib/deposit-history.js';
import { HorizonUnavailableError } from '../lib/funding.js';
// @ts-expect-error The rig publishes this JavaScript simulator without declarations.
import { SIM_OPERATION_RESULTS } from '../../../scripts/rig/sim-horizon.mjs';

// What a conversion's ledger record means (decodeConversion), on records made here by hand. A conversion
// that failed is reported under Horizon's own name for its result (result_codes.operations), the name the
// repository's simulator answers with too: its table of names is the reference here.

const owner = Keypair.random().publicKey();
const issuer = Keypair.random().publicKey();
const terms = { ownerWallet: owner, issuer, destAtomic: 60_000_000n, sendMaxAtomic: 12_060_000n, networkFeeAtomic: 100n, network: Networks.TESTNET };
const tx = new TransactionBuilder(new Account(owner, '41'), { fee: '100', networkPassphrase: Networks.TESTNET })
  .setTimebounds(0, 2_000_000_000)
  .addOperation(Operation.pathPaymentStrictReceive({ source: owner, destination: owner, sendAsset: new Asset('USDC', issuer), sendMax: '1.2060000', destAsset: Asset.native(), destAmount: '6.0000000', path: [] }))
  .build();
const txHash = tx.hash().toString('hex');

/** The record of that transaction with a given result of its one operation. */
function record(result: xdr.PathPaymentStrictReceiveResult, successful: boolean, fields: Record<string, unknown> = {}) {
  const results = [xdr.OperationResult.opInner(xdr.OperationResultTr.pathPaymentStrictReceive(result))];
  const resultXdr = new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString('100'),
    result: successful ? xdr.TransactionResultResult.txSuccess(results) : xdr.TransactionResultResult.txFailed(results),
    ext: new xdr.TransactionResultExt(0),
  }).toXDR('base64');
  return ledgerTransaction({ hash: txHash, successful, ledger: 77, envelope_xdr: tx.toXDR(), fee_charged: '100', result_xdr: resultXdr, ...fields }, Networks.TESTNET);
}
const success = (delivered: { destination?: string; asset?: Asset; amount?: string } = {}) =>
  xdr.PathPaymentStrictReceiveResult.pathPaymentStrictReceiveSuccess(new xdr.PathPaymentStrictReceiveResultSuccess({
    offers: [],
    last: new xdr.SimplePaymentResult({
      destination: Keypair.fromPublicKey(delivered.destination ?? owner).xdrAccountId(),
      asset: (delivered.asset ?? Asset.native()).toXDRObject(),
      amount: xdr.Int64.fromString(delivered.amount ?? '60000000'),
    }),
  }));
const operation = (fields: Record<string, unknown> = {}) => ({ _embedded: { records: [{
  type: 'path_payment_strict_receive', transaction_hash: txHash, transaction_successful: true, source_account: owner, from: owner, to: owner, asset_type: 'native',
  amount: '6.0000000', source_max: '1.2060000', source_amount: '1.2000000', source_asset_type: 'credit_alphanum4', source_asset_code: 'USDC', source_asset_issuer: issuer, path: [], ...fields,
}] } });

describe('decodeConversion', () => {
  it('names every way a conversion can fail as Horizon and the simulator name it', () => {
    const table = SIM_OPERATION_RESULTS.path_payment_strict_receive[2] as Record<string, string>;
    const failures = Object.entries(table).filter(([code]) => code !== 'op_success');
    expect(failures.length).toBe(12);
    expect(failures.map(([code]) => code)).toContain('op_over_source_max');
    for (const [horizonName, xdrName] of failures) {
      // One result carries a value: "no issuer" names the asset whose issuer is missing.
      const make = (xdr.PathPaymentStrictReceiveResult as unknown as Record<string, (value?: unknown) => xdr.PathPaymentStrictReceiveResult>)[xdrName];
      const result = xdrName.endsWith('NoIssuer') ? make(new Asset('USDC', issuer).toXDRObject()) : make();
      expect([horizonName, decodeConversion(record(result, false), null, { ...terms, txHash })])
        .toEqual([horizonName, { state: 'FAILED', ledger: 77, feeChargedAtomic: 100n, failureCode: horizonName }]);
    }
  });

  it('reads a conversion that succeeded from its result and its one operation', () => {
    expect(decodeConversion(record(success(), true), operation(), { ...terms, txHash }))
      .toEqual({ state: 'CONVERTED', ledger: 77, feeChargedAtomic: 100n, actualSourceAtomic: 12_000_000n });
  });

  it('tells a record that is not the conversion that was released (for good) from an answer that could not be read (for now)', () => {
    const decode = (transaction: ReturnType<typeof record>, operations: unknown) => () => decodeConversion(transaction, operations, { ...terms, txHash });
    // On the ledger, and not what was released: trying again will not change it.
    for (const wrong of [
      decode(record(success(), true), operation({ source_amount: '1.2060001' })), // more than the maximum
      decode(record(success(), true), operation({ amount: '5.9999999' })),
      decode(record(success(), true), operation({ source_max: '1.2060001' })), // another maximum than the one approved
      decode(record(success(), true), operation({ transaction_hash: 'e'.repeat(64) })), // another transaction's operation
      decode(record(success({ amount: '59999999' }), true), operation()), // the result delivered less, whatever the operation says
      decode(record(success({ destination: issuer }), true), operation()), // or to another wallet
      decode(record(success({ asset: new Asset('USDC', issuer) }), true), operation()), // or another asset
      decode(record(success(), true), operation({ source_amount: '0.0000000' })), // nothing spent
      decode(record(success(), true), operation({ path: [{ asset_type: 'credit_alphanum4', asset_code: 'EURC', asset_issuer: issuer }] })), // through another asset
      decode(record(success(), true), operation({ to: issuer })),
      decode(record(success(), true), operation({ from: issuer })),
      decode(record(success(), true), operation({ type: 'path_payment_strict_send' })),
      decode(record(success(), true), operation({ source_asset_issuer: owner })),
      decode(record(success(), true), operation({ source_asset_code: 'EURC' })), // another asset of the same issuer was spent
      decode(record(success(), true), { _embedded: { records: [] } }),
      decode(record(success(), false), null), // a flag its own result contradicts
      decode(record(xdr.PathPaymentStrictReceiveResult.pathPaymentStrictReceiveOverSendmax(), true), operation()),
      () => decodeConversion(record(success(), true), operation(), { ...terms, txHash, destAtomic: 60_000_001n }),
    ]) {
      expect(wrong).toThrow(ConversionUnverifiable);
    }
    // No usable answer: a record without its fee or its result, or no operations answer at all.
    for (const unread of [
      decode(record(success(), true, { fee_charged: undefined }), operation()),
      decode(record(success(), true, { result_xdr: undefined }), operation()),
      decode(record(success(), true), null),
      decode(record(success(), true), { not: 'a collection' }),
    ]) {
      expect(unread).toThrow(HorizonUnavailableError);
    }
  });
});

describe('bestSource', () => {
  it('takes the cheapest direct route that delivers exactly the amount due: a cheaper one for another amount is no price for it', () => {
    const route = (source: string, destination: string) => ({
      source_asset_type: 'credit_alphanum4', source_asset_code: 'USDC', source_asset_issuer: issuer, source_amount: source, path: [],
      destination_asset_type: 'native', destination_amount: destination,
    });
    expect(bestSource([route('2.1000000', '6.0000000'), route('1.0000000', '5.0000000'), route('2.0000000', '6.0000000'), route('0.5000000', '6.0000001')], issuer, 60_000_000n)).toBe(20_000_000n);
    expect(() => bestSource([route('1.0000000', '5.0000000')], issuer, 60_000_000n)).toThrow('no_route');
  });
});

// Horizon Testnet's own answers of 28 December 2026, 9:01 PM Toronto, as they came: five routes from USDC into exactly 6 XLM, none of
// them direct, and the pool of XLM and that USDC, which would have done it all the same.
const answer = (name: string) => (JSON.parse(readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8')) as { _embedded: { records: Record<string, unknown>[] } })._embedded.records;
const LISTED = answer('testnet-paths-without-the-direct-one.json');
const [POOL] = answer('testnet-pool-xlm-usdc.json');

describe('poolSource: the direct route that Horizon does not list', () => {
  const due = 60_000_000n;
  const code = (work: () => unknown) => {
    try {
      return work();
    } catch (error) {
      return error instanceof ConversionError ? error.code : error instanceof HorizonUnavailableError ? 'no answer' : error;
    }
  };

  it('on the real answers: the list holds five detours and no direct route, and the pool gives exactly 6 XLM for 9.4559159 USDC', () => {
    expect([LISTED.length, LISTED.every((one) => (one.path as unknown[]).length > 0)]).toEqual([5, true]);
    expect(code(() => bestSource(LISTED, CIRCLE_TESTNET_USDC, due))).toBe('no_route');
    const direct = { ...LISTED[0], source_amount: '9.0000000', path: [] };
    expect(bestSource([...LISTED, direct], CIRCLE_TESTNET_USDC, due)).toBe(90_000_000n); // among detours that are cheaper
    expect(poolSource([POOL], CIRCLE_TESTNET_USDC, due)).toBe(94_559_159n);
  });

  it("is the ledger's own rule, to the last unit: one unit of USDC less would buy less than 6 XLM, and the other way it gives what Horizon answered", () => {
    const [xlm, usdc] = (POOL.reserves as { amount: string }[]).map(({ amount }) => BigInt(amount.replace('.', '')));
    // What the pool gives for an amount sent, rounded down: stellar-core's rule for the exact amount sent.
    const gives = (sent: bigint, into: bigint, from: bigint) => (9_970n * from * sent) / (10_000n * into + 9_970n * sent);
    expect(gives(94_559_159n, usdc, xlm)).toBeGreaterThanOrEqual(due);
    expect(gives(94_559_158n, usdc, xlm)).toBeLessThan(due);
    expect(gives(30_000_000n, xlm, usdc)).toBe(46_996_322n); // Horizon's /paths/strict-send for 3 XLM, twenty seconds earlier: 4.6996322 USDC, directly
  });

  it('no such pool, and one that holds too little, are no route', () => {
    const holding = (xlm: string, usdc: string) => [{ ...POOL, reserves: [{ asset: 'native', amount: xlm }, { asset: 'USDC:' + CIRCLE_TESTNET_USDC, amount: usdc }] }];
    for (const records of [[], holding('0.0000000', '5.0000000'), holding('5.0000000', '0.0000000'), holding('6.0000000', '100.0000000'), holding('5.9999999', '100.0000000')]) {
      expect(code(() => poolSource(records, CIRCLE_TESTNET_USDC, due))).toBe('no_route');
    }
    // One stroop more than is asked for is a pool that can do it, at a price that nobody would pay: the maximum decides.
    expect(poolSource(holding('6.0000001', '1.0000000'), CIRCLE_TESTNET_USDC, due)).toBe(601_805_416_248_747n);
    // The payment has to fit into the pool beside what it holds: an amount on the ledger ends at 9223372036854775807. The largest
    // price that fits, and one unit more in the pool.
    const [largest, room] = [840_781_407_188_220_220n, 9_223_372_036_854_775_807n - 8_382_590_629_666_555_587n];
    expect(poolSource(holding('66.0000000', '838259062966.6555587'), CIRCLE_TESTNET_USDC, due)).toBe(largest);
    expect(largest).toBe(room);
    expect(code(() => poolSource(holding('66.0000000', '838259062966.6555588'), CIRCLE_TESTNET_USDC, due))).toBe('no_route');
    expect(code(() => poolSource(holding('6.0000001', '900000000000.0000000'), CIRCLE_TESTNET_USDC, due))).toBe('no_route');
    // A price that comes out even is not rounded: 6 of 12 XLM against 0.997 USDC cost exactly 1 USDC.
    expect(poolSource(holding('12.0000000', '0.9970000'), CIRCLE_TESTNET_USDC, due)).toBe(10_000_000n);
    expect(code(() => poolSource([POOL], CIRCLE_TESTNET_USDC, 0n))).toBe('no_route');
    // The order of the two in the answer is Horizon's business.
    expect(poolSource([{ ...POOL, reserves: [...(POOL.reserves as unknown[])].reverse() }], CIRCLE_TESTNET_USDC, due)).toBe(94_559_159n);
  });

  it('anything else than exactly that pool says nothing about a price, and is no "no route"', () => {
    const [xlm, usdc] = POOL.reserves as { asset: string; amount: string }[];
    for (const records of [
      [POOL, POOL],
      [{ ...POOL, fee_bp: 100 }],
      [{ ...POOL, type: 'stable' }],
      [{ ...POOL, reserves: [xlm] }],
      [{ ...POOL, reserves: [xlm, usdc, usdc] }],
      [{ ...POOL, reserves: [xlm, xlm] }],
      [{ ...POOL, reserves: [xlm, { ...usdc, asset: 'USDC:' + issuer }] }], // another issuer's
      [{ ...POOL, reserves: [xlm, { ...usdc, amount: '-1.0000000' }] }],
      [{ ...POOL, reserves: [xlm, { ...usdc, amount: '1e9' }] }],
      [{ ...POOL, reserves: [xlm, { asset: usdc.asset }] }],
      [null],
      [{}],
    ]) {
      expect(code(() => poolSource(records, CIRCLE_TESTNET_USDC, due)), JSON.stringify(records)?.slice(0, 80)).toBe('no answer');
    }
  });
});

describe('capFor', () => {
  it('never exceeds what a Stellar amount can hold: a cap past it is no route, one that just fits is a cap', () => {
    const most = 9_223_372_036_854_775_807n;
    expect(capFor(most, 0)).toBe(most);
    expect(() => capFor(most, 1)).toThrow(ConversionError);
    expect(() => capFor(most, 1)).toThrow('no_route');
  });
});
