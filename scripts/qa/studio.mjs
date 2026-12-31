import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import express from 'express';
import request from 'supertest';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { Asset, Keypair, Memo, TransactionBuilder, Networks, Operation, StrKey } from '@stellar/stellar-sdk';
import { guard, onlyScenario, wallets, database, configure, setClockOffset, web, removeRunContainers, ContainerNotCertain } from './fixture.mjs';
import { hostFundingSettings, LiveHostFundingRefused, LIVE_HOST_FUNDING_REFUSED, CIRCLE_TESTNET_USDC, horizon as HORIZON_TESTNET, SOCKET_DB, liveHostFundingAllowed } from './fixture.mjs';
import { hostFundingPage, hostFundingPageRefusal, liveHostFundingPageAllowed, LiveHostFundingPageRefused, LIVE_HOST_FUNDING_PAGE_REFUSED, webPortOf } from './fixture.mjs';
import { network, checkIntent, checkConversionCeiling, changedQuoteTerms, signableIn, stroops } from './network.mjs';

const output = console.log;
const FLOAT = '5'; // the operator's own XLM: base reserve plus network fees
// "--only hostusdc" (simulated ledger only): the journey is seven transactions when everything goes first time, and
// on the simulated ledger everything does. So seven is the ceiling: an eighth (a second conversion, deposit, gift or
// refund, or any retry) is refused before it is forwarded and fails the run. A live run would need a ceiling of its
// own, with room for the worker's retries, and its own review and approval.
const HOST_FUNDING_CEILING = 7; // the simulated journey: exactly its seven transactions
const HOST_FUNDING_LIVE_CEILING = 16; // a live run: the same seven, and room for the worker's resubmissions, as in the gift trial
// The most USDC approval 1 may name as its maximum, in stroops, held by the guard itself (network.mjs,
// checkConversionCeiling) and by the scenario before anything is signed. Live: 12 USDC, set before any look at the
// market. Simulated: 14 USDC (the simulated book's price is the scenario's own: 6 XLM cost 13.2 there).
const HOST_FUNDING_MOST_USDC_LIVE = 120000000n;
const HOST_FUNDING_MOST_USDC_SIMULATED = 140000000n;
const HOST_FUNDING_TOLERANCE_BPS = 50; // the build's default allowance; this run requires it to be that
let step = 'environment guard',
  fixture,
  net,
  live,
  only;
const passed = [];
// The written record of an "--only usdc" run: public data only (public keys by role, the issuer, figures, hashes,
// fees charged and explorer links). Never a secret key, a signed envelope, a claim link or an entry code. It is
// filled as the run goes, so a run that stops early still names the accounts and transactions it left behind.
// An "--only hostusdc" run keeps its record in the same object and the same way (its own figures under "hostFunding").
let trial = null;
// The page run of the host funding scenario (fixture.mjs, HOST_FUNDING_PAGE_KEY): the organizer funds in the real page.
let pageRun = false;
let haltThePage = null; // the page run: set while the organizer's page is open
// The page run's REFUSAL REHEARSAL (simulated ledger only): the guard's ceiling is set under the quote's maximum, so
// that the page's own conversion is refused at the interception. Such a run ends NOT A PASS, as a refused request must.
let pageRefusal = false;
const explorerOf = (kind, id) => 'https://stellar.expert/explorer/testnet/' + kind + '/' + id;
const noteTx = (label, hash) => trial?.transactions.push({ label, hash, explorer: explorerOf('tx', hash) });
/**
 * As soon as the harness has verified a transaction on the ledger: its outcome (ledger, successful, fee charged) is
 * read from the transaction's own record and written into the trial's record, for every noted transaction that has
 * none yet. A run that stops later then shows what was known; a hash without an outcome is one truly not known.
 */
async function recordOutcomes() {
  if (!trial) return;
  // Only a whole outcome is written (feeOf gives nothing otherwise): the entry then stays a hash without an outcome.
  for (const t of trial.transactions) if (!Number.isInteger(t.ledger)) Object.assign(t, (await net.feeOf(t.hash)) ?? {});
  writeReport('RUNNING');
}
// A number too large for JSON is written as its digits, so the record can always be written.
const asJson = (value) => JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
/**
 * Writes the report file. An "--only usdc" run also writes it as it goes, with the result RUNNING: when its
 * record is created, before every transaction is handed to the network (the hash is in it first) and after every
 * finished step. A run that is interrupted or crashes therefore leaves the file as it last stood.
 */
let sealed = false; // an interruption has written its record: nothing written later replaces it
let ownContainer = null; // this run's container, from before Docker is asked for it: { id (null until it exists), label, image }
function writeReport(result, failure) {
  // Host funding from USDC: what this run let out and what it refused is read anew at EVERY write, so a record written
  // at a failure or an interruption holds the refusals up to that moment and never only the first snapshot.
  if (trial && net && only === 'hostusdc') {
    try {
      trial.outbound = net.outbound();
    } catch {
      trial.outbound = { unreadable: true };
    }
  }
  const mode = live ? 'testnet' : 'simulation';
  const at = new Date().toISOString();
  const report = {
    completedAt: result === 'RUNNING' ? null : at,
    mode,
    result,
    passed,
    failure,
    capturedEmails: net?.messages.length ?? 0,
    receipts: net?.receipts ?? [],
    externalEmail: false,
    ...(trial ? { writtenAt: at, trial } : {}),
  };
  if (sealed) return report;
  const file = 'test-results/studio-' + mode + (only ? '-' + only : '') + '.json';
  try {
    mkdirSync('test-results', { recursive: true });
    // A new file beside the record, then renamed over it: what is on the disk is always a whole record, the
    // last one or the new one, never a half-written one.
    writeFileSync(file + '.writing', asJson(report) + '\n');
    renameSync(file + '.writing', file);
  } catch (error) {
    // A record that cannot be written ends the run: nothing more is handed to the network.
    net?.halt('the record could not be written');
    throw error;
  }
  if (result === 'INTERRUPTED') sealed = true;
  return report;
}
/**
 * THE JOURNAL of a host funding run, beside its record: a file that is only ever appended to. One line for each
 * thing the record is given before a signature (the purchase, the event, the quote, each approval) and one for each
 * transaction before it is handed to the network: the time, what it is, and the checksum of what the record was
 * given. Each line is written and forced onto the disk before the run goes on; if it cannot be written the run does
 * not go on. The record itself is rewritten whole at every step and so cannot show when an entry was first made;
 * the journal can, as far as this machine's clock and this program's order go, and no further.
 */
