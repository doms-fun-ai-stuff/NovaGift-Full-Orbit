// NO REDIRECT IS FOLLOWED, and THE RELAY of the page run carries the page's own bytes: shown against a stand-in for
// Horizon on this machine (127.0.0.1; nothing here can leave it), with the SDK this harness and the server use.
//   - the SDK's client, as it comes, FOLLOWS a redirect (the control: so the stand-in and these tests mean something);
//   - once the class is told to follow none (network.mjs sdkFollowsNoRedirect: what a Testnet run does at its start,
//     for every client of the process, the application's wallet route's own reader included), a read answered with
//     302, 307 or 308 is refused and NOTHING ARRIVES where it pointed;
//   - the relay (carryOnce): what arrives at Horizon is exactly the page's signed bytes; a 307 or 308 on the POST
//     arrives nowhere; Horizon's own refusal comes back as its status and body; a lost answer and a server error
//     throw (the outcome is not known); a hash that is not the admitted one, or bytes that are not one transaction
//     written the one way, leave nothing;
//   - the harness's own reader (fetch with redirect: 'error') follows none either.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { carryOnce, envelopeDigest, sdkFollowsNoRedirect } from './network.mjs';
import { signedBytesDigest, upstreamProblem } from './page.mjs';

const { Horizon } = createRequire(new URL('../../server/src/jobs/outbox.ts', import.meta.url))('@stellar/stellar-sdk');

const payer = Keypair.random();
const payee = Keypair.random();
const tx = new TransactionBuilder(new Account(payer.publicKey(), '41'), { fee: '100', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: payee.publicKey(), asset: Asset.native(), amount: '1' }))
  .setTimeout(300)
  .build();
tx.sign(payer);
const envelope = tx.toEnvelope().toXDR('base64');
const hash = tx.hash().toString('hex');

// The stand-in. mode says how it answers the next request; it counts what ARRIVES where a redirect points, and keeps
// the body of every POST to /transactions as it came.
const seen = { landed: 0, posts: [], reads: 0 };
let mode = 'ok';
const accountAnswer = JSON.stringify({ id: payer.publicKey(), account_id: payer.publicKey(), sequence: '41', subentry_count: 0, balances: [{ asset_type: 'native', balance: '100.0000000' }], signers: [], thresholds: {}, flags: {}, data: {} });
const standIn = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    if (req.url.startsWith('/landed')) {
      seen.landed += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(accountAnswer);
    }
    if (/^30[1278]$/.test(mode)) {
      res.writeHead(Number(mode), { location: '/landed' });
      return res.end();
    }
    if (mode === 'drop') return req.socket.destroy();
    if (req.method === 'POST' && req.url === '/transactions') {
      seen.posts.push({ body, type: req.headers['content-type'] });
      if (mode === '400') {
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ status: 400, title: 'Transaction Failed', extras: { result_codes: { transaction: 'tx_bad_seq' } } }));
      }
      if (mode === '504') {
        res.writeHead(504, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ status: 504, title: 'Timeout' }));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ hash: mode === 'wrong' ? 'f'.repeat(64) : hash, ledger: 7, successful: true }));
    }
    if (req.method === 'GET' && req.url.startsWith('/accounts/')) {
      seen.reads += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(accountAnswer);
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
  });
});
let at = null;
test.before(async () => {
  await new Promise((ready, failed) => standIn.once('error', failed).listen(0, '127.0.0.1', ready));
  at = 'http://127.0.0.1:' + standIn.address().port;
});
test.after(async () => {
  standIn.closeAllConnections?.();
  await new Promise((done) => standIn.close(() => done()));
});
const client = () => new Horizon.Server(at, { allowHttp: true });

test("THE CONTROL: the SDK's client as it comes follows a redirect: the read arrives where the redirect pointed", async () => {
  mode = '307';
  const before = seen.landed;
  const account = await client().loadAccount(payer.publicKey());
  assert.equal(account.accountId(), payer.publicKey());
  assert.equal(seen.landed - before, 1);
});

test("told to follow none, no client of the SDK follows one: a read answered 302, 307 or 308 is refused, and nothing arrives where it pointed", async () => {
  const covered = sdkFollowsNoRedirect(Horizon.Server.prototype);
  for (const name of ['loadAccount', 'fetchBaseFee', 'submitTransaction']) assert.ok(covered.includes(name), name);
  for (const status of ['302', '307', '308']) {
    mode = status;
    const before = seen.landed;
    const server = client(); // a client made AFTER the class was told, as the wallet route's own is asked after it
    await assert.rejects(server.loadAccount(payer.publicKey()), undefined, status); // refused, in whatever words the SDK puts it; what matters is the next line but one
    assert.equal(server.httpClient.defaults.maxRedirects, 0);
    assert.equal(server.httpClient.defaults.maxRedirects, 0);
    assert.equal(seen.landed, before, status + ': nothing arrived');
  }
  // And a read that is simply answered still is.
  mode = 'ok';
  assert.equal((await client().loadAccount(payer.publicKey())).accountId(), payer.publicKey());
});

