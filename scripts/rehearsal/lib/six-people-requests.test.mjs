import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { requestHands } from './six-people-requests.mjs';

/** The hands of the request version against a server that answers as `routes` says: 'METHOD /path' -> [status, body], or a function of the request's key that says it. */
async function handsWith(t, routes, more = {}) {
  const server = createServer((req, res) => {
    const route = routes[req.method + ' ' + req.url];
    const [status, body] = (typeof route === 'function' ? route(req.headers['idempotency-key']) : route) ?? [404, { error: 'no such route in this test: ' + req.method + ' ' + req.url }];
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(typeof body === 'function' ? body() : body));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const person = { keys: Keypair.random(), session: 'test' };
  return requestHands({ web: 'http://127.0.0.1:' + server.address().port, people: { Maya: person }, helper: { keys: Keypair.random() }, pace: { studioRead: async () => {} }, ledger: { balance: async () => null }, ...more });
}
const collectedGift = (again) => ({
  'GET /api/qr/passes/one': [200, { status: 'REDEEMED', payout: { id: 'p1' } }],
  'POST /api/qr/passes/one/redeem': again,
  'POST /api/thanks/gifts/p1': [401, { error: 'unauthorized' }],
});

test('a gift cannot be collected twice only when the server says that it was used, and no payout more is booked', async (t) => {
  const used = [400, { error: 'already_redeemed' }];
  await (await handsWith(t, collectedGift(used), { payoutsBooked: async () => 7 })).nobodyCan([], ['one']);
  for (const [name, answer] of Object.entries({ 'a rate limit': [429, { error: 'rate_limited' }], 'a failure of the server': [500, { error: 'internal' }], 'another refusal': [400, { error: 'pass_expired' }] })) {
    const hands = await handsWith(t, collectedGift(answer), { payoutsBooked: async () => 7 });
    await assert.rejects(hands.nobodyCan([], ['one']), /collecting an emailed gift a second time was answered/, name + ' proves nothing about a used gift');
  }
  let booked = 7;
  const paysAgain = await handsWith(t, collectedGift([400, () => { booked += 1; return { error: 'already_redeemed' }; }]), { payoutsBooked: async () => booked });
  await assert.rejects(paysAgain.nobodyCan([], ['one']), /1 more payout/);
});

test('a person starts without any alert at all: an unlocked design in the bell counts too, not only thank-yous', async (t) => {
  const start = (everything) => ({
    'GET /api/qr/projects': [200, { projects: [] }],
    'GET /api/aura': [200, { auraPoints: 0 }],
    'GET /api/notifications?type=thank_you&limit=50': [200, { data: { recentNotifications: [], totalUnread: everything.length } }],
    'GET /api/notifications?limit=50': [200, { data: { recentNotifications: everything, totalUnread: everything.length } }],
  });
  await (await handsWith(t, start([]))).starting_point({}, {});
  await assert.rejects((await handsWith(t, start([{ id: 'u1', type: 'system' }]))).starting_point({}, {}), /Maya does not start with nothing/);
});

/** Sam's event of 9 XLM on a server that offers to pay it from USDC. `change` replaces answers; what was asked for is in `seen`. */
async function samsEvent(t, change = () => ({})) {
  const keys = Keypair.random();
  const usdc = new Asset('USDC', Keypair.random().publicKey());
  const sourceAsset = { type: 'credit_alphanum4', code: 'USDC', issuer: usdc.getIssuer() };
  const seen = { asked: [], sent: [], waits: [], usdc: 2_500_000_000n };
  const transaction = (more = {}) => new TransactionBuilder(new Account(keys.publicKey(), '7'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: usdc, sendMax: '2.2612500', destination: keys.publicKey(), destAsset: Asset.native(), destAmount: '9', path: [], ...more })).setTimeout(60).build();
  const conversion = transaction();
  const deposit = new TransactionBuilder(new Account(keys.publicKey(), '8'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '9' })).setTimeout(60).build();
  const due = '90000000';
  const funding = { shortfallAtomic: due, isFullyFunded: false, conversion: { enabled: true, eligible: true, reason: null, sourceAsset } };
  const attempt = (state) => ({ id: 'c1', state, destAtomic: due, sendMaxAtomic: '22612500', txHash: state === 'QUOTED' ? null : conversion.hash().toString('hex') });
  const at = '/api/qr/projects/p1';
  const routes = {
    'POST /api/qr/projects': [201, { project: { id: 'p1' } }],
    'POST /api/qr/events': [201, { event: { id: 'e1' } }],
    'POST /api/qr/events/e1/codes': [201, { codes: ['one', 'two', 'three'] }],
    [`GET ${at}/funding`]: [200, { funding }],
    [`POST ${at}/funding/conversions/quote`]: [201, { attempt: attempt('QUOTED'), funding }],
    [`POST ${at}/funding/conversions/c1/prepare`]: [200, { attempt: attempt('PREPARED'), xdr: conversion.toXDR() }],
    [`POST ${at}/funding/conversions/c1/confirm`]: [200, { attempt: attempt('CONVERTED'), funding }],
    [`POST ${at}/deposits/prepare`]: [200, { xdr: deposit.toXDR(), attempt: { txHash: deposit.hash().toString('hex') } }],
    [`POST ${at}/deposits`]: [200, { funding: { shortfallAtomic: '0', isFullyFunded: true } }],
  };
  Object.assign(routes, change({ at, routes: { ...routes }, transaction, attempt, funding }));
  const heard = Object.fromEntries(Object.entries(routes).map(([name, answer]) => [name, (key) => {
    seen.asked.push([name.split(' ')[1].replace(at, ''), key]);
    return typeof answer === 'function' ? answer() : answer;
  }]));
  const hands = await handsWith(t, heard, {
    network: Networks.TESTNET, people: { Sam: { keys, session: 'test' } }, run: 'r', record: { project() {}, keepOut() {} }, rigNow: () => new Date(), creations: async () => () => {},
    waited: (why, ms) => seen.waits.push([why, ms]),
    ledger: {
      usdc: async () => seen.usdc,
      async submit(tx) {
        seen.sent.push(tx.hash().toString('hex'));
        if (tx.operations[0].type.startsWith('pathPayment')) seen.usdc -= seen.costs ?? 22_500_000n;
        return seen.sent.at(-1);
      },
    },
  });
  const step = { person: 'Sam', event: 'EA' };
  await hands.event_create(step, {});
  seen.asked.length = 0;
  const act = async (does) => {
    const note = { asked_wallet: 0 };
    await hands[does](step, note);
    return note;
  };
  return { act, seen, conversion, deposit };
}
const PATHS = { quote: '/funding/conversions/quote', prepare: '/funding/conversions/c1/prepare', deposit: '/deposits/prepare' };

