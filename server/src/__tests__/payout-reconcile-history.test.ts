import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { Account, Asset, Keypair, Memo, MuxedAccount, Networks, Operation, TransactionBuilder, xdr, type Transaction } from '@stellar/stellar-sdk';

// The real reconcilePayout, with Horizon faked at the fetch level (the module reads Horizon
// with fetch; the loopback address is never contacted). Our payout is signed at sequence 101 from a throwaway source account.
vi.hoisted(() => {
  process.env.HORIZON_URL = 'http://127.0.0.1:9';
});

const HORIZON = 'http://127.0.0.1:9';
const source = Keypair.random();
const tx = new TransactionBuilder(new Account(source.publicKey(), '100'), { fee: '100', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '3' }))
  .setTimeout(180)
  .build();
tx.sign(source);
const OURS = tx.hash().toString('hex');

/** A transaction sent by the source account, as Horizon lists it. */
const record = (sequence: number, hash = sequence.toString(16).padStart(64, 'f')) => ({
  hash,
  successful: true,
  source_account: source.publicKey(),
  source_account_sequence: String(sequence),
  paging_token: 'pt' + sequence,
});

/**
 * Horizon for one reconcile: our hash is unknown (404), the account's sequence
 * is past ours, and the history listing holds exactly these records, newest first.
 */