const journalFile = () => 'test-results/studio-' + (live ? 'testnet' : 'simulation') + '-hostusdc.journal';
function journal(what, facts) {
  if (only !== 'hostusdc' || !trial) return;
  mkdirSync('test-results', { recursive: true });
  const line = JSON.stringify({ at: new Date().toISOString(), what, sha256: createHash('sha256').update(asJson(facts)).digest('hex') }) + '\n';
  const fd = openSync(journalFile(), 'a', 0o600);
  try {
    writeSync(fd, line);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function ok() {
  // After an interruption no step is counted as passed, whatever was still going on when it came.
  if (interrupted) throw new Error('the run was interrupted');
  passed.push(step);
  output('PASS', step);
  if (trial) writeReport('RUNNING');
}
// The claim API path behind an emailed personal link (a saved spot or a gift).
const claimPathOf = (m) => {
  assert.ok(m.html.includes('3 XLM'));
  const u = new URL(m.html.match(/href="([^"]+)"/)[1]);
  assert.equal(u.origin, web);
  assert.match(u.pathname, /^\/claim-pass\/[0-9a-f]{64}$/);
  return '/api/qr/passes/' + u.pathname.split('/').pop();
};
const pathOfMail = (m) => {
  assert.equal(m.to, 'pass@example.invalid');
  return claimPathOf(m);
};
// funded = paid + reserved + available + excess + refunded, exactly, in stroops.
const balanced = (f) =>
  BigInt(f.paidAtomic) +
    BigInt(f.reservedAtomic) +
    BigInt(f.availableAtomic) +
    BigInt(f.excessAtomic) +
    BigInt(f.refundedAtomic) ===
  BigInt(f.fundedAtomic);

// Render an actual pixel matrix and independently decode it. Mirrors Studio's CSV link.
function scan(code) {
  const link = web + '/qr-claim?code=' + code;
  const qr = QRCode.create(link, { errorCorrectionLevel: 'M' }).modules;
  const size = (qr.size + 8) * 6;
  const px = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const r = Math.floor(y / 6) - 4,
        c = Math.floor(x / 6) - 4;
      if (r >= 0 && r < qr.size && c >= 0 && c < qr.size && qr.get(r, c)) {
        const i = (size * y + x) * 4;
        px.fill(0, i, i + 3);
      }
    }
  const decoded = jsQR(px, size, size);
  assert.equal(decoded?.data, link);
  return new URL(decoded.data).searchParams.get('code');
}

async function run() {
  live = guard(process.argv.slice(2), process.env);
  only = onlyScenario(process.argv.slice(2));
  // Both checks above refuse --testnet with hostusdc by themselves unless the run was started with the key of an
  // approved procedure (fixture.mjs, LIVE_HOST_FUNDING_KEY). Said once more here, where the two answers meet and
  // before anything exists.
  if (only === 'hostusdc' && live && !liveHostFundingAllowed()) throw new LiveHostFundingRefused();
  // The page run is the host funding scenario's own and no other's; on Testnet it has a second key and word of its
  // own (the guard above has refused it without them already; said once more here, before anything exists).
  pageRun = hostFundingPage();
  if (pageRun && only !== 'hostusdc') throw Error('The page run is the host funding scenario\'s own: use --only hostusdc with it');
  if (pageRun && live && !liveHostFundingPageAllowed()) throw new LiveHostFundingPageRefused();
  pageRefusal = hostFundingPageRefusal();
  if (pageRefusal && (!pageRun || live)) throw Error('The refusal rehearsal belongs to the page run on the simulated ledger and to nothing else');
  output((live ? 'Stellar Testnet' : 'Simulated ledger') + ' | captured mail' + (only ? ' | only ' + only : '') + (pageRun ? ' | the organizer funds the event IN THE PAGE' : ''));
  step = 'isolated PostgreSQL schema and Prisma';
  if (only === 'usdc') {
    // The record exists before the container, the keys and the network: whatever happens next has a place to be written.
    trial = {
      network: live ? Networks.TESTNET : 'simulated ledger: its hashes and explorer links resolve nowhere',
      container: null,
      // Every request for funding (Friendbot on Testnet), written here BEFORE it is made. On Testnet the trial is
      // used from the first of them, whether or not the funding step then passes.
      funding: { firstRequestAt: null, requests: [] },
      usdcIssuer: null,
      accounts: null,
      // Every transaction handed to the network, written here BEFORE it was sent: one listed here and not under
      // "transactions" may or may not be on the ledger (the procedure says how that is settled).
      submissionCeiling: live ? 16 : null,
      submissions: [],
      transactions: [],
    };
    writeReport('RUNNING');
  }
  if (only === 'hostusdc') {
    // As for the gift trial: the record exists before the container, the keys and the network object.
    // The journal beside the record begins empty: a run appends its own lines to it and to no other run's.
    if (existsSync(journalFile())) {
      if (live) throw Error('an old journal is in test-results');
      rmSync(journalFile());
    }
    trial = {
      journal: journalFile(),
      scenario: 'host funding from USDC: two approvals, one gift, one refund in XLM',
      network: live ? Networks.TESTNET : 'simulated ledger: its hashes and explorer links resolve nowhere',
      container: null,
      funding: { firstRequestAt: null, requests: [] },
      usdcIssuer: null,
      accounts: null,
      // Every transaction handed to the ledger is written under "submissions" BEFORE it is applied or sent.
      submissionCeiling: live ? HOST_FUNDING_LIVE_CEILING : HOST_FUNDING_CEILING,
      submissions: [],
      transactions: [],
    };
    writeReport('RUNNING');
  }
  // The host funding scenario gives the server Horizon Testnet's real address (behind the seal). It therefore runs
  // only with a database that has no network: one supplied as a socket folder, started and removed by whoever runs
  // this harness. With any other database it does not start.
  // (A live run has the network by its nature and uses the gift trial's own database: this run's container on loopback.)
  if (only === 'hostusdc' && !live && process.env[SOCKET_DB] === undefined)
    throw Error('The host funding scenario runs only with a database supplied as a socket folder');
  fixture = await database({
    // The moment the container exists and Docker has confirmed it is this run's: on the screen and in the record.
    onContainer: (container) => {
      // First its label alone, then the id Docker returned, then the same id confirmed: from the first of these on
      // a clean-up can find it, and from the second on only that id may be removed.
      ownContainer = container;
      if (container.confirmed) output('container', container.id, 'label', container.label, 'image', container.image);
      if (!trial) return;
      trial.container = container;
      writeReport('RUNNING');
    },
  });
  // The database took a moment to set up: an interruption that came meanwhile stops the run here, before the
  // network object below is made (the interruption's own handling ends the process).
  if (interrupted) await never();
  const { db } = fixture;
  if (trial && fixture.socket) {
    trial.database = 'supplied as a socket folder: a PostgreSQL with no network, started and removed outside this harness';
    writeReport('RUNNING');
  }
  const keys = wallets();
  const owner = keys.owner.publicKey(),
    operator = keys.operator.publicKey(),
    pool = keys.pool.publicKey(),
    scanner = keys.scanner.publicKey(),
    pass = keys.pass.publicKey(),
    giftee = keys.giftee.publicKey();
  // Host funding from USDC: both of its switches on (refused once more for a live run). Every other run: as before.
  configure(keys.pool, keys.auth, live, only === 'hostusdc' ? hostFundingSettings(live) : {});
  net = network(live, keys, {
    // On Testnet the one-gift run may hand at most sixteen transactions to the network, every retry and the
    // trustline counted; a seventeenth is refused before it is forwarded.
    submissionCeiling: live && only === 'usdc' ? 16 : only === 'hostusdc' ? (live ? HOST_FUNDING_LIVE_CEILING : HOST_FUNDING_CEILING) : null,
    // Host funding from USDC: the simulated ledger's USDC is Circle's Testnet issuer by its public address (the
    // server's Testnet path takes no other), and the simulation is sealed: it closes every way out of this process
    // and only then gives the server Horizon Testnet's real address (network.mjs, "A sealed simulation").
    // Of all socket files the sealed process may open exactly one: the supplied database's own.
    // (Simulation only: a live run talks to Testnet and is neither sealed nor given an issuer of its own.)
    ...(only === 'hostusdc' && !live ? { sealed: true, simIssuer: CIRCLE_TESTNET_USDC, localSocket: fixture.socket } : {}),
    // The scenario's own run, live or simulated: the guard's ceiling on a conversion; the server's price question
    // expected; and (live) Friendbot asked for its three accounts only.
    // conversionDue: the one amount of XLM a conversion of this run is for (the event's 6 XLM): on Testnet no
    // other amount may be priced, by the server or by the harness.
    // (The refusal rehearsal of the page run, simulated only: the GUARD's ceiling is 10 USDC, under the 13.266 the
    // simulated quote names, while the scenario's own stays 14: the guard itself must refuse what the page sends.)
    ...(only === 'hostusdc' ? { hostFundingRun: true, conversionCeiling: live ? HOST_FUNDING_MOST_USDC_LIVE : pageRefusal ? 100000000n : HOST_FUNDING_MOST_USDC_SIMULATED, conversionDue: 60000000n } : {}),
    // Before a transaction leaves: its hash goes into the record, and the record onto the disk.
    // Asked at every gate, whenever this object was made: an interruption stops everything that is not yet sent.
    mayProceed: () => (interrupted ? 'the run was interrupted' : null),
    beforeForward: (entry) => {
      if (interrupted) throw Object.assign(new Error('the run was interrupted'), { haltReason: 'the run was interrupted' });
      if (!trial) return;
      trial.submissions.push({ ...entry, at: new Date().toISOString(), explorer: explorerOf('tx', entry.hash) });
      // (host funding) and a line of the journal, on the disk before the transaction leaves.
      journal('dispatch ' + entry.n, { hash: entry.hash, kind: entry.kind, source: entry.source, to: entry.to, carrier: entry.carrier, envelopeSha256: entry.envelopeSha256 });
      writeReport('RUNNING');
    },
    // Before an account is funded: the request goes into the record, and the record onto the disk.
    beforeFunding: (account) => {
      if (interrupted) throw new Error('the run was interrupted');
      if (!trial) return;
      const at = new Date().toISOString();
      trial.funding.firstRequestAt ??= at;
      trial.funding.requests.push({ account, at, by: live ? 'Friendbot' : 'the simulated ledger' });
      writeReport('RUNNING');
    },
  });
  if (only === 'usdc') {
    // Before anything is asked of the network: the public keys of this run's accounts, so that a run that stops
    // at any later step has already said which accounts it may have left there.
    const roles = { host: owner, operator, payoutAccount: pool, recipient: keys.usdcGuest.publicKey(), xlmGuest: scanner };
    Object.assign(trial, {
      usdcIssuer: process.env.USDC_ISSUER,
      accounts: Object.fromEntries(
        Object.entries(roles).map(([role, id]) => [role, { publicKey: id, explorer: explorerOf('account', id) }]),
      ),
    });
    writeReport('RUNNING');
  }
  if (only === 'hostusdc') {
    // Before anything is asked of the ledger: the public keys of this run's accounts, and how the process is closed.
    const roles = { organizer: owner, operator, payoutAccount: pool, guest: scanner };
    Object.assign(trial, {
      usdcIssuer: process.env.USDC_ISSUER,
      accounts: Object.fromEntries(
        Object.entries(roles).map(([role, id]) => [role, { publicKey: id, explorer: explorerOf('account', id) }]),
      ),
      outbound: net.outbound(),
    });
    writeReport('RUNNING');
  }
  ok();
  step = 'load NovaGift routers and worker';
  const app = express();
  // Rate limits key on the client address; the USDC scenario's host and guests send their
  // own (X-Forwarded-For, trusted from loopback only), as separate people would.
  app.set('trust proxy', 'loopback');
  app.use(express.json());
  app.use('/auth', (await import('../../server/src/routes/auth.ts')).default);
  app.use('/api/wallet', (await import('../../server/src/routes/wallet.ts')).default);
  app.use('/api/qr', (await import('../../server/src/routes/standard.ts')).default);
  // The deposit reservation, before the Studio routes as in server.ts: the same router, built with the network's
  // clock as the server's (net.now). On Testnet that is this machine's clock. On the simulated ledger it is the
  // clock the ledger closes by, which the harness moves, so the reservation's 15-second pace of looks and its
  // 120-second time limits pass without waiting, and the server and its network agree on the time as they do live.
  const { depositAttemptRouter } = await import('../../server/src/routes/deposit-attempts.ts');
  app.use('/api/qr', depositAttemptRouter({ clock: net.now }));
  if (only === 'hostusdc') {
    // The conversion's three routes (quote, prepare, confirm), where server.ts mounts them: after the reservation's
    // and before the Studio routes, and built with the same clock as the reservation's, for the same reasons. No
    // other run mounts them: with the feature off they would answer conversion_disabled, and no other run asks.
    const { studioConversionRouter } = await import('../../server/src/routes/studio-conversions.ts');
    app.use('/api/qr', studioConversionRouter({ clock: net.now }));
  }
  app.use('/api/qr', (await import('../../server/src/routes/qr.ts')).default);
  app.use('/api/recipients', (await import('../../server/src/routes/recipients.ts')).default);
  app.use('/api/aura', (await import('../../server/src/routes/aura.ts')).default);
  app.use('/api/outbox', (await import('../../server/src/routes/outbox.ts')).default);
  app.use('/api/notify', (await import('../../server/src/routes/notify.ts')).default);
  const { OutboxWorker } = await import('../../server/src/jobs/outbox.ts');
  const { payoutInFlight } = await import('../../server/src/lib/payout-reconcile.ts');
  const { expireStalePasses } = await import('../../server/src/lib/pass-expiry.ts');
  const { countDeliveredGifts } = await import('../../server/src/lib/aura.ts');
  const { forgetQuotes } = await import('../../server/src/lib/payout-assets.ts');
  const { LOOK_INTERVAL_MS, HELD_LOOKUP_INTERVAL_MS } = await import('../../server/src/lib/deposit-attempt.ts');
  const { now: businessNow } = await import('../../server/src/lib/clock.ts');
  const { runClaimPassReminders } = await import('../../server/src/jobs/claimpass-reminders.ts');
  const { verifyClaimToken } = await import('../../server/lib/jwt.ts');
  const { logger } = await import('../../server/src/lib/log.ts');
  logger.level = 'silent';
  const api = request(app);
  async function call(path, body, token, status = 200, reason) {
    let req = body === undefined ? api.get(path) : api.post(path).send(body);
    if (token) req = req.set('Authorization', 'Bearer ' + token);
    const res = await req.timeout(60000);
    assert.equal(res.status, status);
    if (reason) assert.equal(res.body.error?.code ?? res.body.error, reason);
    return res.body;
  }
  const tick = () => new OutboxWorker().tick();
  /**
   * The worker believes no single report of what became of a payment. Its first look only notes what it saw; the gift is
   * recorded, or its bytes are replaced, after a second look that agrees, on a newer ledger and at least ten seconds later. Called
   * after the first look: checks the note, then that an early second look changes nothing, then makes the one that counts.
   */
  async function secondLook(read, makeDue) {
    const first = await read();
    const noted = first.payload.firstFailure;
    assert.ok(first.txXdr && !first.confirmedAt && !first.failedAt);
    assert.equal(noted?.txHash, first.txHash);
    const lookAgain = async () => {
      net.closeLedger();
      await makeDue();
      await tick();
    };
    await lookAgain();
    assert.ok(Date.now() < noted.readAt + 10_000, 'the early look came too late to show anything');
    const early = await read();
    assert.deepEqual(
      [early.txHash, early.txXdr, early.attempts, early.payload.firstFailure, early.confirmedAt, early.failedAt],
      [first.txHash, first.txXdr, first.attempts, noted, null, null],
    );
    await pause(noted.readAt + 10_050 - Date.now());
    await lookAgain();
  }
  ok();
  step = 'three funded wallets and two new destinations';
  await net.setup();
  ok();
  step = 'owner signs the NovaGift login challenge';
  const challenge = await call('/auth/sep10/challenge', { account: owner });
  assert.equal(challenge.networkPassphrase, Networks.TESTNET);
  const authTx = TransactionBuilder.fromXDR(challenge.xdr, Networks.TESTNET);
  assert.equal(authTx.source, keys.auth.publicKey());
  assert.equal(authTx.operations.length, 1);
  assert.equal(authTx.operations[0].type, 'manageData');
  assert.equal(authTx.operations[0].source, owner);
  assert.equal(authTx.operations[0].name, 'localhost auth');
  assert.ok(keys.auth.verify(authTx.hash(), authTx.signatures[0].signature()));
  authTx.sign(keys.owner);
  const { token, sub } = await call('/auth/sep10/verify', { signedXDR: authTx.toXDR() });
  assert.equal(sub, owner);
  assert.ok(token);
  ok();

  const auraOf = () => call('/api/aura', undefined, token);
  const expectAura = async (gifts) => {
    const aura = await auraOf();
    assert.deepEqual([aura.wallet, aura.giftsDelivered, aura.auraPoints, aura.pointsPerGift], [owner, gifts, gifts * 10, 10]);
    return aura;
  };

  step = 'Aura Points count only confirmed gift payouts from the wallet\'s own projects';
  // Fixture rows in this run's private schema, removed before anything else runs.
  const host = Keypair.random().publicKey();
  const fixtureProject = (ownerWallet) =>
    db.project.create({ data: { name: 'Aura fixture', assetCode: 'XLM', budget: '1', ownerWallet } });
  const [mine, theirs, unowned] = await Promise.all([
    fixtureProject(host),
    fixtureProject(Keypair.random().publicKey()),
    fixtureProject(null),
  ]);
  const someGuest = Keypair.random().publicKey();
  const payout = (project, sponsorType, state, recipient = someGuest) =>
    db.outbox.create({
      data: {
        type: 'QR_PAYOUT',
        payload: { projectId: project.id, sponsorType, recipient, amount: '3', assetCode: 'XLM', claimId: 'fixture' },
        runAfter: new Date(Date.now() + 3_600_000), // never picked up by the worker
        ...(state === 'confirmed' ? { confirmedAt: new Date(), processedAt: new Date() } : {}),
        ...(state === 'failed' ? { failedAt: new Date(), attempts: 5 } : {}),
      },
    });
  const fixtures = await Promise.all([
    payout(mine, 'QR_EVENT', 'confirmed'),
    payout(mine, 'CLAIM_PASS', 'confirmed'),
    payout(mine, 'GIFT', 'confirmed'),
    payout(mine, 'GIFT', 'queued'),
    payout(mine, 'QR_EVENT', 'failed'),
    payout(mine, 'REFUND', 'confirmed'),
    payout(theirs, 'QR_EVENT', 'confirmed'),
    payout(unowned, 'GIFT', 'confirmed'),
    payout(mine, 'QR_EVENT', 'confirmed', host), // a gift to the host's own wallet earns nothing
  ]);
  try {
    assert.equal(await countDeliveredGifts(db, host), 3);
  } finally {
    await db.outbox.deleteMany({ where: { id: { in: fixtures.map((f) => f.id) } } });
    await db.project.deleteMany({ where: { id: { in: [mine.id, theirs.id, unowned.id] } } });
  }
  await call('/api/aura', undefined, null, 401, 'missing_token');
  const fresh = await expectAura(0);
  assert.deepEqual(fresh.nextUnlock, { skinId: 'holoBlue', minAuraPoints: 10, pointsToGo: 10 });
  ok();

  const fundingOf = async (base) => (await call(base + '/funding', undefined, token)).funding;
  // The float is cached and never waits long for Horizon, so right after money
  // moved it can briefly read as null while a fresh read completes.
  async function floatOf(base) {
    for (let i = 0; ; i++) {
      const { float } = await fundingOf(base);
      if (float || i === 9) return float;
      await pause(500);
    }
  }
  // Horizon can index a just-closed ledger a moment late; the API answers 404 until then.
  async function postDeposit(base, txHash, status = 200, reason) {
    for (let i = 0; ; i++) {
      const res = await api
        .post(base + '/deposits')
        .set('Authorization', 'Bearer ' + token)
        .send({ txHash })
        .timeout(60000);
      if (status === 200 && res.status === 404 && i < 10) {
        await pause(1000);
        continue;
      }
      assert.equal(res.status, status);
      if (reason) assert.equal(res.body.error, reason);
      return res.body;
    }
  }
  /** A request that carries a window's Idempotency-Key (deposits/prepare, deposits/reconcile). Resolves { status, body, headers }. */
  async function keyed(path, key, body, as = token) {
    let req = api.post(path).send(body);
    if (as) req = req.set('Authorization', 'Bearer ' + as);
    if (key !== undefined) req = req.set('Idempotency-Key', key);
    const res = await req.timeout(60000);
    return { status: res.status, body: res.body, headers: res.headers };
  }
  /**
   * The reservation looks at the ledger for one project and one wallet at most once in 15 seconds (prepare and
   * Check again share that pace; a request inside it is answered 429 look_throttled). A check that looks at the
   * same project again lets that time pass first: on the network's clock at once, on Testnet by waiting.
   */
  const nextLook = () => net.wait(LOOK_INTERVAL_MS / 1000);
  /** One browser window's key, made once and reused for its retries. */
  const windowKey = () => 'qa-window-' + randomBytes(8).toString('hex');
  const prepare = (base, key, expectedDueAtomic, as) => keyed(base + '/deposits/prepare', key, { expectedDueAtomic }, as);
  const reconcile = (base, key) => keyed(base + '/deposits/reconcile', key, {});
  const xlmOf = (atomic) => (BigInt(atomic) / 10000000n).toString() + '.' + (BigInt(atomic) % 10000000n).toString().padStart(7, '0');
  /**
   * An answer that releases nothing: no transaction, and not a trace of the one that is reserved. ownHash: the
   * answer is Check again's to the window that prepared it, which is told the hash of its own payment (so that it
   * recognises it after a reload) and nothing else of it.
   */
  function nothingToSign(body, reserved, { ownHash = false } = {}) {
    assert.ok(!('xdr' in body) && !('horizonUrl' in body));
    if (!reserved) return;
    const text = JSON.stringify(body);
    for (const part of [reserved.xdr, reserved.attempt.id]) assert.ok(!text.includes(part));
    assert.equal(text.split(reserved.attempt.txHash).length - 1, ownHash ? 1 : 0);
  }

  /**
   * A prepared payment, checked before any wallet sees it as the browser checks it (assertPreparedPayment in
   * src/services/xlm.ts): the one native payment of the amount due from the owner to the distribution account
   * under the project's memo, with a time limit, and the very transaction that was reserved. Returns it unsigned.
   */
  async function checkPrepared(answer, { memo, dueAtomic, route = 'XLM' }) {
    assert.equal(answer.status, 200);
    const { attempt, xdr, networkPassphrase, horizonUrl, deposit: named, funding } = answer.body;
    // route: 'XLM', or 'USDC' for the deposit that follows a conversion (it funds from the converted XLM; the payment itself is the same).
    assert.deepEqual([attempt.kind, attempt.route, attempt.state, attempt.amountAtomic], ['DEPOSIT', route, 'PREPARED', dueAtomic]);
    assert.match(attempt.txHash, /^[0-9a-f]{64}$/);
    assert.match(attempt.validUntil, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    assert.equal(networkPassphrase, Networks.TESTNET);
    assert.equal(horizonUrl, process.env.HORIZON_URL);
    assert.equal(funding.shortfallAtomic, dueAtomic);
    const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase);
    checkIntent(tx, owner, pool, xlmOf(dueAtomic), 'payment', memo);
    assert.equal(tx.operations[0].source, undefined); // drawn from the owner's account and from nowhere else
    assert.equal(tx.signatures.length, 0); // never a signed one
    assert.equal(tx.hash().toString('hex'), attempt.txHash);
    assert.deepEqual(named, { destination: pool, memo, memoType: 'text', amountAtomic: dueAtomic, networkFeeAtomic: tx.fee });
    assert.equal(tx.sequence, (BigInt((await net.server.loadAccount(owner)).sequenceNumber()) + 1n).toString());
    // Valid for 120 seconds of whole-second time on the server's clock, and validUntil says the same moment.
    const maxTime = Number(tx.timeBounds.maxTime);
    const now = Math.floor(net.now() / 1000);
    assert.equal(Number(tx.timeBounds.minTime), 0);
    assert.equal(maxTime * 1000, Date.parse(attempt.validUntil));
    assert.ok(maxTime > now && maxTime <= now + 120);
    return tx;
  }

  /**
   * The host pays what a project still needs, as its funding panel does: the server prepares and reserves the
   * one payment (the amount due, from the funding answer), the page checks it, the wallet signs it, the server
   * is asked once more with the same window's key, and only then it is submitted. `amount` is what the check
   * expects to be due. Returns the hash, which the caller posts. `prepared` is an answer this window already holds.
   */
  async function payDue(label, base, amount, { key = windowKey(), prepared, beforeSign, beforeSubmit, route = 'XLM' } = {}) {
    const funding = await fundingOf(base);
    const dueAtomic = funding.shortfallAtomic;
    assert.equal(BigInt(dueAtomic), stroops(amount));
    assert.equal(funding.deposit.amountDueAtomic, dueAtomic);
    const memo = funding.deposit.memo;
    let hash;
    await net.transfer(label, [[owner, pool, amount, 'payment', memo]], async () => {
      const first = prepared ?? (await prepare(base, key, dueAtomic));
      const tx = await checkPrepared(first, { memo, dueAtomic, route });
      // What is about to be signed, for a caller that writes it down first: the reservation and the memo just read.
      await beforeSign?.({ attempt: first.body.attempt, memo });
      tx.sign(keys.owner);
      assert.equal(tx.hash().toString('hex'), first.body.attempt.txHash); // a signature changes no hash
      // Asked once more before anything is sent: the same window is given the same transaction, or nothing is sent.
      const again = await prepare(base, key, dueAtomic);
      assert.deepEqual([again.status, again.body.attempt?.txHash, again.body.xdr], [200, first.body.attempt.txHash, first.body.xdr]);
      await beforeSubmit?.();
      hash = (await net.server.submitTransaction(tx)).hash;
      assert.equal(hash, first.body.attempt.txHash);
      return hash;
    });
    return hash;
  }

  /**
   * A payment from a wallet outside the app, which builds its own transaction: a partial amount, another
   * project's memo, or one whose hash nobody posts. Never through the app's own builder, which refuses a
   * project's memo, and never reserved.
   */
  async function outsidePayment(label, amount, memo) {
    let hash;
    await net.transfer(label, [[owner, pool, amount, 'payment', memo]], async () => {
      const builder = new TransactionBuilder(await net.server.loadAccount(owner), { fee: '100', networkPassphrase: Networks.TESTNET })
        .addOperation(Operation.payment({ destination: pool, asset: Asset.native(), amount }))
        .setTimeout(120);
      if (memo) builder.addMemo(Memo.text(memo));
      const tx = builder.build();
      tx.sign(keys.owner);
      hash = (await net.server.submitTransaction(tx)).hash;
      assert.equal(hash, tx.hash().toString('hex'));
      return hash;
    });
    return hash;
  }

  // The operator's own XLM opens the shared distribution account (its reserve and fees).
  async function openDistributionAccount() {
    step = 'operator float opens the shared distribution account';
    await net.transfer('operator-float', [[operator, pool, FLOAT, 'createAccount']], async () => {
      const source = await net.server.loadAccount(operator);
      const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: Networks.TESTNET })
        .addOperation(Operation.createAccount({ destination: pool, startingBalance: FLOAT }))
        .setTimeout(120)
        .build();
      tx.sign(keys.operator);
      const hash = (await net.server.submitTransaction(tx)).hash;
      noteTx('operator-float', hash);
      return hash;
    });
    await recordOutcomes();
    ok();
  }

  /** Requests from one client address (a host or a guest on their own device). */
  function callFrom(ip) {
    return async (path, body, auth, status = 200, reason) => {
      let req = body === undefined ? api.get(path) : api.post(path).send(body);
      req = req.set('X-Forwarded-For', ip);
      if (auth) req = req.set('Authorization', 'Bearer ' + auth);
      const res = await req.timeout(60000);
      assert.equal(res.status, status);
      if (reason) assert.equal(res.body.error, reason);
      return res.body;
    };
  }

  /**
   * The wizard's drafts: a retried create with the same Idempotency-Key gives
   * back the same project, a draft can be renamed, an unfunded one is deleted
   * with its event and tickets, and anything live or funded is refused.
   */
  async function draftScenario(liveBase, fundedDraftBase) {
    step = 'drafts: a retried create returns the same project, a draft is renamed, then deleted; live and funded ones are refused';
    const ip = '198.51.100.30';
    const host = callFrom(ip);
    const key = 'qa-wizard-' + randomBytes(6).toString('hex');
    const createDraft = () =>
      api
        .post('/api/qr/projects')
        .set('X-Forwarded-For', ip)
        .set('Authorization', 'Bearer ' + token)
        .set('Idempotency-Key', key)
        .send({ name: 'NovaGift QA abandoned draft', assetCode: 'XLM', budget: '6' })
        .timeout(60000);
    const [first, again] = [await createDraft(), await createDraft()];
    assert.deepEqual([first.status, again.status, again.headers['idempotent-replayed']], [200, 200, 'true']);
    const draft = first.body.project;
    assert.equal(again.body.project.id, draft.id);
    assert.equal(await db.project.count({ where: { name: 'NovaGift QA abandoned draft' } }), 1);
    const draftBase = '/api/qr/projects/' + draft.id;
    const { event: draftEvent } = await host(
      '/api/qr/events',
      {
        projectId: draft.id,
        startAt: new Date(Date.now() + 3600000).toISOString(),
        endAt: new Date(Date.now() + 7200000).toISOString(),
        eventType: 'POOL',
        poolSize: 2,
        amount: '3',
      },
      token,
    );
    await host('/api/qr/events/' + draftEvent.id + '/codes', { count: 2 }, token);
    const rename = (body, status = 200, reason) =>
      api.patch(draftBase).set('X-Forwarded-For', ip).set('Authorization', 'Bearer ' + token).send(body).timeout(60000).then((res) => {
        assert.equal(res.status, status);
        if (reason) assert.equal(res.body.error, reason);
        return res.body;
      });
    assert.equal((await rename({ name: 'NovaGift QA renamed draft' })).project.name, 'NovaGift QA renamed draft');
    await rename({ budget: '5' }, 400, 'budget_exceeded'); // two 3 XLM gifts need 6
    const remove = (base, status, reason) =>
      api.delete(base).set('X-Forwarded-For', ip).set('Authorization', 'Bearer ' + token).timeout(60000).then((res) => {
        assert.equal(res.status, status);
        if (reason) assert.equal(res.body.reason, reason);
        return res.body;
      });
    assert.deepEqual(await remove(draftBase, 200), { deleted: true, projectId: draft.id });
    assert.equal(await db.project.count({ where: { id: draft.id } }), 0);
    assert.equal(await db.qrEvent.count({ where: { id: draftEvent.id } }), 0);
    assert.equal(await db.qrCode.count({ where: { eventId: draftEvent.id } }), 0);
    await host(draftBase, undefined, token, 404, 'project_not_found'); // a stale link is not a session problem
    assert.equal((await remove(liveBase, 409, 'not_draft')).error, 'project_not_deletable');
    assert.equal((await remove(fundedDraftBase, 409, 'funded')).error, 'project_not_deletable');
    await rename({ name: 'x' }, 404, 'project_not_found'); // the deleted draft: nothing to rename
    const liveEdit = await api.patch(liveBase).set('X-Forwarded-For', ip).set('Authorization', 'Bearer ' + token).send({ name: 'x' });
    assert.deepEqual([liveEdit.status, liveEdit.body.error, liveEdit.body.reason], [409, 'project_not_editable', 'not_draft']);
    ok();

    step = 'drafts: a payment that reached the ledger but was never posted is found by the scan, and the draft cannot be deleted';
    const unposted = (await host('/api/qr/projects', { name: 'NovaGift QA paid, never posted', assetCode: 'XLM', budget: '3' }, token)).project;
    const unpostedBase = '/api/qr/projects/' + unposted.id;
    const { event: unpostedEvent } = await host(
      '/api/qr/events',
      {
        projectId: unposted.id,
        startAt: new Date(Date.now() + 3600000).toISOString(),
        endAt: new Date(Date.now() + 7200000).toISOString(),
        eventType: 'POOL',
        poolSize: 1,
        amount: '3',
      },
      token,
    );
    // The host pays from a wallet outside the app, and nobody posts the hash.
    const lostHash = await outsidePayment('draft-unposted', '3', unpostedEvent.depositMemo);
    assert.equal((await fundingOf(unpostedBase)).fundedAtomic, '0');
    const found = await host(unpostedBase + '/deposits/scan', {}, token);
    assert.deepEqual(
      [found.recorded, found.found, found.refused, found.complete, found.funding.fundedAtomic, found.funding.isFullyFunded],
      [1, 1, 0, true, '30000000', true],
    );
    assert.equal(found.funding.deposits[0].txHash, lostHash);
    const throttled = await host(unpostedBase + '/deposits/scan', {}, token, 429, 'scan_throttled');
    assert.ok(throttled.retryAfterSeconds > 0);
    assert.equal((await postDeposit(unpostedBase, lostHash)).alreadyRecorded, true); // posting it later changes nothing
    assert.equal((await remove(unpostedBase, 409, 'funded')).error, 'project_not_deletable');
    assert.equal(await db.eventDeposit.count({ where: { eventId: unpostedEvent.id } }), 1);
    // The money is not stranded: the host ends the event and takes it back through the usual refund.
    assert.equal((await host(unpostedBase + '/end', {}, token)).project.status, 'ENDED');
    await net.transfer('draft-unposted-refund', [[pool, owner, '3', 'payment']], async () => {
      const refund = await host(unpostedBase + '/refund', {}, token);
      assert.equal(refund.refundAtomic, '30000000');
      await tick();
      const job = await db.outbox.findUniqueOrThrow({ where: { id: refund.payout.id } });
      assert.ok(job.confirmedAt);
      return job.txHash;
    });
    assert.ok(balanced(await fundingOf(unpostedBase)));
    ok();
  }

  /**
   * Guests who trust USDC may receive it, converted from the gift's XLM by a
   * path payment; the event is still debited exactly the gift's XLM. Testnet
   * runs the essentials (one USDC payout, one guest without the trustline);
   * simulation adds Save My Spot, a STANDARD gift and the fallbacks.
   */
  async function usdcScenario() {
    const host = callFrom('198.51.100.20');
    const guest = callFrom('198.51.100.21');
    const usdcGuest = keys.usdcGuest.publicKey();
    const tickets = live ? 2 : 8;
    const jobFor = (id) => db.outbox.findUniqueOrThrow({ where: { dedupeKey: 'qr_payout:' + id } });
    const soon = (id) => db.outbox.update({ where: { dedupeKey: 'qr_payout:' + id }, data: { runAfter: new Date(0) } });
    async function settle(ids) {
      for (let round = 0; round < 5 && !(await Promise.all(ids.map(jobFor))).every((j) => j.confirmedAt); round++) {
        await Promise.all(ids.map(soon));
        await tick();
      }
      const jobs = await Promise.all(ids.map(jobFor));
      for (const job of jobs) assert.ok(job.confirmedAt && job.processedAt && !job.failedAt);
      return jobs;
    }
    let tix = [];
    const options = (address, code = tix[0]) => guest('/api/qr/payout-options?address=' + address + '&code=' + code);
    const codeOf = (code) => db.qrCode.findUniqueOrThrow({ where: { code } });
    // What a refused claim must leave exactly as it was, read right before and right after it: the event's
    // redeemed count with its spent and paid stroops, the ticket, the funding summary (without the float: the
    // operator's own XLM is a cached decoration that can briefly read as null), and a pass with its link.
    const countersOf = (where) => db.qrEvent.findUniqueOrThrow({ where, select: { redeemed: true, spentAtomic: true, paidAtomic: true } });
    const ticketOf = (code) => db.qrCode.findUniqueOrThrow({ where: { code }, select: { status: true, claimedAt: true } });
    const moneyOf = async (base) => ({ ...(await fundingOf(base)), float: null });
    const passOf = async (id) => ({
      row: await db.claimPass.findUniqueOrThrow({
        where: { id },
        select: { status: true, tokenHash: true, redeemedAt: true, walletAddress: true, claimTxHash: true, replyKeyHash: true, qrCodeId: true },
      }),
      links: await db.claimPassToken.findMany({ where: { claimPassId: id }, select: { id: true, usedAt: true } }),
      queued: await db.outbox.count({ where: { dedupeKey: 'qr_payout:' + id } }),
    });
    // A saved spot's link and an emailed gift's link are the token whose hash is on the pass itself: a redemption
    // marks that pass REDEEMED with its wallet and time. Only a reminder link is a ClaimPassToken row, marked usedAt.
    function stillIssued(pass, link) {
      assert.deepEqual(
        [pass.row.status, pass.row.redeemedAt, pass.row.walletAddress, pass.row.claimTxHash, pass.row.replyKeyHash, pass.row.tokenHash],
        ['ISSUED', null, null, null, null, createHash('sha256').update(link.split('/').pop()).digest('hex')],
      );
      assert.deepEqual(pass.links, []); // no reminder went out in this scenario, so a link row of any kind would be a change
      assert.equal(pass.queued, 0);
    }
    const giftsBefore = (await auraOf()).giftsDelivered;
    process.env.USDC_PAYOUTS = 'true';
    try {
      step = 'USDC: an event funded in XLM like any other';
      const usdcProject = (
        await host('/api/qr/projects', { name: 'NovaGift QA USDC gifts', assetCode: 'XLM', budget: String(tickets * 3) }, token)
      ).project;
      const usdcBase = '/api/qr/projects/' + usdcProject.id;
      const { event: usdcEvent } = await host(
        '/api/qr/events',
        {
          projectId: usdcProject.id,
          startAt: new Date(Date.now() - 120000).toISOString(),
          endAt: new Date(Date.now() + 3600000).toISOString(),
          eventType: 'POOL',
          poolSize: tickets,
          amount: '3',
          redemptionMode: 'DURING_EVENT_AND_AFTER',
        },
        token,
      );
      const depositHash = await payDue('usdc-deposit', usdcBase, String(tickets * 3));
      noteTx('usdc-deposit', depositHash);
      await recordOutcomes();
      await postDeposit(usdcBase, depositHash);
      assert.equal((await host(usdcBase + '/activate', {}, token)).project.status, 'ACTIVE');
      tix = (await host('/api/qr/events/' + usdcEvent.id + '/codes', { count: tickets }, token)).codes;
      ok();

      step = "USDC: a wallet with the USDC trustline is offered USDC for its ticket's own amount; one without is not";
      await net.trust(keys.usdcGuest);
      // On Testnet the trustline is the recipient's own transaction; in simulation it is set on the ledger directly.
      const trustline = net.receipts.findLast((r) => r.label === 'usdc-trustline');
      if (trustline) noteTx('usdc-trustline', trustline.hash);
      await recordOutcomes();
      const offered = await options(usdcGuest);
      assert.equal(offered.amountAtomic, '30000000');
      assert.deepEqual(offered.options[0], { asset: 'XLM', available: true });
      const usdc = offered.options[1];
      assert.equal(usdc.available, true);
      assert.equal(BigInt(usdc.minReceiveAtomic), (BigInt(usdc.estimateAtomic) * 9900n) / 10000n);
      assert.deepEqual(offered.usdc, { code: 'USDC', issuer: process.env.USDC_ISSUER });
      assert.equal(offered.pricesAreTestnet, true);
      assert.deepEqual((await options(scanner)).options[1], { asset: 'USDC', available: false, reason: 'no_trustline' });
      await guest('/api/qr/payout-options?address=nope&code=' + tix[0], undefined, null, 400, 'invalid_wallet');
      await guest('/api/qr/payout-options?address=' + usdcGuest + '&amountAtomic=1', undefined, null, 400, 'gift_required');
      await guest('/api/qr/payout-options?address=' + usdcGuest + '&code=NOSUCHCODE', undefined, null, 404, 'gift_not_found');
      ok();

      step = 'USDC: switched off, nothing offers or accepts USDC and nothing is consumed';
      process.env.USDC_PAYOUTS = 'false';
      assert.deepEqual((await options(usdcGuest)).options[1], { asset: 'USDC', available: false, reason: 'unavailable' });
      await guest('/api/qr/claim', { code: tix[0], wallet: usdcGuest, receiveAsset: 'USDC' }, null, 503, 'usdc_unavailable');
      assert.equal((await guest('/api/qr/' + tix[0])).active, true);
      process.env.USDC_PAYOUTS = 'true';
      ok();

      step = 'USDC: a QR ticket paid in USDC, at least the promised minimum, once; an XLM claim beside it';
      const refused = await guest('/api/qr/claim', { code: tix[1], wallet: scanner, receiveAsset: 'USDC' }, null, 400, 'usdc_trustline_required');
      assert.equal(refused.reason, 'no_trustline');
      // A claim that names a higher minimum than the quote now gives (the page showed an older, better quote) is
      // refused with the new figures and consumes nothing: the ticket stays claimable and no payout is queued.
      const quoted = (await options(usdcGuest)).options[1];
      // One stroop more in simulation, where the price is fixed. On Testnet the market can rise between the two
      // calls once the 15 second quote cache has run out, so the figure is doubled and only the reason is compared.
      const shownTooHigh = (BigInt(quoted.minReceiveAtomic) * (live ? 2n : 1n) + 1n).toString();
      const ticketAtRest = async () => ({
        event: await countersOf({ id: usdcEvent.id }),
        ticket: await ticketOf(tix[0]),
        funding: await moneyOf(usdcBase),
      });
      const beforeRefusal = await ticketAtRest();
      const changed = await guest(
        '/api/qr/claim',
        { code: tix[0], wallet: usdcGuest, receiveAsset: 'USDC', shownMinReceiveAtomic: shownTooHigh },
        null, 409, 'usdc_quote_changed',
      );
      assert.equal(changed.reason, 'quote_changed');
      assert.ok(BigInt(changed.minReceiveAtomic) < BigInt(shownTooHigh)); // the answered minimum is below the one shown
      if (!live) assert.deepEqual([changed.minReceiveAtomic, changed.estimateAtomic], [quoted.minReceiveAtomic, quoted.estimateAtomic]);
      // Read at once, before anything else is asked: the refusal booked nothing. The event redeemed, spent and paid
      // what it had, its funding summary (funded, paid, reserved, available, excess, refunded) is the same to the
      // stroop, and the ticket is ACTIVE and unclaimed.
      const afterRefusal = await ticketAtRest();
      assert.deepEqual(afterRefusal, beforeRefusal);
      assert.deepEqual([afterRefusal.ticket.status, afterRefusal.ticket.claimedAt], ['ACTIVE', null]);
      assert.ok(balanced(afterRefusal.funding));
      assert.equal((await guest('/api/qr/' + tix[0])).active, true);
      assert.equal(await db.outbox.count({ where: { dedupeKey: 'qr_payout:' + (await codeOf(tix[0])).id } }), 0);
      await guest('/api/qr/claim', { code: tix[0], wallet: usdcGuest, receiveAsset: 'USDC', shownMinReceiveAtomic: '0' }, null, 400, 'validation_failed');
      assert.equal((await guest('/api/qr/' + tix[0])).active, true);
      // The minimum the page showed, or less, is accepted with the server's own minimum. On Testnet the market
      // can move between the two calls, so only the simulation sends a figure: exactly the minimum it was just
      // quoted, which is what the page sends (the saved spot and the emailed gift below send one stroop less).
      // Another issuer's USDC than the pinned one is another asset: refused like a changed quote, nothing consumed.
      const otherIssuer = await guest(
        '/api/qr/claim',
        { code: tix[0], wallet: usdcGuest, receiveAsset: 'USDC', shownUsdcIssuer: Keypair.random().publicKey() },
        null, 409, 'usdc_quote_changed',
      );
      assert.equal(otherIssuer.reason, 'issuer_changed');
      assert.deepEqual(await ticketAtRest(), beforeRefusal);
      // What the payout account has sent so far, and its sequence number, from the ledger: the recount below starts here.
      const poolSentBefore = await net.sentBy(pool);
      const poolSequenceBefore = await net.sequenceOf(pool);
      // As the page does, on Testnet too: the options are read, and the claim names the issuer and the minimum it was
      // just shown. If the quote fell in between (Testnet's market moves), the claim is refused with nothing consumed
      // and the options are read again: three claims at most, and one only in simulation, where the price is fixed.
      const rounds = [];
      let claimed;
      for (;;) {
        const offer = await options(usdcGuest);
        const seen = offer.options[1];
        assert.equal(seen.available, true);
        assert.equal(BigInt(seen.minReceiveAtomic), (BigInt(seen.estimateAtomic) * 9900n) / 10000n); // the estimate less 1 per cent, in every round
        assert.deepEqual(offer.usdc, { code: 'USDC', issuer: process.env.USDC_ISSUER });
        if (!live) assert.deepEqual([seen.minReceiveAtomic, seen.estimateAtomic], [quoted.minReceiveAtomic, quoted.estimateAtomic]);
        const answer = await api
          .post('/api/qr/claim')
          .set('X-Forwarded-For', '198.51.100.21')
          .send({ code: tix[0], wallet: usdcGuest, receiveAsset: 'USDC', shownUsdcIssuer: offer.usdc.issuer, shownMinReceiveAtomic: seen.minReceiveAtomic })
          .timeout(60000);
        rounds.push({
          shownEstimateAtomic: seen.estimateAtomic,
          shownMinReceiveAtomic: seen.minReceiveAtomic,
          shownIssuer: offer.usdc.issuer,
          quotedAt: seen.quotedAt,
          answer: answer.status === 200 ? 'accepted' : [answer.status, answer.body.error, answer.body.reason].join(' '),
        });
        if (trial) trial.quoteRounds = rounds;
        if (answer.status === 200) {
          claimed = answer.body;
          break;
        }
        assert.deepEqual([answer.status, answer.body.error, answer.body.reason], [409, 'usdc_quote_changed', 'quote_changed']);
        assert.ok(live && rounds.length < 3, 'the quote kept falling: three claims were refused');
        assert.deepEqual(await ticketAtRest(), beforeRefusal);
      }
      assert.equal(claimed.receiveAsset, 'USDC');
      const promised = claimed.minReceiveAtomic;
      assert.ok(BigInt(promised) > 0n);
      // The promise is the server's own minimum at the claim: never under the one the guest was shown.
      assert.ok(BigInt(promised) >= BigInt(rounds.at(-1).shownMinReceiveAtomic));
      if (!live) assert.equal(promised, quoted.minReceiveAtomic);
      // Read before the worker touches the payout: the stored promise is the one that was answered.
      const storedClaim = (await jobFor((await codeOf(tix[0])).id)).payload;
      assert.deepEqual([storedClaim.requestedAsset, storedClaim.minReceiveAtomic], ['USDC', promised]);
      // With the minimum goes the issuer it was quoted in: the worker pays that USDC or XLM, never another USDC.
      assert.equal(storedClaim.requestedIssuer, process.env.USDC_ISSUER);
      // A used ticket is refused as used before the quote is looked at: a replay cannot be told "nothing was claimed".
      const replayed = await api.post('/api/qr/claim').set('X-Forwarded-For', '198.51.100.21')
        .send({ code: tix[0], wallet: usdcGuest, receiveAsset: 'USDC', shownMinReceiveAtomic: shownTooHigh }).timeout(60000);
      assert.deepEqual([replayed.status >= 400 && replayed.status < 500, replayed.body.error], [true, 'code_already_used']);
      const usdcCode = await codeOf(tix[0]);
      const sentBefore = net.submissions.length;
      const recipientBefore = { usdcAtomic: await net.usdcBalance(usdcGuest), xlmAtomic: await net.balance(usdcGuest) };
      await net.transfer('usdc-qr', [[pool, usdcGuest, '3', 'pathPaymentStrictSend', null, promised]], async () => {
        if (!live) {
          net.fault('apply-then-timeout'); // the path payment lands, its answer is lost
          await soon(usdcCode.id);
          await tick();
          await secondLook(() => jobFor(usdcCode.id), () => soon(usdcCode.id));
        }
        return (await settle([usdcCode.id]))[0].txHash;
      });
      noteTx('usdc-qr', (await jobFor(usdcCode.id)).txHash);
      await recordOutcomes();
      if (!live) {
        // Reconciled by hash: one path payment was ever sent, the one whose answer was lost.
        const sent = net.submissions.slice(sentBefore);
        assert.deepEqual(sent.map((s) => [s.to, s.fault]), [[usdcGuest, 'apply-then-timeout']]);
      }
      const plain = await guest('/api/qr/claim', { code: tix[1], wallet: scanner });
      assert.deepEqual([plain.receiveAsset, plain.minReceiveAtomic], ['XLM', null]);
      const plainCode = await codeOf(tix[1]);
      await net.transfer('usdc-event-xlm', [[pool, scanner, '3', 'payment']], async () => (await settle([plainCode.id]))[0].txHash);
      noteTx('usdc-event-xlm', (await jobFor(plainCode.id)).txHash);
      await recordOutcomes();
      const shown = (await guest('/api/qr/' + tix[0])).payout;
      assert.deepEqual(
        [shown.amountAtomic, shown.requestedAsset, shown.deliveredAsset, shown.minReceiveAtomic, shown.fallbackReason],
        ['30000000', 'USDC', 'USDC', promised, null],
      );
      assert.equal(BigInt(shown.deliveredAmountAtomic), await net.deliveredUsdc(shown.txHash));
      assert.ok(BigInt(shown.deliveredAmountAtomic) >= BigInt(promised));
      const plainPaid = (await guest('/api/qr/' + tix[1])).payout;
      assert.deepEqual([plainPaid.requestedAsset, plainPaid.deliveredAsset, plainPaid.deliveredAmountAtomic], ['XLM', 'XLM', '30000000']);
      // The recipient's wallet on the ledger: the USDC that was delivered and nothing else; its XLM did not move.
      const recipientAfter = { usdcAtomic: await net.usdcBalance(usdcGuest), xlmAtomic: await net.balance(usdcGuest) };
      assert.equal(recipientAfter.usdcAtomic - recipientBefore.usdcAtomic, BigInt(shown.deliveredAmountAtomic));
      assert.equal(recipientAfter.xlmAtomic, recipientBefore.xlmAtomic);
      // The ledger's own record of the payment: exactly the gift's XLM from the payout account to the recipient, in
      // the pinned issuer's USDC, carrying the promised minimum, and delivering what the receipt says.
      const onLedger = await net.ledgerPayment(shown.txHash);
      assert.deepEqual(
        [onLedger.source, onLedger.destination, onLedger.sendAsset, onLedger.sendAtomic, onLedger.destMinAtomic, onLedger.destAsset, onLedger.deliveredAtomic],
        [pool, usdcGuest, 'XLM', '30000000', promised, 'USDC:' + process.env.USDC_ISSUER, shown.deliveredAmountAtomic],
      );
      // What the payout account sent for these two gifts, from the ledger's own list with failed ones included: the
      // path payment and the XLM payment, each once. A path payment that failed on the ledger before the one that
      // landed (the worker re-quotes, twice at most) is a transaction too: it is counted and written down, never
      // hidden, and none is allowed in simulation.
      const poolSent = (await net.sentBy(pool)).slice(poolSentBefore.length);
      assert.deepEqual(poolSent.filter((t) => t.successful).map((t) => t.hash), [shown.txHash, plainPaid.txHash]);
      const failedFirst = poolSent.filter((t) => !t.successful);
      assert.ok(failedFirst.length <= (live ? 2 : 0));
      assert.equal(poolSent.findIndex((t) => t.successful), failedFirst.length); // every failed one came before the payment that landed
      for (const t of failedFirst) noteTx('usdc-qr-failed-on-ledger', t.hash);
      await recordOutcomes();
      assert.equal((await net.sequenceOf(pool)) - poolSequenceBefore, BigInt(poolSent.length));
      assert.equal(await net.usdcCredits(usdcGuest), 1);
      ok();

      step = 'USDC: the paid ticket opened again and claimed again pays nothing more';
      const paidJob = await jobFor(usdcCode.id);
      const sentSoFar = net.submissions.length;
      const reopened = (await guest('/api/qr/' + tix[0])).payout;
      assert.deepEqual(
        [reopened.status, reopened.txHash, reopened.deliveredAsset, reopened.deliveredAmountAtomic, reopened.minReceiveAtomic, reopened.fallbackReason],
        ['confirmed', shown.txHash, 'USDC', shown.deliveredAmountAtomic, promised, null],
      );
      // The receipt names the recipient's own wallet and the public page of this very transaction.
      assert.deepEqual([reopened.destination, reopened.explorerUrl], [usdcGuest, explorerOf('tx', shown.txHash)]);
      // The same wallet asking for USDC again from the same phone, the same wallet asking for XLM from another
      // device, and another wallet from that device: each is told the ticket is used, and none of them queues
      // anything. (Two addresses, so that no answer can come from the limit of ten attempts on one ticket from one
      // address in five minutes: the first address has made nine at most by now.)
      const claimsAgain = [
        ['198.51.100.21', { code: tix[0], wallet: usdcGuest, receiveAsset: 'USDC', shownUsdcIssuer: process.env.USDC_ISSUER, shownMinReceiveAtomic: '1' }],
        ['198.51.100.22', { code: tix[0], wallet: usdcGuest }],
        ['198.51.100.22', { code: tix[0], wallet: scanner }],
      ];
      for (const [from, body] of claimsAgain) {
        const refusedAgain = await api.post('/api/qr/claim').set('X-Forwarded-For', from).send(body).timeout(60000);
        assert.deepEqual([refusedAgain.status, refusedAgain.body.error], [400, 'code_already_used']);
      }
      // Three more passes of the worker, with the paid job made due each time: it must find nothing to pay.
      const WORKER_PASSES = 3;
      for (let pass = 0; pass < WORKER_PASSES; pass++) {
        await soon(usdcCode.id);
        await tick();
      }
      const stillPaid = await jobFor(usdcCode.id);
      assert.deepEqual(
        [stillPaid.txHash, stillPaid.confirmedAt, stillPaid.processedAt, stillPaid.failedAt, stillPaid.attempts],
        [shown.txHash, paidJob.confirmedAt, paidJob.processedAt, null, paidJob.attempts],
      );
      // One payout job for each of the event's two gifts and no other; nothing new was offered to the network; the
      // payout account sent nothing more and its sequence number stands where it stood; the recipient's wallet holds
      // what it held, from the one USDC payment the ledger shows.
      assert.equal(await db.outbox.count({ where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: usdcProject.id } } }), 2);
      assert.equal(await db.outbox.count({ where: { dedupeKey: 'qr_payout:' + usdcCode.id } }), 1);
      assert.equal(net.submissions.length, sentSoFar);
      assert.equal((await net.sentBy(pool)).length, poolSentBefore.length + poolSent.length);
      assert.equal((await net.sequenceOf(pool)) - poolSequenceBefore, BigInt(poolSent.length));
      assert.equal(await net.usdcCredits(usdcGuest), 1);
      assert.deepEqual({ usdcAtomic: await net.usdcBalance(usdcGuest), xlmAtomic: await net.balance(usdcGuest) }, recipientAfter);
      assert.deepEqual((await guest('/api/qr/' + tix[0])).payout, reopened);
      if (trial) {
        // The two payouts were noted when they landed: they are the ones the receipts name.
        assert.deepEqual(
          ['usdc-qr', 'usdc-event-xlm'].map((label) => trial.transactions.filter((t) => t.label === label).map((t) => t.hash)),
          [[shown.txHash], [plainPaid.txHash]],
        );
        // Each fee the network charged, from the transaction's own record, against the most that was ever bid for it.
        for (const t of trial.transactions) {
          const outcome = await net.feeOf(t.hash);
          assert.ok(outcome, 'every transaction of a run that passes has its outcome read from the ledger');
          Object.assign(t, outcome);
          const mostBid = ['operator-float', 'usdc-trustline'].includes(t.label) ? 100n : 10000n;
          assert.ok(BigInt(t.feeChargedStroops) > 0n && BigInt(t.feeChargedStroops) <= mostBid);
        }
        Object.assign(trial, {
          gift: { ticketAmountAtomic: shown.amountAtomic, fundedIn: 'XLM', requestedAsset: shown.requestedAsset },
          promisedMinReceiveAtomic: promised,
          paymentOnLedger: { hash: shown.txHash, explorer: explorerOf('tx', shown.txHash), ...onLedger },
          receipt: {
            status: reopened.status,
            txHash: reopened.txHash,
            explorerUrl: reopened.explorerUrl,
            destination: reopened.destination,
            amountAtomic: reopened.amountAtomic,
            requestedAsset: reopened.requestedAsset,
            deliveredAsset: reopened.deliveredAsset,
            deliveredAmountAtomic: reopened.deliveredAmountAtomic,
            minReceiveAtomic: reopened.minReceiveAtomic,
            fallbackReason: reopened.fallbackReason,
          },
          recipientBalances: {
            usdcBeforeAtomic: recipientBefore.usdcAtomic.toString(),
            usdcAfterAtomic: recipientAfter.usdcAtomic.toString(),
            xlmBeforeAtomic: recipientBefore.xlmAtomic.toString(),
            xlmAfterAtomic: recipientAfter.xlmAtomic.toString(),
          },
          reopening: {
            ticketReadAgain: reopened.status,
            claimsPostedAgain: claimsAgain.length,
            everyOneRefusedAs: 'code_already_used',
            workerPassesAfterwards: WORKER_PASSES,
            payoutJobsForTheTicket: 1,
            submissionsAdded: net.submissions.length - sentSoFar,
            usdcPaymentsToRecipientOnLedger: 1,
            failedPathPaymentsBeforeDelivery: failedFirst.length,
            payoutAccountTransactionsForTheTwoGifts: poolSent.length,
            payoutAccountSequenceBeforeTheGift: poolSequenceBefore.toString(),
            payoutAccountSequenceAfterReopening: (await net.sequenceOf(pool)).toString(),
          },
          feesChargedStroops: trial.transactions.reduce((sum, t) => sum + BigInt(t.feeChargedStroops), 0n).toString(),
          submissionsForwarded: net.forwarded(),
        });
      }
      ok();

      if (!live) {
        step = 'USDC: a Save My Spot redemption paid in USDC';
        const { passId } = await guest('/api/qr/passes/issue', { projectId: usdcProject.id, email: 'usdc-pass@example.invalid', code: tix[2] });
        const passLink = claimPathOf(net.messages.findLast((m) => m.to === 'usdc-pass@example.invalid'));
        const spotOf = async () => ({
          pass: await passOf(passId),
          ticket: await ticketOf(tix[2]),
          event: await countersOf({ id: usdcEvent.id }),
          funding: await moneyOf(usdcBase),
        });
        const spotBefore = await spotOf();
        // Right after a refusal: the pass is ISSUED with its link unused and no wallet or payout on it, its ticket is
        // still held (RESERVED), and the event's counters and its funding summary (the hold included) have not moved.
        const spotUntouched = async () => {
          const spot = await spotOf();
          assert.deepEqual(spot, spotBefore);
          stillIssued(spot.pass, passLink);
          assert.deepEqual([spot.ticket.status, spot.ticket.claimedAt], ['RESERVED', null]);
          assert.ok(balanced(spot.funding));
        };
        // The pass route refuses USDC like the ticket route, before the pass is touched: a wallet without the
        // trustline, and a minimum the quote no longer gives.
        const passRefused = await guest(passLink + '/redeem', { wallet: scanner, receiveAsset: 'USDC' }, null, 400, 'usdc_trustline_required');
        await spotUntouched();
        assert.equal(passRefused.reason, 'no_trustline');
        assert.equal((await guest(passLink)).status, 'ISSUED');
        // The quote the pass page asks for: by the link's token, not by the ticket's code.
        const passQuote = (await guest('/api/qr/payout-options?address=' + usdcGuest + '&token=' + passLink.split('/').pop())).options[1];
        assert.equal(passQuote.available, true);
        const passChanged = await guest(
          passLink + '/redeem',
          { wallet: usdcGuest, receiveAsset: 'USDC', shownMinReceiveAtomic: (BigInt(passQuote.minReceiveAtomic) + 1n).toString() },
          null, 409, 'usdc_quote_changed',
        );
        await spotUntouched();
        assert.deepEqual([passChanged.reason, passChanged.minReceiveAtomic], ['quote_changed', passQuote.minReceiveAtomic]);
        assert.equal((await guest(passLink)).status, 'ISSUED');
        assert.equal(await db.outbox.count({ where: { dedupeKey: 'qr_payout:' + passId } }), 0);
        // One stroop under the quoted minimum is accepted, and the promise answered and stored is the server's own.
        const redeemed = await guest(passLink + '/redeem', {
          wallet: usdcGuest, receiveAsset: 'USDC', shownMinReceiveAtomic: (BigInt(passQuote.minReceiveAtomic) - 1n).toString(),
        });
        assert.deepEqual(
          [redeemed.receiveAsset, redeemed.minReceiveAtomic, (await jobFor(passId)).payload.minReceiveAtomic],
          ['USDC', passQuote.minReceiveAtomic, passQuote.minReceiveAtomic],
        );
        assert.equal((await jobFor(passId)).payload.requestedIssuer, process.env.USDC_ISSUER);
        await net.transfer('usdc-pass', [[pool, usdcGuest, '3', 'pathPaymentStrictSend', null, redeemed.minReceiveAtomic]], async () =>
          (await settle([passId]))[0].txHash,
        );
        // A redeemed pass is refused as redeemed before the quote is looked at.
        const passReplayed = await api.post(passLink + '/redeem').set('X-Forwarded-For', '198.51.100.21')
          .send({ wallet: usdcGuest, receiveAsset: 'USDC', shownMinReceiveAtomic: (BigInt(passQuote.minReceiveAtomic) + 1n).toString() }).timeout(60000);
        assert.ok(passReplayed.status >= 400 && passReplayed.status < 500);
        assert.ok(['token_used', 'already_redeemed'].includes(passReplayed.body.error), String(passReplayed.body.error));
        const passReceipt = (await guest(passLink)).payout;
        assert.deepEqual([passReceipt.kind, passReceipt.deliveredAsset], ['PASS', 'USDC']);
        ok();

        step = 'USDC: no route at claim time is refused and consumes nothing';
        net.setMarket({ depth: 0n });
        forgetQuotes(); // as if the 15 second quote cache had expired
        const noRoute = await guest('/api/qr/claim', { code: tix[3], wallet: usdcGuest, receiveAsset: 'USDC' }, null, 503, 'usdc_unavailable');
        assert.equal(noRoute.reason, 'no_path');
        assert.equal((await guest('/api/qr/' + tix[3])).active, true);
        ok();

        step = 'USDC: a market that falls under the promise is re-quoted twice, then paid once in XLM';
        net.setMarket({ depth: stroops('1000000') });
        forgetQuotes();
        await guest('/api/qr/claim', { code: tix[3], wallet: usdcGuest, receiveAsset: 'USDC' });
        net.setMarket({ rate: '1.1' }); // half the rate the guest was promised
        const fallCode = await codeOf(tix[3]);
        const sendsBefore = net.submissions.length;
        await net.transfer('usdc-fallback', [[pool, usdcGuest, '3', 'payment']], async () => {
          await tick();
          const waiting = await jobFor(fallCode.id);
          assert.deepEqual(
            [waiting.payload.usdcTries, waiting.lastError, waiting.attempts, waiting.txXdr],
            [1, 'usdc_under_minimum', 0, null],
          );
          return (await settle([fallCode.id]))[0].txHash;
        });
        const fallen = await jobFor(fallCode.id);
        assert.deepEqual(
          [fallen.payload.fallbackReason, fallen.payload.usdcTries, fallen.payload.deliveredAsset, fallen.payload.deliveredAmountAtomic],
          ['under_minimum', 3, 'XLM', '30000000'],
        );
        assert.equal(net.submissions.length - sendsBefore, 1); // only the XLM payment was ever sent
        net.setMarket({ rate: '2.2' });
        forgetQuotes();
        ok();

        step = 'USDC: a full or unauthorized trustline is refused at claim time and consumes nothing';
        const fickle = keys.fickleGuest.publicKey();
        await net.trust(keys.fickleGuest, { limit: 1n }); // room for one stroop of USDC
        const full = await guest('/api/qr/claim', { code: tix[4], wallet: fickle, receiveAsset: 'USDC' }, null, 400, 'usdc_trustline_required');
        assert.equal(full.reason, 'line_full');
        await net.trust(keys.fickleGuest, { authorized: false });
        const frozen = await guest('/api/qr/claim', { code: tix[4], wallet: fickle, receiveAsset: 'USDC' }, null, 400, 'usdc_trustline_required');
        assert.equal(frozen.reason, 'not_authorized');
        assert.equal((await guest('/api/qr/' + tix[4])).active, true);
        assert.equal(await db.outbox.count({ where: { dedupeKey: 'qr_payout:' + (await codeOf(tix[4])).id } }), 0);
        ok();

        step = 'USDC: a trustline removed after the claim is paid in XLM';
        await net.trust(keys.fickleGuest);
        assert.equal((await guest('/api/qr/claim', { code: tix[4], wallet: fickle, receiveAsset: 'USDC' })).receiveAsset, 'USDC');
        net.untrust(fickle);
        const fickleCode = await codeOf(tix[4]);
        await net.transfer('usdc-untrusted', [[pool, fickle, '3', 'payment']], async () => (await settle([fickleCode.id]))[0].txHash);
        assert.equal((await jobFor(fickleCode.id)).payload.fallbackReason, 'no_trustline');
        ok();

        step = 'USDC: switched off between the claim and the payout, the worker pays XLM (disabled), never a path payment';
        assert.equal((await guest('/api/qr/claim', { code: tix[5], wallet: usdcGuest, receiveAsset: 'USDC' })).receiveAsset, 'USDC');
        process.env.USDC_PAYOUTS = 'false';
        const offCode = await codeOf(tix[5]);
        await net.transfer('usdc-switched-off', [[pool, usdcGuest, '3', 'payment']], async () => (await settle([offCode.id]))[0].txHash);
        const off = (await jobFor(offCode.id)).payload;
        assert.deepEqual([off.requestedAsset, off.fallbackReason, off.deliveredAsset], ['USDC', 'disabled', 'XLM']);
        process.env.USDC_PAYOUTS = 'true';
        ok();

        step = 'USDC: while a path payment may still land nothing else is signed, even when a new plan would pay XLM; it lands as USDC, once';
        const heldClaim = await guest('/api/qr/claim', { code: tix[6], wallet: usdcGuest, receiveAsset: 'USDC' });
        const heldCode = await codeOf(tix[6]);
        const heldFrom = net.submissions.length;
        const hashesSince = (from) => [...new Set(net.submissions.slice(from).map((s) => s.hash))];
        await net.transfer('usdc-held', [[pool, usdcGuest, '3', 'pathPaymentStrictSend', null, heldClaim.minReceiveAtomic]], async () => {
          net.fault('hold'); // accepted by the network, applied only at its next ledger; the answer is a timeout
          await tick();
          const inFlight = await jobFor(heldCode.id);
          assert.ok(inFlight.txXdr && inFlight.txHash && !inFlight.confirmedAt && !inFlight.failedAt);
          // Switched off now, a payout planned afresh would be paid in XLM at once (disabled). The stored
          // path payment can still land, so the worker only waits and offers the same bytes again.
          process.env.USDC_PAYOUTS = 'false';
          for (let round = 0; round < 3; round++) {
            await soon(heldCode.id);
            await tick();
          }
          const waiting = await jobFor(heldCode.id);
          assert.deepEqual(
            [waiting.txHash, waiting.txXdr, waiting.payload.fallbackReason ?? null, waiting.attempts, Boolean(waiting.confirmedAt)],
            [inFlight.txHash, inFlight.txXdr, null, 0, false],
          );
          assert.deepEqual(hashesSince(heldFrom), [inFlight.txHash]);
          process.env.USDC_PAYOUTS = 'true';
          net.closeLedger(); // the held path payment lands
          await soon(heldCode.id);
          await tick();
          await secondLook(() => jobFor(heldCode.id), () => soon(heldCode.id));
          const [landed] = await settle([heldCode.id]);
          assert.equal(landed.txHash, inFlight.txHash);
          return landed.txHash;
        });
        const heldPaid = (await jobFor(heldCode.id)).payload;
        assert.deepEqual([heldPaid.deliveredAsset, heldPaid.fallbackReason ?? null], ['USDC', null]);
        assert.equal(hashesSince(heldFrom).length, 1); // one transaction was ever signed for this gift
        ok();

        step = 'USDC: a path payment that fails on the ledger is rebuilt only after a second look, as USDC, and paid once';
        const failClaim = await guest('/api/qr/claim', { code: tix[7], wallet: usdcGuest, receiveAsset: 'USDC' });
        const failCode = await codeOf(tix[7]);
        const failFrom = net.submissions.length;
        await net.transfer('usdc-failed-once', [[pool, usdcGuest, '3', 'pathPaymentStrictSend', null, failClaim.minReceiveAtomic]], async () => {
          net.fault('fail-on-ledger'); // applied and failed: the fee is paid, nothing is delivered
          await tick();
          await secondLook(() => jobFor(failCode.id), () => soon(failCode.id));
          const failed = await jobFor(failCode.id);
          // The failure is not one of the conversion's own (it is not about the minimum, the route or the trustline),
          // so it is no reason to pay XLM: the bytes are dropped, an attempt is counted, USDC is still asked for.
          assert.deepEqual(
            [failed.txXdr, failed.txHash, failed.attempts, failed.lastError, failed.payload.fallbackReason ?? null, Boolean(failed.confirmedAt)],
            [null, null, 1, 'payout_failed_on_ledger', null, false],
          );
          return (await settle([failCode.id]))[0].txHash;
        });
        const failSends = net.submissions.slice(failFrom);
        assert.deepEqual(failSends.map((s) => [s.to, s.fault]), [[usdcGuest, 'fail-on-ledger'], [usdcGuest, null]]);
        assert.notEqual(failSends[0].hash, failSends[1].hash);
        const failPaid = (await jobFor(failCode.id)).payload;
        assert.deepEqual([failPaid.deliveredAsset, failPaid.fallbackReason ?? null], ['USDC', null]);
        ok();

        step = 'USDC: a STANDARD gift redeemed in USDC';
        const giftProject = (await host('/api/qr/projects', { name: 'NovaGift QA USDC gift', assetCode: 'XLM', budget: '3' }, token)).project;
        const giftBase = '/api/qr/projects/' + giftProject.id;
        await host(
          '/api/recipients/bulk',
          { projectId: giftProject.id, recipients: [{ name: 'USDC guest', email: 'usdc-gift@example.invalid', amount: '3' }] },
          token,
        );
        const ready = await host(giftBase + '/standard/prepare', {}, token);
        await postDeposit(giftBase, await payDue('usdc-gift-deposit', giftBase, '3'));
        const giftShown = [{ email: 'usdc-gift@example.invalid', amountAtomic: '30000000' }];
        assert.equal((await host(giftBase + '/standard/send', { expected: giftShown }, token)).sent, 1);
        await tick();
        const giftLink = claimPathOf(net.messages.findLast((m) => m.to === 'usdc-gift@example.invalid'));
        // The page's quote for this gift link, then a figure one stroop above it: refused with the quoted figures,
        // and right after it the gift is still to collect. Its recipient row and its pass are as they were (ISSUED,
        // the link unused, no payout queued), and the project's counters and funding summary have not moved.
        const giftOffer = await guest('/api/qr/payout-options?address=' + usdcGuest + '&token=' + giftLink.split('/').pop());
        const giftQuote = giftOffer.options[1];
        assert.deepEqual([giftOffer.amountAtomic, giftQuote.available], ['30000000', true]);
        const giftOf = async () => {
          const recipient = await db.recipient.findFirstOrThrow({ where: { projectId: giftProject.id }, select: { status: true, claimPassId: true } });
          return {
            recipient,
            pass: await passOf(recipient.claimPassId),
            event: await countersOf({ projectId: giftProject.id }),
            funding: await moneyOf(giftBase),
          };
        };
        const giftBefore = await giftOf();
        const giftChanged = await guest(
          giftLink + '/redeem',
          { wallet: usdcGuest, receiveAsset: 'USDC', shownMinReceiveAtomic: (BigInt(giftQuote.minReceiveAtomic) + 1n).toString() },
          null, 409, 'usdc_quote_changed',
        );
        const giftAfter = await giftOf();
        assert.deepEqual(
          [giftChanged.reason, giftChanged.minReceiveAtomic, giftChanged.estimateAtomic],
          ['quote_changed', giftQuote.minReceiveAtomic, giftQuote.estimateAtomic],
        );
        assert.deepEqual(giftAfter, giftBefore);
        stillIssued(giftAfter.pass, giftLink);
        assert.notEqual(giftAfter.recipient.status, 'OPENED');
        assert.ok(balanced(giftAfter.funding));
        assert.equal((await guest(giftLink)).status, 'ISSUED');
        // One stroop under the quoted minimum is accepted, and the promise answered and stored is the server's own.
        const giftRedeem = await guest(giftLink + '/redeem', {
          wallet: usdcGuest, receiveAsset: 'USDC', shownMinReceiveAtomic: (BigInt(giftQuote.minReceiveAtomic) - 1n).toString(),
        });
        const giftPass = (await db.recipient.findFirstOrThrow({ where: { projectId: giftProject.id } })).claimPassId;
        assert.equal(giftPass, giftBefore.recipient.claimPassId);
        assert.deepEqual(
          [giftRedeem.receiveAsset, giftRedeem.minReceiveAtomic, (await jobFor(giftPass)).payload.minReceiveAtomic],
          ['USDC', giftQuote.minReceiveAtomic, giftQuote.minReceiveAtomic],
        );
        assert.equal((await jobFor(giftPass)).payload.requestedIssuer, process.env.USDC_ISSUER);
        await net.transfer('usdc-gift', [[pool, usdcGuest, '3', 'pathPaymentStrictSend', null, giftRedeem.minReceiveAtomic]], async () =>
          (await settle([giftPass]))[0].txHash,
        );
        const giftRow = (await host(giftBase, undefined, token)).project.recipients[0];
        assert.deepEqual([giftRow.status, giftRow.pass.payout.kind, giftRow.pass.payout.deliveredAsset], ['OPENED', 'GIFT', 'USDC']);
        ok();
      }

      step = "USDC: the event was debited exactly the gifts' XLM, and each delivered gift earns Aura Points";
      const usdcFunding = await fundingOf(usdcBase);
      const total = String(BigInt(tickets) * 30000000n);
      assert.deepEqual(
        ['funded', 'paid', 'reserved', 'available', 'excess', 'refunded'].map((k) => usdcFunding[k + 'Atomic']),
        [total, total, '0', '0', '0', '0'],
      );
      assert.ok(balanced(usdcFunding));
      await expectAura(giftsBefore + (live ? 2 : 9));
      ok();
    } finally {
      delete process.env.USDC_PAYOUTS;
    }
  }

  /**
   * Host funding from USDC, on the simulated ledger only (--only hostusdc). The real routes and the real worker,
   * through the whole journey of seven transactions:
   *   1 the operator opens the payout account            (openDistributionAccount, before this function)
   *   2 the organizer's trustline to the pinned USDC     harness-built, as a wallet would
   *   3 the organizer buys test USDC with XLM            harness-built: setup, not the product
   *   4 APPROVAL 1: USDC into exactly the XLM due        built by the server, checked as the page checks it
   *   5 APPROVAL 2: the ordinary deposit with the memo   built by the server (deposits/prepare)
   *   6 one gift of 3 XLM to a guest                     the worker
   *   7 the event is ended; the unspent XLM comes back   the worker, in XLM
   * The server runs its TESTNET path here (TestnetHorizon: Horizon Testnet's own address, Circle's Testnet USDC by
   * its public address, the live check against the root answer), offline: the network object is sealed (network.mjs,
   * "A sealed simulation"), every read is answered from the simulated ledger, and every step ends by asking that
   * nothing was refused on its way out.
   *
   * Approval 1 is driven as the page drives it (src/services/usdcConversion.ts, approveConversion; src/api/
   * conversion.api.ts): quote with the quote's own key; prepare with the window's key; the transaction is checked
   * before any signature; the organizer signs; prepare is asked once more with the same key and must answer the
   * same bytes; the BROWSER submits to Horizon (the server never sees a signed transaction); then confirm, with the
   * window's key and an empty body, is the only thing posted back.
   */
  async function hostUsdcScenario() {
    assert.ok(!live || liveHostFundingAllowed(), LIVE_HOST_FUNDING_REFUSED);
    const host = callFrom('198.51.100.50');
    const guest = callFrom('198.51.100.51');
    const issuer = process.env.USDC_ISSUER;
    const RATE = '2.2'; // the simulated book at the quote: USDC for one XLM
    const MOVED_RATE = '2.2044'; // and at the conversion: 0.2 per cent dearer, inside the allowance
    const BUY_XLM = '10'; // the setup purchase: 10 XLM into USDC
    // At least this much USDC for it. Simulated: 21.78 (22 at the book's price, less 1 per cent). Live: what Horizon
    // says the direct route gives for exactly 10 XLM now, less 1 per cent, asked just before the purchase.
    let BUY_MIN_USDC_ATOMIC = '217800000';
    const costAt = (rate, xlmAtomic) => (BigInt(xlmAtomic) * stroops(rate) + 9999999n) / 10000000n; // rounded up, as a strict receive is
    const capOf = (estimate, bps) => (estimate * (10000n + BigInt(bps)) + 9999n) / 10000n; // the server's capFor
    // The app's reads of the ledger since a point, without the float's (a cached read of the payout account that may fall anywhere).
    const readsSince = (from) => net.reads.slice(from).filter((r) => r !== 'account ' + pool);
    /** Every step ends here: each closure of the sealed simulation is still in place and no request was refused on its way out. */
    const nothingLeft = () => {
      if (live) {
        // A live run is not sealed (its safeguards are the guard, the ceilings and the record), but nothing the app
        // or the harness asked may have been refused by the harness's reader: a refused read is a failure here.
        assert.deepEqual(net.outbound().refused, []);
        return;
      }
      const out = net.outbound();
      assert.deepEqual([out.sealed, out.closed, out.horizonUrl, out.refused, out.acknowledged], [true, true, HORIZON_TESTNET, [], 0]);
    };
    const conversions = (base) => base + '/funding/conversions';
    const quote = (base, key, body) => keyed(conversions(base) + '/quote', key, body);
    const prepareConversion = (base, id, key) => keyed(conversions(base) + '/' + id + '/prepare', key, {});
    const confirmConversion = (base, id, key) => keyed(conversions(base) + '/' + id + '/confirm', key, {});
    const noTransaction = (body) => assert.ok(!('xdr' in body) && !('horizonUrl' in body) && !('networkPassphrase' in body));
    const balancesOf = async (account) => ({ xlmAtomic: await net.balance(account), usdcAtomic: await net.usdcBalance(account) });
    const MOST = live ? HOST_FUNDING_MOST_USDC_LIVE : HOST_FUNDING_MOST_USDC_SIMULATED;
    // What each of the organizer's transactions was to be, written into the record BEFORE it is signed and sent, so
    // that a run that ends at any point has said what it was about to do: the purchase's minimum, the quote, the
    // conversion's hash, maximum and time limit, the deposit's memo, hash and time limit.
    const beforeSubmission = {};
    const say = (what, facts) => {
      beforeSubmission[what] = facts;
      if (trial) {
        trial.hostFundingBeforeEachSubmission = beforeSubmission;
        journal(what, facts); // on the disk, with its time and the entry's checksum, before the run goes on
        writeReport('RUNNING');
      }
    };
    const text = (balances) => ({ xlmAtomic: balances.xlmAtomic.toString(), usdcAtomic: balances.usdcAtomic.toString() });

    step = live
      ? "host funding: a live run on Stellar Testnet: Horizon Testnet's own address, Circle's test USDC, the guard on every submission"
      : "host funding: the server is given Horizon Testnet's own address, and every way out of this process is closed";
    assert.equal(process.env.HORIZON_URL, HORIZON_TESTNET);
    assert.equal(issuer, CIRCLE_TESTNET_USDC);
    // Nothing of the rig's simulation may be configured: with it the server would take its simulator path, or none.
    assert.ok(process.env.RIG_MODE !== 'sim' && !process.env.SIM_ASSETS_URL);
    assert.equal(new URL(net.server.serverURL.toString()).origin, HORIZON_TESTNET); // where the page's own client would submit
    nothingLeft();
    if (!live) {
      assert.ok(net.outbound().sealedSdkMethods.length > 0);
      net.setMarket({ rate: RATE });
    }
    const ownerSequenceBefore = await net.sequenceOf(owner);
    const ownerSentBefore = (await net.sentBy(owner)).length;
    const poolSentBefore = (await net.sentBy(pool)).length;
    assert.deepEqual(text(await balancesOf(owner)), { xlmAtomic: stroops('10000').toString(), usdcAtomic: '0' });
    ok();

    step = "host funding: the organizer's own trustline to the pinned USDC (transaction 2)";
    const trustHash = await net.ownTrustline(keys.owner);
    noteTx('organizer-trustline', trustHash);
    await recordOutcomes();
    nothingLeft();
    ok();

    step = live
      ? "host funding: the organizer buys test USDC with XLM on Testnet's own exchange (transaction 3, setup)"
      : 'host funding: the organizer buys test USDC with XLM on the simulated exchange (transaction 3, setup)';
    if (live) {
      const offeredNow = await net.usdcFor(BUY_XLM);
      assert.ok(offeredNow > 0n, 'Testnet gives USDC for XLM by the direct route');
      BUY_MIN_USDC_ATOMIC = ((offeredNow * 99n) / 100n).toString();
      assert.ok(BigInt(BUY_MIN_USDC_ATOMIC) > 0n);
    }
    // THE THREE NUMBERS, held here before the purchase is signed (step 0 held them minutes ago; the market is asked
    // again now, by this harness's own question, the very one the server will ask for approval 1): 6 XLM must have
    // a direct price; its maximum (the price and 50 hundredths of a per cent, rounded up) must be at or under the
    // run's ceiling; and the least the purchase may bring must be that maximum and a tenth more.
    const costNow = await net.usdcCostOf('6');
    assert.ok(costNow > 0n, 'USDC buys exactly 6 XLM by the direct route');
    const maximumNow = capOf(costNow, HOST_FUNDING_TOLERANCE_BPS);
    assert.ok(maximumNow <= MOST, 'the maximum of approval 1 would be at or under the ceiling of this run');
    assert.ok(BigInt(BUY_MIN_USDC_ATOMIC) * 10n >= maximumNow * 11n, 'the purchase brings at least the maximum and a tenth more');
    say('purchase', {
      sellXlm: BUY_XLM,
      atLeastUsdcAtomic: BUY_MIN_USDC_ATOMIC,
      sixXlmCostNowUsdcAtomic: costNow.toString(),
      maximumOfApproval1NowUsdcAtomic: maximumNow.toString(),
      ceilingUsdcAtomic: MOST.toString(),
      route: 'direct (an empty path)',
    });
    const bought = await net.exchange('organizer-buys-usdc', [owner, owner, BUY_XLM, 'pathPaymentStrictSend', null, BUY_MIN_USDC_ATOMIC], async () => {
      const tx = new TransactionBuilder(await net.server.loadAccount(owner), { fee: '100', networkPassphrase: Networks.TESTNET })
        .addOperation(
          Operation.pathPaymentStrictSend({
            sendAsset: Asset.native(),
            sendAmount: BUY_XLM,
            destination: owner,
            destAsset: new Asset('USDC', issuer),
            destMin: xlmOf(BUY_MIN_USDC_ATOMIC),
            path: [],
          }),
        )
        .setTimeout(120)
        .build();
      tx.sign(keys.owner);
      const hash = (await net.server.submitTransaction(tx)).hash;
      assert.equal(hash, tx.hash().toString('hex'));
      noteTx('organizer-buys-usdc', hash);
      return hash;
    });
    await recordOutcomes();
    assert.deepEqual(bought.failedFirst, []);
    if (!live) assert.equal(bought.usdcBoughtAtomic, (stroops(BUY_XLM) * stroops(RATE)) / 10000000n);
    assert.ok(bought.usdcBoughtAtomic >= BigInt(BUY_MIN_USDC_ATOMIC));
    nothingLeft();
    ok();

    step = "host funding: an event that needs 6 XLM is offered USDC on the Testnet market, by the server's own word";
    const project = (await host('/api/qr/projects', { name: 'NovaGift QA host funding from USDC', assetCode: 'XLM', budget: '6' }, token)).project;
    const base = '/api/qr/projects/' + project.id;
    const { event } = await host(
      '/api/qr/events',
      {
        projectId: project.id,
        startAt: new Date(Date.now() - 120000).toISOString(),
        endAt: new Date(Date.now() + 3600000).toISOString(),
        eventType: 'POOL',
        poolSize: 2,
        amount: '3',
        redemptionMode: 'DURING_EVENT_AND_AFTER',
      },
      token,
    );
    const unfunded = await fundingOf(base);
    const due = unfunded.shortfallAtomic;
    assert.deepEqual([due, unfunded.fundedAtomic, unfunded.isFullyFunded], ['60000000', '0', false]);
    const memo = unfunded.deposit.memo;
    say('event', { dueAtomic: due, depositMemo: memo });
    const offer = unfunded.conversion;
    // The server took its Testnet path: not "simulated", Stellar Testnet by name, Horizon Testnet's address, Circle's USDC.
    assert.deepEqual([offer.enabled, offer.eligible, offer.reason, offer.simulated, offer.ownerWallet, offer.attempt], [true, true, null, false, owner, null]);
    assert.deepEqual(offer.network, { label: 'Stellar Testnet', passphrase: Networks.TESTNET, horizonUrl: HORIZON_TESTNET });
    assert.deepEqual(offer.sourceAsset, { type: 'credit_alphanum4', code: 'USDC', issuer });
    const { toleranceBps, quoteSeconds } = offer.policy;
    assert.ok(Number.isInteger(toleranceBps) && toleranceBps >= 0 && Number.isInteger(quoteSeconds) && quoteSeconds >= 10);
    assert.equal(toleranceBps, HOST_FUNDING_TOLERANCE_BPS); // the allowance this run was planned with, and no other
    // Simulated: the price is the scenario's own, so the estimate is known beforehand, and the book will be moved
    // inside the allowance. Live: the estimate is the server's (from Horizon's one price answer) and is taken from
    // the quote below; the maximum is still required to be the server's own rule applied to it.
    let estimate = live ? null : costAt(RATE, due);
    let sendMax = live ? null : capOf(estimate, toleranceBps);
    const moved = live ? null : costAt(MOVED_RATE, due);
    if (!live) {
      // The scenario's own figures hold together: the market will move, and stay under the maximum.
      assert.ok(moved > estimate && moved <= sendMax, 'the moved price is above the quote and inside the allowance');
      assert.ok(bought.usdcBoughtAtomic >= sendMax, 'the organizer holds the maximum');
    }
    nothingLeft();
    ok();

    /**
     * THE PAGE RUN: the organizer's funding of the event, made by the REAL PAGE in a browser (scripts/qa/page.mjs):
     * the application of this process listens on loopback, the development page is served beside it, the page's test
     * wallet holds the organizer's key and signs in by itself. The page asks for the quote, checks and signs the
     * conversion and SUBMITS IT ITSELF, has it confirmed, then signs and submits the deposit and posts it. This
     * harness stands in three places and nowhere else: BEFORE each press (the record says what is about to be asked);
     * at the server's two answers that hand the page a transaction, which are HELD until they have been checked here
     * as on 28 December and written into the record, so that the page cannot sign before the record exists; and at the
     * page's two requests to Horizon, which pass the same checks as this harness's own submissions before they leave.
     * Between the held answer and the request to Horizon the page checks and signs by itself: nothing of this harness
     * is inside the page. Returns what the rest of the scenario needs.
     */
    async function fundInThePage() {
      const { openOrganizerPage, scrub, amountShown } = await import('./page.mjs');
      const body = { expectedDueAtomic: due, sourceAsset: { code: 'USDC', issuer } };
      const approval1 = () => [owner, owner, xlmOf(due), 'pathPaymentStrictReceive', null, null, sendMax.toString()];
      let quotedHere = null;
      const held = { conversion: null, deposit: null };
      // Called with each of the server's two "prepare" answers BEFORE the page gets it. The page asks each twice (once
      // to sign, once more before it submits): the second answer must be the first, byte for byte, and writes nothing.
      const prepared = async (kind, answer) => {
        if (kind === 'quote') {
          // THE QUOTE THE PAGE IS GIVEN, before the page shows it. One quote in this run: the page's own key asked again
          // gets the same quote, and that writes nothing. The three numbers are held on it here, as in the harness run.
          const given = answer.attempt;
          if (quotedHere) {
            assert.deepEqual(changedQuoteTerms(quotedHere, given), []);
            return;
          }
          assert.equal(held.conversion, null);
          assert.match(String(given.estimatedSourceAtomic), /^[1-9][0-9]*$/);
          if (live) estimate = BigInt(given.estimatedSourceAtomic);
          assert.equal(BigInt(given.estimatedSourceAtomic), estimate); // on the simulated ledger the price is the scenario's own
          sendMax = capOf(estimate, toleranceBps);
          assert.deepEqual(
            [given.state, given.simulated, given.destAtomic, given.estimatedSourceAtomic, given.sendMaxAtomic, given.toleranceBps, given.txHash, given.actualSourceAtomic],
            ['QUOTED', false, due, estimate.toString(), sendMax.toString(), toleranceBps, null, null],
          );
          assert.deepEqual(given.sourceAsset, { type: 'credit_alphanum4', code: 'USDC', issuer });
          assert.equal(Date.parse(given.expiresAt) - Date.parse(given.quotedAt), quoteSeconds * 1000);
          assert.equal(toleranceBps, HOST_FUNDING_TOLERANCE_BPS);
          assert.ok(sendMax <= MOST, 'the maximum is at or under the ceiling of this run');
          assert.ok(bought.usdcBoughtAtomic * 10n >= sendMax * 11n, 'the organizer holds the maximum and a tenth more');
          assert.ok(!('xdr' in answer) && !('horizonUrl' in answer) && !('networkPassphrase' in answer)); // a quote offers nothing to sign
          assert.equal(answer.funding?.shortfallAtomic, due);
          say('quote', {
            by: 'the page',
            destAtomic: given.destAtomic,
            estimatedSourceAtomic: given.estimatedSourceAtomic,
            sendMaxAtomic: given.sendMaxAtomic,
            toleranceBps: given.toleranceBps,
            quotedAt: given.quotedAt,
            expiresAt: given.expiresAt,
            writtenAt: new Date().toISOString(),
          });
          quotedHere = given;
          return;
        }
        if (held[kind]) {
          assert.deepEqual([answer.xdr, answer.attempt?.txHash, answer.networkPassphrase, answer.horizonUrl], [held[kind].xdr, held[kind].attempt.txHash, held[kind].networkPassphrase, held[kind].horizonUrl]);
          return;
        }
        if (kind === 'conversion') {
          assert.ok(quotedHere, 'no conversion is prepared before its quote was read and written down');
          assert.equal(held.deposit, null);
          assert.deepEqual([answer.networkPassphrase, answer.horizonUrl], [Networks.TESTNET, HORIZON_TESTNET]);
          assert.deepEqual([answer.attempt.id, answer.attempt.state, answer.attempt.destAtomic, answer.attempt.sendMaxAtomic], [quotedHere.id, 'PREPARED', due, sendMax.toString()]);
          assert.match(answer.attempt.txHash, /^[0-9a-f]{64}$/);
          const tx = TransactionBuilder.fromXDR(answer.xdr, answer.networkPassphrase);
          // The guard's intent and THE THREE NUMBERS, on the server's own transaction and before any signature, as in the harness run.
          checkIntent(tx, ...approval1());
          assert.equal(sendMax, capOf(estimate, HOST_FUNDING_TOLERANCE_BPS));
          assert.ok(sendMax <= MOST, 'the maximum is at or under the ceiling of this run');
          checkConversionCeiling(tx, MOST);
          assert.ok((await net.usdcBalance(owner)) * 10n >= sendMax * 11n, 'the organizer holds the maximum and a tenth more');
          assert.equal(tx.signatures.length, 0);
          assert.ok(tx.operations[0].source === undefined || tx.operations[0].source === owner);
          assert.deepEqual([tx.fee, BigInt(tx.fee) <= 10000n], [quotedHere.networkFeeAtomic, true]);
          assert.equal(Number(tx.timeBounds.minTime), 0);
          assert.equal(Number(tx.timeBounds.maxTime) * 1000, Date.parse(answer.attempt.validUntil));
          assert.ok(Date.parse(answer.attempt.validUntil) - net.now() > 2000, 'more than the two seconds the page keeps clear of a limit');
          assert.equal(tx.hash().toString('hex'), answer.attempt.txHash);
          assert.equal(tx.sequence, (BigInt((await net.server.loadAccount(owner)).sequenceNumber()) + 1n).toString());
          say('approval1', {
            by: 'the page',
            txHash: answer.attempt.txHash,
            destAtomic: due,
            sendMaxAtomic: sendMax.toString(),
            ceilingUsdcAtomic: MOST.toString(),
            sequence: tx.sequence,
            feeStroops: tx.fee,
            validUntil: answer.attempt.validUntil,
            route: 'direct (an empty path)',
            writtenAt: new Date().toISOString(),
          });
          held.conversion = answer;
          return;
        }
        assert.ok(held.conversion, 'the deposit follows the conversion');
        const tx = await checkPrepared({ status: 200, body: answer }, { memo, dueAtomic: due, route: 'USDC' });
        assert.equal(memo, beforeSubmission.event.depositMemo);
        say('approval2', { by: 'the page', txHash: answer.attempt.txHash, amountAtomic: due, memo, sequence: tx.sequence, feeStroops: tx.fee, validUntil: answer.attempt.validUntil, writtenAt: new Date().toISOString() });
        held.deposit = answer;
      };

      step = "host funding IN THE PAGE: this process's application listens, the development page is served, and the page signs in by itself with its test wallet";
      // If the page run fails, the record says where and what the page showed then, in words only (scrubbed: nothing
      // shaped like a key, no long run of encoded bytes). A failure's own message is never printed by this harness.
      const noteFailure = async (facts) => {
        if (!trial) return;
        try {
          trial.hostFundingInThePage = { failedAtStep: step, ...(await facts()) };
          writeReport('RUNNING');
        } catch {
          // the failure itself is what matters
        }
      };
      let organizerPage;
      try {
        organizerPage = await openOrganizerPage({ app, net, webPort: webPortOf(), horizon: HORIZON_TESTNET, secret: keys.owner.secret(), owner, projectId: project.id, prepared });
        haltThePage = organizerPage.halt; // an interruption stops the page's requests at the interception too
      } catch (error) {
        await noteFailure(async () => ({ opening: scrub(error?.message ?? error).slice(0, 900) }));
        throw error;
      }
      let pageState = null;
      try {
        assert.equal(organizerPage.webOrigin, web); // the address the server was told is the address the page is served at
        const dueShown = await organizerPage.open('/studio/projects/' + project.id);
        // Read whole and exactly, not found somewhere in a longer text: the one amount due the page shows is this event's.
        assert.deepEqual(amountShown(dueShown), { atomic: due, code: 'XLM' }, 'the page shows exactly the 6 XLM due');
        nothingLeft();
        ok();

        step = 'host funding IN THE PAGE: APPROVAL 1, the quote, asked for by the page; the three numbers are held on it before anything is prepared';
        say('pageAsksForAQuote', { by: 'the page', expectedDueAtomic: due, sourceAsset: 'USDC:' + issuer, writtenAt: new Date().toISOString() });
        const quoteShownByThePage = await organizerPage.quote();
        // The quote was held at the interception, checked and written down there (prepared, 'quote') before the page showed it.
        assert.ok(quotedHere, 'the page was given a quote, and it was held and written down first');
        // WHAT THE PAGE SHOWS OF IT, compared BEFORE THE APPROVAL with the terms that were held and written down: the
        // four figures a person would approve, each read whole from its own place in the one quote box and turned
        // back into stroops. (That the box is visible, or that a figure occurs somewhere in a text, would not do.)
        assert.deepEqual(
          { receive: amountShown(quoteShownByThePage.receive), estimate: amountShown(quoteShownByThePage.estimate), max: amountShown(quoteShownByThePage.max), fee: amountShown(quoteShownByThePage.fee) },
          {
            receive: { atomic: quotedHere.destAtomic, code: 'XLM' },
            estimate: { atomic: quotedHere.estimatedSourceAtomic, code: 'USDC' },
            max: { atomic: quotedHere.sendMaxAtomic, code: 'USDC' },
            fee: { atomic: quotedHere.networkFeeAtomic, code: 'XLM' },
          },
          'the page shows the terms of the quote that was held and written down, figure for figure',
        );
        assert.deepEqual([quotedHere.destAtomic, quotedHere.sendMaxAtomic], [due, sendMax.toString()]);
        assert.equal(await db.studioConversion.count({ where: { eventId: event.id } }), 1);
        assert.equal(await db.eventDepositAttempt.count({ where: { eventId: event.id } }), 0); // a quote releases nothing
        nothingLeft();
        ok();

        if (pageRefusal) {
          // THE REFUSAL REHEARSAL. Everything up to here is the page run. The guard's own ceiling (10 USDC) is under
          // the maximum of the page's conversion (13.266): the scenario's checks pass, the page signs, and its request
          // to Horizon is REFUSED AT THE INTERCEPTION by the guard. Nothing may have reached the ledger.
          step = "host funding IN THE PAGE, REFUSAL REHEARSAL: the page's own conversion is above the guard's ceiling: refused at the interception, aborted, and nothing reaches the ledger";
          const sentBefore = (await net.sentBy(owner)).length;
          const balancesBefore = text(await balancesOf(owner));
          const forwardedBefore = net.forwarded();
          const submittedBefore = net.submissions.length;
          await assert.rejects(
            net.exchange('approval-1-conversion', approval1(), async () => {
              const seen = await organizerPage.convertAndBeRefused();
              assert.deepEqual(seen.handed, []);
              assert.equal(seen.problems.length, 1);
              assert.match(seen.problems[0], /a conversion above the ceiling of this run/);
              throw Error('refused at the interception, as this rehearsal requires');
            }),
            /refused at the interception, as this rehearsal requires/,
          );
          net.abandonAnnounced(); // the guard has refused: the intent it was announced is forgotten, and the run is marked
          assert.equal(held.conversion?.attempt.txHash.length, 64); // the server had reserved it and the record holds it
          assert.equal(net.forwarded(), forwardedBefore);
          assert.equal(net.submissions.length, submittedBefore);
          assert.equal((await net.sentBy(owner)).length, sentBefore);
          assert.deepEqual(text(await balancesOf(owner)), balancesBefore);
          const rowsNow = await db.eventDepositAttempt.findMany({ where: { eventId: event.id } });
          assert.deepEqual(rowsNow.map((r) => [r.kind, r.route, r.state, r.txHash]), [['CONVERSION', 'USDC', 'PREPARED', held.conversion.attempt.txHash]]);
          assert.equal(await db.eventDeposit.count({ where: { eventId: event.id } }), 0);
          assert.equal((await fundingOf(base)).fundedAtomic, '0');
          pageState = await organizerPage.close();
          assert.deepEqual([pageState.handed, pageState.outside, pageState.profileRemoved], [[], [], true]);
          if (trial) {
            trial.hostFundingInThePage = {
              refusalRehearsal: "the guard's ceiling was set to 10 USDC, under the quote's maximum",
              refusedAtTheInterception: pageState.problems,
              handedToHorizonByThePage: pageState.handed,
              reservedByTheServerAndRecorded: held.conversion.attempt.txHash,
              onTheLedger: 'nothing: the organizer sent no transaction and holds what it held',
              browserFolderRemoved: pageState.profileRemoved,
            };
            writeReport('RUNNING');
          }
          ok();
          step = 'THE REFUSAL REHEARSAL ENDS HERE, NOT A PASS, BY DESIGN: a run in which the guard refused something is never a pass';
          assert.fail('the refusal rehearsal ends here');
        }

        step = "host funding IN THE PAGE: APPROVAL 1: the server's transaction is held until it is checked and written down; the test wallet signs in the page; the page hands it to Horizon's address, where this harness's gate settles and carries it; the server confirms from the ledger";
        const before = net.submissions.length;
        const exchanged = await net.exchange('approval-1-conversion', approval1(), async () => {
          const hash = await organizerPage.convert(quoteShownByThePage); // the page must still show those figures when Convert is pressed
          assert.equal(hash, held.conversion?.attempt.txHash); // what the page handed to Horizon is what the server reserved
          noteTx('approval-1-conversion', hash);
          return hash;
        });
        await recordOutcomes();
        assert.equal(net.submissions.length - before, 1);
        assert.deepEqual(exchanged.failedFirst, []);
        const reservedHere = held.conversion.attempt;
        // The page has had the conversion confirmed itself. Asked once more by this harness, with no key: the same.
        const confirmed = await confirmConversion(base, quotedHere.id, undefined);
        assert.equal(confirmed.status, 200);
        const settledHere = confirmed.body.attempt;
        assert.deepEqual(
          [settledHere.state, settledHere.txHash, settledHere.actualSourceAtomic, settledHere.feeChargedAtomic, settledHere.ledger, settledHere.failureCode],
          ['CONVERTED', reservedHere.txHash, exchanged.usdcSpentAtomic.toString(), exchanged.feeChargedStroops, exchanged.ledger, null],
        );
        assert.ok(exchanged.usdcSpentAtomic > 0n && exchanged.usdcSpentAtomic <= sendMax);
        assert.deepEqual(
          [exchanged.onLedger.sendAsset, exchanged.onLedger.sendMaxAtomic, exchanged.onLedger.destAsset, exchanged.onLedger.destAtomic, exchanged.onLedger.pathLength],
          ['USDC:' + issuer, sendMax.toString(), 'XLM', due, 0],
        );
        assert.deepEqual([exchanged.onLedger.receivedBy, exchanged.onLedger.receivedAsset, exchanged.onLedger.receivedAtomic], [owner, 'XLM', due]);
        assert.equal(exchanged.before.usdcAtomic - exchanged.after.usdcAtomic, exchanged.usdcSpentAtomic);
        assert.equal(exchanged.after.xlmAtomic - exchanged.before.xlmAtomic, BigInt(due) - BigInt(exchanged.feeChargedStroops));
        assert.equal(exchanged.feeChargedStroops, quotedHere.networkFeeAtomic);
        // The conversion credited nothing by itself: no deposit is recorded, the event is as unfunded as before, and it cannot go live.
        assert.deepEqual([confirmed.body.funding.fundedAtomic, confirmed.body.funding.shortfallAtomic], ['0', due]);
        assert.equal(await db.eventDeposit.count({ where: { eventId: event.id } }), 0);
        await host(base + '/activate', {}, token, 409, 'funding_required');
        nothingLeft();
        ok();

        step = "host funding IN THE PAGE: APPROVAL 2, the ordinary deposit with the event's memo: held, checked and written down; the page signs it, hands it to Horizon's address (settled and carried by this harness's gate) and posts it; the event is funded once, and only by it";
        await nextLook();
        let paid = null;
        await net.transfer('approval-2-deposit', [[owner, pool, xlmOf(due), 'payment', memo]], async () => {
          paid = await organizerPage.fund();
          assert.equal(paid, held.deposit?.attempt.txHash);
          return paid;
        });
        noteTx('approval-2-deposit', paid);
        await recordOutcomes();
        assert.equal(net.submissions.length - before, 2);
        const fundedHere = await fundingOf(base);
        assert.deepEqual([fundedHere.fundedAtomic, fundedHere.shortfallAtomic, fundedHere.isFullyFunded], [due, '0', true]);
        assert.deepEqual(fundedHere.deposits.map((d) => d.txHash), [paid]);
        const recordedDeposits = await db.eventDeposit.findMany({ where: { eventId: event.id } });
        assert.deepEqual(recordedDeposits.map((d) => [d.txHash, String(d.amountAtomic)]), [[paid, due]]);
        const rows = await db.eventDepositAttempt.findMany({ where: { eventId: event.id }, orderBy: { createdAt: 'asc' } });
        assert.deepEqual(
          rows.map((r) => [r.kind, r.route, r.state, r.txHash, String(r.amountAtomic)]),
          [
            ['CONVERSION', 'USDC', 'VERIFIED', reservedHere.txHash, due],
            ['DEPOSIT', 'USDC', 'VERIFIED', paid, due],
          ],
        );
        // THE OUTER LOOK (sockets.mjs), ended while the page, the development server and the browser are still alive:
        // sampled four times a second since the development server's first instant. The development server was never
        // connected to an address off this machine and never listened beyond it; nor did this harness listen beyond
        // it. On the simulated ledger NOTHING of the run was connected off this machine (on Testnet this harness is,
        // to Horizon, and it alone: written down; the look cannot say that an address is Horizon's).
        const looked = await organizerPage.stopSockets();
        assert.ok(looked && looked.samples >= 4 && looked.unreadable === 0, 'the outer look was taken, and every sample could be read');
        assert.ok(looked.socketsOfTheRunsProgramsSeen > 0, "the outer look saw the run's own sockets");
        const offOrBeyond = looked.findings.filter(([, kind]) => kind !== 'unread');
        assert.deepEqual(looked.findings.filter(([, kind]) => kind === 'unread'), []);
        assert.deepEqual(offOrBeyond.filter(([program]) => program === 'the development server'), [], 'the development server asked nothing of any network and listened on this machine only');
        assert.deepEqual(offOrBeyond.filter(([program, kind]) => program === 'this harness' && kind === 'listens beyond this machine'), []);
        // THE BROWSER REACHES NO NETWORK, on Testnet as on the simulated ledger: what the page asks of Horizon is read
        // or carried by this harness. So at no sample may the browser be connected off this machine.
        assert.deepEqual(offOrBeyond.filter(([program]) => program === 'the browser'), [], 'the browser held no connection of its own: none off this machine, none on it, and it never listened beyond it');
        if (!live) assert.deepEqual(offOrBeyond.filter(([, kind]) => kind === 'connected off this machine'), [], 'on the simulated ledger nothing of the run is connected off this machine');
        // The browser is closed; its folder is gone; nothing was refused at the interception and nothing went elsewhere.
        pageState = await organizerPage.close();
        assert.deepEqual([pageState.problems, pageState.outside, pageState.profileRemoved], [[], [], true]);
        assert.deepEqual([pageState.refusedAtTheDoor, pageState.refusedAfterAStop, pageState.halted], [0, 0, null]);
        assert.deepEqual(pageState.handed.map((one) => [one.kind, one.hash]), [['conversion', reservedHere.txHash], ['deposit', paid]]);
        // EACH OF THE TWO, three ways: Horizon answered it with 200, naming its hash, and that answer was delivered to
        // the page (a pass does not rest on the page recovering from a lost answer); THE SIGNED BYTES the page handed
        // over are the bytes written down before the dispatch and the bytes the ledger keeps (one digest, three
        // places: a hash does not cover the signature); and the ledger says it succeeded.
        for (const one of pageState.handed) {
          assert.deepEqual([one.upstream?.answered, one.upstream?.status, one.upstream?.hashNamed, one.delivered?.status], [true, 200, one.hash, 200], "Horizon's answer to what the page handed over, and its delivery to the page");
          assert.notEqual(one.upstream.successful, false);
          const written = (trial?.submissions ?? []).filter((s) => s.hash === one.hash);
          const kept = await net.feeOf(one.hash);
          assert.match(one.envelopeSha256, /^[0-9a-f]{64}$/);
          if (trial) assert.deepEqual(written.map((s) => [s.carrier, s.envelopeSha256]), [['this harness, for the page', one.envelopeSha256]], 'written down once before it left, with its carrier and the digest of its signed bytes');
          assert.deepEqual([kept?.successful, kept?.envelopeSha256], [true, one.envelopeSha256], 'the ledger keeps the very bytes the page handed over, and they succeeded');
        }
        if (trial) {
          trial.hostFundingInThePage = {
            page: organizerPage.webOrigin,
            wallet: "the page's own test wallet (development server only), holding the organizer's key",
            // Whose funding this was, by the application's own identifiers (none is a secret): the page was held to this project.
            identifiers: { project: project.id, event: event.id, conversionAttempt: quotedHere.id, depositAttempt: held.deposit?.attempt?.id ?? null },
            // The four figures of the quote as the page showed them, compared with the held terms before the approval.
            whatThePageShowedOfTheQuote: quoteShownByThePage,
            howThePagesRequestsToHorizonLeft: live
              ? "none left the browser: each read was made, and each of the two transactions carried, by this harness (no redirect followed), and the page was handed Horizon's answer"
              : 'none left the browser: each was answered from the simulated ledger',
            handedToHorizonByThePage: pageState.handed,
            readsOfHorizonByThePage: pageState.pageReads,
            whatThePageShowedAsDue: dueShown,
            // Each is one read of the organizer's account at Horizon by this application's wallet route, through the SDK.
            // Counted at the application's own door, where no other account is answered for.
            timesThePageAskedThisApplicationWhatTheWalletHolds: pageState.balanceAsks,
            refusedAtTheApplicationsDoor: pageState.refusedAtTheDoor,
            // The development server's channel for reloading the page: asked for by the page, refused each time (the browser opens no connection of its own).
            webSocketsThePageAskedOfItsOwnOriginEachRefused: pageState.webSockets,
            whatThePagesConsoleSaid: pageState.consoleSaid,
            headersGivenToThePageWithHorizonsAnswers: "this harness's own: a content type and the permission a page of another origin needs (CORS). Not Horizon's own: this run does not show how Horizon answers a browser",
            answeredWithAnErrorByThisApplication: pageState.unanswered,
            refusedAtTheInterception: pageState.problems,
            requestsElsewhere: pageState.outside,
            browserFolderRemoved: pageState.profileRemoved,
            browserSandbox: pageState.browserSandbox,
            // The outer look: samples taken, sockets of the run's programs seen, and every finding once
            // ([program, 'connected off this machine' | 'listens beyond this machine', what]).
            socketsOfTheRunsPrograms: looked,
          };
          writeReport('RUNNING');
        }
        nothingLeft();
        ok();
        return {
          quoteBody: body,
          offered: quotedHere,
          reserved: reservedHere,
          window1: windowKey(), // the page's own key is the page's: every other window is told what became of the conversion
          settled: settledHere,
          converted: exchanged,
          submissionsBefore: before,
          sameQuoteAnswer: "not asked by this harness: the quote's own key is the page's",
          depositHash: paid,
          funded: fundedHere,
        };
      } catch (error) {
        // (The refusal rehearsal ends by design after its own facts are in the record: they are left as written.)
        if (!(pageRefusal && pageState)) await noteFailure(async () => ({ said: scrub(error?.message ?? error).slice(0, 300), thePageThen: await organizerPage.diagnose(), interception: organizerPage.state() }));
        throw error;
      } finally {
        if (!pageState) await organizerPage.close();
      }
    }

    // THE FUNDING ITSELF, made in one of two ways: by this harness's own requests (as on 28 December at 1:18 PM), or,
    // in the page run, by the real page in a browser. What the rest of the scenario needs of it is named here.
    let quoteBody, offered, reserved, window1, settled, converted, submissionsBefore, sameQuoteAnswer, depositHash, funded;
    if (pageRun) {
      ({ quoteBody, offered, reserved, window1, settled, converted, submissionsBefore, sameQuoteAnswer, depositHash, funded } = await fundInThePage());
      // What follows up to the next step is shared by both ways of funding, and is a step of its own in the page run.
      step = 'host funding: asked again after the deposit (the same hash posted once more, a new payment, a new quote): nothing more is recorded, released or priced';
    } else {
    // (Not indented further: these are the lines of the harness run, unchanged but for the ten names above.)
    step = 'host funding: APPROVAL 1, the quote: one price request for exactly the XLM due, with a maximum; the same key reads nothing again';
    const quoteKey = 'qa-quote-' + randomBytes(8).toString('hex');
    quoteBody = { expectedDueAtomic: due, sourceAsset: { code: 'USDC', issuer } };
    const beforeQuote = net.reads.length;
    const quoted = await quote(base, quoteKey, quoteBody);
    assert.equal(quoted.status, 201);
    offered = quoted.body.attempt;
    if (live) {
      assert.match(offered.estimatedSourceAtomic, /^[1-9][0-9]*$/);
      estimate = BigInt(offered.estimatedSourceAtomic);
      sendMax = capOf(estimate, toleranceBps);
      assert.ok(bought.usdcBoughtAtomic >= sendMax, 'the organizer holds the maximum');
    }
    assert.deepEqual(
      [offered.state, offered.simulated, offered.destAtomic, offered.estimatedSourceAtomic, offered.sendMaxAtomic, offered.toleranceBps, offered.txHash, offered.actualSourceAtomic],
      ['QUOTED', false, due, estimate.toString(), sendMax.toString(), toleranceBps, null, null],
    );
    assert.deepEqual(offered.sourceAsset, { type: 'credit_alphanum4', code: 'USDC', issuer });
    assert.deepEqual([offered.networkFeeAtomic, offered.depositNetworkFeeAtomic], ['100', '100']); // the simulated network's base fee, for each approval
    assert.equal(Date.parse(offered.expiresAt) - Date.parse(offered.quotedAt), quoteSeconds * 1000);
    assert.equal(quoted.body.funding.shortfallAtomic, due);
    // What the quote read of the ledger: the live check first (Horizon's root answer), then the organizer's account,
    // the look, and last one fee read and ONE price request. No hash was looked up: nothing had been released.
    // (Which reads the app made is counted on the simulated ledger only: there the harness answers every one.)
    if (!live) {
      const quoteReads = readsSince(beforeQuote);
      assert.deepEqual([quoteReads[0], quoteReads[1], quoteReads.at(-2), quoteReads.at(-1)], ['root', 'account ' + owner, 'fees', 'paths-receive']);
      assert.deepEqual(['paths-receive', 'fees', 'paths'].map((name) => quoteReads.filter((r) => r === name).length), [1, 1, 0]);
      assert.ok(!quoteReads.some((r) => r.startsWith('transaction ') || r.startsWith('operations ')));
    }
    const afterQuote = net.reads.length;
    const quotedAgain = await quote(base, quoteKey, quoteBody);
    assert.deepEqual([quotedAgain.status, quotedAgain.body.attempt], [201, offered]);
    noTransaction(quoted.body);
    assert.deepEqual(signableIn(quoted.body, quotedAgain.body), []);
    if (!live) assert.deepEqual(readsSince(afterQuote), []);
    assert.equal(await db.studioConversion.count({ where: { eventId: event.id } }), 1);
    assert.equal(await db.eventDepositAttempt.count({ where: { eventId: event.id } }), 0); // a quote releases nothing
    say('quote', {
      destAtomic: offered.destAtomic,
      estimatedSourceAtomic: offered.estimatedSourceAtomic,
      sendMaxAtomic: offered.sendMaxAtomic,
      toleranceBps: offered.toleranceBps,
      quotedAt: offered.quotedAt,
      expiresAt: offered.expiresAt,
    });
    nothingLeft();
    ok();

    step = 'host funding: APPROVAL 1, prepared: one self-payment built by the server, checked as the page checks it before any signature';
    window1 = windowKey();
    const beforePrepare = net.reads.length;
    const prepared = await prepareConversion(base, offered.id, window1);
    assert.equal(prepared.status, 200);
    reserved = prepared.body.attempt;
    assert.deepEqual([reserved.id, reserved.state, reserved.destAtomic, reserved.sendMaxAtomic], [offered.id, 'PREPARED', due, sendMax.toString()]);
    assert.match(reserved.txHash, /^[0-9a-f]{64}$/);
    assert.deepEqual([prepared.body.networkPassphrase, prepared.body.horizonUrl], [Networks.TESTNET, HORIZON_TESTNET]);
    // One live check and one account answer: the organizer sent nothing since the quote's look, so no second look.
    if (!live) assert.deepEqual(readsSince(beforePrepare), ['root', 'account ' + owner]);
    const conversionTx = TransactionBuilder.fromXDR(prepared.body.xdr, prepared.body.networkPassphrase);
    // The guard's intent, which every submission must match: organizer to organizer, the pinned issuer's USDC for
    // exactly the XLM due, at most the quoted maximum, an empty path, no memo.
    const approval1 = [owner, owner, xlmOf(due), 'pathPaymentStrictReceive', null, null, sendMax.toString()];
    checkIntent(conversionTx, ...approval1);
    // THE THREE NUMBERS AGAIN, on the server's own quote and before any signature: the maximum is exactly the
    // server's estimate and 50 hundredths of a per cent, rounded up; it is at or under the run's ceiling (the guard
    // holds the same ceiling itself); and the organizer holds it with a tenth to spare.
    assert.equal(sendMax, capOf(estimate, HOST_FUNDING_TOLERANCE_BPS));
    assert.ok(sendMax <= MOST, 'the maximum is at or under the ceiling of this run');
    checkConversionCeiling(conversionTx, MOST);
    assert.ok((await net.usdcBalance(owner)) * 10n >= sendMax * 11n, 'the organizer holds the maximum and a tenth more');
    say('approval1', {
      txHash: reserved.txHash,
      destAtomic: due,
      sendMaxAtomic: sendMax.toString(),
      ceilingUsdcAtomic: MOST.toString(),
      validUntil: reserved.validUntil,
      route: 'direct (an empty path)',
    });
    // And the rest of what the page insists on (assertBuiltConversion): unsigned, the quoted fee and no more than the
    // page's own bound, payable from now until exactly the reservation's limit, and the very hash that was reserved.
    assert.equal(conversionTx.signatures.length, 0);
    assert.ok(conversionTx.operations[0].source === undefined || conversionTx.operations[0].source === owner);
    assert.deepEqual([conversionTx.fee, BigInt(conversionTx.fee) <= 10000n], [offered.networkFeeAtomic, true]);
    assert.equal(Number(conversionTx.timeBounds.minTime), 0);
    assert.equal(Number(conversionTx.timeBounds.maxTime) * 1000, Date.parse(reserved.validUntil));
    assert.ok(Date.parse(reserved.validUntil) - net.now() > 2000, 'more than the two seconds the page keeps clear of a limit');
    assert.equal(conversionTx.hash().toString('hex'), reserved.txHash);
    assert.equal(conversionTx.sequence, (BigInt((await net.server.loadAccount(owner)).sequenceNumber()) + 1n).toString());
    // Any other window of the organizer's is told a conversion is in progress, and is given no transaction.
    const otherWindow = await prepareConversion(base, offered.id, windowKey());
    assert.deepEqual([otherWindow.status, otherWindow.body.error], [409, 'conversion_pending']);
    noTransaction(otherWindow.body);
    assert.ok(!JSON.stringify(otherWindow.body).includes(prepared.body.xdr));
    const rows1 = await db.eventDepositAttempt.findMany({ where: { eventId: event.id } });
    assert.deepEqual(rows1.map((r) => [r.kind, r.route, r.state, r.txHash, r.unsignedXdr]), [['CONVERSION', 'USDC', 'PREPARED', reserved.txHash, prepared.body.xdr]]);
    nothingLeft();
    ok();

    step = 'host funding: APPROVAL 1, signed and sent: the same bytes once more from the server, the page submits, and the server confirms from the ledger';
    submissionsBefore = net.submissions.length;
    // The market moves a little between the quote and the ledger, inside the allowance: what is spent is then not the estimate.
    if (!live) net.setMarket({ rate: MOVED_RATE });
    let beforeConfirm;
    converted = await net.exchange('approval-1-conversion', approval1, async () => {
      conversionTx.sign(keys.owner);
      assert.equal(conversionTx.hash().toString('hex'), reserved.txHash); // a signature changes no hash
      assert.equal(conversionTx.signatures.length, 1);
      // Asked once more before anything is sent, as the page asks: the same window is given the same transaction for
      // the same network and address, or nothing is sent. It costs the live check, one lookup of its own hash and one account answer.
      const beforeAgain = net.reads.length;
      const again = await prepareConversion(base, offered.id, window1);
      assert.deepEqual(
        [again.status, again.body.attempt?.id, again.body.attempt?.txHash, again.body.xdr, again.body.networkPassphrase, again.body.horizonUrl],
        [200, offered.id, reserved.txHash, prepared.body.xdr, prepared.body.networkPassphrase, prepared.body.horizonUrl],
      );
      if (!live) assert.deepEqual(readsSince(beforeAgain), ['root', 'transaction ' + reserved.txHash, 'account ' + owner]);
      // The page hands the signed transaction to Horizon itself (skipMemoRequiredCheck, as approveConversion does).
      beforeConfirm = net.reads.length;
      const sent = await net.server.submitTransaction(conversionTx, { skipMemoRequiredCheck: true });
      assert.equal(sent.hash, reserved.txHash);
      noteTx('approval-1-conversion', sent.hash);
      return sent.hash;
    });
    await recordOutcomes();
    assert.equal(net.submissions.length - submissionsBefore, 1);
    assert.deepEqual(converted.failedFirst, []); // the one conversion, first time: nothing failed on the ledger before it
    // The only thing posted back: confirm, with the window's key and an empty body. The server reads the record of
    // that hash and, because it succeeded, its one operation (what was really spent is there).
    const confirmed = await confirmConversion(base, offered.id, window1);
    assert.equal(confirmed.status, 200);
    if (!live) assert.deepEqual(readsSince(beforeConfirm), ['transaction ' + reserved.txHash, 'operations ' + reserved.txHash]);
    settled = confirmed.body.attempt;
    assert.deepEqual(
      [settled.state, settled.txHash, settled.actualSourceAtomic, settled.feeChargedAtomic, settled.ledger, settled.failureCode],
      ['CONVERTED', reserved.txHash, converted.usdcSpentAtomic.toString(), converted.feeChargedStroops, converted.ledger, null],
    );
    // The ledger's own figures. Spent: what the book asked at the moved price, which is neither the estimate nor
    // more than the maximum. Received: exactly the XLM due. (net.exchange has already held the organizer's two
    // balances against these: the USDC went down by what was spent, the XLM up by the amount due less the fee.)
    if (!live) {
      assert.equal(converted.usdcSpentAtomic, moved);
      assert.ok(converted.usdcSpentAtomic !== estimate);
    }
    assert.ok(converted.usdcSpentAtomic > 0n && converted.usdcSpentAtomic <= sendMax);
    assert.deepEqual(
      [converted.onLedger.sendAsset, converted.onLedger.sendMaxAtomic, converted.onLedger.destAsset, converted.onLedger.destAtomic, converted.onLedger.pathLength],
      ['USDC:' + issuer, sendMax.toString(), 'XLM', due, 0],
    );
    assert.deepEqual([converted.onLedger.receivedBy, converted.onLedger.receivedAsset, converted.onLedger.receivedAtomic], [owner, 'XLM', due]);
    assert.equal(converted.before.usdcAtomic - converted.after.usdcAtomic, converted.usdcSpentAtomic);
    assert.equal(converted.after.xlmAtomic - converted.before.xlmAtomic, BigInt(due) - BigInt(converted.feeChargedStroops));
    assert.equal(converted.feeChargedStroops, offered.networkFeeAtomic);
    // The conversion credited nothing by itself: no deposit is recorded, the event is as unfunded as before, and it cannot go live.
    assert.deepEqual([confirmed.body.funding.fundedAtomic, confirmed.body.funding.shortfallAtomic], ['0', due]);
    assert.equal(await db.eventDeposit.count({ where: { eventId: event.id } }), 0);
    const afterConversion = await fundingOf(base);
    assert.deepEqual([afterConversion.fundedAtomic, afterConversion.shortfallAtomic, afterConversion.isFullyFunded], ['0', due, false]);
    assert.deepEqual([afterConversion.conversion.eligible, afterConversion.conversion.reason, afterConversion.conversion.attempt?.id, afterConversion.conversion.attempt?.state], [false, 'awaiting_deposit', offered.id, 'CONVERTED']);
    await host(base + '/activate', {}, token, 409, 'funding_required');
    nothingLeft();
    ok();

    step = 'host funding: asked again after the conversion (quote, prepare, confirm), nothing more is converted and nothing is offered to sign';
    const beforeAsking = net.reads.length;
    // The quote's own key, asked again. Its stored answer is given while the quote stands, which is 30 seconds from
    // the quote, and "expired" after that. On the simulated ledger the harness moves the clock and the quote always
    // stands here. On a real network those 30 seconds are real, and the ledger's closing and the readings may have
    // used them up. WHICH answer is right is settled by the clock BEFORE the question is asked, never by the answer:
    // if less than two seconds are left, the harness first waits until the time has run out. Then exactly the
    // answer that the clock calls for is required, and which one it was goes into the record.
    assert.equal(quoteSeconds, 30);
    const quoteEnds = Date.parse(offered.expiresAt);
    assert.equal(quoteEnds - Date.parse(offered.quotedAt), 30000);
    if (live && net.now() < quoteEnds && quoteEnds - net.now() < 2000) await pause(quoteEnds - net.now() + 500);
    const askedAt = net.now();
    const quoteRanOut = live && askedAt >= quoteEnds;
    const sameQuote = await quote(base, quoteKey, quoteBody);
    if (quoteRanOut) {
      assert.deepEqual([sameQuote.status, sameQuote.body.error], [409, 'quote_expired']);
      noTransaction(sameQuote.body);
      sameQuoteAnswer = 'quote_expired, asked ' + (askedAt - quoteEnds) + ' ms after its 30 seconds had run out; nothing offered';
    } else {
      // The quote as it was first given, and nothing else: every term that never changes (the attempt, the amounts,
      // the maximum, the allowance, the fees, the two times) is the original's, and the answer offers nothing to
      // sign and no field that the first answer did not have. What became of the quote may rightly have moved (its
      // state, a hash): that is not required either way, and what the answer said of it goes into the record.
      assert.equal(sameQuote.status, 201);
      assert.deepEqual(changedQuoteTerms(offered, sameQuote.body.attempt), []);
      assert.deepEqual(signableIn(quoted.body, sameQuote.body), []);
      noTransaction(sameQuote.body);
      sameQuoteAnswer =
        'the stored quote, its terms unchanged and nothing offered to sign (state in the answer: ' +
        String(sameQuote.body.attempt.state) +
        ')' +
        (live ? ', asked ' + (quoteEnds - askedAt) + ' ms before its 30 seconds ran out' : ', no read');
    }
    for (const key of [window1, windowKey()]) {
      const refusedAgain = await prepareConversion(base, offered.id, key);
      assert.deepEqual([refusedAgain.status, refusedAgain.body.error, refusedAgain.body.attempt?.state], [409, 'conversion_settled', 'CONVERTED']);
      noTransaction(refusedAgain.body);
    }
    for (const key of [window1, undefined]) {
      const still = await confirmConversion(base, offered.id, key);
      assert.deepEqual([still.status, still.body.attempt], [200, settled]);
    }
    if (!live) assert.deepEqual(readsSince(beforeAsking), []); // none of these read the ledger: what became of the conversion is known
    // A new quote for the same event (a new key, after the look's pace): refused before any price, with the converted attempt named.
    await nextLook();
    const beforeSecondQuote = net.reads.length;
    const secondQuote = await quote(base, 'qa-quote-' + randomBytes(8).toString('hex'), quoteBody);
    assert.deepEqual([secondQuote.status, secondQuote.body.error, secondQuote.body.attempt?.id], [409, 'conversion_awaiting_deposit', offered.id]);
    if (!live) assert.ok(!readsSince(beforeSecondQuote).some((r) => r === 'paths-receive' || r === 'fees'));
    assert.equal(await db.studioConversion.count({ where: { eventId: event.id } }), 1);
    assert.deepEqual((await db.eventDepositAttempt.findMany({ where: { eventId: event.id } })).map((r) => [r.kind, r.state, r.txHash]), [['CONVERSION', 'VERIFIED', reserved.txHash]]);
    assert.equal(net.submissions.length - submissionsBefore, 1);
    assert.deepEqual(text(await balancesOf(owner)), text(converted.after));
    nothingLeft();
    ok();

    step = "host funding: APPROVAL 2, the ordinary deposit with the event's memo; the event is funded once, and only by it";
    await nextLook();
    depositHash = await payDue('approval-2-deposit', base, xlmOf(due), {
      route: 'USDC',
      // Before the deposit is SIGNED: the memo read just now must be the event's memo as it was recorded when the
      // event was made, and the reservation (its hash, amount, memo and time limit) goes into the record.
      beforeSign: ({ attempt, memo: readNow }) => {
        assert.equal(readNow, memo);
        assert.equal(readNow, beforeSubmission.event.depositMemo);
        say('approval2', { txHash: attempt.txHash, amountAtomic: due, memo: readNow, validUntil: attempt.validUntil });
      },
    });
    noteTx('approval-2-deposit', depositHash);
    await recordOutcomes();
    assert.equal(net.submissions.length - submissionsBefore, 2);
    // On the ledger and not yet posted: still nothing is credited. Posting the hash records it, once.
    assert.equal((await fundingOf(base)).fundedAtomic, '0');
    await postDeposit(base, depositHash);
    funded = await fundingOf(base);
    assert.deepEqual([funded.fundedAtomic, funded.shortfallAtomic, funded.isFullyFunded], [due, '0', true]);
    assert.deepEqual(funded.deposits.map((d) => d.txHash), [depositHash]);
    const recordedDeposits = await db.eventDeposit.findMany({ where: { eventId: event.id } });
    assert.deepEqual(recordedDeposits.map((d) => [d.txHash, String(d.amountAtomic)]), [[depositHash, due]]);
    const rows2 = await db.eventDepositAttempt.findMany({ where: { eventId: event.id }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(
      rows2.map((r) => [r.kind, r.route, r.state, r.txHash, String(r.amountAtomic)]),
      [
        ['CONVERSION', 'USDC', 'VERIFIED', reserved.txHash, due],
        ['DEPOSIT', 'USDC', 'VERIFIED', depositHash, due],
      ],
    );
    } // the end of the harness's own way of funding
    // The deposit that funded from the conversion completes it; the USDC it cost stays what the ledger said.
    const completed = await confirmConversion(base, offered.id, window1);
    assert.deepEqual(
      [completed.status, completed.body.attempt.state, completed.body.attempt.actualSourceAtomic, completed.body.attempt.deposit?.state, completed.body.attempt.deposit?.amountAtomic],
      [200, 'COMPLETE', converted.usdcSpentAtomic.toString(), 'VERIFIED', due],
    );
    // Asked again: the same hash posted once more, a new payment asked for, a new quote asked for. Nothing more is
    // recorded, released or priced, and the organizer's wallet holds what it held after the deposit.
    const afterDeposit = await balancesOf(owner);
    assert.equal((await postDeposit(base, depositHash)).alreadyRecorded, true);
    await nextLook();
    const secondDeposit = await prepare(base, windowKey(), due);
    assert.deepEqual([secondDeposit.status, secondDeposit.body.error], [409, 'nothing_due']);
    noTransaction(secondDeposit.body);
    await nextLook();
    const beforeThirdQuote = net.reads.length;
    const thirdQuote = await quote(base, 'qa-quote-' + randomBytes(8).toString('hex'), quoteBody);
    assert.deepEqual([thirdQuote.status, thirdQuote.body.error], [409, 'nothing_due']);
    if (!live) assert.ok(!readsSince(beforeThirdQuote).some((r) => r === 'paths-receive' || r === 'fees'));
    assert.equal((await fundingOf(base)).fundedAtomic, due);
    assert.equal(await db.eventDeposit.count({ where: { eventId: event.id } }), 1);
    assert.equal(await db.eventDepositAttempt.count({ where: { eventId: event.id } }), 2);
    assert.equal(await db.studioConversion.count({ where: { eventId: event.id } }), 1);
    assert.equal(net.submissions.length - submissionsBefore, 2);
    assert.deepEqual(text(await balancesOf(owner)), text(afterDeposit));
    nothingLeft();
    ok();

    step = 'host funding: the funded event goes live and pays one gift of 3 XLM to a guest (transaction 6)';
    assert.equal((await host(base + '/activate', {}, token)).project.status, 'ACTIVE');
    const tickets = (await host('/api/qr/events/' + event.id + '/codes', { count: 2 }, token)).codes;
    assert.equal(tickets.length, 2);
    const claimed = await guest('/api/qr/claim', { code: tickets[0], wallet: scanner });
    assert.equal(claimed.receiveAsset, 'XLM');
    const ticket = await db.qrCode.findUniqueOrThrow({ where: { code: tickets[0] } });
    const giftJob = () => db.outbox.findUniqueOrThrow({ where: { dedupeKey: 'qr_payout:' + ticket.id } });
    let giftHash;
    await net.transfer('host-funding-gift', [[pool, scanner, '3', 'payment']], async () => {
      for (let round = 0; round < 5 && !(await giftJob()).confirmedAt; round++) {
        await db.outbox.update({ where: { dedupeKey: 'qr_payout:' + ticket.id }, data: { runAfter: new Date(0) } });
        await tick();
      }
      const job = await giftJob();
      assert.ok(job.confirmedAt && job.processedAt && !job.failedAt);
      giftHash = job.txHash;
      return giftHash;
    });
    noteTx('gift-xlm', giftHash);
    await recordOutcomes();
    const receipt = (await guest('/api/qr/' + tickets[0])).payout;
    assert.deepEqual(
      [receipt.status, receipt.txHash, receipt.amountAtomic, receipt.requestedAsset, receipt.deliveredAsset, receipt.deliveredAmountAtomic, receipt.destination],
      ['confirmed', giftHash, '30000000', 'XLM', 'XLM', '30000000', scanner],
    );
    nothingLeft();
    ok();

    step = 'host funding: the event is ended and the organizer takes back the unspent 3 XLM once, in XLM (transaction 7)';
    await host(base + '/refund', {}, token, 409, 'project_still_active');
    assert.equal((await host(base + '/end', {}, token)).project.status, 'ENDED');
    const beforeRefund = await balancesOf(owner);
    let refundHash;
    let refundJobId;
    await net.transfer('host-funding-refund', [[pool, owner, '3', 'payment']], async () => {
      const refund = await host(base + '/refund', {}, token);
      assert.equal(refund.refundAtomic, '30000000');
      refundJobId = refund.payout.id;
      // The worker's passes, as for the gift: one is enough on the simulated ledger; a real ledger may need the next.
      for (let round = 0; round < 5 && !(await db.outbox.findUniqueOrThrow({ where: { id: refundJobId } })).confirmedAt; round++) {
        if (round > 0) await db.outbox.update({ where: { id: refundJobId }, data: { runAfter: new Date(0) } });
        await tick();
      }
      const job = await db.outbox.findUniqueOrThrow({ where: { id: refundJobId } });
      assert.ok(job.confirmedAt && !job.failedAt);
      refundHash = job.txHash;
      return refundHash;
    });
    noteTx('refund-xlm', refundHash);
    await recordOutcomes();
    const afterRefund = await balancesOf(owner);
    // The refund is XLM and nothing else: exactly 3 XLM arrived (the transfer above proved it from the ledger), and
    // the USDC the organizer spent in approval 1 stays spent.
    assert.equal(afterRefund.xlmAtomic - beforeRefund.xlmAtomic, stroops('3'));
    assert.equal(afterRefund.usdcAtomic, beforeRefund.usdcAtomic);
    const refunded = await fundingOf(base);
    assert.deepEqual(
      ['funded', 'paid', 'reserved', 'available', 'excess', 'refunded'].map((k) => refunded[k + 'Atomic']),
      [due, '30000000', '0', '0', '0', '30000000'],
    );
    assert.ok(balanced(refunded));
    nothingLeft();
    ok();

    step = 'host funding: asked again after the end (quote, prepare, confirm, deposit, refund), nothing moves; seven transactions, each with its outcome and fee from the ledger';
    const forwardedBefore = net.forwarded();
    const lateQuote = await quote(base, 'qa-quote-' + randomBytes(8).toString('hex'), quoteBody);
    assert.deepEqual([lateQuote.status, lateQuote.body.error, lateQuote.body.reason], [409, 'not_eligible', 'event_ended']);
    const latePrepare = await prepareConversion(base, offered.id, window1);
    assert.deepEqual([latePrepare.status, latePrepare.body.error], [409, 'conversion_settled']);
    noTransaction(latePrepare.body);
    const lateConfirm = await confirmConversion(base, offered.id, window1);
    assert.deepEqual([lateConfirm.status, lateConfirm.body.attempt.state, lateConfirm.body.attempt.actualSourceAtomic], [200, 'COMPLETE', converted.usdcSpentAtomic.toString()]);
    const lateDeposit = await prepare(base, windowKey(), due);
    assert.deepEqual([lateDeposit.status, lateDeposit.body.error, lateDeposit.body.reason], [409, 'not_eligible', 'event_ended']);
    noTransaction(lateDeposit.body);
    await host(base + '/refund', {}, token, 409, 'nothing_to_refund');
    // Three more passes of the worker, with the refund's job made due each time: it finds nothing to pay.
    const WORKER_PASSES = 3;
    for (let pass = 0; pass < WORKER_PASSES; pass++) {
      await db.outbox.update({ where: { id: refundJobId }, data: { runAfter: new Date(0) } });
      await tick();
    }
    assert.equal((await db.outbox.findUniqueOrThrow({ where: { id: refundJobId } })).txHash, refundHash);
    const payoutJobs = await db.outbox.findMany({ where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: project.id } } });
    assert.deepEqual(payoutJobs.map((j) => j.payload.sponsorType).sort(), ['QR_EVENT', 'REFUND']); // one gift and one refund, and no other payout of this event
    assert.equal(net.forwarded(), forwardedBefore);
    // The ledger's own lists, failed transactions included. The organizer sent four, in this order, and each
    // succeeded; the payout account sent two; and seven were handed to the ledger in all, which is the ceiling.
    const ownerSent = (await net.sentBy(owner)).slice(ownerSentBefore);
    assert.deepEqual(ownerSent.map((t) => [t.hash, t.successful]), [trustHash, bought.hash, reserved.txHash, depositHash].map((h) => [h, true]));
    assert.equal((await net.sequenceOf(owner)) - ownerSequenceBefore, 4n);
    const poolSent = (await net.sentBy(pool)).slice(poolSentBefore);
    assert.deepEqual(poolSent.map((t) => [t.hash, t.successful]), [[giftHash, true], [refundHash, true]]);
    // Seven transactions were handed to the ledger and no more, live as simulated: a run that needed an eighth (a
    // payout handed over twice, a conversion that failed first) is not a pass, whatever else it shows.
    assert.equal(net.forwarded(), HOST_FUNDING_CEILING);
    if (!live) {
      assert.equal(net.submissions.length, HOST_FUNDING_CEILING);
      assert.ok(net.submissions.every((s) => s.fault === null));
    }
    // One conversion, one deposit, one refund; and in the whole run the market was asked for one price.
    assert.equal(await db.studioConversion.count({ where: { eventId: event.id } }), 1);
    assert.equal(await db.eventDeposit.count({ where: { eventId: event.id } }), 1);
    if (!live) {
      assert.equal(net.reads.filter((r) => r === 'paths-receive').length, 1);
      assert.equal(net.reads.filter((r) => r === 'paths').length, 0); // and never the other direction: no gift was paid in USDC
    }
    // The organizer's wallet, from the first transaction to the last: USDC bought less USDC spent; and no XLM is
    // unaccounted for (10 into USDC, 6 received, 6 deposited, 3 back, and four fees).
    const final = await balancesOf(owner);
    assert.equal(final.usdcAtomic, bought.usdcBoughtAtomic - converted.usdcSpentAtomic);
    const ownerFees = ownerSent.reduce((sum, t) => sum + BigInt(t.feeChargedStroops), 0n);
    assert.equal(final.xlmAtomic, stroops('10000') - stroops(BUY_XLM) + BigInt(due) - BigInt(due) + stroops('3') - ownerFees);
    // Every transaction of the run has its outcome read back from its own record on the ledger, with the fee charged.
    assert.deepEqual(
      trial.transactions.map((t) => [t.label, t.hash]),
      [
        ['operator-float', trial.transactions[0].hash],
        ['organizer-trustline', trustHash],
        ['organizer-buys-usdc', bought.hash],
        ['approval-1-conversion', reserved.txHash],
        ['approval-2-deposit', depositHash],
        ['gift-xlm', giftHash],
        ['refund-xlm', refundHash],
      ],
    );
    for (const t of trial.transactions) {
      const outcome = await net.feeOf(t.hash);
      assert.ok(outcome, 'every transaction of a run that passes has its outcome read from the ledger');
      Object.assign(t, outcome);
      assert.equal(t.successful, true);
      const mostBid = ['operator-float', 'organizer-trustline', 'organizer-buys-usdc'].includes(t.label) ? 100n : 10000n;
      assert.ok(BigInt(t.feeChargedStroops) > 0n && BigInt(t.feeChargedStroops) <= mostBid);
      // THE BID ITSELF, read from the envelope the ledger keeps and not from whoever built the transaction: exactly
      // 100 for the three this harness builds with that figure (the purchase among them), never above 10,000.
      assert.match(String(t.feeBidStroops), /^[1-9][0-9]*$/, 'the bid of every transaction is read from the ledger');
      assert.ok(mostBid === 100n ? t.feeBidStroops === '100' : BigInt(t.feeBidStroops) <= 10000n);
      assert.ok(BigInt(t.feeChargedStroops) <= BigInt(t.feeBidStroops));
    }
    nothingLeft();
    Object.assign(trial, {
      hostFunding: {
        serverMarket: { simulated: offer.simulated, ...offer.network, sourceAsset: offer.sourceAsset },
        event: { poolSize: 2, giftAtomic: '30000000', dueAtomic: due, depositMemo: memo },
        setupPurchase: { hash: bought.hash, xlmSpentAtomic: bought.xlmSpentAtomic.toString(), usdcBoughtAtomic: bought.usdcBoughtAtomic.toString() },
        quote: {
          destAtomic: offered.destAtomic,
          estimatedSourceAtomic: offered.estimatedSourceAtomic,
          sendMaxAtomic: offered.sendMaxAtomic,
          toleranceBps: offered.toleranceBps,
          networkFeeAtomic: offered.networkFeeAtomic,
          depositNetworkFeeAtomic: offered.depositNetworkFeeAtomic,
          quotedAt: offered.quotedAt,
          expiresAt: offered.expiresAt,
          priceRequestsInTheWholeRun: live ? 'not counted on a real network (the server asks Horizon itself)' : 1,
        },
        conversionOnLedger: { hash: reserved.txHash, explorer: explorerOf('tx', reserved.txHash), ...converted.onLedger },
        conversionAsTheServerSettledIt: { state: settled.state, actualSourceAtomic: settled.actualSourceAtomic, feeChargedAtomic: settled.feeChargedAtomic, ledger: settled.ledger },
        organizerBalances: {
          beforeConversion: text(converted.before),
          afterConversion: text(converted.after),
          beforeRefund: text(beforeRefund),
          afterRefund: text(afterRefund),
          atTheEnd: text(final),
        },
        deposit: { hash: depositHash, amountAtomic: due, route: 'USDC', creditedAtomic: funded.fundedAtomic },
        gift: { hash: giftHash, destination: scanner, amountAtomic: receipt.amountAtomic, deliveredAsset: receipt.deliveredAsset },
        refund: { hash: refundHash, destination: owner, amountAtomic: '30000000', asset: 'XLM', organizerUsdcMovedBy: (afterRefund.usdcAtomic - beforeRefund.usdcAtomic).toString() },
        fundingAtTheEnd: Object.fromEntries(['funded', 'paid', 'reserved', 'available', 'excess', 'refunded'].map((k) => [k + 'Atomic', refunded[k + 'Atomic']])),
        askedAgain: {
          // In the page run this harness does not ask again between the two approvals (the page holds the keys, and
          // the conversion's own "asked again" checks are the harness run's): it says so, and says the one thing it asked.
          afterTheConversion: pageRun
            ? { sameQuoteKey: sameQuoteAnswer, prepare: 'not asked in the page run', confirm: 'asked once by this harness with no key, after the page had it confirmed: CONVERTED', newQuote: 'not asked in the page run' }
            : { sameQuoteKey: sameQuoteAnswer, prepare: 'conversion_settled', confirm: 'CONVERTED, no read', newQuote: 'conversion_awaiting_deposit' },
          afterTheDeposit: { sameHashPosted: 'alreadyRecorded', newDeposit: 'nothing_due', newQuote: 'nothing_due' },
          afterTheEnd: { newQuote: 'not_eligible event_ended', prepare: 'conversion_settled', confirm: 'COMPLETE', newDeposit: 'not_eligible event_ended', refund: 'nothing_to_refund', workerPassesAfterwards: WORKER_PASSES },
          conversions: 1,
          depositsRecorded: 1,
          refundJobs: 1,
          submissionsAdded: net.forwarded() - forwardedBefore,
        },
      },
      feesChargedStroops: trial.transactions.reduce((sum, t) => sum + BigInt(t.feeChargedStroops), 0n).toString(),
      submissionsForwarded: net.forwarded(),
      outbound: net.outbound(),
    });
    ok();
  }

  /**
   * The reservation and the ledger's clock (simulation only: the harness closes ledgers at the times it
   * chooses and lets time pass on the network's clock). A payment made outside the app is found, Check
   * again reserves nothing, and a payment that was prepared and never signed is over only once a ledger
   * closed more than 5 seconds past its limit; a second look inside 15 seconds is refused; and a payment that
   * was sent, but which a lagging Horizon does not show, is not called over. It lets about seven minutes pass
   * on the network's clock (two time limits and the pace of a dozen looks), and none on this machine's.
   */
  async function reservationScenario() {
    const host = callFrom('198.51.100.40');
    const attemptsOf = (eventId) => db.eventDepositAttempt.findMany({ where: { eventId }, orderBy: { createdAt: 'asc' } });

    step = 'a valid payment made outside the app is found by the next prepare, recorded once and reported';
    const project = (await host('/api/qr/projects', { name: 'NovaGift QA reservation', assetCode: 'XLM', budget: '5' }, token)).project;
    const rBase = '/api/qr/projects/' + project.id;
    const { event: rEvent } = await host(
      '/api/qr/events',
      {
        projectId: project.id,
        startAt: new Date(Date.now() + 3600000).toISOString(),
        endAt: new Date(Date.now() + 7200000).toISOString(),
        eventType: 'POOL',
        poolSize: 1,
        amount: '5',
      },
      token,
    );
    const rMemo = rEvent.depositMemo;
    assert.equal((await fundingOf(rBase)).shortfallAtomic, '50000000');
    // The host pays 1 XLM from another app; no page ever posts its hash.
    const outsideHash = await outsidePayment('reservation-outside', '1', rMemo);
    assert.equal((await fundingOf(rBase)).fundedAtomic, '0');
    const window1 = windowKey();
    const found = await prepare(rBase, window1, '50000000');
    assert.deepEqual([found.status, found.body.error, found.body.recorded], [409, 'funding_changed', 1]);
    assert.deepEqual(
      [found.body.funding.fundedAtomic, found.body.funding.shortfallAtomic, found.body.funding.deposits.map((d) => d.txHash)],
      ['10000000', '40000000', [outsideHash]],
    );
    nothingToSign(found.body);
    // Asked again, it is not found a second time: recorded once.
    await nextLook();
    const foundAgain = await prepare(rBase, window1, '50000000');
    assert.deepEqual([foundAgain.status, foundAgain.body.error, foundAgain.body.recorded], [409, 'funding_changed', 0]);
    assert.equal(await db.eventDeposit.count({ where: { eventId: rEvent.id } }), 1);
    assert.deepEqual(await attemptsOf(rEvent.id), []); // a refusal reserves nothing
    assert.equal((await postDeposit(rBase, outsideHash)).alreadyRecorded, true); // posting it later changes nothing
    ok();

    step = 'a second look at one project for one wallet inside 15 seconds is refused 429 look_throttled, reads nothing and releases nothing';
    assert.equal(LOOK_INTERVAL_MS, 15_000);
    /** A request with the network's time just before it was sent and just after it was answered. */
    const timed = async (ask) => {
      const sent = net.now();
      const answer = await ask();
      return { ...answer, sent, answered: net.now() };
    };
    await nextLook();
    const looked = await timed(() => reconcile(rBase, window1)); // a look: it reads the ledger
    assert.deepEqual([looked.status, looked.body.recorded, looked.body.funding.shortfallAtomic], [200, 0, '40000000']);
    const sinceLook = net.reads.length;
    /** 429 look_throttled, and the seconds it names are what is left of the 15 since that look began (whatever this machine took). */
    const throttled = (answer) => {
      assert.deepEqual(
        [answer.status, answer.body.error, Object.keys(answer.body).sort()],
        [429, 'look_throttled', ['error', 'message', 'retryAfterSeconds', 'serverTime']],
      );
      const left = (sinceMs) => Math.max(1, Math.ceil((LOOK_INTERVAL_MS - sinceMs) / 1000));
      const seconds = answer.body.retryAfterSeconds;
      assert.ok(Number.isInteger(seconds) && seconds >= left(answer.answered - looked.sent) && seconds <= left(answer.sent - looked.answered));
      assert.equal(answer.headers['retry-after'], String(seconds));
      nothingToSign(answer.body);
      return seconds;
    };
    // 4 XLM is due and nothing holds the project. A new window asks for exactly that: only the pace stands in the way.
    assert.ok(throttled(await timed(() => prepare(rBase, windowKey(), '40000000'))) >= 14);
    throttled(await timed(() => reconcile(rBase, window1))); // Check again is under the same pace
    // Ten seconds on, still; the refusals did not start the interval anew, so 5 seconds are left, not 15.
    await net.wait(10);
    assert.ok(throttled(await timed(() => prepare(rBase, windowKey(), '40000000'))) <= 5);
    assert.deepEqual(net.reads.slice(sinceLook), []); // not one read of the ledger
    assert.deepEqual(await attemptsOf(rEvent.id), []); // and nothing reserved
    await net.wait(5);
    const allowed = await reconcile(rBase, window1);
    assert.deepEqual([allowed.status, allowed.body.recorded], [200, 0]);
    assert.ok(net.reads.length > sinceLook);
    ok();

    step = 'Check again (reconcile) reads and records what it finds, and never leaves a reservation';
    await outsidePayment('reservation-outside-2', '1', rMemo);
    await nextLook();
    const checked = await reconcile(rBase, window1);
    assert.equal(checked.status, 200);
    assert.deepEqual(Object.keys(checked.body).sort(), ['attempt', 'funding', 'otherProjectId', 'recorded', 'serverTime']);
    assert.deepEqual(
      [checked.body.recorded, checked.body.attempt, checked.body.otherProjectId, checked.body.funding.fundedAtomic, checked.body.funding.shortfallAtomic],
      [1, null, null, '20000000', '30000000'],
    );
    // 3 XLM is due and nothing holds the project, yet Check again prepared nothing: no reservation, no transaction.
    nothingToSign(checked.body);
    assert.deepEqual(await attemptsOf(rEvent.id), []);
    await nextLook();
    const unkeyed = await reconcile(rBase); // the key is optional; found once, so nothing is recorded again
    assert.deepEqual([unkeyed.status, unkeyed.body.recorded, unkeyed.body.attempt], [200, 0, null]);
    assert.deepEqual(await reconcile(rBase, 'short').then((r) => [r.status, r.body.error]), [400, 'invalid_idempotency_key']);
    assert.deepEqual(await attemptsOf(rEvent.id), []);
    assert.equal(await db.eventDeposit.count({ where: { eventId: rEvent.id } }), 2);
    ok();

    step = 'a payment prepared and never signed is over only once a ledger closed more than 5 seconds past its limit; then a new one is released';
    await nextLook();
    const first = await prepare(rBase, window1, '30000000');
    const abandoned = await checkPrepared(first, { memo: rMemo, dueAtomic: '30000000' });
    const limit = Number(abandoned.timeBounds.maxTime);
    const window2 = windowKey();
    const stillHeld = async () => {
      const refused = await prepare(rBase, window2, '30000000');
      assert.deepEqual([refused.status, refused.body.error, refused.body.attempt], [409, 'funding_in_progress', {
        kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '30000000', validUntil: first.body.attempt.validUntil,
      }]);
      nothingToSign(refused.body, first.body);
    };
    const inside = net.reads.length;
    await stillHeld(); // no ledger has closed after its limit
    // Inside the limit by the server's clock the second window's first request looks the held payment's hash up,
    // once (it might have landed), and asks nothing about ledgers; its next request reads nothing at all.
    assert.deepEqual(net.reads.slice(inside), ['transaction ' + first.body.attempt.txHash]);
    await stillHeld();
    assert.equal(net.reads.length, inside + 1);
    // Check again shows it and leaves it alone: this window's own, its limit still ahead. It is told the hash of
    // its own payment; the other window is told that a payment is in progress, and nothing of it.
    const shown = { kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '30000000', validUntil: first.body.attempt.validUntil, pastLimit: false };
    await nextLook();
    const seen = await reconcile(rBase, window1);
    assert.deepEqual(seen.body.attempt, { ...shown, mine: true, txHash: first.body.attempt.txHash });
    nothingToSign(seen.body, first.body, { ownHash: true });
    await nextLook();
    const seenByOther = await reconcile(rBase, window2);
    assert.deepEqual(seenByOther.body.attempt, { ...shown, mine: false });
    nothingToSign(seenByOther.body, first.body);
    net.pinCloseTime(limit + 5); // a ledger closes exactly 5 seconds past the limit: that proves nothing yet
    assert.equal(net.newestLedger().closedAt, limit + 5);
    // The server's own clock passes the limit by more than 5 seconds. From here on the second window's request
    // is no longer answered from the database: it looks at the ledger, and it is that ledger which proves nothing.
    await net.wait(limit + 6 - Math.floor(net.now() / 1000));
    const atFive = net.reads.length;
    await stillHeld();
    assert.ok(net.reads.slice(atFive).includes('ledger ' + net.newestLedger().sequence)); // it asked when that ledger closed
    assert.deepEqual((await attemptsOf(rEvent.id)).map((a) => a.state), ['PREPARED']);
    net.pinCloseTime(limit + 6); // strictly more than 5 seconds past it: the transaction can never land
    await nextLook();
    const fresh = await prepare(rBase, window2, '30000000');
    await checkPrepared(fresh, { memo: rMemo, dueAtomic: '30000000' });
    assert.notEqual(fresh.body.attempt.txHash, first.body.attempt.txHash);
    const [over, current] = await attemptsOf(rEvent.id);
    assert.deepEqual([over.txHash, over.state, over.ledger], [first.body.attempt.txHash, 'EXPIRED', null]);
    assert.ok(over.resolvedAt);
    assert.deepEqual([current.txHash, current.state, current.keyHash], [fresh.body.attempt.txHash, 'PREPARED', createHash('sha256').update(window2).digest('hex')]);
    // The window whose payment ran out is given nothing to sign; the project's one payment is the other window's now.
    const late = await prepare(rBase, window1, '30000000');
    assert.deepEqual([late.status, late.body.error], [409, 'funding_in_progress']);
    nothingToSign(late.body, fresh.body);
    // The new payment funds the project. The abandoned one, signed and sent after all, is refused by the network.
    abandoned.sign(keys.owner);
    const paidHash = await payDue('reservation-paid', rBase, '3', {
      key: window2,
      prepared: fresh,
      beforeSubmit: () => {
        net.expectTooLate(abandoned); // sent past its limit on purpose, as a wallet left open might
        return assert.rejects(net.server.submitTransaction(abandoned), (e) => e.response?.data?.extras?.result_codes?.transaction === 'tx_too_late');
      },
    });
    const paid = await postDeposit(rBase, paidHash);
    assert.deepEqual([paid.alreadyRecorded, paid.funding.fundedAtomic, paid.funding.isFullyFunded], [false, '50000000', true]);
    assert.deepEqual((await attemptsOf(rEvent.id)).map((a) => a.state), ['EXPIRED', 'VERIFIED']);
    ok();

    // The money is not left behind: the host ends the unused event and takes its 5 XLM back through the usual refund.
    assert.equal((await host(rBase + '/end', {}, token)).project.status, 'ENDED');
    await net.transfer('reservation-refund', [[pool, owner, '5', 'payment']], async () => {
      const refund = await host(rBase + '/refund', {}, token);
      assert.equal(refund.refundAtomic, '50000000');
      await tick();
      const job = await db.outbox.findUniqueOrThrow({ where: { id: refund.payout.id } });
      assert.ok(job.confirmedAt);
      return job.txHash;
    });
    assert.ok(balanced(await fundingOf(rBase)));

    step = 'a hash that reads "not found" and a ledger past the limit do not end a reservation whose payment the account shows as sent';
    const hidden = (await host('/api/qr/projects', { name: 'NovaGift QA hidden payment', assetCode: 'XLM', budget: '2' }, token)).project;
    const hBase = '/api/qr/projects/' + hidden.id;
    const { event: hEvent } = await host(
      '/api/qr/events',
      {
        projectId: hidden.id,
        startAt: new Date(Date.now() + 3600000).toISOString(),
        endAt: new Date(Date.now() + 7200000).toISOString(),
        eventType: 'POOL',
        poolSize: 1,
        amount: '2',
      },
      token,
    );
    const payer = windowKey();
    const held = await prepare(hBase, payer, '20000000');
    const heldUntil = Number((await checkPrepared(held, { memo: hEvent.depositMemo, dueAtomic: '20000000' })).timeBounds.maxTime);
    const heldShown = { kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '20000000', validUntil: held.body.attempt.validUntil };
    // The host signs and sends it. It lands, and the page never posts its hash.
    const hiddenHash = await payDue('reservation-hidden', hBase, '2', { key: payer, prepared: held });
    assert.equal((await fundingOf(hBase)).fundedAtomic, '0');
    // From here on Horizon lags: it has not taken in the payment's ledger. The hash reads "not found" and the
    // owner's history ends before it, while the account already shows the sequence number as used.
    net.lagFrom(net.newestLedger().sequence);
    assert.equal((await fetch(process.env.HORIZON_URL + '/transactions/' + hiddenHash)).status, 404);
    assert.equal((await net.server.loadAccount(owner)).sequenceNumber(), TransactionBuilder.fromXDR(held.body.xdr, Networks.TESTNET).sequence);
    net.pinCloseTime(heldUntil + 6); // a ledger closes more than 5 seconds past the limit,
    await net.wait(heldUntil + 6 - Math.floor(net.now() / 1000)); // and the server's own clock is past it too: requests look at the ledger now
    const sinceLag = net.reads.length;
    const second = await prepare(hBase, windowKey(), '20000000');
    // "Not found" after the limit is no proof: the payment is still in progress, and no second one is released.
    assert.deepEqual([second.status, second.body.error, second.body.attempt], [409, 'funding_in_progress', heldShown]);
    nothingToSign(second.body, held.body);
    const asked = net.reads.slice(sinceLag);
    assert.ok(asked.includes('transaction ' + hiddenHash) && asked.includes('account ' + owner)); // it did ask: the hash, then the account
    assert.deepEqual((await attemptsOf(hEvent.id)).map((a) => [a.txHash, a.state]), [[hiddenHash, 'PREPARED']]);
    assert.equal(await db.eventDeposit.count({ where: { eventId: hEvent.id } }), 0);
    // The window that prepared it is past its limit: it is not handed that transaction again, nor a new one.
    await nextLook();
    const pastLimit = await prepare(hBase, payer, '20000000');
    assert.deepEqual([pastLimit.status, pastLimit.body.error], [409, 'payment_expired']);
    nothingToSign(pastLimit.body, held.body);
    // Check again says what is known: this window's payment, past its limit, not yet settled.
    await nextLook();
    const lagging = await reconcile(hBase, payer);
    assert.deepEqual([lagging.status, lagging.body.recorded, lagging.body.attempt], [200, 0, { ...heldShown, mine: true, pastLimit: true, txHash: hiddenHash }]);
    assert.deepEqual((await attemptsOf(hEvent.id)).map((a) => a.state), ['PREPARED']);
    // Horizon catches up: the next look finds the payment, records it once and settles the reservation as paid.
    net.lagFrom(null);
    await nextLook();
    const caughtUp = await reconcile(hBase, payer);
    assert.deepEqual(
      [caughtUp.status, caughtUp.body.recorded, caughtUp.body.attempt, caughtUp.body.funding.fundedAtomic, caughtUp.body.funding.isFullyFunded],
      [200, 1, null, '20000000', true],
    );
    const [settled, ...more] = await attemptsOf(hEvent.id);
    assert.deepEqual([settled.txHash, settled.state, more.length], [hiddenHash, 'VERIFIED', 0]);
    assert.ok(settled.ledger && settled.resolvedAt);
    assert.equal((await postDeposit(hBase, hiddenHash)).alreadyRecorded, true);
    assert.equal(await db.eventDeposit.count({ where: { eventId: hEvent.id } }), 1);
    ok();

    // Its 2 XLM go back to the host as well.
    assert.equal((await host(hBase + '/end', {}, token)).project.status, 'ENDED');
    await net.transfer('reservation-hidden-refund', [[pool, owner, '2', 'payment']], async () => {
      const refund = await host(hBase + '/refund', {}, token);
      assert.equal(refund.refundAtomic, '20000000');
      await tick();
      const job = await db.outbox.findUniqueOrThrow({ where: { id: refund.payout.id } });
      assert.ok(job.confirmedAt);
      return job.txHash;
    });
    assert.ok(balanced(await fundingOf(hBase)));

    step = 'a payment that landed from one window and was never posted is found by a second window\'s first prepare inside the limit: recorded once, nothing released';
    const landedProject = (await host('/api/qr/projects', { name: 'NovaGift QA second browser', assetCode: 'XLM', budget: '2' }, token)).project;
    const lBase = '/api/qr/projects/' + landedProject.id;
    const { event: lEvent } = await host(
      '/api/qr/events',
      {
        projectId: landedProject.id,
        startAt: new Date(Date.now() + 3600000).toISOString(),
        endAt: new Date(Date.now() + 7200000).toISOString(),
        eventType: 'POOL',
        poolSize: 1,
        amount: '2',
      },
      token,
    );
    const paying = windowKey();
    const landed = await prepare(lBase, paying, '20000000');
    // The host signs and sends it in the first browser, which is closed before it posts the hash.
    const landedHash = await payDue('reservation-second-browser', lBase, '2', { key: paying, prepared: landed });
    assert.equal((await fundingOf(lBase)).fundedAtomic, '0');
    assert.deepEqual((await attemptsOf(lEvent.id)).map((a) => a.state), ['PREPARED']);
    // A second browser, seconds later and well inside the limit: its first press finds the payment.
    const sinceLanded = net.reads.length;
    const atFirstPress = await prepare(lBase, windowKey(), '20000000');
    assert.deepEqual([atFirstPress.status, atFirstPress.body.error, atFirstPress.body.recorded], [409, 'nothing_due', 1]);
    assert.deepEqual(
      [atFirstPress.body.funding.fundedAtomic, atFirstPress.body.funding.isFullyFunded, atFirstPress.body.funding.deposits.map((d) => d.txHash)],
      ['20000000', true, [landedHash]],
    );
    // No transaction, and of the reserved one nothing but the hash under which its deposit is now listed.
    assert.ok(!('xdr' in atFirstPress.body) && !('attempt' in atFirstPress.body) && !JSON.stringify(atFirstPress.body).includes(landed.body.xdr) && !JSON.stringify(atFirstPress.body).includes(landed.body.attempt.id));
    // One read of the ledger atFirstPress it: the held payment's hash. (The funding summary then read the distribution account's balance anew.)
    assert.deepEqual(net.reads.slice(sinceLanded).filter((read) => read !== 'account ' + pool), ['transaction ' + landedHash]);
    const [credited, ...moreAttempts] = await attemptsOf(lEvent.id);
    assert.deepEqual([credited.txHash, credited.state, moreAttempts.length], [landedHash, 'VERIFIED', 0]);
    assert.ok(credited.ledger && credited.resolvedAt);
    assert.equal(await db.eventDeposit.count({ where: { eventId: lEvent.id } }), 1);
    // The first window asking again, and a third one, record nothing more and are given nothing to sign.
    await nextLook();
    const firstAgain = await prepare(lBase, paying, '20000000');
    assert.deepEqual([firstAgain.status, firstAgain.body.error, firstAgain.body.recorded], [409, 'nothing_due', 0]);
    assert.ok(!('xdr' in firstAgain.body) && !JSON.stringify(firstAgain.body).includes(landed.body.xdr));
    assert.equal((await postDeposit(lBase, landedHash)).alreadyRecorded, true); // posting the hash after all changes nothing
    assert.equal(await db.eventDeposit.count({ where: { eventId: lEvent.id } }), 1);
    assert.deepEqual((await attemptsOf(lEvent.id)).map((a) => a.state), ['VERIFIED']);
    ok();

    // Its 2 XLM go back to the host too.
    assert.equal((await host(lBase + '/end', {}, token)).project.status, 'ENDED');
    await net.transfer('reservation-second-browser-refund', [[pool, owner, '2', 'payment']], async () => {
      const refund = await host(lBase + '/refund', {}, token);
      assert.equal(refund.refundAtomic, '20000000');
      await tick();
      const job = await db.outbox.findUniqueOrThrow({ where: { id: refund.payout.id } });
      assert.ok(job.confirmedAt);
      return job.txHash;
    });
    assert.ok(balanced(await fundingOf(lBase)));
  }

  if (only) {
    await openDistributionAccount();
    await (only === 'usdc' ? usdcScenario : only === 'hostusdc' ? hostUsdcScenario : reservationScenario)();
    // As at the end of the whole run: nothing was refused by the guard, every announced payment was sent, no fault is left over.
    net.verify();
    // And no refusal of a request was ever set aside in a run (only the harness's own unit tests may name one).
    assert.equal(net.outbound().acknowledged, 0);
    return;
  }

  step = 'Studio draft, budget limit and two-slot event with its deposit memo';
  const name = 'NovaGift QA doorcrasher';
  const projectBody = { name, assetCode: 'XLM', budget: '6' };
  await call('/api/qr/projects', projectBody, null, 401, 'missing_token');
  const { project } = await call('/api/qr/projects', projectBody, token);
  assert.equal(project.ownerWallet, owner);
  assert.equal(project.status, 'DRAFT');
  const projectId = project.id;
  const base = '/api/qr/projects/' + projectId;
  const eventBody = {
    projectId,
    startAt: new Date(Date.now() - 120000).toISOString(),
    endAt: new Date(Date.now() + 3600000).toISOString(),
    eventType: 'POOL',
    poolSize: 2,
    amount: '3',
    redemptionMode: 'AFTER_EVENT',
  };
  await call('/api/qr/events', { ...eventBody, poolSize: 3 }, token, 400, 'budget_exceeded');
  // The host's chosen look travels with the event to the guest's ticket page.
  const look = { version: 1, assetVersion: 1, skin: 'coral', reveal: 'unfold', celebration: 'confetti' };
  const lockedLook = { ...look, skin: 'holoBlue' };
  const refusedLook = await call('/api/qr/events', { ...eventBody, presentation: lockedLook }, token, 403, 'skin_locked');
  assert.deepEqual(
    [refusedLook.skinId, refusedLook.minAuraPoints, refusedLook.auraPoints],
    ['holoBlue', 10, 0],
  );
  const { event } = await call('/api/qr/events', { ...eventBody, presentation: look }, token);
  assert.deepEqual(event.metadata.presentation, look);
  assert.equal(event.amountAtomic, '30000000');
  let funding = await fundingOf(base);
  assert.equal(funding.requiredAtomic, '60000000');
  assert.equal(funding.fundedAtomic, '0');
  assert.equal(funding.isFullyFunded, false);
  assert.match(funding.deposit.memo, /^NG-[A-HJ-NP-Z2-9]{10}$/);
  assert.equal(funding.deposit.memo, event.depositMemo);
  assert.deepEqual(
    { ...funding.deposit, memo: undefined },
    { destination: pool, memo: undefined, memoType: 'text', amountDueAtomic: '60000000', networkPassphrase: Networks.TESTNET },
  );
  const memo = funding.deposit.memo;
  ok();

  step = 'zero funding blocks activation';
  const unfunded = await call(base + '/activate', {}, token, 409, 'funding_required');
  assert.equal(unfunded.funding.shortfallAtomic, '60000000');
  ok();

  await openDistributionAccount();

  step = 'second event for cross-event checks';
  const secondProject = (
    await call('/api/qr/projects', { name: 'NovaGift QA second event', assetCode: 'XLM', budget: '2' }, token)
  ).project;
  const secondBase = '/api/qr/projects/' + secondProject.id;
  const { event: secondEvent } = await call(
    '/api/qr/events',
    { ...eventBody, projectId: secondProject.id, eventType: 'CHECKIN', poolSize: 2, amount: '1' },
    token,
  );
  const secondMemo = (await fundingOf(secondBase)).deposit.memo;
  assert.notEqual(secondMemo, memo);
  ok();

  step = 'the retired payment builder returns 404 with or without a project memo';
  const sentSoFar = net.submissions.length;
  const readsSoFar = net.reads.length;
  for (const value of [memo, secondMemo, undefined, 'QA lunch money', 'NG-QAQAQAQAQA']) {
    const answer = await api.post('/api/wallet/build-xlm-payment')
      .send({ sourcePublicKey: owner, destination: pool, amount: '1', memo: value }).timeout(60000);
    assert.equal(answer.status, 404);
    assert.ok(!('xdr' in answer.body));
    assert.doesNotMatch(answer.text, /AAAA[A-Za-z0-9+/=]{40,}/);
  }
  assert.equal(net.reads.length, readsSoFar);
  assert.equal(net.submissions.length, sentSoFar);
  ok();

  step = "another event's deposit is refused (memo mismatch)";
  const partialHash = await outsidePayment('second-event-partial', '1', secondMemo);
  await postDeposit(base, partialHash, 422, 'deposit_memo_mismatch');
  assert.equal((await fundingOf(base)).fundedAtomic, '0');
  ok();

  step = 'partial funding blocks activation with the right shortfall';
  const partial = await postDeposit(secondBase, partialHash);
  assert.equal(partial.alreadyRecorded, false);
  assert.deepEqual(
    { txHash: partial.deposit.txHash, source: partial.deposit.source, amountAtomic: partial.deposit.amountAtomic },
    { txHash: partialHash, source: owner, amountAtomic: '10000000' },
  );
  assert.equal(partial.funding.fundedAtomic, '10000000');
  const short = await call(secondBase + '/activate', {}, token, 409, 'funding_required');
  assert.equal(short.funding.shortfallAtomic, '10000000');
  ok();

  step = 'a replayed deposit hash is refused (already used)';
  await postDeposit(base, partialHash, 409, 'deposit_already_used');
  ok();

  step = "a second window asking for the same project's payment is refused, with no transaction";
  const firstWindow = windowKey();
  const secondWindow = windowKey();
  const reserved = await prepare(base, firstWindow, '60000000');
  await checkPrepared(reserved, { memo, dueAtomic: '60000000' });
  const firstAsk = net.reads.length; // (what these first requests read of the ledger is the next check's)
  const other = await prepare(base, secondWindow, '60000000');
  const readForOther = net.reads.slice(firstAsk);
  assert.deepEqual([other.status, other.body.error, Object.keys(other.body).sort()], [409, 'funding_in_progress', ['attempt', 'error', 'message', 'serverTime']]);
  // (kind: every released transaction is a reservation row; a deposit's says DEPOSIT, a USDC conversion's CONVERSION.)
  assert.deepEqual(other.body.attempt, { kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: reserved.body.attempt.validUntil });
  nothingToSign(other.body, reserved.body);
  // The wallet has one payment in flight: its other project is refused as well, and told which project holds it.
  const elsewhere = await prepare(secondBase, secondWindow, '10000000');
  const readForElsewhere = net.reads.slice(firstAsk + readForOther.length);
  assert.deepEqual(
    [elsewhere.status, elsewhere.body.error, elsewhere.body.otherProjectId, 'attempt' in elsewhere.body],
    [409, 'funding_in_progress', projectId, false],
  );
  nothingToSign(elsewhere.body, reserved.body);
  // One reservation exists: the unsigned transaction, and of the window's key only its hash.
  const reservations = await db.eventDepositAttempt.findMany();
  assert.deepEqual(
    reservations.map((a) => [a.eventId, a.ownerWallet, a.state, a.txHash, a.unsignedXdr, a.keyHash, a.amountAtomic]),
    [[event.id, owner, 'PREPARED', reserved.body.attempt.txHash, reserved.body.xdr, createHash('sha256').update(firstWindow).digest('hex'), 60000000n]],
  );
  // Who may ask, and how: a window's key, the amount it believes is due, and the owner's own session.
  for (const badKey of [undefined, 'short', 'has spaces in it']) {
    assert.deepEqual(await prepare(base, badKey, '60000000').then((r) => [r.status, r.body.error]), [400, 'invalid_idempotency_key']);
  }
  for (const badAmount of ['six', '0', '6.0', -1]) {
    assert.deepEqual(await prepare(base, secondWindow, badAmount).then((r) => [r.status, r.body.error]), [400, 'validation_failed']);
  }
  assert.deepEqual(await prepare(base, secondWindow, '60000000', null).then((r) => [r.status, r.body.error]), [401, 'missing_token']);
  assert.deepEqual(await prepare('/api/qr/projects/no-such-project', secondWindow, '60000000').then((r) => [r.status, r.body.error]), [404, 'project_not_found']);
  assert.equal(await db.eventDepositAttempt.count(), 1);
  ok();

  step = 'inside the time limit a second window\'s first request, and the first for the wallet\'s other project, cost one read of the ledger, the held payment\'s hash; the next ones cost none';
  {
    // The two requests of the check before were those first requests: each looked the held payment up, once,
    // so that a payment which has landed from another browser is found at the first press. Nothing else was read.
    const heldHash = 'transaction ' + reserved.body.attempt.txHash;
    assert.deepEqual([readForOther, readForElsewhere], [[heldHash], [heldHash]]);
    // Inside 15 seconds of that lookup the database answers, and Horizon's allowance, which is the payout
    // worker's too, is left alone: for the same window, and for a new one (a different key buys no new allowance).
    const mark = net.reads.length;
    for (const key of [secondWindow, windowKey(), windowKey()]) {
      const next = await prepare(base, key, '60000000');
      assert.deepEqual([next.status, next.body.error, next.body.attempt.validUntil], [409, 'funding_in_progress', reserved.body.attempt.validUntil]);
      const otherProject = await prepare(secondBase, key, '10000000');
      assert.deepEqual([otherProject.status, otherProject.body.error, otherProject.body.otherProjectId], [409, 'funding_in_progress', projectId]);
    }
    assert.deepEqual(net.reads.slice(mark), []);
    assert.equal(await db.eventDepositAttempt.count(), 1);
  }
  ok();

  step = 'a held payment whose hash reads "not found" stays PREPARED after the lookup, and nothing is released';
  {
    assert.equal(HELD_LOOKUP_INTERVAL_MS, 15_000);
    await net.wait(HELD_LOOKUP_INTERVAL_MS / 1000); // 15 seconds after the last lookup the next request may look again
    const heldHash = reserved.body.attempt.txHash;
    assert.equal((await fetch(process.env.HORIZON_URL + '/transactions/' + heldHash)).status, 404); // nobody signed it: Horizon does not know it
    const mark = net.reads.length;
    const asked = await prepare(base, windowKey(), '60000000');
    assert.deepEqual(net.reads.slice(mark), ['transaction ' + heldHash]); // it did ask, and that is all it asked
    // "Not found" is no evidence of anything: the payment is still in progress, and still the project's one payment.
    assert.deepEqual(
      [asked.status, asked.body.error, asked.body.attempt],
      [409, 'funding_in_progress', { kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: reserved.body.attempt.validUntil }],
    );
    nothingToSign(asked.body, reserved.body);
    const [row, ...others] = await db.eventDepositAttempt.findMany();
    assert.deepEqual(
      [row.state, row.txHash, row.unsignedXdr, row.resolvedAt, row.ledger, row.resultCode, others.length],
      ['PREPARED', heldHash, reserved.body.xdr, null, null, null, 0],
    );
    assert.equal(await db.eventDeposit.count({ where: { eventId: event.id } }), 0);
  }
  ok();

  step = 'the window that prepared a payment is given the identical transaction again';
  const repeat = await prepare(base, firstWindow, '60000000');
  assert.equal(repeat.status, 200);
  assert.deepEqual([repeat.body.xdr, repeat.body.attempt, repeat.body.deposit], [reserved.body.xdr, reserved.body.attempt, reserved.body.deposit]);
  // The same window believing another amount is due is told the amount, and given no transaction.
  const stale = await prepare(base, firstWindow, '50000000');
  assert.deepEqual([stale.status, stale.body.error, stale.body.recorded, stale.body.funding.shortfallAtomic], [409, 'funding_changed', 0, '60000000']);
  nothingToSign(stale.body, reserved.body);
  assert.equal(await db.eventDepositAttempt.count(), 1);
  ok();

  step = 'the preparing window asking again costs one read of the ledger, the lookup of its own hash, and is never told to wait';
  await fundingOf(base); // (the funding summary's own read of the distribution account is fresh, so none falls into the count)
  for (let asked = 0; asked < 3; asked++) {
    const mark = net.reads.length;
    const again = await prepare(base, firstWindow, '60000000');
    assert.deepEqual(net.reads.slice(mark), ['transaction ' + reserved.body.attempt.txHash]);
    // Three times in a row, seconds after the project's ledger was looked at: the same transaction each time, not look_throttled.
    assert.deepEqual([again.status, again.body.xdr, again.body.attempt.txHash], [200, reserved.body.xdr, reserved.body.attempt.txHash]);
  }
  ok();

  step = 'every refusal of prepare and of Check again says the server\'s time';
  {
    /** Asks, and returns the refusal as "<status> <error>" once its serverTime is checked. */
    const refusedAt = async (ask) => {
      const sent = net.now();
      const refused = await ask();
      assert.match(refused.body.serverTime ?? '', /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      // It is the clock the server runs on (here the network's), read between the request and its answer.
      const at = Date.parse(refused.body.serverTime);
      assert.ok(at >= sent - 1000 && at <= net.now() + 1000);
      assert.ok(typeof refused.body.message === 'string' && refused.body.message.length > 0);
      return refused.status + ' ' + refused.body.error;
    };
    assert.deepEqual(
      [
        await refusedAt(() => prepare(base, windowKey(), '60000000')), // from the database: another window's payment is in progress
        await refusedAt(() => prepare(base, firstWindow, '50000000')), // after the lookup of its own hash: another amount is due
        await refusedAt(() => prepare(base, 'short', '60000000')), // the routes' own refusals
        await refusedAt(() => prepare(base, secondWindow, 'six')),
        await refusedAt(() => prepare('/api/qr/projects/no-such-project', secondWindow, '60000000')),
        await refusedAt(() => reconcile(base, 'short')),
        await refusedAt(() => reconcile('/api/qr/projects/no-such-project', firstWindow)),
      ],
      ['409 funding_in_progress', '409 funding_changed', '400 invalid_idempotency_key', '400 validation_failed', '404 project_not_found', '400 invalid_idempotency_key', '404 project_not_found'],
    );
  }
  ok();

  step = 'one 6 XLM deposit with the event memo funds it; re-posting changes nothing';
  const mainHash = await payDue('event-deposit', base, '6', { key: firstWindow, prepared: reserved });
  const recorded = await postDeposit(base, mainHash);
  assert.equal(recorded.alreadyRecorded, false);
  assert.equal(recorded.funding.fundedAtomic, '60000000');
  assert.equal(recorded.funding.isFullyFunded, true);
  assert.equal(recorded.funding.deposit.amountDueAtomic, '0');
  assert.equal(recorded.deposit.explorerUrl, 'https://stellar.expert/explorer/testnet/tx/' + mainHash);
  const replay = await postDeposit(base, mainHash);
  assert.equal(replay.alreadyRecorded, true);
  assert.equal(replay.funding.fundedAtomic, '60000000');
  assert.deepEqual(
    replay.funding.deposits.map((d) => d.txHash),
    [mainHash],
  );
  assert.equal(await db.eventDeposit.count(), 2);
  await postDeposit(base, 'not-a-hash', 400, 'invalid_tx_hash');
  await postDeposit(base, randomBytes(32).toString('hex'), 404, 'deposit_not_found');
  if (!live) {
    net.setOffline(true);
    try {
      await postDeposit(base, randomBytes(32).toString('hex'), 502, 'horizon_unavailable');
    } finally {
      net.setOffline(false);
    }
  }
  ok();

  step = 'recording the deposit settles its reservation, and nothing more is prepared for a funded project';
  // Settled with the deposit itself: nothing has asked the ledger about the reservation since.
  const settledWith = await db.eventDeposit.findUniqueOrThrow({ where: { txHash: mainHash } });
  const reservation = await db.eventDepositAttempt.findUniqueOrThrow({ where: { txHash: mainHash } });
  assert.deepEqual([reservation.state, reservation.ledger, reservation.eventId], ['VERIFIED', settledWith.ledger, event.id]);
  assert.ok(reservation.resolvedAt);
  await nextLook(); // this project's ledger was looked at when the payment was prepared
  const funded6 = await prepare(base, windowKey(), '60000000');
  assert.deepEqual([funded6.status, funded6.body.error, funded6.body.recorded, funded6.body.funding.isFullyFunded], [409, 'nothing_due', 0, true]);
  nothingToSign(funded6.body); // (its funding lists the recorded deposit by its hash, which is the reserved transaction's)
  assert.ok(!JSON.stringify(funded6.body).includes(reserved.body.xdr));
  await nextLook();
  const checkedAgain = await reconcile(base, firstWindow);
  assert.deepEqual(
    [checkedAgain.status, checkedAgain.body.recorded, checkedAgain.body.attempt, checkedAgain.body.otherProjectId, checkedAgain.body.funding.fundedAtomic],
    [200, 0, null, null, '60000000'],
  );
  assert.equal(await db.eventDepositAttempt.count(), 1);
  assert.equal(await db.eventDeposit.count(), 2);
  ok();

  step = 'pool size and amount are locked once the event has funds';
  await call('/api/qr/events', { ...eventBody, poolSize: 1 }, token, 409, 'event_funding_locked');
  await call('/api/qr/events', { ...eventBody, amount: '2' }, token, 409, 'event_funding_locked');
  ok();

  step = 'activate and decode both QR images';
  assert.equal((await call(base + '/activate', {}, token)).project.status, 'ACTIVE');
  const codes = (await call('/api/qr/events/' + event.id + '/codes', { count: 2 }, token)).codes.map(scan);
  assert.equal(new Set(codes).size, 2);
  const detail = await call('/api/qr/' + codes[0]);
  assert.ok(detail.active && !detail.reserved && detail.amount === '3' && detail.projectId === projectId);
  assert.equal(detail.presentation.skin, 'coral'); // kept although the later saves omitted it
  // The account now holds the float plus both events' deposits; the events are owed 7 XLM.
  assert.deepEqual(await floatOf(base), {
    balanceAtomic: '120000000',
    reserveAtomic: '10000000',
    liabilitiesAtomic: '70000000',
    feeFloatAtomic: '40000000',
  });
  ok();

  step = 'invitation email links the ticket and reserves nothing';
  const ticketId = async (code) =>
    (await call(base, undefined, token)).project.qrEvent.codes.find((c) => c.code === code).id;
  const invite = { email: 'invite@example.invalid', codeId: await ticketId(codes[0]) };
  assert.deepEqual(await call('/api/qr/events/' + event.id + '/invites', invite, token), { invited: true });
  await call('/api/qr/events/' + event.id + '/invites', invite, token);
  assert.equal(await db.outbox.count({ where: { type: 'EMAIL_SEND' } }), 1);
  await tick();
  const inviteMails = net.messages.filter((m) => m.to === invite.email);
  assert.equal(inviteMails.length, 1);
  assert.ok(inviteMails[0].html.includes('3 XLM') && inviteMails[0].text.includes(name));
  const inviteLink = new URL(inviteMails[0].html.match(/href="([^"]+)"/)[1]);
  assert.equal(inviteLink.href, web + '/qr-claim?code=' + codes[0]);
  const opened = await call('/api/qr/' + inviteLink.searchParams.get('code'));
  assert.ok(opened.active && !opened.reserved && opened.status === 'ACTIVE');
  assert.equal((await fundingOf(base)).availableAtomic, '60000000');
  // A file handout skips the emailed ticket, and an exported ticket is not emailed unless the host allows it.
  const handed = (await call('/api/qr/events/' + event.id + '/handouts', {}, token)).codes.map((c) => c.code);
  assert.ok(handed.includes(codes[1]) && !handed.includes(codes[0]));
  await call('/api/qr/events/' + event.id + '/invites', { email: 'invite@example.invalid', codeId: await ticketId(codes[1]) }, token, 409, 'ticket_already_exported');
  ok();

  step = 'Save My Spot whose email is refused holds nothing and can be tried again';
  const refusedSpot = { projectId, email: 'reject@example.invalid', code: codes[0] };
  const notSent = await call('/api/qr/passes/issue', refusedSpot, null, 502, 'email_not_sent');
  assert.match(notSent.message, /not saved/);
  assert.equal((await call('/api/qr/' + codes[0])).status, 'ACTIVE');
  assert.equal(await db.claimPass.count({ where: { projectId, email: refusedSpot.email } }), 0);
  assert.equal((await fundingOf(base)).availableAtomic, '60000000');
  await call('/api/qr/passes/issue', refusedSpot, null, 502, 'email_not_sent'); // the same address may try again
  ok();

  step = 'a revoked saved spot hands its ticket back and cannot be resent';
  const early = await call('/api/qr/passes/issue', { projectId, email: 'revoked@example.invalid', code: codes[1] });
  assert.equal((await call('/api/qr/' + codes[1])).status, 'RESERVED');
  await call(base + '/claim-passes/' + early.passId + '/revoke', {}, token);
  assert.equal((await call('/api/qr/' + codes[1])).status, 'ACTIVE');
  assert.equal((await db.claimPass.findUniqueOrThrow({ where: { id: early.passId } })).qrCodeId, null);
  await call(base + '/claim-passes/' + early.passId + '/resend', {}, token, 400, 'pass_expired');
  // A guest whose spot was released and who tries again is told the truth, not "check your inbox".
  await call('/api/qr/passes/issue', { projectId, email: 'revoked@example.invalid', code: codes[1] }, null, 409, 'pass_ended');
  ok();

  step = 'Save My Spot holds the scanned ticket, rotates its link and rejects early redemption';
  const target = { projectId, email: 'pass@example.invalid', code: codes[1] };
  const { passId } = await call('/api/qr/passes/issue', target);
  const held = await call('/api/qr/' + codes[1]);
  assert.ok(held.reserved && !held.active && held.status === 'RESERVED');
  await call('/api/qr/passes/issue', { ...target, email: 'gift@example.invalid' }, null, 409, 'code_reserved');
  const passMails = () => net.messages.filter((m) => m.to === 'pass@example.invalid');
  const initial = pathOfMail(passMails()[0]);
  assert.equal((await call(initial)).canRedeem, false);
  await call(initial + '/redeem', { wallet: pass }, null, 400, 'window_closed');
  await call('/api/qr/passes/issue', target, null, 400, 'pass_exists');
  await call('/api/qr/passes/issue', target, null, 429); // the sixth request for one ticket within five minutes
  await call(base + '/claim-passes/' + passId + '/resend', {}, token);
  assert.equal(passMails().length, 2);
  const replacement = pathOfMail(passMails()[1]);
  assert.notEqual(initial, replacement);
  await call(initial, undefined, null, 404, 'pass_not_found');
  assert.equal((await call(replacement)).status, 'ISSUED');
  funding = await fundingOf(base);
  assert.deepEqual([funding.reservedAtomic, funding.availableAtomic], ['30000000', '30000000']);
  ok();

  // Force a failed insert inside this run's private schema. The ticket must remain usable.
  async function rejectPayout(path, body) {
    await db.$executeRawUnsafe(
      `ALTER TABLE "Outbox" ADD CONSTRAINT ngqa_reject CHECK ("type" <> 'QR_PAYOUT') NOT VALID`,
    );
    try {
      await call(path, body, null, 500, 'internal_server_error');
    } finally {
      await db.$executeRawUnsafe('ALTER TABLE "Outbox" DROP CONSTRAINT ngqa_reject');
    }
  }
  if (!live) {
    step = 'failed QR enqueue preserves code and capacity';
    await rejectPayout('/api/qr/claim', { code: codes[0], wallet: scanner });
    assert.equal((await call('/api/qr/' + codes[0])).active, true);
    assert.equal((await db.qrEvent.findUniqueOrThrow({ where: { id: event.id } })).redeemed, 0);
    assert.equal(await db.outbox.count({ where: { type: 'QR_PAYOUT' } }), 0);
    assert.equal((await fundingOf(base)).availableAtomic, '30000000');
    ok();
  }
  step = 'simultaneous QR scans, replay, a bad checksum and the held ticket';
  const badWallet = scanner.slice(0, -1) + (scanner.endsWith('A') ? 'B' : 'A');
  assert.equal(StrKey.isValidEd25519PublicKey(badWallet), false);
  await call('/api/qr/claim', { code: codes[0], wallet: badWallet }, null, 400, 'invalid_wallet');
  const redeem = () => api.post('/api/qr/claim').send({ code: codes[0], wallet: scanner }).timeout(15000);
  const both = await Promise.all([redeem(), redeem()]);
  assert.equal(both.filter((x) => x.status === 200 && x.body.success).length, 1);
  assert.equal(both.filter((x) => x.status === 400 && x.body.error === 'code_already_used').length, 1);
  await call('/api/qr/claim', { code: codes[0], wallet: pass }, null, 400, 'code_already_used');
  await call('/api/qr/claim', { code: codes[1], wallet: scanner }, null, 409, 'code_reserved');
  assert.equal(await db.outbox.count({ where: { type: 'QR_PAYOUT' } }), 1);
  funding = await fundingOf(base);
  assert.deepEqual(
    [funding.paidAtomic, funding.reservedAtomic, funding.availableAtomic],
    ['0', '60000000', '0'],
  );
  await expectAura(0); // a claim earns nothing until its payout confirms
  ok();

  const payoutOf = (id) => db.outbox.findUniqueOrThrow({ where: { dedupeKey: 'qr_payout:' + id } });
  const payoutCount = (pid) =>
    db.outbox.count({ where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: pid } } });
  const retryNow = (id) =>
    db.outbox.update({ where: { dedupeKey: 'qr_payout:' + id }, data: { runAfter: new Date(0) } });
  // A settled payout: processed, confirmed once, its hash on the claim and derived from the stored bytes.
  async function settled(id, table) {
    const done = await payoutOf(id);
    assert.ok(done.processedAt && done.confirmedAt && !done.failedAt);
    assert.equal((await table.findUniqueOrThrow({ where: { id } })).claimTxHash, done.txHash);
    assert.equal(TransactionBuilder.fromXDR(done.txXdr, Networks.TESTNET).hash().toString('hex'), done.txHash);
    return done;
  }
  const sentTo = (to, since = 0) => net.submissions.slice(since).filter((s) => s.to === to);

  step = live
    ? 'QR worker pays 3 XLM to the scanning guest'
    : 'a send dropped inside its time bound is resent as the identical transaction';
  const qr = await db.qrCode.findUniqueOrThrow({ where: { code: codes[0] } });
  await net.transfer('qr', [[pool, scanner, '3', 'payment']], async () => {
    const job = await payoutOf(qr.id);
    assert.equal(job.payload.recipient, scanner);
    assert.equal(job.payload.projectId, projectId);
    assert.equal(job.processedAt, null);
    if (!live) net.fault('drop-then-timeout');
    await tick();
    if (!live) {
      const interrupted = await payoutOf(qr.id);
      assert.equal(interrupted.lastError, 'qa_transport_interrupted');
      assert.ok(interrupted.txXdr && interrupted.txHash && !interrupted.confirmedAt && !interrupted.processedAt);
      assert.equal(interrupted.attempts, 0); // an unknown outcome inside the time bound waits uncounted
      assert.equal(TransactionBuilder.fromXDR(interrupted.txXdr, Networks.TESTNET).fee, '200'); // fee_stats p90
      await retryNow(qr.id);
      await tick();
      assert.deepEqual(
        sentTo(scanner).map((s) => s.hash),
        [interrupted.txHash, interrupted.txHash],
      );
      assert.equal((await payoutOf(qr.id)).txXdr, interrupted.txXdr);
    }
    return (await settled(qr.id, db.qrCode)).txHash;
  });
  funding = await fundingOf(base);
  assert.deepEqual(
    [funding.paidAtomic, funding.reservedAtomic, funding.availableAtomic],
    ['30000000', '30000000', '0'],
  );
  ok();

  step = 'one delivered gift earns 10 Aura Points and unlocks the skin refused earlier';
  await expectAura(1);
  // Unchanged pool and amount still save on a funded, live event; the skin is now allowed.
  await call('/api/qr/events', { ...eventBody, presentation: lockedLook }, token);
  assert.equal((await call('/api/qr/' + codes[1])).presentation.skin, 'holoBlue');
  ok();

  step = 'second event: a top-up completes its funding and it goes live';
  const topUpHash = await payDue('second-event-top-up', secondBase, '1');
  const topUp = await postDeposit(secondBase, topUpHash);
  assert.equal(topUp.funding.fundedAtomic, '20000000');
  assert.equal(topUp.funding.isFullyFunded, true);
  assert.equal((await call(secondBase + '/activate', {}, token)).project.status, 'ACTIVE');
  const checkin = (await call('/api/qr/events/' + secondEvent.id + '/codes', { count: 3 }, token)).codes;
  ok();

  step = 'stored payout bytes hold the next sequence number for 240 seconds, then stop';
  const blocker = await db.outbox.create({
    data: {
      type: 'QR_PAYOUT',
      payload: { qa: 'in-flight fixture' },
      txXdr: 'qa-fixture',
      txHash: 'qa-fixture',
      submittedAt: new Date(Date.now() - 10_000),
      runAfter: new Date(Date.now() + 3_600_000), // never picked up by the worker
      dedupeKey: 'qa-in-flight-fixture',
    },
  });
  try {
    assert.equal(await payoutInFlight(db, 'another-job'), true);
    assert.equal(await payoutInFlight(db, blocker.id), false); // a payout never waits for itself
    await db.outbox.update({ where: { id: blocker.id }, data: { submittedAt: new Date(Date.now() - 241_000) } });
    assert.equal(await payoutInFlight(db, 'another-job'), false);
  } finally {
    await db.outbox.delete({ where: { id: blocker.id } });
  }
  ok();

  step = live
    ? 'two different codes claimed at the same moment are both paid exactly once'
    : 'two codes claimed at once: the second waits while the first is held, then each is paid once';
  const claimAt = (code, wallet) => api.post('/api/qr/claim').send({ code, wallet }).timeout(15000);
  const pair = await Promise.all([claimAt(checkin[0], scanner), claimAt(checkin[1], owner)]);
  assert.deepEqual(pair.map((r) => r.status), [200, 200]);
  const [codeA, codeB] = await Promise.all(
    checkin.slice(0, 2).map((code) => db.qrCode.findUniqueOrThrow({ where: { code } })),
  );
  const sentBefore = net.submissions.length;
  const pairJobs = () => Promise.all([payoutOf(codeA.id), payoutOf(codeB.id)]);
  await net.transfer('checkin', [[pool, scanner, '1', 'payment'], [pool, owner, '1', 'payment']], async () => {
    if (!live) {
      // The network holds the first send until its next ledger. The second payout
      // must not be signed meanwhile: it would take the same sequence number.
      // Later it meets a sequence number another transaction just used.
      net.fault('hold', 'tx_bad_seq');
      await tick();
      const jobs = await pairJobs();
      const waiting = jobs.find((j) => !j.txXdr);
      assert.ok(waiting && jobs.some((j) => j.txXdr));
      assert.equal(waiting.lastError, 'payout_waiting_for_sequence');
      assert.deepEqual(jobs.map((j) => [j.attempts, Boolean(j.confirmedAt)]), [[0, false], [0, false]]);
      assert.equal(net.submissions.length - sentBefore, 1);
      net.closeLedger(); // the held send lands
      // Each is looked at twice: first the payment that landed without an answer, then the one whose number was taken.
      const [first, later] = jobs[0].txXdr ? [codeA.id, codeB.id] : [codeB.id, codeA.id];
      for (const id of [first, later]) {
        for (let round = 0; round < 3 && !(await payoutOf(id)).payload.firstFailure; round++) {
          await retryNow(id);
          await tick();
        }
        await secondLook(() => payoutOf(id), () => retryNow(id));
      }
    }
    for (let round = 0; round < 4 && !(await pairJobs()).every((j) => j.confirmedAt); round++) {
      await Promise.all([retryNow(codeA.id), retryNow(codeB.id)]);
      await tick();
    }
    const a = await settled(codeA.id, db.qrCode);
    const b = await settled(codeB.id, db.qrCode);
    if (!live) {
      const paid = { [scanner]: a, [owner]: b };
      const heldTo = net.submissions[sentBefore].to;
      const laterTo = heldTo === scanner ? owner : scanner;
      assert.deepEqual(sentTo(heldTo, sentBefore).map((s) => s.hash), [paid[heldTo].txHash]); // never resent
      const rebuilt = sentTo(laterTo, sentBefore).map((s) => s.hash);
      assert.equal(rebuilt.length, 2);
      assert.notEqual(rebuilt[0], rebuilt[1]);
      assert.equal(rebuilt[1], paid[laterTo].txHash);
      assert.deepEqual([a.attempts, b.attempts], [0, 0]);
    }
    return [a.txHash, b.txHash];
  });
  ok();

  step = "the second event exhausts its own budget while the account holds the first event's money";
  await call('/api/qr/claim', { code: checkin[2], wallet: scanner }, null, 400, 'budget_exhausted');
  assert.equal((await call('/api/qr/' + checkin[2])).active, true);
  const secondFunding = await fundingOf(secondBase);
  assert.deepEqual(
    [secondFunding.paidAtomic, secondFunding.reservedAtomic, secondFunding.availableAtomic],
    ['20000000', '0', '0'],
  );
  funding = await fundingOf(base);
  assert.equal(BigInt(funding.fundedAtomic) - BigInt(funding.paidAtomic), 30000000n);
  assert.ok((await net.balance(pool)) >= 30000000n + BigInt((await floatOf(base)).reserveAtomic));
  ok();

  step = 'an expired saved spot cannot be resent and hands its ticket back';
  // Fixture: a pass whose time ran out while it held the spare ticket, not yet swept.
  const spare = await db.qrCode.update({ where: { code: checkin[2] }, data: { status: 'RESERVED' } });
  const late = await db.claimPass.create({
    data: {
      projectId: secondProject.id,
      email: 'late@example.invalid',
      tokenHash: randomBytes(32).toString('hex'),
      reservedAmount: '1',
      expiresAt: new Date(Date.now() - 1000),
      qrCodeId: spare.id,
    },
  });
  await call(secondBase + '/claim-passes/' + late.id + '/resend', {}, token, 400, 'pass_expired');
  assert.equal((await db.qrCode.findUniqueOrThrow({ where: { id: spare.id } })).status, 'ACTIVE');
  assert.deepEqual(
    await db.claimPass.findUniqueOrThrow({ where: { id: late.id }, select: { status: true, qrCodeId: true } }),
    { status: 'EXPIRED', qrCodeId: null },
  );
  ok();

  // The STANDARD and USDC scenarios run before the time-bound scenario below, which moves
  // the simulated ledger clock minutes ahead of real time.
  step = 'a live QR event cannot refund; once ended it has nothing left to refund';
  await call(secondBase + '/refund', {}, token, 409, 'project_still_active');
  assert.equal((await call(secondBase + '/end', {}, token)).project.status, 'ENDED');
  assert.equal((await call(secondBase + '/end', {}, token)).project.status, 'ENDED');
  await call(secondBase + '/refund', {}, token, 409, 'nothing_to_refund');
  // Ended by the host: the window says so (its scheduled end is still ahead), and nothing new goes out.
  const endedView = await call(secondBase, undefined, token);
  assert.deepEqual(
    [endedView.windowStatus.status, endedView.windowStatus.endedByHost, endedView.windowStatus.message],
    ['ended', true, 'The host ended this event'],
  );
  await call('/api/qr/events/' + secondEvent.id + '/codes', { count: 1 }, token, 409, 'project_ended');
  const spareTicket = await db.qrCode.findFirstOrThrow({ where: { eventId: secondEvent.id } });
  await call('/api/qr/events/' + secondEvent.id + '/invites', { email: 'invite@example.invalid', codeId: spareTicket.id }, token, 409, 'project_ended');
  ok();

  step = 'standard project: three recipients prepared; sending unfunded is refused';
  const standard = (
    await call('/api/qr/projects', { name: 'NovaGift QA thank-you gifts', assetCode: 'XLM', budget: '9' }, token)
  ).project;
  assert.equal(standard.kind, 'STANDARD');
  const standardBase = '/api/qr/projects/' + standard.id;
  const giftees = ['ana@example.invalid', 'ben@example.invalid', 'cy@example.invalid'];
  // What a sender's page shows: the send body's expected list, in stroops.
  const asShown = (...gifts) => gifts.map(([email, xlm]) => ({ email, amountAtomic: String(BigInt(xlm) * 10_000_000n) }));
  const shownThree = asShown(...giftees.map((email) => [email, 3]));
  await call(
    '/api/recipients/bulk',
    { projectId: standard.id, recipients: giftees.map((email, i) => ({ name: 'Guest ' + (i + 1), email, amount: '3' })) },
    token,
  );
  await call(standardBase + '/standard/send', { expected: shownThree }, token, 400, 'not_prepared');
  const giftLook = { version: 1, assetVersion: 1, skin: 'vaporwave', reveal: 'unfold', celebration: 'confetti' };
  const prepared = await call(
    standardBase + '/standard/prepare',
    { presentation: giftLook, note: 'Thank you <3 & see you soon', senderName: 'Dana' },
    token,
  );
  assert.deepEqual(
    [prepared.totalAtomic, prepared.recipients, prepared.funding.requiredAtomic, prepared.funding.fundedAtomic],
    ['90000000', 3, '90000000', '0'],
  );
  assert.deepEqual([prepared.presentation, prepared.note, prepared.senderName], [giftLook, 'Thank you <3 & see you soon', 'Dana']);
  const giftMemo = prepared.funding.deposit.memo;
  await call(standardBase + '/standard/send', { expected: shownThree }, token, 409, 'funding_required');
  // The ledger's amount is the whole project total, so no QR route may treat it as one gift.
  await call('/api/qr/events/' + prepared.funding.eventId + '/codes', { count: 1 }, token, 400, 'not_qr_event');
  await call(standardBase + '/activate', {}, token, 400, 'not_qr_event');
  ok();

  step = 'standard project: partial funding refused';
  await postDeposit(standardBase, await outsidePayment('standard-partial', '4', giftMemo));
  const partialGift = await call(standardBase + '/standard/send', { expected: shownThree }, token, 409, 'funding_required');
  assert.equal(partialGift.funding.shortfallAtomic, '50000000');
  ok();

  step = 'standard project: funded but unsent, an edited recipient re-syncs the ledger and the shortfall follows';
  const editRecipient = async (amount) => {
    const { recipients } = await call('/api/recipients/' + standard.id, undefined, token);
    const ana = recipients.find((r) => r.email === 'ana@example.invalid');
    const res = await api.patch('/api/recipients/' + ana.id).set('Authorization', 'Bearer ' + token).send({ amount }).timeout(60000);
    assert.equal(res.status, 200);
  };
  await editRecipient('4'); // allowed although 4 XLM is already funded: nothing has been sent
  // A page still showing ana's old 3 XLM is refused before anything else; the current list gets prepare_again.
  const staleAmount = await call(standardBase + '/standard/send', { expected: shownThree }, token, 409, 'recipients_changed');
  assert.deepEqual(
    staleAmount.recipients.map((r) => [r.email, r.amountAtomic, r.sent]).sort(),
    [['ana@example.invalid', '40000000', false], ['ben@example.invalid', '30000000', false], ['cy@example.invalid', '30000000', false]],
  );
  await call(standardBase + '/standard/send', { expected: asShown(['ana@example.invalid', 4], ...giftees.slice(1).map((e) => [e, 3])) }, token, 409, 'prepare_again');
  const resynced = await call(standardBase + '/standard/prepare', {}, token);
  assert.deepEqual([resynced.totalAtomic, resynced.funding.fundedAtomic, resynced.funding.shortfallAtomic], ['100000000', '40000000', '60000000']);
  await editRecipient('3');
  const back = await call(standardBase + '/standard/prepare', {}, token);
  assert.deepEqual([back.totalAtomic, back.funding.shortfallAtomic], ['90000000', '50000000']);
  ok();

  await draftScenario(base, standardBase);

  step = 'standard project: topped up and sent with distinct links, carrying the look and the note';
  await postDeposit(standardBase, await payDue('standard-top-up', standardBase, '5'));
  // A sender whose page shows someone else for the same total is refused, and nothing is held, issued or emailed.
  const swapped = asShown(['ana@example.invalid', 3], ['ben@example.invalid', 3], ['dee@example.invalid', 3]);
  await call(standardBase + '/standard/send', { expected: swapped }, token, 409, 'recipients_changed');
  const giftJobs = async () =>
    db.outbox.count({ where: { dedupeKey: { in: (await db.recipient.findMany({ where: { projectId: standard.id } })).map((r) => 'standard_gift:' + r.id) } } });
  assert.deepEqual(
    [await db.claimPass.count({ where: { projectId: standard.id } }), await giftJobs(), (await fundingOf(standardBase)).reservedAtomic],
    [0, 0, '0'],
  );
  const sent = await call(standardBase + '/standard/send', { expiresInMinutes: 1, expected: shownThree }, token);
  assert.equal(sent.sent, 3);
  assert.equal((await call(standardBase + '/standard/send', { expected: shownThree }, token)).sent, 0);
  await call(standardBase + '/standard/send', { expected: swapped }, token, 409, 'recipients_changed'); // a stale repeat is refused, not sent: 0
  await call(standardBase + '/standard/prepare', {}, token); // unchanged total: a harmless repeat
  await tick();
  const standardMails = giftees.map((email) => net.messages.filter((m) => m.to === email));
  assert.deepEqual(standardMails.map((mails) => mails.length), [1, 1, 1]);
  const [anaLink, benLink, cyLink] = standardMails.map(([m]) => claimPathOf(m));
  assert.equal(new Set([anaLink, benLink, cyLink]).size, 3);
  const [anaMail] = standardMails[0];
  assert.equal(anaMail.subject, 'Dana sent you a gift');
  assert.ok(anaMail.html.includes('A note from Dana') && anaMail.html.includes('Thank you &lt;3 &amp; see you soon'));
  const giftPage = await call(anaLink);
  assert.deepEqual(
    [giftPage.kind, giftPage.presentation, giftPage.note, giftPage.senderName],
    ['GIFT', giftLook, 'Thank you <3 & see you soon', 'Dana'],
  );
  const funded = await fundingOf(standardBase);
  assert.deepEqual([funded.reservedAtomic, funded.availableAtomic], ['90000000', '0']);
  ok();

  step = 'standard gifts are paid once each, to an existing wallet and to a new one';
  const giftView = await call(anaLink);
  assert.deepEqual(
    [giftView.kind, giftView.status, giftView.amount, giftView.canRedeem, giftView.projectName],
    ['GIFT', 'ISSUED', '3', true, standard.name],
  );
  const giftPass = async (email) =>
    (await db.recipient.findFirstOrThrow({ where: { projectId: standard.id, email } })).claimPassId;
  const [anaPass, benPass] = await Promise.all([giftPass(giftees[0]), giftPass(giftees[1])]);
  await net.transfer('gifts', [[pool, scanner, '3', 'payment'], [pool, giftee, '3', 'createAccount']], async () => {
    assert.equal((await call(anaLink + '/redeem', { wallet: scanner })).success, true);
    assert.equal((await call(benLink + '/redeem', { wallet: giftee })).success, true);
    await call(anaLink + '/redeem', { wallet: giftee }, null, 400, 'already_redeemed');
    for (let round = 0; round < 4; round++) {
      const jobs = await Promise.all([payoutOf(anaPass), payoutOf(benPass)]);
      if (jobs.every((j) => j.confirmedAt)) break;
      await Promise.all([retryNow(anaPass), retryNow(benPass)]);
      await tick();
    }
    const paid = [await settled(anaPass, db.claimPass), await settled(benPass, db.claimPass)];
    assert.deepEqual(paid.map((j) => [j.payload.sponsorType, j.payload.amountAtomic]), [['GIFT', '30000000'], ['GIFT', '30000000']]);
    return paid.map((j) => j.txHash);
  });
  const receipt = await call(anaLink);
  assert.deepEqual(
    [receipt.kind, receipt.status, receipt.payout.status, receipt.payout.kind],
    ['GIFT', 'REDEEMED', 'confirmed', 'GIFT'],
  );
  await call(benLink + '/redeem', { wallet: scanner }, null, 400, 'already_redeemed');
  ok();

  step = 'an unclaimed gift expires and its amount becomes available again';
  await setClockOffset(120_000); // two minutes on: past the one-minute gift
  try {
    assert.equal(await expireStalePasses(businessNow()), 1); // what the scheduler does on its next tick
    await call(cyLink + '/redeem', { wallet: scanner }, null, 400, 'pass_expired');
    assert.equal((await call(cyLink)).status, 'EXPIRED');
  } finally {
    await setClockOffset(0);
  }
  const giftRows = (await call(standardBase, undefined, token)).project.recipients;
  assert.deepEqual(
    giftees.map((email) => giftRows.find((r) => r.email === email)).map((r) => [r.status, r.pass.status, r.pass.payout?.status ?? null]),
    [['OPENED', 'REDEEMED', 'confirmed'], ['OPENED', 'REDEEMED', 'confirmed'], ['EXPIRED', 'EXPIRED', null]],
  );
  const afterExpiry = await fundingOf(standardBase);
  assert.deepEqual(
    [afterExpiry.paidAtomic, afterExpiry.reservedAtomic, afterExpiry.availableAtomic],
    ['60000000', '0', '30000000'],
  );
  ok();

  step = live
    ? 'the host takes the unspent 3 XLM back exactly once'
    : 'the host takes the unspent 3 XLM back exactly once: a refund failed on the ledger is retried, and one that landed after being marked failed is recorded, not resent';
  await net.transfer('standard-refund', [[pool, owner, '3', 'payment']], async () => {
    const refund = await call(standardBase + '/refund', {}, token);
    assert.deepEqual(
      [refund.refundAtomic, refund.payout.kind, refund.funding.refundedAtomic, refund.funding.availableAtomic],
      ['30000000', 'REFUND', '30000000', '0'],
    );
    await call(standardBase + '/refund', {}, token, 409, 'nothing_to_refund');
    const refundJob = () => db.outbox.findUniqueOrThrow({ where: { id: refund.payout.id } });
    const retryRefund = (status = 200, reason) => call('/api/outbox/' + refund.payout.id + '/retry', {}, token, status, reason);
    if (live) {
      await tick();
    } else {
      const sentBefore = net.submissions.length;
      // The first send fails on the ledger on the job's last attempt, so the worker gives up on it.
      await db.outbox.update({ where: { id: refund.payout.id }, data: { attempts: 4 } });
      net.fault('fail-on-ledger');
      await tick();
      await secondLook(refundJob, () => db.outbox.update({ where: { id: refund.payout.id }, data: { runAfter: new Date(0) } }));
      const gaveUp = await refundJob();
      assert.ok(gaveUp.failedAt && !gaveUp.confirmedAt && !gaveUp.txXdr);
      assert.equal((await fundingOf(standardBase)).refundedAtomic, '30000000'); // counted once, when it was queued
      // Try again: nothing signed could still land, so it is requeued; the network holds the new send.
      assert.equal((await retryRefund()).outcome, 'requeued');
      net.fault('hold');
      await tick();
      const held = await refundJob();
      assert.ok(held.txXdr && !held.confirmedAt);
      // Fixture: the worker gives up on it (say, its last attempt ran out) while the network still holds it.
      await db.outbox.update({ where: { id: refund.payout.id }, data: { failedAt: new Date(), lockedBy: null, lockedAt: null } });
      net.closeLedger(); // the held refund lands after all
      // It is on the ledger: a second look has to say so too, then it is recorded and not resent.
      assert.equal((await retryRefund()).outcome, 'checking');
      await secondLook(refundJob, () => db.outbox.update({ where: { id: refund.payout.id }, data: { runAfter: new Date(0) } }));
      assert.equal((await retryRefund(400, 'job_not_failed')).outcome, 'already_paid');
      assert.deepEqual(
        net.submissions.slice(sentBefore).map((s) => [s.to, s.fault]),
        [
          [owner, 'fail-on-ledger'],
          [owner, 'hold'],
        ],
      );
    }
    const job = await refundJob();
    assert.ok(job.confirmedAt && job.processedAt && !job.failedAt);
    return job.txHash;
  });
  const settledGifts = await fundingOf(standardBase);
  assert.deepEqual(
    ['funded', 'paid', 'reserved', 'available', 'excess', 'refunded'].map((k) => settledGifts[k + 'Atomic']),
    ['90000000', '60000000', '0', '0', '0', '30000000'],
  );
  assert.ok(balanced(settledGifts));
  await expectAura(4); // the scan, the guest's check-in and the two gifts; the owner's own check-in and the refund earn nothing
  ok();

  await usdcScenario();
  // It lets minutes pass on the network's clock, which starts behind this machine's by more than that (network.mjs).
  if (!live) await reservationScenario();

  step = 'close test event, invoke reminder twice and capture one message';
  await db.qrEvent.update({ where: { id: event.id }, data: { endAt: new Date(Date.now() - 30000) } });
  await runClaimPassReminders();
  await runClaimPassReminders();
  await tick();
  assert.equal(passMails().length, 3);
  const reminderMail = passMails()[2];
  assert.ok(reminderMail.subject.includes(name));
  const reminder = pathOfMail(reminderMail);
  assert.notEqual(reminder, replacement);
  const beforeRedeem = await call(reminder);
  assert.equal(beforeRedeem.canRedeem, true);
  ok();

  if (!live) {
    step = 'failed pass enqueue preserves link and capacity';
    await rejectPayout(reminder + '/redeem', { wallet: pass });
    assert.equal((await call(reminder)).canRedeem, true);
    assert.equal((await db.qrEvent.findUniqueOrThrow({ where: { id: event.id } })).redeemed, 1);
    assert.equal(await payoutCount(projectId), 1); // the failed insert added nothing
    assert.equal((await call('/api/qr/' + codes[1])).status, 'RESERVED');
    ok();
  }
  step = 'redeem the email link once; a refresh shows the receipt';
  assert.equal((await call(reminder + '/redeem', { wallet: pass })).success, true);
  const pending = await call(reminder);
  // The receipt shows the same look as the page did before collecting; a pass at an event has no sender note.
  assert.deepEqual(pending.presentation, beforeRedeem.presentation);
  assert.deepEqual(
    { ...pending, redeemedAt: undefined, payout: undefined, presentation: undefined },
    {
      status: 'REDEEMED',
      kind: 'PASS',
      amount: '3',
      note: null,
      senderName: null,
      assetCode: 'XLM',
      eventName: name,
      projectName: name,
      walletAddress: pass,
      redeemedAt: undefined,
      payout: undefined,
      presentation: undefined,
    },
  );
  assert.equal(pending.payout.status, 'queued');
  await call(reminder + '/redeem', { wallet: scanner }, null, 400, 'token_used');
  await call(replacement + '/redeem', { wallet: scanner }, null, 400, 'already_redeemed');
  assert.equal((await call('/api/qr/' + codes[1])).status, 'USED');
  assert.equal(await payoutCount(projectId), 2);
  ok();

  await net.transfer('pass', [[pool, pass, '3', 'createAccount']], async () => {
    if (live) {
      step = 'Claim Pass worker creates new guest account with 3 XLM';
      await tick();
      return (await settled(passId, db.claimPass)).txHash;
    }
    step = 'a payout that fails on the ledger is not marked paid';
    net.fault('fail-on-ledger');
    await tick();
    await secondLook(() => payoutOf(passId), () => retryNow(passId));
    const failed = await payoutOf(passId);
    assert.equal(failed.lastError, 'payout_failed_on_ledger');
    assert.ok(!failed.confirmedAt && !failed.processedAt && !failed.txXdr && failed.attempts === 1);
    assert.equal((await db.claimPass.findUniqueOrThrow({ where: { id: passId } })).claimTxHash, null);
    assert.equal((await db.qrEvent.findUniqueOrThrow({ where: { id: event.id } })).paidAtomic, 30000000n);
    assert.equal(await net.balance(pass), 0n);
    ok();
    step = 'past its time bound a lost payout is rebuilt after a second look';
    const sentBeforeLoss = net.submissions.length;
    net.fault('drop-then-timeout');
    await retryNow(passId);
    await tick();
    const lost = await payoutOf(passId);
    assert.ok(lost.txXdr && !lost.confirmedAt);
    assert.deepEqual([lost.attempts, lost.lastError], [1, 'qa_transport_interrupted']); // the wait is uncounted
    const maxTime = Number(TransactionBuilder.fromXDR(lost.txXdr, Networks.TESTNET).timeBounds.maxTime);
    net.pinCloseTime(maxTime + 1); // the network has closed a ledger after the old bound
    await pause(1100); // so the rebuilt transaction's own bound is later still
    // The rebuilt send lands, its answer is lost, and the next reads come from a lagging Horizon.
    net.fault({ mode: 'apply-then-timeout', staleReads: 2 });
    await retryNow(passId);
    await tick();
    await secondLook(() => payoutOf(passId), () => retryNow(passId));
    const unsure = await payoutOf(passId);
    assert.ok(unsure.txXdr && unsure.txHash !== lost.txHash && !unsure.confirmedAt);
    assert.deepEqual([unsure.attempts, unsure.lastError], [1, 'qa_timeout_after_apply']);
    ok();
    step = 'a payout that landed but reads as missing waits and is never sent twice';
    await retryNow(passId);
    await tick();
    await secondLook(() => payoutOf(passId), () => retryNow(passId));
    const done = await settled(passId, db.claimPass);
    assert.equal(done.txHash, unsure.txHash);
    assert.equal(done.attempts, 1);
    assert.deepEqual(
      sentTo(pass, sentBeforeLoss).map((s) => s.hash),
      [lost.txHash, unsure.txHash],
    );
    return done.txHash;
  });
  ok();

  step = 'receipts and Studio show the transaction hashes';
  const passPaid = await payoutOf(passId);
  const qrPaid = await payoutOf(qr.id);
  const explorer = (hash) => 'https://stellar.expert/explorer/testnet/tx/' + hash;
  const shown = (await call(reminder)).payout;
  assert.deepEqual(
    [shown.status, shown.txHash, shown.explorerUrl, shown.kind],
    ['confirmed', passPaid.txHash, explorer(passPaid.txHash), 'PASS'],
  );
  const scanned = await call('/api/qr/' + codes[0]);
  assert.deepEqual([scanned.payout.status, scanned.payout.txHash], ['confirmed', qrPaid.txHash]);
  const saved = await call('/api/qr/' + codes[1]);
  assert.deepEqual(
    [saved.payout.txHash, saved.payout.codeId],
    [passPaid.txHash, await ticketId(codes[1])],
  );
  const { payouts } = await call('/api/outbox/projects/' + projectId + '/payouts', undefined, token);
  assert.deepEqual(payouts.map((p) => p.status), ['confirmed', 'confirmed']);
  assert.deepEqual(new Set(payouts.map((p) => p.txHash)), new Set([qrPaid.txHash, passPaid.txHash]));
  const rows = (await call(base, undefined, token)).project.qrEvent.codes;
  assert.deepEqual(
    rows.map((r) => [r.code, r.status, r.claimTxHash]).sort(),
    [
      [codes[0], 'USED', qrPaid.txHash],
      [codes[1], 'USED', passPaid.txHash],
    ].sort(),
  );
  ok();

  step = 'funded-envelope fixture, one invite and signed email link';
  const envelopeId = randomBytes(32).toString('hex');
  const email = 'gift@example.invalid';
  await db.envelope.create({
    data: {
      id: envelopeId,
      status: 'PENDING',
      asset: 'XLM',
      decimals: 7,
      amount: '3',
      sender: owner,
      hash: randomBytes(32).toString('hex'),
      expiryTs: Math.floor(Date.now() / 1000) + 604800,
    },
  });
  await db.emailInvite.create({ data: { envelopeId, email, inviteJwt: 'pending', sentAt: new Date() } });
  const notify = () => call('/api/notify/envelope-funded', { envelopeId, amountUsd: 0 }, token);
  await call('/api/notify/envelope-funded', { envelopeId, amountUsd: 0 }, token, 400, 'ENVELOPE_NOT_FUNDED');
  await db.envelope.update({ where: { id: envelopeId }, data: { status: 'FUNDED' } });
  assert.equal((await notify()).data.queued, true);
  assert.equal((await notify()).data.reason, 'already_queued');
  await tick();
  await tick();
  const giftMails = net.messages.filter((m) => m.to === email);
  assert.equal(giftMails.length, 1);
  const mail = giftMails[0];
  assert.ok(mail.subject.includes('3 XLM'));
  const link = new URL(mail.html.match(/href="([^"]+)"/)[1]);
  assert.equal(link.origin, web);
  assert.equal(link.pathname, '/c/' + envelopeId);
  const claim = verifyClaimToken(link.searchParams.get('t'));
  assert.equal(claim.envelopeId, envelopeId);
  assert.equal(claim.email, email);
  ok();

  step = 'provider rejection is not reported as a successful email';
  const { sendEmail } = await import('../../server/src/lib/email.ts');
  await assert.rejects(
    sendEmail({ to: 'reject@example.invalid', subject: 'Simulated rejection', html: '<p>QA</p>' }),
    /Email provider rejected message/,
  );
  assert.equal(net.rejected(), 3); // two refused Save My Spot emails earlier, and this one
  ok();

  step = 'Studio totals, the funding identity and an empty worker queue';
  const stats = await call(base, undefined, token);
  assert.equal(stats.project.qrEvent.redeemed, 2);
  assert.equal(stats.project.qrEvent.spentAtomic, '60000000');
  assert.equal(stats.claimPassStats.redeemed, 1);
  assert.equal(stats.claimPassStats.issued, 0);
  const final = { ...stats.funding, float: await floatOf(base) };
  assert.deepEqual(
    [final.fundedAtomic, final.paidAtomic, final.reservedAtomic, final.availableAtomic, final.excessAtomic],
    ['60000000', '60000000', '0', '0', '0'],
  );
  const finalSecond = await fundingOf(secondBase);
  assert.deepEqual(
    [finalSecond.fundedAtomic, finalSecond.paidAtomic, finalSecond.reservedAtomic, finalSecond.availableAtomic],
    ['20000000', '20000000', '0', '0'],
  );
  assert.ok(balanced(final) && balanced(finalSecond));
  // What is left in the shared account is the operator's float less the fees it paid.
  const poolBalance = await net.balance(pool);
  assert.ok(poolBalance > 49990000n && poolBalance < 50000000n);
  assert.deepEqual(final.float, {
    balanceAtomic: poolBalance.toString(),
    reserveAtomic: '10000000',
    liabilitiesAtomic: '0',
    feeFloatAtomic: (poolBalance - 10000000n).toString(),
  });
  assert.equal(await db.outbox.count({ where: { processedAt: null } }), 0);
  // The USDC scenario adds 2 payouts on Testnet and 9 in simulation (with a gift email and a saved spot).
  // ...and the refund of the deposit that was found by the scan, and in simulation the three of the reservation scenario.
  assert.equal(await db.outbox.count({ where: { type: 'QR_PAYOUT' } }), live ? 10 : 20);
  // Delivered mail keeps its recipient, template and subject, never its body or a working link.
  const sentMail = await db.outbox.findMany({ where: { type: 'EMAIL_SEND' } });
  for (const job of sentMail) {
    assert.ok(job.processedAt);
    assert.equal(job.payload.data.body, 'removed after delivery');
    assert.ok(job.payload.to && job.payload.template && !('html' in job.payload.data) && !('text' in job.payload.data));
  }
  assert.doesNotMatch(JSON.stringify(sentMail.map((job) => job.payload)), /claim-pass\/|qr-claim\?code=/);
  assert.equal(await db.outbox.count({ where: { type: 'EMAIL_SEND' } }), live ? 6 : 7);
  assert.equal(net.messages.length, live ? 9 : 11);
  await expectAura(live ? 7 : 14);
  assert.equal(net.receipts.length, live ? 19 : 0); // with the unposted draft deposit and its refund
  net.verify();
  ok();
}