test('Sam converts USDC in one approval and funds the event in another, as the page asks for them', async (t) => {
  const { act, seen, conversion, deposit } = await samsEvent(t);
  const converted = await act('event_convert');
  assert.equal(converted.asked_wallet, 1);
  assert.doesNotMatch(converted.observed, /\d/, 'the record holds no amount');
  const funded = await act('event_fund');
  assert.equal(funded.asked_wallet, 1);
  assert.deepEqual(seen.sent, [conversion, deposit].map((tx) => tx.hash().toString('hex')));
  const keysOf = (path) => seen.asked.filter(([asked]) => asked === path).map(([, key]) => key);
  assert.equal(keysOf(PATHS.quote).length, 1, 'one quote');
  const [quoteKey] = keysOf(PATHS.quote);
  const mine = new Set([...keysOf(PATHS.prepare), ...keysOf(PATHS.deposit)]);
  assert.equal(keysOf(PATHS.prepare).length, 2, 'asked once more after the approval, before anything is sent');
  assert.ok(mine.size === 1 && !mine.has(undefined), 'one key of this window for both transactions');
  assert.ok(quoteKey && !mine.has(quoteKey), 'and a key of its own for the quote');
  assert.deepEqual(seen.waits, []);
});

test('a look that the server puts off is waited out once and asked for again, as the page does; a second time it is a refusal', async (t) => {
  const putOff = [429, { error: 'look_throttled', retryAfterSeconds: 0.05 }];
  let times = 1;
  const { act, seen } = await samsEvent(t, ({ at, routes }) => ({ [`POST ${at}/deposits/prepare`]: () => (times-- > 0 ? putOff : routes[`POST ${at}/deposits/prepare`]) }));
  await act('event_convert');
  await act('event_fund');
  assert.equal(seen.waits.length, 1);
  assert.match(seen.waits[0][0], /looks at the ledger/);

  const never = await samsEvent(t, ({ at }) => ({ [`POST ${at}/deposits/prepare`]: putOff }));
  await never.act('event_convert');
  await assert.rejects(never.act('event_fund'), /answered 429 look_throttled/);
  assert.equal(never.seen.waits.length, 1);
  assert.equal(never.seen.sent.length, 1, 'only the conversion reached the ledger');
});