function fakeHorizon(records: ReturnType<typeof record>[]) {
  const seen: string[] = [];
  vi.stubGlobal('fetch', async (url: string | URL) => {
    const path = String(url).slice(HORIZON.length);
    seen.push(path.split('?')[0]);
    if (path === '/transactions/' + OURS) return new Response('{}', { status: 404 });
    if (path === '/accounts/' + source.publicKey()) {
      return new Response(JSON.stringify({ account_id: source.publicKey(), sequence: '105' }), { status: 200, headers: { 'Latest-Ledger': '5000' } });
    }
    if (path.startsWith('/accounts/' + source.publicKey() + '/transactions?')) {
      return new Response(JSON.stringify({ _embedded: { records } }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  });
  return seen;
}

/**
 * Like fakeHorizon, but the history arrives in pages, one per request, as separate Horizon
 * responses (possibly from different servers behind a load balancer). Returns the cursors sent.
 */
function fakeHorizonPages(pages: ReturnType<typeof record>[][]) {
  const cursors: (string | null)[] = [];
  vi.stubGlobal('fetch', async (url: string | URL) => {
    const path = String(url).slice(HORIZON.length);
    if (path === '/transactions/' + OURS) return new Response('{}', { status: 404 });
    if (path === '/accounts/' + source.publicKey()) {
      return new Response(JSON.stringify({ account_id: source.publicKey(), sequence: '400' }), { status: 200, headers: { 'Latest-Ledger': '5000' } });
    }
    if (path.startsWith('/accounts/' + source.publicKey() + '/transactions?')) {
      cursors.push(new URLSearchParams(path.split('?')[1]).get('cursor'));
      const records = pages[cursors.length - 1] ?? [];
      return new Response(JSON.stringify({ _embedded: { records } }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  });
  return cursors;
}
/** A full page of 200 transactions from the source, newest first, ending at sequence `last`. */
const fullPageDownTo = (last: number) => Array.from({ length: 200 }, (_, i) => record(last + 199 - i));

let reconcilePayout: typeof import('../lib/payout-reconcile.js').reconcilePayout;
beforeAll(async () => {
  ({ reconcilePayout } = await import('../lib/payout-reconcile.js'));
});
afterEach(() => vi.unstubAllGlobals());

const stranger = Keypair.random();
const sponsor = Keypair.random();

function historyPayment(muxed = false, signer = stranger, sequence = 101) {
  const base = new Account(signer.publicKey(), String(sequence - 1));
  const sender = muxed ? new MuxedAccount(base, '73') : base;
  const payment = new TransactionBuilder(sender, { fee: '100', networkPassphrase: tx.networkPassphrase })
    .addOperation(Operation.payment({ destination: signer === stranger ? source.publicKey() : stranger.publicKey(), asset: Asset.native(), amount: '1' }))
    .addMemo(Memo.text('A\0B')).setTimeout(180).build();
  payment.sign(signer);
  return payment;
}

// Horizon reports the base G source and the inner sequence even when another account pays the fee.
function listed(payment: Transaction) {
  const hash = payment.hash().toString('hex');
  const muxed = payment.source.startsWith('M');
  const account = muxed ? MuxedAccount.fromAddress(payment.source, payment.sequence).baseAccount().accountId() : payment.source;
  return {
    id: hash, hash, successful: true, paging_token: account === source.publicKey() ? '21470541516800' : '21474836484096',
    source_account: account, source_account_sequence: payment.sequence, fee_account: account,
    ...(muxed ? { source_account_muxed: payment.source, source_account_muxed_id: '73' } : {}),
    memo_type: payment.memo.type,
    ...(payment.memo.type === 'text' ? { memo: 'A\uFFFDB', memo_bytes: Buffer.from('A\0B').toString('base64') } : {}),
    envelope_xdr: payment.toXDR(),
  };
}

function bumped(payment: Transaction, byInner: boolean, successful: boolean, operation?: xdr.OperationResult) {
  const bump = TransactionBuilder.buildFeeBumpTransaction(sponsor, '200', payment, tx.networkPassphrase);
  bump.sign(sponsor);
  const hash = (byInner ? payment : bump).hash().toString('hex');
  const op = successful ? xdr.PaymentResult.paymentSuccess() : xdr.PaymentResult.paymentNoDestination();
  const ops = [operation ?? xdr.OperationResult.opInner(xdr.OperationResultTr.payment(op))];
  const pair = new xdr.InnerTransactionResultPair({
    transactionHash: payment.hash(),
    result: new xdr.InnerTransactionResult({
      feeCharged: xdr.Int64.fromString('0'), ext: new xdr.InnerTransactionResultExt(0),
      result: successful ? xdr.InnerTransactionResultResult.txSuccess(ops) : xdr.InnerTransactionResultResult.txFailed(ops),
    }),
  });
  const result = new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString('200'), ext: new xdr.TransactionResultExt(0),
    result: successful ? xdr.TransactionResultResult.txFeeBumpInnerSuccess(pair) : xdr.TransactionResultResult.txFeeBumpInnerFailed(pair),
  });
  return {
    ...listed(payment), hash, id: hash, successful, fee_account: sponsor.publicKey(),
    inner_transaction: { hash: payment.hash().toString('hex') }, fee_bump_transaction: { hash: bump.hash().toString('hex') },
    envelope_xdr: bump.toXDR(), result_xdr: result.toXDR('base64'),
  };
}

describe('R2 incoming history', () => {
  const lookup = () => reconcilePayout(tx.toXDR(), tx.networkPassphrase);
  it.each([
    ['muxed source', listed(historyPayment(true))],
    ['ordinary fee bump', bumped(historyPayment(), false, true)],
    ['text with NUL', listed(historyPayment())],
    ['unreadable foreign result', { ...listed(historyPayment()), result_xdr: 'unreadable' }],
    ['unusable foreign sequence', { ...listed(historyPayment()), source_account_sequence: 'unknown' }],
  ] as const)('finds our payment past a stranger with %s', async (_case, row) => {
    fakeHorizon([record(105), row, listed(tx), record(100)]);
    expect((await lookup()).outcome).toBe('confirmed');
  });

  it('a stranger at our sequence cannot settle a pruned slot', async () => {
    fakeHorizon([record(105), listed(historyPayment(true))]);
    expect((await lookup()).outcome).toBe('pending');
  });

  it.each([true, false])('finds our sponsored payment on a mixed page (successful=%s)', async successful => {
    fakeHorizon([record(105), listed(historyPayment(true)), bumped(tx, false, successful), record(99)]);
    const outcome = await lookup();
    expect([outcome.outcome, outcome.failureCode]).toEqual(successful ? ['confirmed', null] : ['failed', 'paymentNoDestination']);
  });

  it('does not trust a gap when a competing payment from our account is unreadable', async () => {
    const competitor = { ...record(101), envelope_xdr: 'unreadable' };
    fakeHorizon([record(105), listed(historyPayment()), competitor, record(99)]);
    await expect(lookup()).rejects.toThrow('horizon_unavailable');
  });

  it('uses the cursor even on an unrelated last row', async () => {
    const last = listed(historyPayment(true));
    const cursors = fakeHorizonPages([[...fullPageDownTo(102).slice(1), last], [listed(tx)]]);
    expect((await lookup()).outcome).toBe('confirmed');
    expect(cursors).toEqual([null, last.paging_token]);
  });

  it.each([
    ['our hash', { hash: OURS, id: OURS }], ['our id', { id: OURS }],
    ['our inner hash', { inner_transaction: { hash: OURS } }],
    ['our outer hash', { fee_bump_transaction: { hash: OURS } }],
    ['our source', { source_account: source.publicKey() }], ['unknown source', { source_account: 'unknown' }],
  ])('rejects %s on an inconsistent row even after a gap', async (_case, edit) => {
    fakeHorizon([record(105), record(100), { ...listed(historyPayment()), ...edit }]);
    await expect(lookup()).rejects.toThrow('horizon_unavailable');
  });
});

describe('R2 fee bump lookup', () => {
  const lookup = () => reconcilePayout(tx.toXDR(), tx.networkPassphrase);
  for (const byInner of [true, false]) {
    const shape = byInner ? 'inner' : 'outer';
    it.each([true, false])(`recognizes ${shape} hash with successful=%s`, async successful => {
      const response = bumped(tx, byInner, successful);
      const read = vi.fn(async () => Response.json(response));
      vi.stubGlobal('fetch', read);
      const actual = await lookup();
      expect([actual.txHash === OURS, actual.outcome]).toEqual([true, successful ? 'confirmed' : 'failed']);
      expect(read.mock.calls.length).toBe(1);
    });
  }

  it('retains the operation error when the sponsored payment failed', async () => {
    vi.stubGlobal('fetch', async () => Response.json(bumped(tx, false, false)));
    expect((await lookup()).failureCode).toBe('paymentNoDestination');
  });

  it.each([true, false])('checks the sponsored delivery on a missing amount (matching result=%s)', async matching => {
    const { deliveryOf } = await import('../lib/payout-reconcile.js');
    const destAsset = new Asset('USDC', Keypair.random().publicKey());
    const to = Keypair.random();
    const path = new TransactionBuilder(new Account(source.publicKey(), '100'), { fee: '100', networkPassphrase: tx.networkPassphrase })
      .addOperation(Operation.pathPaymentStrictSend({
        destination: to.publicKey(), sendAsset: Asset.native(), sendAmount: '3', destAsset, destMin: '0.74', path: [],
      })).setTimeout(180).build();
    path.sign(source);
    const success = xdr.PathPaymentStrictSendResult.pathPaymentStrictSendSuccess(new xdr.PathPaymentStrictSendResultSuccess({
      offers: [], last: new xdr.SimplePaymentResult({
        destination: to.xdrAccountId(), asset: destAsset.toXDRObject(), amount: xdr.Int64.fromString('7500000'),
      }),
    }));
    const row = bumped(path, false, true, xdr.OperationResult.opInner(xdr.OperationResultTr.pathPaymentStrictSend(success)));
    if (!matching) {
      const result = xdr.TransactionResult.fromXDR(row.result_xdr, 'base64');
      result.result().innerResultPair().transactionHash(tx.hash());
      row.result_xdr = result.toXDR('base64');
    }
    vi.stubGlobal('fetch', async (url: string) => Response.json(url.endsWith('/operations') ? { _embedded: { records: [] } } : row));
    const delivery = deliveryOf(path.toXDR(), path.hash().toString('hex'), tx.networkPassphrase);
    if (matching) await expect(delivery).resolves.toEqual({ deliveredAsset: 'USDC', deliveredAmountAtomic: '7500000' });
    else await expect(delivery).rejects.toThrow('horizon_unavailable');
  });

  it.each([
    ['the same amount twice', '0.75', true, '7500000'],
    ['more than arrived', '7.5', true, null],
    ['less than arrived', '0.74', true, null],
    ['no result to compare', '0.75', false, '7500000'],
    ['no result, and less than the payment allows', '0.075', false, null],
  ])('compares the delivered amount with the result: %s', async (_name, amount, withResult, expected) => {
    const { deliveryOf } = await import('../lib/payout-reconcile.js');
    const destAsset = new Asset('USDC', Keypair.random().publicKey()), to = Keypair.random();
    const path = new TransactionBuilder(new Account(source.publicKey(), '100'), { fee: '100', networkPassphrase: tx.networkPassphrase })
      .addOperation(Operation.pathPaymentStrictSend({
        destination: to.publicKey(), sendAsset: Asset.native(), sendAmount: '3', destAsset, destMin: '0.74', path: [],
      })).setTimeout(180).build();
    path.sign(source);
    const row = bumped(path, false, true, xdr.OperationResult.opInner(xdr.OperationResultTr.pathPaymentStrictSend(
      xdr.PathPaymentStrictSendResult.pathPaymentStrictSendSuccess(new xdr.PathPaymentStrictSendResultSuccess({
        offers: [], last: new xdr.SimplePaymentResult({
          destination: to.xdrAccountId(), asset: destAsset.toXDRObject(), amount: xdr.Int64.fromString('7500000'),
        }),
      })))));
    vi.stubGlobal('fetch', async (url: string) => Response.json(url.endsWith('/operations')
      ? { _embedded: { records: [{ type: 'path_payment_strict_send', amount }] } }
      : { ...row, ...(withResult ? {} : { result_xdr: undefined }) }));
    const delivery = deliveryOf(path.toXDR(), path.hash().toString('hex'), tx.networkPassphrase);
    if (expected) await expect(delivery).resolves.toEqual({ deliveredAsset: 'USDC', deliveredAmountAtomic: expected });
    else await expect(delivery).rejects.toThrow('horizon_unavailable');
  });

  it('keeps a conflicting inner result unresolved despite matching outer success', async () => {
    const row = bumped(tx, false, true);
    const result = xdr.TransactionResult.fromXDR(row.result_xdr, 'base64');
    result.result().innerResultPair().result().result(xdr.InnerTransactionResultResult.txBadSeq());
    vi.stubGlobal('fetch', async () => Response.json({ ...row, result_xdr: result.toXDR('base64') }));
    await expect(lookup()).rejects.toThrow('horizon_unavailable');
  });

  it.each(['outer hash', 'inner hash', 'third hash', 'missing outer', 'envelope', 'status', 'foreign result'])(
    'rejects contradictory %s', async fault => {
      const row = bumped(tx, fault !== 'foreign result', true);
      const other = bumped(historyPayment(), false, true);
      const edit = {
        'outer hash': { fee_bump_transaction: other.fee_bump_transaction },
        'inner hash': { inner_transaction: other.inner_transaction },
        'third hash': { hash: other.hash, id: other.hash },
        'missing outer': { fee_bump_transaction: undefined },
        envelope: { envelope_xdr: other.envelope_xdr },
        status: { successful: false },
        'foreign result': { result_xdr: other.result_xdr },
      }[fault];
      vi.stubGlobal('fetch', async () => Response.json({ ...row, ...edit }));
      await expect(lookup()).rejects.toThrow('horizon_unavailable');
    });
});

describe('R3 sequence evidence', () => {
  const lookup = () => reconcilePayout(tx.toXDR(), tx.networkPassphrase);
  const other = historyPayment(false, source);
  it.each(['unsigned', 'another signer', 'another payment', 'wrong hint', 'only the sponsor signed'])(
    'does not trust a matching envelope without our signature (%s)', async problem => {
      const payment = historyPayment(false, source);
      if (problem === 'wrong hint') {
        const hint = Buffer.from(source.signatureHint());
        hint[0] ^= 1;
        payment.signatures[0].hint(hint);
      } else {
        payment.signatures.length = 0;
        if (problem === 'another signer') payment.sign(stranger);
        if (problem === 'another payment') payment.signatures.push(...tx.signatures);
      }
      fakeHorizon([problem === 'only the sponsor signed' ? bumped(payment, false, true) : listed(payment)]);
      await expect(lookup()).rejects.toThrow('horizon_unavailable');
    }
  );

  it('finds our signature among other signatures on the inner transaction', async () => {
    const payment = historyPayment(true, source);
    payment.sign(stranger);
    payment.signatures.reverse();
    fakeHorizon([bumped(payment, false, true)]);
    expect((await lookup()).outcome).toBe('dead');
  });

  it.each([true, false])('a sponsored competitor needs its envelope (listed by inner hash=%s)', async byInner => {
    const holder = bumped(other, byInner, true);
    const summary = { ...holder, envelope_xdr: undefined };
    fakeHorizon([summary]);
    expect((await lookup()).outcome).toBe('pending');
    fakeHorizon([holder]);
    expect((await lookup()).outcome).toBe('dead');
  });

  it('a different hash without a verified envelope cannot disprove sponsorship', async () => {
    fakeHorizon([record(101)]);
    expect((await lookup()).outcome).toBe('pending');
    const swapped = { ...listed(other), envelope_xdr: tx.toXDR() };
    fakeHorizon([swapped]);
    await expect(lookup()).rejects.toThrow('horizon_unavailable');
  });

  it('keeps a missing middle row unresolved even between two verified envelopes', async () => {
    fakeHorizon([listed(historyPayment(false, source, 102)), listed(historyPayment(false, source, 100))]);
    expect((await lookup()).outcome).toBe('pending');
  });

  it('finds our signed payment past a multiplexed source on the same base account', async () => {
    fakeHorizon([listed(historyPayment(true, source, 102)), listed(tx)]);
    expect((await lookup()).outcome).toBe('confirmed');
    fakeHorizon([bumped(historyPayment(true, source), false, true)]);
    expect((await lookup()).outcome).toBe('dead');
  });

  it.each(['address', 'id', 'plain source'])('refuses contradictory multiplexed %s', async fault => {
    const row = listed(historyPayment(fault !== 'plain source', source));
    if (fault === 'id') row.source_account_muxed_id = '74';
    else row.source_account_muxed = historyPayment(true).source;
    fakeHorizon([row]);
    await expect(lookup()).rejects.toThrow('horizon_unavailable');
  });
});

describe('reconcilePayout and a short history listing (review claim 6)', () => {
  it('keeps a payout pending when the listing ends without reaching its slot (pruned history): never dead, so never paid again', async () => {
    const seen = fakeHorizon([record(105), record(104), record(103), record(102)]);
    const result = await reconcilePayout(tx.toXDR(), Networks.TESTNET);
    expect(result.outcome).toBe('pending');
    expect(seen).toEqual(['/transactions/' + OURS, '/accounts/' + source.publicKey(), '/accounts/' + source.publicKey() + '/transactions']);
  });

  it('confirms a payout the full history lists, even when Horizon has no record for its hash', async () => {
    fakeHorizon([record(105), record(104), record(103), record(102), record(101, OURS)]);
    expect((await reconcilePayout(tx.toXDR(), Networks.TESTNET)).outcome).toBe('confirmed');
  });

  it('declares a payout dead when another transaction from the account holds its sequence number', async () => {
    fakeHorizon([record(105), record(104), record(103), record(102), listed(historyPayment(false, source))]);
    expect((await reconcilePayout(tx.toXDR(), Networks.TESTNET)).outcome).toBe('dead');
  });

  it('R3 a page spanning the slot cannot distinguish a sequence jump from an omitted payment', async () => {
    fakeHorizon([record(105), record(99)]);
    expect((await reconcilePayout(tx.toXDR(), Networks.TESTNET)).outcome).toBe('pending');
  });
});

describe('reconcilePayout and history read from more than one response (second review, BLOCKER)', () => {
  it('keeps a payout pending when one page lists only newer transactions and the next page lists only older ones', async () => {
    // Page 1 (301..102) and page 2 (100, 99) may come from different servers: page 2's server may simply
    // lack the ledger holding our payout at 101, so together they prove nothing about slot 101.
    const cursors = fakeHorizonPages([fullPageDownTo(102), [record(100), record(99)]]);
    expect((await reconcilePayout(tx.toXDR(), Networks.TESTNET)).outcome).toBe('pending');
    expect(cursors).toEqual([null, 'pt102']);
  });

  it('still declares a payout dead when a later page lists another transaction holding its sequence number', async () => {
    fakeHorizonPages([fullPageDownTo(102), [listed(historyPayment(false, source)), record(100)]]);
    expect((await reconcilePayout(tx.toXDR(), Networks.TESTNET)).outcome).toBe('dead');
  });

  it('still confirms a payout a later page lists by its hash', async () => {
    fakeHorizonPages([fullPageDownTo(102), [record(101, OURS), record(100)]]);
    expect((await reconcilePayout(tx.toXDR(), Networks.TESTNET)).outcome).toBe('confirmed');
  });

  it('R3 keeps the payout pending when a later page alone spans the missing slot', async () => {
    fakeHorizonPages([fullPageDownTo(103), [record(102), record(100)]]);
    expect((await reconcilePayout(tx.toXDR(), Networks.TESTNET)).outcome).toBe('pending');
  });
});

describe('R2 payout evidence', () => {
  const lookup = () => reconcilePayout(tx.toXDR(), Networks.TESTNET);
  const own = record(101, OURS);
  it.each([
    ['wrong hash', record(101)], ['no hash', { ...own, hash: undefined }],
    ['different source', { ...own, source_account: Keypair.random().publicKey() }],
    ['different sequence', record(102, OURS)], ['missing sequence', { ...own, source_account_sequence: undefined }],
    ['truthy text', { ...own, successful: 'false' }], ['missing result', { ...own, successful: undefined }],
    ['conflicting id', { ...own, id: 'a'.repeat(64) }], ['broken result', { ...own, result_xdr: 'broken' }],
  ])('confirmation requires evidence for the stored transaction (%s)', async (_case, response) => {
    vi.stubGlobal('fetch', async () => Response.json(response));
    await expect(lookup()).rejects.toThrow('horizon_unavailable');
  });

  it.each([
    ['no hash', [{ ...own, hash: undefined }]], ['no outcome', [{ ...own, successful: undefined }]],
    ['no sequence', [{ ...own, source_account_sequence: '' }]], ['wrong sequence', [record(102, OURS)]],
    ['malformed fee bump', [{ ...record(101), inner_transaction: {} }]],
    ['hidden slot', [record(105), { ...own, source_account: undefined }, record(100)]],
    ['out of order', [record(105), record(100), own]], ['two holders', [record(101), own]],
    ['missing page', undefined],
  ] as const)('incomplete sequence history never authorizes rebuilding a landed payout (%s)', async (_case, records) => {
    fakeHorizon(records as unknown as ReturnType<typeof record>[]);
    await expect(lookup()).rejects.toThrow('horizon_unavailable');
  });

  it.each(['', null, '-1', 100, ' 100'])('invalid account sequence %s cannot prove expiry', async sequence => {
    vi.stubGlobal('fetch', async (url: string) => url.includes('/transactions/') ? new Response(null, { status: 404 })
      : Response.json({ account_id: source.publicKey(), sequence, closed_at: new Date(Date.now() + 300_000).toISOString() }, { headers: { 'Latest-Ledger': '10' } }));
    await expect(lookup()).rejects.toThrow('horizon_unavailable');
  });

  it('accepts failure for our exact transaction and success for its fee bump', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ ...own, successful: false }));
    expect((await lookup()).outcome).toBe('failed');
    const bump = { ...record(101), inner_transaction: { hash: OURS } };
    fakeHorizon([bump]);
    expect((await lookup()).outcome).toBe('confirmed');
  });
});

