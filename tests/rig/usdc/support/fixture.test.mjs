// node --import tsx --test tests/rig/usdc/support/fixture.test.mjs
// The fixture's reading of the ledger and its fixture.json, without a rig: the simulated Horizon is replaced by
// a stand-in that pages the way the simulator does (limit, cursor, at most 200 records a page).
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';

const rig = () => ({ mode: 'sim', web: 'http://127.0.0.1:27784', horizon: 'http://127.0.0.1:26691', mailSink: 'http://127.0.0.1:26636', networkPassphrase: 'Test SDF Network ; September 2015', clockFile: null, reminderIntervalMs: 5000 });
const HOST = Keypair.random().publicKey();
const OTHER = Keypair.random().publicKey();
const hashOf = (n) => n.toString(16).padStart(64, '0');

/** A ledger with `count` transactions of HOST, one per ledger, `opsPer` payments each; every third one failed. */
function ledgerOf(count, { opsPer = 1, sharedToken = false, incoming = 0 } = {}) {
  const txs = [];
  for (let n = 1; n <= count + incoming; n++) {
    const mine = n <= count;
    txs.push({ paging_token: String(sharedToken ? Math.ceil(n / 2) * 4096 : n * 4096), hash: hashOf(n), successful: n % 3 !== 0, ledger: n + 10, memo_type: 'none', fee_charged: '100', source_account: mine ? HOST : OTHER, ops: mine ? opsPer : 1 });
  }
  return txs;
}

let asked;
let ledger;
let opsLimitIgnored;
const realFetch = globalThis.fetch;
beforeEach(() => {
  asked = [];
  opsLimitIgnored = true;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    asked.push(url.pathname + url.search);
    assert.equal(url.host, '127.0.0.1:26691');
    const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    const ops = /^\/transactions\/([0-9a-f]{64})\/operations$/.exec(url.pathname);
    if (ops) {
      const tx = ledger.find((t) => t.hash === ops[1]);
      const limit = opsLimitIgnored ? Infinity : Number(url.searchParams.get('limit'));
      const records = Array.from({ length: Math.min(tx.ops, limit) }, () => ({ type: 'payment', source_account: tx.source_account, from: tx.source_account, to: OTHER, amount: '1.0000000', asset_type: 'native' }));
      return json({ _embedded: { records } });
    }
    if (url.pathname === `/accounts/${HOST}/transactions`) {
      assert.equal(url.searchParams.get('order'), 'asc');
      assert.equal(url.searchParams.get('include_failed'), 'true');
      const limit = Math.min(Number(url.searchParams.get('limit')) || 10, 200);
      const cursor = url.searchParams.get('cursor');
      const records = ledger.filter((t) => cursor === null || BigInt(t.paging_token) > BigInt(cursor)).slice(0, limit).map(({ ops: _ops, ...record }) => record);
      return json({ _embedded: { records } });
    }
    return new Response('{}', { status: 404 });
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const { operationsSentBy, fixtureOf, TX_PAGE } = await import('./fixture.ts');

test('a short history is read in one page', async () => {
  ledger = ledgerOf(3, { incoming: 2 });
  const ops = await operationsSentBy(rig(), HOST);
  assert.deepEqual(ops.map((op) => op.hash), [hashOf(1), hashOf(2), hashOf(3)]);
  assert.deepEqual(ops.map((op) => op.successful), [true, true, false]);
  assert.equal(asked.filter((a) => a.startsWith('/accounts/')).length, 1);
});

// The review: "reads one history page of 200 transactions ... Its claim to inspect every operation is too broad."
test('a history longer than one page is read to its end, page after page', async () => {
  ledger = ledgerOf(450);
  const ops = await operationsSentBy(rig(), HOST);
  assert.equal(ops.length, 450);
  assert.equal(new Set(ops.map((op) => op.hash)).size, 450);
  assert.equal(ops.at(-1).hash, hashOf(450));
  assert.equal(asked.filter((a) => a.startsWith('/accounts/')).length, 3);
});

test('a history of exactly one full page asks once more and finds the end', async () => {
  ledger = ledgerOf(TX_PAGE);
  assert.equal((await operationsSentBy(rig(), HOST)).length, TX_PAGE);
  assert.equal(asked.filter((a) => a.startsWith('/accounts/')).length, 2);
});

test('every operation of a transaction with many operations is read (the old limit was 50)', async () => {
  ledger = ledgerOf(2, { opsPer: 100 });
  assert.equal((await operationsSentBy(rig(), HOST)).length, 200);
});

test('an operations list that fills a whole page is an error, not a silent part', async () => {
  ledger = ledgerOf(1, { opsPer: 300 });
  opsLimitIgnored = false; // a Horizon that cuts the list at the limit asked for
  await assert.rejects(() => operationsSentBy(rig(), HOST), /a full page: the list may be cut short/);
});

test('a transaction that shows no operations is an error', async () => {
  ledger = ledgerOf(1, { opsPer: 0 });
  await assert.rejects(() => operationsSentBy(rig(), HOST), /shows no operations/);
});

test('transactions that share a paging token stop a read of more than one page (a cursor could step over one)', async () => {
  ledger = ledgerOf(260, { sharedToken: true });
  await assert.rejects(() => operationsSentBy(rig(), HOST), /share one paging token/);
});

test('an account that does not exist is an error, not an empty history', async () => {
  ledger = [];
  await assert.rejects(() => operationsSentBy(rig(), OTHER), /does not exist on the ledger/);
});

test('fixture.json: the contract\'s fields, the case\'s identities only, the real event id, decimal opening balances', () => {
  const host = Keypair.random();
  const funder = Keypair.random();
  const who = { host, funder, issuer: OTHER, marketMaker: Keypair.random().publicKey() };
  const books = { distribution: HOST, memo: 'NG-ABCDEFGHIJ', eventId: 'evt_123', opening: { ledger: 42, host: { xlm: 1_000_000_000n, usdc: 2_500_000_000n }, distribution: { xlm: 99_999_999_900n } } };
  const saved = { build: process.env.USDC_BUILD, offset: process.env.RIG_PORT_OFFSET };
  process.env.USDC_BUILD = '85becf8';
  process.env.RIG_PORT_OFFSET = '2611';
  try {
    const f = fixtureOf('first-journey', rig(), who, books, { projectId: 'proj_1' });
    assert.deepEqual(Object.keys(f), ['case', 'build', 'rigOffset', 'networkPassphrase', 'identities', 'projectId', 'eventId', 'memo', 'opening']);
    assert.deepEqual(f.identities, { host: host.publicKey(), distribution: HOST, issuer: OTHER });
    assert.equal(f.eventId, 'evt_123');
    assert.equal(f.build, '85becf8');
    assert.equal(f.rigOffset, 2611);
    assert.deepEqual(f.opening, { ledger: 42, host: { xlm: '100.0000000', usdc: '250.0000000' }, distribution: { xlm: '9999.9999900' } });
    const text = JSON.stringify(f);
    assert.ok(!text.includes(host.secret()) && !text.includes(funder.publicKey()) && !text.includes(who.marketMaker));
    delete process.env.USDC_BUILD;
    assert.throws(() => fixtureOf('first-journey', rig(), who, books, { projectId: 'proj_1' }), /USDC_BUILD must name the build/);
  } finally {
    for (const [name, value] of [['USDC_BUILD', saved.build], ['RIG_PORT_OFFSET', saved.offset]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});