test("the relay: what arrives at Horizon is the page's signed bytes and nothing else; the answer comes back as Horizon gave it", async () => {
  mode = 'ok';
  seen.posts.length = 0;
  const given = await carryOnce(client(), Horizon.Server.prototype.submitTransaction, envelope, hash);
  assert.deepEqual([given.status, given.body.hash, given.body.successful], [200, hash, true]);
  assert.equal(upstreamProblem(given, hash), null);
  assert.equal(seen.posts.length, 1);
  assert.match(seen.posts[0].type, /^application\/x-www-form-urlencoded/);
  const arrived = [...new URLSearchParams(seen.posts[0].body)];
  assert.deepEqual(arrived, [['tx', envelope]]); // one field, the envelope, byte for byte
  assert.equal(envelopeDigest(arrived[0][1]), signedBytesDigest(envelope)); // one figure for the signed bytes, the same in both modules
  assert.match(envelopeDigest(envelope), /^[0-9a-f]{64}$/);
});

test('the relay: a POST answered 307 or 308 is not followed: it throws, and nothing arrives where it pointed', async () => {
  for (const status of ['307', '308']) {
    mode = status;
    const before = seen.landed;
    await assert.rejects(carryOnce(client(), Horizon.Server.prototype.submitTransaction, envelope, hash), status);
    assert.equal(seen.landed, before, status + ': nothing arrived');
  }
});

test("the relay: Horizon's own refusal is an answer; a server error, a lost answer and a misreported one are not a success", async () => {
  mode = '400';
  const refused = await carryOnce(client(), Horizon.Server.prototype.submitTransaction, envelope, hash);
  assert.deepEqual([refused.status, refused.body.extras.result_codes.transaction], [400, 'tx_bad_seq']);
  assert.match(upstreamProblem(refused, hash), /did not accept the transaction handed over: status 400/);
  mode = '504';
  await assert.rejects(carryOnce(client(), Horizon.Server.prototype.submitTransaction, envelope, hash)); // no answer that settles it: thrown, the outcome is not known
  mode = 'drop';
  await assert.rejects(carryOnce(client(), Horizon.Server.prototype.submitTransaction, envelope, hash));
  mode = 'wrong';
  const misreported = await carryOnce(client(), Horizon.Server.prototype.submitTransaction, envelope, hash);
  assert.match(upstreamProblem(misreported, hash), /names another transaction/);
  for (const [given, words] of [
    [null, /no answer/],
    [{ status: 200, body: null }, /malformed/],
    [{ status: 200, body: 'ok' }, /malformed/],
    [{ status: 200, body: [] }, /malformed/],
    [{ status: 200, body: { hash, successful: false } }, /does not say that the transaction succeeded/],
    [{ body: { hash } }, /no answer/],
  ])
    assert.match(upstreamProblem(given, hash), words);
});

test('the relay: another hash than the admitted one, or bytes that are not one transaction written the one way, leave nothing', async () => {
  mode = 'ok';
  seen.posts.length = 0;
  const submit = Horizon.Server.prototype.submitTransaction;
  await assert.rejects(carryOnce(client(), submit, envelope, 'a'.repeat(64)), /what is carried is what was admitted/);
  // The same transaction with a second signature: the hash is the same (a hash does not cover signatures), the bytes are not.
  const twice = TransactionBuilder.fromXDR(envelope, Networks.TESTNET);
  twice.sign(payee);
  const other = twice.toEnvelope().toXDR('base64');
  assert.equal(twice.hash().toString('hex'), hash);
  assert.notEqual(envelopeDigest(other), envelopeDigest(envelope));
  // Bytes with something after the transaction, or written another way, are not carried.
  for (const not of [envelope + 'AAAA', envelope.replace(/=*$/, '') + '\n', ' ' + envelope]) {
    await assert.rejects(carryOnce(client(), submit, not, hash), undefined, JSON.stringify(not.slice(-8)));
  }
  assert.equal(seen.posts.length, 0);
});

test("the harness's own reader (fetch that fails on a redirect) follows none either", async () => {
  mode = '307';
  const before = seen.landed;
  await assert.rejects(fetch(at + '/accounts/' + payer.publicKey(), { redirect: 'error' }));
  assert.equal(seen.landed, before);
  mode = 'ok';
});