it.each(['null transaction', 'foreign account', 'wrong ledger', 'envelope mismatch'])('R2 rejects %s as evidence', async kind => {
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/transactions/')) {
      if (kind === 'null transaction') return Response.json(null);
      if (kind === 'envelope mismatch') return Response.json({ ...record(101, OURS), envelope_xdr: 'unreadable' });
      return new Response(null, { status: 404 });
    }
    if (url.includes('/accounts/')) return Response.json({
      sequence: '100', account_id: kind === 'foreign account' ? Keypair.random().publicKey() : source.publicKey(),
    }, { headers: { 'Latest-Ledger': '10' } });
    return Response.json({ sequence: kind === 'wrong ledger' ? 11 : 10, closed_at: new Date(Date.now() + 300_000).toISOString() });
  });
  await expect(reconcilePayout(tx.toXDR(), Networks.TESTNET)).rejects.toThrow('horizon_unavailable');
});

it('R2 accepts consistent signed evidence and a post-bound unused sequence', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ ...record(101, OURS), id: OURS, envelope_xdr: tx.toXDR() }));
  expect((await reconcilePayout(tx.toXDR(), Networks.TESTNET)).outcome).toBe('confirmed');
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/transactions/')) return new Response(null, { status: 404 });
    if (url.includes('/accounts/')) return Response.json({ account_id: source.publicKey(), sequence: '100' }, { headers: { 'Latest-Ledger': '10' } });
    return Response.json({ sequence: 10, closed_at: new Date(Date.now() + 300_000).toISOString() });
  });
  expect((await reconcilePayout(tx.toXDR(), Networks.TESTNET)).outcome).toBe('dead');
});

