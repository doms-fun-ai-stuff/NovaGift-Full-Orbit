// Gap row 4, restart safety, against real API processes sharing one PostgreSQL.
// RIG_PORT_OFFSET=4000 node --test --test-concurrency=1 tests/reliability/restart.test.mjs
// The rig's own API is process 1. This file starts a second API process with
// the same settings on a free port above 28000 (no payout worker: the rig's
// single worker stays the only one), restarts it, and checks that a used
// sign-in challenge stays used and a retried project creation with the same
// Idempotency-Key gives one project, across processes and restarts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { API, PASSPHRASE, addr, call, prepare, race, signIn, friendbot, db, closeDb, startApi, freePort, expectStatus } from './lib.mjs';

const ROUNDS = Math.max(20, Number(process.env.RELIABILITY_ROUNDS ?? 20));
const USED = { error: 'challenge_used', message: 'This sign-in request was already used. Start signing in again.' };
let api2, port2, host;

before(async () => {
  port2 = await freePort(28100);
  api2 = await startApi(port2);
  const keypair = Keypair.random();
  await friendbot(keypair.publicKey());
  host = { keypair, token: await signIn(keypair, { from: addr(15, 0) }) };
});
after(async () => {
  await api2?.stop();
  await closeDb();
});

async function restartApi2() {
  await api2.stop();
  api2 = await startApi(port2);
}

/** A challenge from one API process, signed by the wallet (the XDR is kept in memory only). */
async function signedChallenge(api, wallet, from) {
  const { xdr } = expectStatus(await call('POST', api + '/auth/sep10/challenge', { body: { account: wallet.publicKey() }, from }), 200, 'challenge');
  const tx = TransactionBuilder.fromXDR(xdr, PASSPHRASE);
  tx.sign(wallet);
  return tx.toXDR();
}
const verifyAt = (api, signedXDR, from) => prepare('POST', api + '/auth/sep10/verify', { body: { signedXDR }, from });
const send = async (p) => (await p.ready, p.fire(), p.done);

test('a used sign-in challenge is refused by a second API process sharing the database', async () => {
  const wallet = Keypair.random();
  const signed = await signedChallenge(API, wallet, addr(25, 1));
  const first = await send(verifyAt(API, signed, addr(25, 1)));
  assert.equal(first.status, 200);
  const replay = await send(verifyAt(api2.url, signed, addr(25, 2)));
  console.log('SUMMARY row4 login-replay-across-processes first=' + first.status + ' replay=' + replay.status + ' ' + (replay.body.error ?? 'session issued'));
  assert.deepEqual([replay.status, replay.body], [401, USED]);
});

test('a used sign-in challenge is refused after the API process restarts', async () => {
  const wallet = Keypair.random();
  const signed = await signedChallenge(api2.url, wallet, addr(25, 3));
  const first = await send(verifyAt(api2.url, signed, addr(25, 3)));
  assert.equal(first.status, 200);
  await restartApi2();
  const replay = await send(verifyAt(api2.url, signed, addr(25, 4)));
  console.log('SUMMARY row4 login-replay-after-restart first=' + first.status + ' replay=' + replay.status + ' ' + (replay.body.error ?? 'session issued'));
  assert.deepEqual([replay.status, replay.body], [401, USED]);
});

test('one signed challenge sent to both API processes at the same instant signs in once, ' + ROUNDS + ' rounds', async () => {
  const outcomes = {};
  let exactlyOne = 0;
  for (let r = 1; r <= ROUNDS; r++) {
    const wallet = Keypair.random();
    const signed = await signedChallenge(r % 2 ? API : api2.url, wallet, addr(26, r, 1));
    const res = await race([verifyAt(API, signed, addr(26, r, 2)), verifyAt(api2.url, signed, addr(26, r, 3))]);
    for (const x of res) outcomes[x.status + ' ' + (x.body.error ?? 'session')] = (outcomes[x.status + ' ' + (x.body.error ?? 'session')] ?? 0) + 1;
    if (res.filter((x) => x.status === 200).length === 1 && res.some((x) => x.status === 401 && x.body.error === 'challenge_used')) exactlyOne++;
  }
  console.log('SUMMARY row4 login-race-across-processes rounds=' + ROUNDS + ' exactlyOneSession=' + exactlyOne + ' outcomes=' + JSON.stringify(outcomes));
  assert.equal(exactlyOne, ROUNDS);
});