test('without a conversion a payment that is put off is a refusal, as before', async (t) => {
  const { act, seen } = await samsEvent(t, ({ at }) => ({ [`POST ${at}/deposits/prepare`]: [429, { error: 'look_throttled', retryAfterSeconds: 0.05 }] }));
  await assert.rejects(act('event_fund'), /answered 429 look_throttled/);
  assert.deepEqual([seen.waits, seen.sent], [[], []]);
});

test('Sam approves only the conversion that the quote named, and it must do what the quote said', async (t) => {
  const stranger = Keypair.random().publicKey();
  for (const [what, more] of Object.entries({ 'to somebody else': { destination: stranger }, 'for another amount': { destAmount: '10' }, 'for more USDC than the quote allows': { sendMax: '3' } })) {
    const { act, seen } = await samsEvent(t, ({ at, transaction, attempt }) => ({ [`POST ${at}/funding/conversions/c1/prepare`]: [200, { attempt: attempt('PREPARED'), xdr: transaction(more).toXDR() }] }));
    await assert.rejects(act('event_convert'), /something else than the quote/, what);
    assert.deepEqual(seen.sent, [], what + ': nothing was sent');
  }
  const failed = await samsEvent(t, ({ at, attempt, funding }) => ({ [`POST ${at}/funding/conversions/c1/confirm`]: [200, { attempt: { ...attempt('FAILED'), failureCode: 'op_over_source_max' }, funding }] }));
  await assert.rejects(failed.act('event_convert'), /the conversion ended as FAILED/);
  const funds = await samsEvent(t, ({ at, attempt, funding }) => ({ [`POST ${at}/funding/conversions/c1/confirm`]: [200, { attempt: attempt('CONVERTED'), funding: { ...funding, shortfallAtomic: '0' } }] }));
  await assert.rejects(funds.act('event_convert'), /the conversion alone changed what is due/);
  const dear = await samsEvent(t);
  dear.seen.costs = 22_612_501n;
  await assert.rejects(dear.act('event_convert'), /more USDC than the quote allows/);
});

test('an event that cannot be paid from USDC says why, and no price is asked for', async (t) => {
  const { act, seen } = await samsEvent(t, ({ at, funding }) => ({ [`GET ${at}/funding`]: [200, { funding: { ...funding, conversion: { ...funding.conversion, eligible: false, reason: 'unresolved_attempt' } } }] }));
  await assert.rejects(act('event_convert'), /does not offer to be paid from USDC: unresolved_attempt/);
  assert.equal(seen.asked.filter(([path]) => path === PATHS.quote).length, 0);
});