it.each(['account id', 'fee bump', 'outer hash', 'sequence repeated under same hash'])(
  'R2 cannot resolve contradictory %s evidence', async kind => {
    if (kind === 'account id') {
      vi.stubGlobal('fetch', async (url: string) => {
        if (url.includes('/transactions/')) return new Response(null, { status: 404 });
        if (url.includes('/accounts/')) return Response.json({ account_id: source.publicKey(), id: Keypair.random().publicKey(), sequence: '100' },
          { headers: { 'Latest-Ledger': '10' } });
        return Response.json({ sequence: 10, closed_at: new Date(Date.now() + 300_000).toISOString() });
      });
    } else {
      const rows = kind === 'fee bump' ? [{ ...record(101), fee_bump_transaction: { hash: record(101).hash } }]
        : kind === 'outer hash' ? [{ ...record(101, OURS), inner_transaction: { hash: record(101).hash } }]
          : [record(105), record(101, record(105).hash)];
      fakeHorizon(rows);
    }
    await expect(reconcilePayout(tx.toXDR(), Networks.TESTNET)).rejects.toThrow('horizon_unavailable');
  });

it.each(['missing account', 'ledger number', 'close time'])('R2 incomplete %s cannot prove the payout expired', async fault => {
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/transactions/')) return new Response(null, { status: 404 });
    if (url.includes('/accounts/')) return Response.json({
      account_id: fault === 'missing account' ? undefined : source.publicKey(), sequence: '100',
    }, { headers: { 'Latest-Ledger': fault === 'ledger number' ? '1e1' : '10' } });
    return Response.json({ sequence: 10, closed_at: fault === 'close time' ? '2099' : new Date(Date.now() + 300_000).toISOString() });
  });
  await expect(reconcilePayout(tx.toXDR(), Networks.TESTNET)).rejects.toThrow('horizon_unavailable');
});