const createAt = (api, key, body, from) =>
  prepare('POST', api + '/api/qr/projects', { token: host.token, headers: { 'Idempotency-Key': key }, body, from });
const projectsNamed = (name) => db().project.count({ where: { name, ownerWallet: host.keypair.publicKey() } });

test('a project creation retried on the second API process with the same Idempotency-Key returns the first project', async () => {
  const key = 'rel-cross-' + Date.now().toString(36);
  const body = { name: 'Retry across processes ' + key, assetCode: 'XLM', budget: '6' };
  const first = await send(createAt(API, key, body, addr(27, 1)));
  assert.equal(first.status, 200);
  const retry = await send(createAt(api2.url, key, body, addr(27, 2)));
  const other = await send(createAt(api2.url, key, { ...body, name: body.name + ' (changed)' }, addr(27, 3)));
  const n = await projectsNamed(body.name);
  console.log('SUMMARY row4 retry-key-across-processes first=' + first.status + ' retry=' + retry.status + ' sameProject=' + (retry.body.project?.id === first.body.project.id) +
    ' replayedHeader=' + (retry.headers['idempotent-replayed'] ?? 'absent') + ' projects=' + n + ' changedBody=' + other.status + ' ' + (other.body.error ?? ''));
  assert.equal(retry.status, 200);
  assert.equal(retry.body.project.id, first.body.project.id);
  assert.equal(retry.headers['idempotent-replayed'], 'true');
  assert.equal(n, 1);
  assert.deepEqual([other.status, other.body.error], [409, 'idempotency_key_reused']);
});

test('a project creation retried after the API process restarts returns the first project', async () => {
  const key = 'rel-restart-' + Date.now().toString(36);
  const body = { name: 'Retry after restart ' + key, assetCode: 'XLM', budget: '6' };
  const first = await send(createAt(api2.url, key, body, addr(27, 4)));
  assert.equal(first.status, 200);
  await restartApi2();
  const retry = await send(createAt(api2.url, key, body, addr(27, 5)));
  const n = await projectsNamed(body.name);
  console.log('SUMMARY row4 retry-key-after-restart first=' + first.status + ' retry=' + retry.status + ' sameProject=' + (retry.body.project?.id === first.body.project.id) +
    ' replayedHeader=' + (retry.headers['idempotent-replayed'] ?? 'absent') + ' projects=' + n);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.project.id, first.body.project.id);
  assert.equal(retry.headers['idempotent-replayed'], 'true');
  assert.equal(n, 1);
});

test('the same retry key sent to both API processes at the same instant creates one project, ' + ROUNDS + ' rounds', async () => {
  let one = 0;
  const statuses = {};
  for (let r = 1; r <= ROUNDS; r++) {
    const key = 'rel-race-' + r + '-' + Date.now().toString(36);
    const body = { name: 'Retry race ' + key, assetCode: 'XLM', budget: '3' };
    const res = await race([createAt(API, key, body, addr(28, r, 1)), createAt(api2.url, key, body, addr(28, r, 2))]);
    for (const x of res) statuses[x.status] = (statuses[x.status] ?? 0) + 1;
    const n = await projectsNamed(body.name);
    if (n === 1 && res.every((x) => x.status === 200) && res[0].body.project.id === res[1].body.project.id) one++;
  }
  console.log('SUMMARY row4 retry-key-race-across-processes rounds=' + ROUNDS + ' oneProjectSameAnswer=' + one + ' statuses=' + JSON.stringify(statuses));
  assert.equal(one, ROUNDS);
});