// Avoid logging raw application errors, which may contain signed XDR, tokens or mail bodies.
// QA_VERBOSE=1 keeps the application's own logs, to read them for noise during a clean run (simulation only).
if (process.env.QA_VERBOSE !== '1' || process.argv.includes('--testnet')) console.log = console.warn = console.error = () => {};
let failure;
let refusedWords = null; // the constant words of an argument refusal that is said on the screen (never an error's own text)
// ---- How a run ends -------------------------------------------------------------------------------------------
// interrupted: set by Ctrl-C or a stop signal, once and for good. From that instant nothing more is handed to the
// network or asked of Friendbot (every gate asks afresh, whenever the network object was made), no further step
// is counted as passed, the record says INTERRUPTED and is sealed, the run's container is removed, and the run
// can end in no other way: an interrupted run is never a pass.
let interrupted = false;
let finished = false; // the run has ended by itself, its clean-up is done and its last word is being printed
const never = () => new Promise(() => {});
// After a removal by label when the database object never existed, or after an interruption: one more look this
// much later. An engine can finish creating a container just after its client gave up; this wait makes that
// unlikely to be missed, it cannot rule it out (after-run.sh looks again, by the label in the record).
const SECOND_LOOK_MS = 300;
// A failure, or a clean-up cut short, can be the first sign of an interruption (the docker client, cut off by
// Ctrl-C, gives up before this process has had its turn to hear of it): a bounded moment is left for a pending
// interrupt to be taken. It only ever lets an interruption win.
const INTERRUPT_GRACE_MS = 150;
const letAnInterruptBeHeard = () => pause(INTERRUPT_GRACE_MS);
/** Ends the process once everything written to the screen has left it. */
function leave(code) {
  process.stdout.write('', () => process.exit(code));
}
// If the screen is gone (whatever read this process's lines has ended), writing a line must not end the process in
// the middle of a clean-up: the record on the disk is the evidence, not the screen.
process.stdout.on('error', () => {});
/**
 * Removes this run's container if it is still there, and only if Docker confirms it is this run's (fixture.mjs,
 * removeRunContainers). Returns the ids removed. lookAgain: once more a moment later (SECOND_LOOK_MS).
 */
async function removeOwnContainers(lookAgain) {
  const look = () => removeRunContainers(ownContainer.label, { id: ownContainer.id, image: ownContainer.image });
  let found;
  try {
    found = look();
  } catch (error) {
    // Where ownership is not certain nothing is removed, and nothing is tried again. Any other failure (a docker
    // command that could not finish) is tried once more a moment later; a second failure is the failure.
    if (error instanceof ContainerNotCertain) throw error;
    await pause(SECOND_LOOK_MS);
    return look();
  }
  if (!lookAgain) return found;
  await pause(SECOND_LOOK_MS);
  return [...found, ...look()];
}
/** What went wrong with a removal, in words for the screen and the record. */
const removalProblem = (error) =>
  error instanceof ContainerNotCertain
    ? 'NOT REMOVED, its ownership is not certain (' + error.message + ')'
    : 'REMOVAL FAILED: a container of this run may still be there';
const containerWords = () => ['| id', ownContainer.id ?? 'not yet known', '| label', ownContainer.label];
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(signal, async () => {
    // A second interrupt changes nothing: the first is being dealt with. One that comes when the run has already
    // ended by itself is too late to stop anything; the script that started the run notes it and judges.
    if (interrupted || finished) return;
    // In this order, and all of it before anything is waited for: nothing more may be handed to the network or
    // asked of Friendbot; the record says INTERRUPTED and is sealed, so that work still going on beside this
    // (the clean-up below takes a moment) can neither start a submission nor write a later result over it.
    interrupted = true;
    net?.halt('the run was interrupted');
    haltThePage?.('the run was interrupted'); // the page run: nothing more is carried or read for the page
    try {
      if (trial) writeReport('INTERRUPTED', { step, signal });
    } catch {
      // the record stays as it was last written
    }
    sealed = true;
    // The clean-up, whether or not the database object exists yet: that object's own close() when there is one,
    // and then in any case a look for this run's container by its label (nothing is left when close() did its
    // work; when the database was still being set up, this is what removes it). The docker client is the one
    // that is given no secret. How it went is said on the screen and in the record, with the id and the label.
    let said = null;
    try {
      if (fixture) await fixture.close();
    } catch (error) {
      said = removalProblem(error); // the look by label below is still made
    }
    if (ownContainer) {
      try {
        await removeOwnContainers(true);
        said = "removed: no container carries this run's label any more";
      } catch (error) {
        said = removalProblem(error);
      }
      output('container clean-up after the interruption:', said, ...containerWords());
      if (trial) {
        // The one addition the sealed record takes: how its own container's removal went. Written at once, then sealed again.
        trial.cleanup = { at: new Date().toISOString(), outcome: said, container: ownContainer };
        sealed = false;
        try {
          writeReport('INTERRUPTED', { step, signal });
        } catch {
          // the record stays as the interruption wrote it
        }
        sealed = true;
      }
    }
    output('INTERRUPTED', { step, signal });
    output('HARNESS-RESULT INTERRUPTED checks=' + passed.length);
    leave(130);
  });
try {
  await run();
} catch (e) {
  await letAnInterruptBeHeard();
  if (interrupted) await never(); // the interruption above ends the process; nothing here may overwrite its record
  const frame = e.stack
    ?.split('\n')
    .find((l) => l.includes('/scripts/qa/') && /:\d+:\d+/.test(l))
    ?.match(/([\w-]+\.mjs:\d+:\d+)/)?.[0];
  const status = e.response?.status ?? e.status;
  failure = {
    step,
    frame,
    code: /^[A-Z_0-9]{2,40}$/.test(e.code) ? e.code : undefined,
    status: Number.isInteger(status) ? status : undefined,
  };
  // The one refusal whose words are said: a constant sentence of this harness, with nothing of the run in it.
  if (e instanceof LiveHostFundingRefused) {
    refusedWords = LIVE_HOST_FUNDING_REFUSED;
    failure.refused = refusedWords;
  }
  // And the page run's own, the same way: a constant sentence.
  if (e instanceof LiveHostFundingPageRefused) {
    refusedWords = LIVE_HOST_FUNDING_PAGE_REFUSED;
    failure.refused = refusedWords;
  }
} finally {
  await letAnInterruptBeHeard();
  if (interrupted) await never();
  // The ordinary clean-up. Whatever it finds or cannot do is said on the screen and in the record and makes the
  // run a failure: a clean-up that left something, or was not sure of something, is never hidden behind a pass.
  const cleanupFailed = (outcome, step, extra = {}) => {
    failure ??= { step };
    if (trial) trial.cleanup = { at: new Date().toISOString(), outcome, container: ownContainer, ...extra };
    output('container clean-up at the end:', outcome, ...(ownContainer ? containerWords() : []));
  };
  try {
    await fixture?.close();
  } catch (error) {
    cleanupFailed(removalProblem(error), 'schema or container cleanup');
  }
  // At every ending, not only an interrupted one: this run's container is not left. When the database object
  // never came to exist (Docker created a container for a client that then failed or gave up), this is what
  // removes it, and it looks twice.
  if (ownContainer) {
    try {
      const found = await removeOwnContainers(!fixture);
      if (found.length > 0) cleanupFailed('FOUND AT THE END AND REMOVED ' + found.join(' '), 'container cleanup: a container of this run was still there at the end', { removed: found });
    } catch (error) {
      cleanupFailed(removalProblem(error), 'container cleanup');
    }
  }
  // The clean-up's own docker calls can be cut by an interrupt as well: it is listened for once more, after them.
  await letAnInterruptBeHeard();
  if (interrupted) await never();
}
// From here to the end nothing is waited for: the result is written, said, and the process leaves.
finished = true;
if (refusedWords) {
  // Refused at the arguments: nothing was started, so there is no record to write, and none is written over. (The
  // mode was not even settled; a FAIL record would land on another run's file.)
  output('REFUSED', refusedWords);
  output('HARNESS-RESULT FAIL checks=' + passed.length);
  leave(1);
  await never();
}
if (trial && net) trial.submissionsForwarded = net.forwarded();
let report;
try {
  report = writeReport(failure ? 'FAIL' : 'PASS', failure);
} catch {
  // Never a pass that is not on the disk.
  failure ??= { step: 'the record could not be written' };
  report = { result: 'FAIL', capturedEmails: net?.messages.length ?? 0, receipts: net?.receipts ?? [] };
}
output(
  report.result,
  failure ?? { checks: passed.length, capturedEmails: report.capturedEmails, receipts: report.receipts },
);
// The one-line word on how it ended, always the last line: a script can read it whatever the lines above look like.
output('HARNESS-RESULT ' + report.result + ' checks=' + passed.length);
// The production rate limiter owns a permanent cleanup interval, so the process is ended, after its last line has left.
leave(failure ? 1 : 0);
