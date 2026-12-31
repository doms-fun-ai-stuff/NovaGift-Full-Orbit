// Proofs of "Save as NFT" at the API, against real PostgreSQL and the stand-in ledger. No blockchain is involved.
//   node scripts/pass-nft/outside.mjs run journey                 all of them
//   node scripts/pass-nft/outside.mjs run journey --only <text>   those whose name holds the text
// One PASS or FAIL line per scenario; all of them go to test-results/pass-nft/checks.json. Neither ever holds a
// session, an entry code, a link, a signed proof, an address or an edition number.
//
// Results are counted on both sides: the rows of the NFT tables, and the tokens and transactions the stand-in
// itself reports. One admission can have one request for ever, so every scenario that makes a request brings its
// own guests. The pilot names one event and one guest, so it is moved from guest to guest through the organizer's call.
//
// The rig's own processes are never restarted or paused. Its API has no background sweep. Scenarios that need a sweep,
// another setting, a restart or a pause use one extra API on port 31851, which this script starts and stops. Those
// that damage a deployment give that API its own collection and issuer in the stand-in (a "stage"), so the pilot
// collection stays whole.
//
// A folder that a scenario makes for itself is on the list `scratch` and only that is removed again. The one empty
// database for the migration is made and dropped by outside.mjs. Rows are deleted only through clearPilot and inOwn
// (support.mjs), in a transaction that has just found the database to be this checkout's own.
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { cpSync, existsSync, linkSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { chromium } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { StudioApi, guest as publicApi } from '../../tests/rig/support/api.ts';
import { base, batch, bodyOf, env, host, message, post, rig } from '../event-mode/fixture.mjs';
import { db, noLegacyChanges } from '../event-mode/guards.mjs';
import { invite, remember, samples } from '../pass-wallet/sample.mjs';
import { ROOT } from '../rig/lib/config.mjs';
import { requireOwnDatabase, scratchList, scratchName } from './ownership.mjs';
import { encodeSimTx } from './sim-ledger.mjs';
import { deployPilotCollection, fresh, standIn } from './sim.mjs';
import {
  EXTRA_API_LOG, LOGS, check, checkBook, chosenFrom, clearPilot, extraApi, firstCheck, inOwn, localFetch, onlyThisMachine,
  openBrowser, pilotSwitch, stopped, underWatch, until, waitingInDatabase as waitingIn, whileOpen as whileOpenOn,
} from './support.mjs';

onlyThisMachine();

const OUT = 'test-results/pass-nft';
const API_LOG = join(LOGS, 'api.log');
const STAND_IN_LOG = join(LOGS, 'nft-stand-in.log');
const FINAL = new Set(['SAVED', 'MOVED', 'FAILED', 'BLOCKED', 'SUSPENDED']);
/** The attempt outcomes of a transaction nobody knows the end of yet (OPEN_OUTCOMES in decide.ts). */
const OPEN = ['reserved', 'sent', 'rejected_at_submission'];
/** How much longer than an idle scan a single scan may take before it counts as waiting. */
const SLACK_MS = 1000;
/** The send faults are used up one per send, and the server sends again every few seconds. */
const MANY = 200;
/** The server sends the same transaction again after more than 5 seconds. */
const RESEND_MS = 6000;
/** Longer than the 10 seconds between two passes of a sweep. */
const ONE_SWEEP_MS = 12_000;

/** What the guest's own session is told (view.ts). None of it mentions a dispute. */
const SAYS = {
  paused: 'Saving is paused. Nothing is being sent right now. Your stub and souvenir are safe in NovaPass.',
  failed: 'We could not save it as an NFT. Your stub and souvenir are safe in NovaPass.',
  outOfStep:
    'Saving is paused because our records and the ledger do not agree. Nothing more will be sent until someone has checked. Your stub and souvenir are safe in NovaPass.',
  reset:
    'This test network was reset, so the NFT is no longer there. Nothing new will be issued. Your stub and souvenir are safe in NovaPass.',
  // On the stand-in the server's sentence says itself that it is a simulation (view.ts, simulatedUnavailable).
  unavailable:
    'The simulated save as NFT is not available right now. No blockchain is used. Your stub and souvenir are safe in NovaPass.',
};
/** What a remembered device alone is told. */
const DEVICE_SAYS = {
  pending: 'A simulated save is in progress for this keepsake. No blockchain is used. Sign in again to see it.',
  paused: 'A simulated save is paused for this keepsake. No blockchain is used. Sign in again to see it.',
  saved: 'A simulated save is on record for this keepsake. No blockchain was used. Sign in again to see the details.',
};

/** Everything private this run handles, by kind; the last scenario looks for these in the logs. */
const privateValues = new Map();
function keep(kind, value) {
  if (!value) return value;
  if (!privateValues.has(kind)) privateValues.set(kind, new Set());
  privateValues.get(kind).add(value);
  return value;
}

const plain = (value) => JSON.stringify(value, (_name, part) => (typeof part === 'bigint' ? String(part) : part));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Starts something now whose answer is awaited later. A failure in between is not lost: it comes with the answer. */
function begin(promise) {
  promise.catch(() => {});
  return promise;
}

async function timed(run) {
  const started = performance.now();
  const value = await run();
  return { value, ms: Math.round(performance.now() - started) };
}

// ---------------------------------------------------------------- guests, doors, the pilot

const ownerKey = Keypair.random();
const tickets = [];
let owner;
let pilot;
/** The one event nearly every guest of this run is invited to. */
let evening;

/** The organizer signed in at another API of this rig. */
async function ownerAt(origin) {
  const api = await StudioApi.signIn({ ...rig, web: origin }, ownerKey);
  return (path, body, method = body ? 'POST' : 'GET') => api.raw(method, base + path, body);
}

function newPerson() {
  const part = () => randomBytes(4).toString('hex');
  return { email: keep('email', `nft-${randomUUID()}@inbox.test`), name: keep('name', `Nora${part()} Quill${part()}`) };
}

async function newEvent() {
  const { email, name } = newPerson();
  const ticket = await invite(owner, samples[0], email, true, name);
  tickets.push(ticket);
  return ticket;
}

/** Confirmed guests of an event that exists, not admitted yet. */
async function addGuests(ticket, count) {
  const people = Array.from({ length: count }, newPerson);
  const answer = bodyOf(await owner(`${ticket.path}/invite`, { rows: people, confirmed: true, preview: false }), 'invite');
  check(answer.created === count, `${count} more invitations`);
  return batch(
    people,
    async ({ email }) => {
      const mail = await until('the private invitation is in the captured mail', () => message(email).catch(() => null), { timeoutMs: 20_000 });
      const { session, guest } = bodyOf(await post('/guest/open', { invite: mail.invite }), 'private exchange');
      const row = await db.ticketGuest.findFirstOrThrow({ where: { eventId: ticket.event.id, email } });
      const key = Keypair.random();
      keep('address', key.publicKey());
      keep('key', key.secret());
      return {
        ticket,
        key,
        eventId: ticket.event.id,
        guestId: row.id,
        edition: row.edition,
        session: keep('session', session),
        code: keep('entry code', guest.code),
      };
    },
    4
  );
}

async function newGuest({ admitted = true, pilot: named = false, ticket = evening } = {}) {
  const [guest] = await addGuests(ticket, 1);
  if (admitted) await admit(guest);
  if (named) await pilot.set(guest);
  return guest;
}

async function doorsOf(ticket) {
  ticket.doors ??= await Promise.all(
    ['East', 'West'].map(async (gate) => {
      const { setup } = await ticket.door(gate);
      return keep('door session', bodyOf(await post('/gate/pair', { setup }), 'pair a door').session);
    })
  );
  return ticket.doors;
}

const scan = async (door, code, origin) =>
  bodyOf(await post('/gate/scan', { session: door, attemptId: randomUUID(), code }, origin), 'scan').outcome;

async function admit(guest) {
  const [door] = await doorsOf(guest.ticket);
  check((await scan(door, guest.code)) === 'ADMITTED', 'the guest is admitted');
}

/** Both doors scan one ticket at the same moment. */
async function raceDoors(guest, origin) {
  const doors = await doorsOf(guest.ticket);
  const { value, ms } = await timed(() => Promise.all(doors.map((door) => scan(door, guest.code, origin))));
  return { outcomes: value.sort().join(' '), ms };
}

async function admittedOnce(guest) {
  const admissions = await db.ticketAdmission.count({ where: { guestId: guest.guestId } });
  const keepsakes = await db.ticketKeepsake.count({ where: { admission: { guestId: guest.guestId } } });
  check(admissions === 1 && keepsakes === 1, 'one admission and one keepsake');
}

/** HOLD may be repeated; HONOR and DENY are final. */
const decide = async (guest, decision) =>
  bodyOf(await owner(`${guest.ticket.path}/resolve`, { guestId: guest.guestId, decision, reason: 'Local check' }), `decide ${decision}`);

// ---------------------------------------------------------------- the guest's calls

/** Longer than any lock a scenario holds, except where it says otherwise. */
const nft = (guest, action, extra = {}, origin = rig.web, options = {}) =>
  post('/guest/wallet/nft', { session: guest.session, edition: guest.edition, action, ...extra }, origin, {
    signal: AbortSignal.timeout(60_000),
    ...options,
  });

const view = async (guest, origin) => bodyOf(await nft(guest, 'status', {}, origin), 'status').nft;

async function rememberDevice(guest) {
  guest.cookie = (await remember(guest.session)).split(';')[0];
  keep('device value', guest.cookie.slice(guest.cookie.indexOf('=') + 1));
}

/** The remembered device alone: its cookie, no session. */
const fromDevice = (guest, action, extra = {}, origin = rig.web) =>
  post('/guest/wallet/nft', { edition: guest.edition, action, ...extra }, origin, {
    headers: { 'Content-Type': 'application/json', cookie: guest.cookie },
  });

/** Exactly two keys: anything more in the answer fails. */
async function deviceSees(guest, state, sentence, origin) {
  const { nft: seen } = bodyOf(await fromDevice(guest, 'status', {}, origin), 'status from the device');
  check(isDeepStrictEqual(seen, { state, message: sentence }), `the device is told "${state}" with its sentence, and nothing else`);
}

const wallet = async (guest, origin) => {
  const { passes } = bodyOf(await post('/guest/wallet', { session: guest.session }, origin), 'wallet list');
  const pass = passes.find((one) => one.edition === guest.edition);
  check(!!pass, 'the pass is in the wallet list');
  return pass;
};

/** Asks for a challenge and signs it with the guest's planted test key. */
async function proof(guest, { key = guest.key, origin, options } = {}) {
  const destination = keep('address', key.publicKey());
  const { challenge } = bodyOf(await nft(guest, 'challenge', { destination }, origin, options), 'challenge');
  const tx = TransactionBuilder.fromXDR(challenge.xdr, challenge.networkPassphrase);
  tx.sign(key);
  return { destination, consent: 'v2', signedXdr: keep('proof', tx.toXDR()) };
}

const request = async (guest, origin) => bodyOf(await nft(guest, 'request', await proof(guest, { origin }), origin), 'request').nft;

function refused(answer, status, code, what) {
  const got = /^[a-z_]{1,40}$/.test(answer.body?.error) ? answer.body.error : 'no code';
  check(answer.status === status && got === code, `${what}: expected ${status} ${code}, got ${answer.status} ${got}`);
}

/** No request can be made now, for this reason: the status says so and a challenge is refused. */
async function unavailable(guest, reason, origin) {
  const seen = await view(guest, origin);
  check(!seen.available && seen.state === 'none' && seen.reason === reason, `reason ${reason} (got ${seen.reason ?? 'none'})`);
  const answer = await nft(guest, 'challenge', { destination: guest.key.publicKey() }, origin);
  refused(answer, 409, 'nft_unavailable', `challenge while ${reason}`);
}

const shortWallet = (address) => `${address.slice(0, 6)}…${address.slice(-6)}`;

/** The one request is for another wallet: that wallet shortened, and nothing else of the request. */
function conflicts(answer, row, what) {
  refused(answer, 409, 'destination_conflict', what);
  check(isDeepStrictEqual(answer.body.conflict, { wallet: shortWallet(row.destination) }), `${what}: names the first wallet shortened`);
  const text = JSON.stringify(answer.body);
  check(!('nft' in answer.body) && ![row.destination, row.txHash, row.issuedTxHash].some((value) => value && text.includes(value)),
    `${what}: no view, no full address, no transaction`);
}

async function metadata(collection, number, origin = rig.web, options = {}) {
  const res = await localFetch(`${origin}${base}/nft/${collection}/${number}`, { signal: AbortSignal.timeout(10_000), ...options });
  return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json().catch(() => ({})) };
}

// ---------------------------------------------------------------- what the database and the stand-in say

const mintOf = (guest) =>
  db.ticketNftMint.findFirst({
    where: { admission: { guestId: guest.guestId } },
    include: { tries: { orderBy: { number: 'asc' } }, deployment: true },
  });

const admissionOf = async (guest) => (await db.ticketAdmission.findUniqueOrThrow({ where: { guestId: guest.guestId } })).id;
const deploymentOf = (collection) => db.ticketNftDeployment.findFirstOrThrow({ where: { ledger: 'simulated', collection } });
const ledgerCalls = async () => (await standIn.state()).calls;

/** Waits for a final state. `ask`: where the guest keeps asking meanwhile; null when nobody asks and only a sweep can work. */
async function settled(guest, status, { ask = rig.web, timeoutMs = 60_000 } = {}) {
  const row = await until(
    `the request becomes ${status}`,
    async () => {
      if (ask) await view(guest, ask);
      const now = await mintOf(guest);
      return now && FINAL.has(now.status) ? now : null;
    },
    { timeoutMs, everyMs: ask ? 800 : 400 }
  );
  check(row.status === status, `the request ended ${row.status} (${row.failure ?? 'no code'}), not ${status}`);
  return row;
}

/** What the stand-in holds for one request: its token, and every transaction for that number. */
async function onLedger(row) {
  const { tokens, transactions } = await standIn.state();
  const { collection } = row.deployment;
  const number = Number(row.tokenNumber);
  const known = Object.entries(transactions)
    .filter(([, tx]) => tx.collection === collection && tx.tokenNumber === number)
    .map(([hash, tx]) => ({ hash, ...tx }));
  return {
    token: tokens[collection]?.[number] ?? null,
    tokensOfWallet: Object.values(tokens[collection] ?? {}).filter((one) => one.owner === row.destination).length,
    known,
    applied: known.filter((tx) => tx.status === 'SUCCESS'),
  };
}

/**
 * One request row, the expected attempt rows, one token in the chosen wallet, one applied transaction. What the server
 * wrote down about that transaction (hash, ledger, close time) is compared with what the stand-in itself holds.
 */
async function savedOnce(guest, facts, { attempts = 1, ask, timeoutMs } = {}) {
  const row = await settled(guest, 'SAVED', { ask, timeoutMs });
  const ledger = await onLedger(row);
  const requests = await db.ticketNftMint.count({ where: { admissionId: row.admissionId } });
  check(requests === 1, `one request row (${requests})`);
  check(row.attempts === attempts && row.tries.length === attempts, `${attempts} attempt rows (${row.tries.length})`);
  check(row.destination === guest.key.publicKey() && ledger.token?.owner === row.destination, 'the token is in the chosen wallet');
  check(ledger.tokensOfWallet === 1 && ledger.applied.length === 1, `one token, one applied transaction (${ledger.tokensOfWallet}, ${ledger.applied.length})`);
  check(ledger.known.length <= attempts, `no more transactions than attempts reached the ledger (${ledger.known.length})`);
  const last = row.tries.at(-1);
  const [landedTx] = ledger.applied;
  check(last.outcome === 'succeeded' && row.issuedTxHash === last.txHash, 'the saved request names its own last transaction');
  check(landedTx.hash === row.issuedTxHash && landedTx.to === row.destination, 'and it is the one the stand-in applied for this wallet');
  check(row.issuedLedger === landedTx.ledger && row.issuedAt.getTime() === landedTx.closedAt * 1000, 'with that transaction\'s own ledger and time');
  Object.assign(facts, { requestRows: requests, attemptRows: attempts, tokens: ledger.tokensOfWallet, appliedTransactions: ledger.applied.length });
  return row;
}

async function noRequest(guest) {
  check((await mintOf(guest)) === null, 'no request row');
}

/** The transaction is over at the stand-in, whether or not the server has looked. */
const landed = (hash, status = 'SUCCESS') =>
  until(`the stand-in applied the transaction as ${status}`, async () => (await standIn.state()).transactions[hash]?.status === status, {
    timeoutMs: 10_000,
    everyMs: 200,
  });

/** Runs calls that must not move anything. With `ledger`, not even a question to the ledger is allowed. */
async function untouched(guest, run, { ledger = false } = {}) {
  const read = async () =>
    plain([
      await db.ticketGuest.findUnique({ where: { id: guest.guestId } }),
      await db.ticketAdmission.findUnique({ where: { guestId: guest.guestId }, include: { keepsake: true, dispute: true } }),
      await mintOf(guest),
      await db.ticketNftMint.count(),
      await db.ticketNftAttempt.count(),
      await db.ticketNftLog.count(),
      ledger ? await ledgerCalls() : null,
    ]);
  const before = await read();
  await run();
  check(before === (await read()), `guest, admission, keepsake, request and log rows are unchanged${ledger ? ', and the ledger was not asked' : ''}`);
}

/** Moves the stand-in's clock on until a ledger has closed after this moment. */
async function passTime(ms) {
  const { latestLedgerCloseTime } = await standIn.state();
  const seconds = Math.ceil(ms / 1000) - latestLedgerCloseTime + 1;
  if (seconds > 0) await standIn.advance(seconds);
}

/** Past the latest valid time of the newest attempt: from the attempt, which is written once, not from the request's copy. */
const passMaxTime = (row) => passTime(row.tries.at(-1).txMaxTime.getTime());

/** The stand-in's transaction in these bytes. */
const bytesOf = (xdr) => JSON.parse(Buffer.from(xdr, 'base64').toString('utf8'));

/** No trace of a transaction on the request, and nobody holds it. */
const letGo = (row) =>
  !row.txXdr && !row.txHash && !row.txMaxTime && !row.lastSentAt && !row.leaseUntil && !row.leaseToken;

/** The first attempt of a request that is over has ended like this, and the sweep that saw it has let the request go. */
const resolvedAs = (guest, outcome) =>
  until(`its attempt ends as ${outcome}`, async () => {
    const row = await mintOf(guest);
    return row.tries[0].outcome === outcome && !row.leaseUntil ? row : null;
  });

// ---------------------------------------------------------------- the database as a second client sees it

/** Three connections of our own, so that a lock held here never costs this script its other reads. */
const holderAddress = new URL(env.DATABASE_URL);
holderAddress.searchParams.set('connection_limit', '3');
const holder = new PrismaClient({ datasourceUrl: holderAddress.href, log: [] });

/** Runs `run` while a transaction of ours is open in which `take` has locked something (support.mjs). */
const whileOpen = (take, run, client = holder) => whileOpenOn(client, take, run);

/** The lock the server takes first when it creates a request (createRequest in mint.ts). */
const creationLock = (tx, deploymentId) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pass-nft:${deploymentId}`}))`;
const AT_CREATION = '%pg_advisory_xact_lock%';

/** Waits until this many connections wait for a lock in a statement like this one. */
const waitingInDatabase = (what, like, count) => waitingIn(db, what, like, count);

/** The folders this run makes for itself, and the one empty database that it was given. */
const scratch = scratchList();

/**
 * Tries one statement and undoes it. Answers 'accepted', or the code of the refusal with the name of the rule that
 * refused it, or with the message when a trigger did.
 */
async function refusalOf(statement) {
  const undo = new Error('undo');
  let answer;
  await holder
    .$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`DO $body$
        DECLARE
          rule text;
          said text;
        BEGIN
          BEGIN
            ${statement};
            PERFORM set_config('nft.answer', 'accepted', true);
          EXCEPTION WHEN integrity_constraint_violation OR raise_exception THEN
            GET STACKED DIAGNOSTICS rule = CONSTRAINT_NAME, said = MESSAGE_TEXT;
            PERFORM set_config('nft.answer', SQLSTATE || ' ' || coalesce(nullif(rule, ''), said), true);
          END;
        END $body$`);
      [{ answer }] = await tx.$queryRaw`SELECT current_setting('nft.answer') AS "answer"`;
      throw undo;
    })
    .catch((error) => {
      if (error !== undo) throw error;
    });
  return answer;
}

/** The request under a worker's lease, as soon as one has taken it. */
const workerHolds = (guest) =>
  until(
    'a worker holds the request',
    async () => {
      const row = await mintOf(guest);
      return row?.leaseUntil ? row : null;
    },
    { timeoutMs: 10_000, everyMs: 50 }
  );

const stalledIn = (kind) =>
  until(`a ${kind} call waits at the stand-in`, async () => (await standIn.state()).faults.stalled.includes(kind), {
    timeoutMs: 15_000,
    everyMs: 50,
  });

// ---------------------------------------------------------------- the second API and its stages

let second = null; // { settings, api }

async function closeSecond(signal) {
  const last = second;
  second = null;
  await last?.api.stop(signal);
}

/** The extra API with these settings on top of the rig's. The one that runs is kept when it has the same settings. */
async function secondApi(changes = {}) {
  const settings = JSON.stringify(changes);
  if (second?.settings === settings && second.api.running()) return second.api;
  await closeSecond();
  second = { settings, api: await extraApi(changes) };
  return second.api;
}

/**
 * The extra API with a collection of its own in the stand-in, by default also an issuer of its own, and no background
 * sweep unless asked for. `deployedIssuer`: the collection belongs to someone else than the settings say.
 */
async function startStage({ issuer = Keypair.random().publicKey(), deployedIssuer = issuer, ...changes } = {}) {
  const collection = `proof-${randomBytes(5).toString('hex')}`;
  await standIn.deploy(collection, deployedIssuer);
  const settings = { PASS_NFT_COLLECTION: collection, PASS_NFT_ISSUER: issuer, ...changes };
  const start = (more = {}) => secondApi({ ...settings, ...more });
  const { origin } = await start();
  return { collection, issuer, origin, start };
}

let shared = null;
/** One stage for all the scenarios that leave their deployment whole. */
async function sharedStage() {
  shared ??= await startStage();
  await shared.start();
  return shared;
}

/** The pilot collection's requests that still hold its issuer's turn, whatever their status. */
const turnHolders = () =>
  db.ticketNftMint.findMany({
    where: {
      issuedAt: null,
      deployment: { ledger: 'simulated', issuer: env.PASS_NFT_ISSUER },
      OR: [{ txHash: { not: null } }, { tries: { some: { outcome: { in: OPEN } } } }],
    },
    include: { tries: true },
  });

/**
 * Gives the issuer's turn back after a scenario or a run that was cut short: a sweep, which the rig's own API does not
 * have, resolves what is left once the ledger's clock is past every latest valid time.
 */
async function freeTheTurn() {
  const held = await turnHolders();
  if (!held.length) return;
  await secondApi({ PASS_NFT_SWEEP: '1' });
  await passTime(Math.max(...held.flatMap(({ tries }) => tries.map(({ txMaxTime }) => txMaxTime.getTime()))));
  await until('unfinished requests have given the issuer\'s turn back', async () => !(await turnHolders()).length, { everyMs: 1000 });
  await closeSecond();
}

let earlierStandInLog = '';
/** An empty stand-in on real time. Never while a request waits: its transaction would be on a clock that is gone. */
async function freshStandIn() {
  shared = null;
  await closeSecond();
  check(!(await turnHolders()).length, 'no request of the pilot collection waits for the ledger that is about to go');
  earlierStandInLog += textSince(STAND_IN_LOG);
  logSizes[STAND_IN_LOG] = 0; // fresh deletes that log
  await fresh();
}

// ---------------------------------------------------------------- 1. The feature off

async function doorWithoutThePilot(facts) {
  const [calm, dark] = await addGuests(evening, 2);
  const [door] = await doorsOf(evening);
  await pilot.set(null);
  const requests = await db.ticketNftMint.count();

  const idle = await timed(() => scan(door, calm.code));
  const listed = await wallet(calm);
  await standIn.fault('offline');
  const offline = await timed(() => scan(door, dark.code));

  check(idle.value === 'ADMITTED' && offline.value === 'ADMITTED', 'both guests are admitted');
  check(offline.ms < idle.ms + SLACK_MS, `check-in at its usual speed (${offline.ms} ms, idle ${idle.ms} ms)`);
  for (const guest of [calm, dark]) await admittedOnce(guest);
  check(!!(await wallet(dark)).keepsake, 'the keepsake is there with the stand-in offline');
  const again = await wallet(calm);
  const fields = ['artwork', 'edition', 'event', 'guest', 'keepsake', 'remembered'];
  check(isDeepStrictEqual(Object.keys(again).sort(), fields), 'the wallet list has the fields it always had');
  check(isDeepStrictEqual(again, listed), 'and answers the same');
  await unavailable(calm, 'not_enabled');
  check((await db.ticketNftMint.count()) === requests, 'no NFT row exists');
  Object.assign(facts, { idleScanMs: idle.ms, offlineScanMs: offline.ms });
}

const FEATURE_OFF = { PASS_NFT: '0', VITE_PASS_NFT: 'false' };

async function switchedOffAtTheServer(facts) {
  const guest = await newGuest({ pilot: true }); // so that only the switch can be the reason
  const [newcomer] = await addGuests(evening, 1);
  const [door] = await doorsOf(evening);
  const { origin } = await secondApi(FEATURE_OFF);
  await untouched(
    guest,
    async () => {
      for (const action of ['status', 'challenge', 'request']) {
        const { status } = await nft(guest, action, { destination: guest.key.publicKey() }, origin);
        check(status === 404, `the guest's route does not exist: ${action} (HTTP ${status})`);
      }
      const { status } = await pilot.call(guest, true, await ownerAt(origin));
      check(status === 404, `the organizer's switch does not exist (HTTP ${status})`);
      check((await metadata(env.PASS_NFT_COLLECTION, 1, origin)).status === 404, 'nor does the public metadata');
    },
    { ledger: true }
  );
  await standIn.fault('offline');
  check((await scan(door, newcomer.code, origin)) === 'ADMITTED', 'that API admits a guest');
  await admittedOnce(newcomer);
  check(!!(await wallet(newcomer, origin)).keepsake, 'and shows the keepsake');
  facts.nftRoutes = 'absent';
}

/** One existing call of each kind, compared between two servers. It is a smoke check and no test of payments. */
async function smokeCheck(facts) {
  await newGuest({ pilot: true });
  const { origin } = await secondApi(FEATURE_OFF);
  const answers = [];
  for (const web of [rig.web, origin]) {
    const at = { ...rig, web };
    const settings = await publicApi.settings(at);
    check(settings.status === 200, 'the gift settings answer');
    const organizer = await StudioApi.signIn(at, ownerKey);
    const projects = await organizer.raw('GET', '/api/qr/projects');
    check(projects.status === 200, 'the signed-in host reads their projects');
    answers.push(plain([settings.body, projects.body]));
  }
  check(answers[0] === answers[1], 'the same answers with the feature on and off');
  facts.calls = ['sign-in', 'gift settings', 'projects'];
}

// ---------------------------------------------------------------- 2. Refused without a change

async function beforeAdmission() {
  const guest = await newGuest({ admitted: false, pilot: true });
  await untouched(guest, async () => {
    await unavailable(guest, 'not_admitted');
    const made = await nft(guest, 'request', { destination: guest.key.publicKey(), consent: 'v2', signedXdr: 'AAAA' });
    refused(made, 401, 'challenge_invalid', 'a request without a challenge');
  });
}

async function someoneElse() {
  const guest = await newGuest({ pilot: true });
  const friend = await newGuest({ admitted: false });
  const elsewhere = await newGuest({ ticket: await newEvent() });
  const signed = await proof(guest);
  await untouched(guest, async () => {
    // Another guest's session with this edition, this session with another event's edition, and the QR entry code.
    for (const [what, caller] of [
      ['another guest\'s session', { ...guest, session: friend.session }],
      ['another event\'s edition', { ...guest, edition: elsewhere.edition }],
      ['the entry code sent as a session', { ...guest, session: guest.code }],
    ]) {
      for (const [action, extra] of [['status'], ['challenge', { destination: signed.destination }], ['request', signed]]) {
        const answer = await nft(caller, action, extra);
        check(answer.status === 401, `${what}: ${action} is refused with 401 (got ${answer.status})`);
      }
    }
  });
}

async function disputeOnHold() {
  const guest = await newGuest({ pilot: true });
  const signed = await proof(guest);
  await decide(guest, 'HOLD');
  await untouched(guest, async () => {
    await unavailable(guest, 'not_enabled'); // never "under review": no page tells a guest about a dispute
    const answer = await nft(guest, 'request', signed);
    refused(answer, 409, 'nft_unavailable', 'request while on HOLD');
    check(answer.body.nft?.reason === 'not_enabled' && answer.body.message === SAYS.unavailable, 'with the general reason and sentence');
  });
}

async function keepsakeMissing(facts) {
  // A real signed proof made for someone else: its shape is accepted, so the request below gets as far as the
  // keepsake check, and this guest's own admission never has a challenge.
  const signed = await proof(await newGuest({ pilot: true }));
  const guest = await newGuest({ pilot: true });
  const before = await db.ticketAdmission.findUniqueOrThrow({ where: { guestId: guest.guestId } });
  const listed = await wallet(guest);
  // The door writes the admission and its keepsake together, so removing the row by hand, in this rig's own
  // database, is the only way to get here. It stands for the rollout gap found in the two-door tests: an older API
  // version that admits a guest without storing the keepsake. The guest is this scenario's own and stays like this.
  await inOwn((tx) => tx.ticketKeepsake.delete({ where: { admissionId: before.id } }));

  for (let i = 0; i < 4; i++) await unavailable(guest, 'keepsake_missing');
  const answer = await nft(guest, 'request', signed);
  refused(answer, 409, 'nft_unavailable', 'request without a keepsake');
  check(answer.body.nft?.available === false && answer.body.nft.reason === 'keepsake_missing', 'the refusal names keepsake_missing');
  const [door] = await doorsOf(guest.ticket);
  check((await scan(door, guest.code)) === 'DUPLICATE', 'another scan is a duplicate');

  const admissionId = before.id;
  check((await db.ticketNftMint.count({ where: { admissionId } })) === 0, 'no request row');
  check((await db.ticketNftChallenge.count({ where: { admissionId } })) === 0, 'no challenge');
  const reports = await db.ticketNftLog.count({ where: { code: 'KEEPSAKE_MISSING', admissionId } });
  check(reports === 1, `the mismatch is reported exactly once (${reports})`);
  const admissions = await db.ticketAdmission.findMany({ where: { guestId: guest.guestId } });
  check(admissions.length === 1 && isDeepStrictEqual(admissions[0], before), 'the one admission is unchanged');
  check((await db.ticketKeepsake.count({ where: { admissionId } })) === 0, 'nothing made a keepsake up');
  const pass = await wallet(guest);
  check(pass.keepsake === null && isDeepStrictEqual([pass.event, pass.guest], [listed.event, listed.guest]), 'the ticket and the check-in still load');
  Object.assign(facts, { statusReads: 4, reports, requestRows: 0, challenges: 0, admissions: admissions.length });
}

async function anotherDesign() {
  const guest = await newGuest({ pilot: true });
  const style = async (artwork) =>
    bodyOf(await post('/guest/wallet', { session: guest.session, action: 'style', edition: guest.edition, artwork }), 'choose a design');
  await style(1);
  await unavailable(guest, 'other_design');
  await noRequest(guest);
  await style(0);
  check((await view(guest)).available, 'available again with Midnight Vinyl');
}

async function onePilot(facts) {
  const guest = await newGuest({ pilot: true });
  const friend = await newGuest();
  const elsewhere = await newGuest({ ticket: await newEvent() });
  await unavailable(friend, 'not_enabled');
  refused(await pilot.call(friend, true), 409, 'pilot_already_set', 'a second guest of the event');
  refused(await pilot.call(elsewhere, true), 409, 'pilot_already_set', 'a guest of another event');
  refused(await owner('/nft/pilot', { eventId: guest.eventId, guestId: elsewhere.guestId, enabled: true }), 404, 'not_found', 'a guest who is not of the event');
  const stranger = await host();
  check((await pilot.call(guest, false, stranger)).status >= 400, 'another organizer cannot switch it off');
  bodyOf(await pilot.call(guest, true), 'the same guest again');

  const insert = (id) =>
    refusalOf(`INSERT INTO "TicketNftPilot" ("id", "eventId", "guestId", "enabledBy") VALUES (${id}, '${elsewhere.eventId}', '${elsewhere.guestId}', 'local-check')`);
  facts.sameRowAgain = await insert(1);
  facts.anotherRow = await insert(2);
  check(facts.sameRowAgain === '23505 TicketNftPilot_pkey', `the database refuses a second row 1 (${facts.sameRowAgain})`);
  check(facts.anotherRow === '23514 TicketNftPilot_id_check', `and any other row (${facts.anotherRow})`);
  const rows = await db.ticketNftPilot.findMany();
  check(rows.length === 1 && rows[0].guestId === guest.guestId, 'one pilot row, unchanged');
  await noRequest(friend);
  facts.pilotRows = rows.length;
}

const PICTURE = 'pass-nft/after-hours-midnight-vinyl.png';

/** The one public picture, as anyone gets it from the web app. Answers its hash. */
async function publishedPicture() {
  const res = await localFetch(`${rig.web}/${PICTURE}`, { signal: AbortSignal.timeout(10_000) });
  check(res.ok, 'the public picture is served');
  return sha256(Buffer.from(await res.arrayBuffer()));
}

/**
 * Runs `run` while another picture is published: the same file with its last byte changed. The recorded file itself is
 * only given a second name and put back by renaming, never written, and also when this script is stopped in between.
 * A kill in between (SIGKILL, which is also how outside.mjs ends a run that it is asked to end) puts nothing back: the
 * changed picture stays, git shows the tracked file as changed, and the original is beside it under its second name.
 * Both spare names are new random ones beside the picture: in the sandbox that folder and .rig are separate mounts, and
 * a file can be neither linked nor renamed from one to the other.
 */
async function withAnotherPicture(run) {
  const published = join(ROOT, 'public', PICTURE);
  const spare = (what) => join(dirname(published), `${scratchName('picture')}-${what}.png`);
  const [recorded, changed] = [spare('recorded'), spare('changed')];
  linkSync(published, recorded); // an error when the name exists, as is the flag below
  const putBack = () => {
    if (existsSync(recorded)) renameSync(recorded, published);
  };
  process.once('exit', putBack);
  try {
    const bytes = readFileSync(published);
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(changed, bytes, { flag: 'wx' });
    renameSync(changed, published);
    await run();
  } finally {
    putBack();
    process.removeListener('exit', putBack);
    // Not reached when the picture could not be put back: its second name is then all there is. Otherwise both names
    // are gone already, unless something above failed before the other picture was published.
    for (const own of [recorded, changed]) rmSync(own, { force: true });
  }
}

async function changedPicture(facts) {
  const guest = await newGuest({ pilot: true });
  const signed = await proof(guest);
  await withAnotherPicture(async () => {
    check((await publishedPicture()) !== env.PASS_NFT_ARTWORK_SHA256, 'the web app shows another picture, and the setting is as before');
    await untouched(guest, async () => {
      await unavailable(guest, 'artwork_unverified');
      const answer = await nft(guest, 'request', signed);
      refused(answer, 409, 'nft_unavailable', 'request with a changed picture');
      check(answer.body.nft?.reason === 'artwork_unverified', 'the refusal names the picture');
    });
    await leftNothing(guest);
  });
  check((await publishedPicture()) === env.PASS_NFT_ARTWORK_SHA256, 'the recorded picture is back');
  bodyOf(await nft(guest, 'request', signed), 'the same proof with the recorded picture');
  await savedOnce(guest, facts);
}

async function wrongIssuer() {
  const stage = await startStage({ deployedIssuer: Keypair.random().publicKey() });
  const guest = await newGuest({ pilot: true });
  await untouched(guest, () => unavailable(guest, 'misconfigured', stage.origin));
  check((await db.ticketNftDeployment.count({ where: { collection: stage.collection } })) === 0, 'the wrong collection is not recorded');
}

async function rememberedDevice(facts) {
  const { origin } = await sharedStage();
  const guest = await newGuest({ pilot: true });
  await rememberDevice(guest);
  await untouched(
    guest,
    async () => {
      await deviceSees(guest, 'none', SAYS.unavailable, origin); // one general sentence, the same for every guest
      const destination = guest.key.publicKey();
      refused(await fromDevice(guest, 'challenge', { destination }, origin), 401, 'session_required', 'challenge from the device');
      refused(await fromDevice(guest, 'request', { destination, consent: 'v2', signedXdr: 'AAAA' }, origin), 401, 'session_required', 'request from the device');
    },
    { ledger: true }
  );
  await standIn.fault('hold');
  await request(guest, origin);
  const repeatedly = (state, sentence) =>
    untouched(
      guest,
      async () => {
        for (let i = 0; i < 4; i++) {
          await deviceSees(guest, state, sentence, origin);
          await sleep(500);
        }
      },
      { ledger: true }
    );
  await repeatedly('pending', DEVICE_SAYS.pending);
  await decide(guest, 'HOLD');
  await repeatedly('pending', DEVICE_SAYS.paused);
  await decide(guest, 'HONOR');
  const { reads } = await ledgerCalls();
  await view(guest, origin);
  check((await ledgerCalls()).reads > reads, 'while the guest\'s own session does ask the ledger');
  await standIn.fault('clear');
  await savedOnce(guest, facts, { ask: origin });
  await repeatedly('saved', DEVICE_SAYS.saved);
  Object.assign(facts, { keysOfTheAnswer: ['message', 'state'], ledgerCallsFromTheDevice: 0 });
}

// ---------------------------------------------------------------- 3. The door never waits

/** What the server calls the connections of its NFT pool (db.ts), and what the loaded API calls all its others. */
const NFT_POOL = 'novapass-nft';
const DOOR_POOL = 'nft-door-check';

const nftConnections = async () =>
  new Set((await db.$queryRaw`SELECT "pid" FROM pg_stat_activity WHERE application_name = ${NFT_POOL}`).map(({ pid }) => pid));

/**
 * The two pools of the loaded API as PostgreSQL sees them, ten times a second: how many connections each has at once,
 * and how often one of the door's had run a statement on an NFT table or waited for one of the NFT pool. `others`: the
 * NFT connections of the rig's own API.
 *
 * A pool's connections are PostgreSQL's client backends. Whatever else carries the pool's name (a parallel worker has
 * its leader's) is counted apart, in `nftAll` and `doorAll`. `doorAround` keeps the door's rows of the looks around its
 * highest count of connections: three before, that one, three after. `doorAroundNamed` keeps the same around the highest
 * count of everything of its name, apart, so that neither can replace the other. Per row: which kind of process, since
 * when and in which state, in milliseconds from the watch's start, and the first word of its statement. Never the
 * statement itself.
 */
function watchBackends(others) {
  const seen = {
    looks: 0, nft: 0, nftAll: 0, door: 0, doorAll: 0, nftWaits: 0, doorOnNftTables: 0, doorWaits: 0, doorAround: [], doorAroundNamed: [],
  };
  const began = Date.now();
  const since = (time) => (time ? time.getTime() - began : null);
  const recent = [];
  const more = { doorAround: 0, doorAroundNamed: 0 };
  /** The looks around a new highest count: the three before it, itself, and the three that follow. */
  const keep = (name, higher, look) => {
    if (higher) {
      seen[name] = [...recent, look];
      more[name] = 3;
    } else if (more[name] > 0) {
      seen[name].push(look);
      more[name] -= 1;
    }
  };
  let going = true;
  const done = begin(
    (async () => {
      while (going) {
        const rows = await db.$queryRaw`
          SELECT "pid", application_name AS "pool", "query", pg_blocking_pids("pid") AS "blockers", backend_type AS "kind",
            leader_pid AS "leader", backend_start AS "started", "state", state_change AS "changed" FROM pg_stat_activity
          WHERE datname = current_database() AND application_name IN (${NFT_POOL}, ${DOOR_POOL})`;
        const client = ({ kind }) => kind === 'client backend';
        const nftAll = rows.filter(({ pool, pid }) => pool === NFT_POOL && !others.has(pid));
        const doorAll = rows.filter(({ pool }) => pool === DOOR_POOL);
        const nftPool = nftAll.filter(client);
        const door = doorAll.filter(client);
        const nftPids = new Set(nftPool.map(({ pid }) => pid));
        const look = {
          look: seen.looks,
          ms: Date.now() - began,
          rows: doorAll.map(({ pid, kind, leader, started, state, changed, query }) => ({
            pid, kind, leader, startedMs: since(started), state, changedMs: since(changed),
            firstWord: /^\s*([A-Za-z]{0,12})/.exec(query ?? '')[1],
          })),
        };
        keep('doorAround', door.length > seen.door, look);
        keep('doorAroundNamed', doorAll.length > seen.doorAll, look);
        recent.push(look);
        if (recent.length > 3) recent.shift();
        seen.looks += 1;
        seen.nft = Math.max(seen.nft, nftPool.length);
        seen.nftAll = Math.max(seen.nftAll, nftAll.length);
        seen.door = Math.max(seen.door, door.length);
        seen.doorAll = Math.max(seen.doorAll, doorAll.length);
        if (nftPool.some(({ blockers }) => blockers.length)) seen.nftWaits += 1;
        for (const { query, blockers } of doorAll) {
          if ((query ?? '').includes('"TicketNft')) seen.doorOnNftTables += 1;
          if (blockers.some((pid) => nftPids.has(pid))) seen.doorWaits += 1;
        }
        await sleep(100);
      }
    })()
  );
  return async () => {
    going = false;
    await done;
    return seen;
  };
}

/** Public metadata reads, 8 at a time, four times a second, up to 640: below the API's general limit of 1000 a minute. */
function floodOfReads(address) {
  const answers = {};
  const calls = [];
  let going = true;
  const done = begin(
    (async () => {
      for (let round = 0; going && round < 80; round++) {
        for (let i = 0; i < 8; i++) {
          const call = localFetch(address, { signal: AbortSignal.timeout(15_000) }).then(
            async (res) => {
              await res.arrayBuffer();
              return res.status;
            },
            () => 'no answer'
          );
          calls.push(call.then((status) => (answers[status] = (answers[status] ?? 0) + 1)));
        }
        await sleep(250);
      }
      await Promise.all(calls);
    })()
  );
  return async () => {
    going = false;
    await done;
    return answers;
  };
}

/** The middle and the slowest of these times. */
function speed(times) {
  const sorted = [...times].sort((a, b) => a - b);
  return { median: sorted[Math.floor(sorted.length / 2)], worst: sorted.at(-1) };
}

/** Compared with the same door a moment before, with nothing else going on. */
function nearlyAsFast(when, busy, idle) {
  check(busy.median <= idle.median + 250, `${when}: a usual scan is as fast as before (median ${busy.median} ms, idle ${idle.median} ms)`);
  check(busy.worst <= idle.worst + SLACK_MS, `${when}: and so is the slowest (${busy.worst} ms, idle ${idle.worst} ms)`);
}

async function doorsUnderLoad(facts) {
  await closeSecond();
  const others = await nftConnections();
  // The door's own pool is made small on purpose, and its connections get a name. The NFT pool has its own.
  const address = new URL(env.DATABASE_URL);
  address.searchParams.set('connection_limit', '2');
  address.searchParams.set('application_name', DOOR_POOL);
  const { origin, collection } = await startStage({ PASS_NFT_SWEEP: '1', DATABASE_URL: address.href });
  // The pilot is moved through this API only: the rig's own must not open an NFT connection meanwhile.
  const organizer = await ownerAt(origin);
  const [early, sent, asking, ...crowd] = await addGuests(evening, 29);
  for (const guest of [early, sent, asking]) await admit(guest);
  // Something the flood can really read.
  await pilot.set(early, organizer);
  await request(early, origin);
  const { tokenNumber } = await settled(early, 'SAVED', { ask: origin });

  const times = { idle: [], busy: [] };
  const race = async (guest) => {
    const { outcomes, ms } = await raceDoors(guest, origin);
    check(outcomes === 'ADMITTED DUPLICATE', `one admission and one duplicate (${outcomes})`);
    await sleep(100);
    return ms;
  };
  for (const guest of crowd.slice(0, 2)) await race(guest); // the first calls of a process are slow
  for (const guest of crowd.slice(2, 14)) times.idle.push(await race(guest));

  // One guest's transaction waits at the stand-in; later it lands, and only the sweep can write that down.
  await standIn.fault('hold');
  await pilot.set(sent, organizer);
  await request(sent, origin);
  // The other guest's calls all stop at a row that is locked here: two at work, six waiting, the rest refused.
  await pilot.set(asking, organizer);
  const { destination } = await proof(asking, { origin });
  const asked = [];
  let stopFlood;
  let reads;
  let backends;
  const stopWatching = watchBackends(others);
  try {
    await whileOpen(
      (tx) => tx.$queryRaw`SELECT "id" FROM "TicketNftChallenge" WHERE "destination" = ${destination} FOR UPDATE`,
      async () => {
        for (let i = 0; i < 12; i++) asked.push(begin(nft(asking, 'challenge', { destination }, origin)));
        await waitingInDatabase('two of the guest\'s calls are at work and wait', '%"TicketNftChallenge"%', 2);
        stopFlood = floodOfReads(`${origin}${base}/nft/${collection}/${tokenNumber}`);
        await standIn.fault('clear');
        for (const guest of crowd.slice(14)) times.busy.push(await race(guest));
        await pilot.set(null, organizer);
        await pilot.set(asking, organizer);
        await settled(sent, 'SAVED', { ask: null, timeoutMs: 25_000 });
      }
    );
  } finally {
    // Also when something above failed: neither may go on behind the next scenario.
    reads = await stopFlood?.();
    backends = await stopWatching();
    // Kept here, before anything else is waited for or checked, so that a failure above or below leaves what the watch
    // saw in checks.json.
    Object.assign(facts, {
      nftConnections: backends.nft, nftProcessesOfThatName: backends.nftAll, doorConnections: backends.door,
      doorProcessesOfThatName: backends.doorAll, looksAtThePools: backends.looks, doorAroundItsHighest: backends.doorAround,
      doorAroundTheHighestOfItsName: backends.doorAroundNamed,
    });
  }
  const guestCalls = await Promise.all(asked);

  const count = (status, code) => guestCalls.filter((answer) => answer.status === status && (!code || answer.body.error === code)).length;
  check(!reads[429] && count(429) === 0, 'nothing here ran into the rate limit, which would prove nothing about the lanes');
  check(count(200) === 8 && count(503, 'nft_busy') === 4, `2 guest calls at work, 6 waiting, 4 refused (${count(200)} answered, ${count(503, 'nft_busy')} refused)`);
  check(reads[200] > 0, `the flood was served (${reads[200] ?? 0} reads)`);
  check(reads[503] > 0, `and it filled the metadata lane: others were refused (${reads[503] ?? 0} reads)`);
  check(reads[200] + reads[503] === Object.values(reads).reduce((sum, one) => sum + one), 'and nothing else happened to any read');
  const [idle, busy] = [speed(times.idle), speed(times.busy)];
  nearlyAsFast('under load', busy, idle);
  check(backends.nftWaits > 0, 'connections of the NFT pool were seen waiting, so this looked at the right ones');
  const named = (all) => `processes of its name: ${all}`;
  check(backends.nft >= 1 && backends.nft <= 5, `the NFT pool has at most 5 connections at once (${backends.nft}; ${named(backends.nftAll)})`);
  check(backends.door >= 1 && backends.door <= 2, `and the door's no more than its own 2 (${backends.door}; ${named(backends.doorAll)})`);
  check(backends.doorOnNftTables === 0, `no connection of the door ran a statement on an NFT table (${backends.doorOnNftTables})`);
  check(backends.doorWaits === 0, `or waited for one of the NFT pool (${backends.doorWaits})`);
  for (const guest of crowd) await admittedOnce(guest);
  Object.assign(facts, {
    scansEach: times.busy.length * 2, idleMs: idle, busyMs: busy, metadataAnswers: reads,
    guestCallsRefused: count(503, 'nft_busy'), sweepSaved: true, pilotSwitched: true,
  });
}

async function doorsBesideOpenTransactions(facts) {
  const saved = await newGuest({ pilot: true });
  await request(saved);
  const row = await settled(saved, 'SAVED');
  const guest = await newGuest({ pilot: true });
  const signed = await proof(guest);
  const crowd = await addGuests(evening, 13);
  const race = async (one, expected = 'ADMITTED DUPLICATE') => {
    const { outcomes, ms } = await raceDoors(one);
    check(outcomes === expected, `both doors scan one ticket: ${expected} (${outcomes})`);
    return ms;
  };
  /** Four new guests and, when there is one, the guest the open transaction is about. */
  const races = async (four, known) => {
    const times = [];
    for (const one of four) times.push(await race(one));
    if (known) times.push(await race(known, 'DUPLICATE DUPLICATE'));
    return speed(times);
  };
  await race(crowd[0]); // the first calls are slow
  const idle = await races(crowd.slice(1, 5));

  // The server's own transaction, open and waiting, with the ledger away as well.
  const { call, serverOpen } = await whileOpen(
    (tx) => creationLock(tx, row.deploymentId),
    async () => {
      const waiting = begin(nft(guest, 'request', signed));
      await waitingInDatabase('the server\'s NFT transaction is open and waits', AT_CREATION);
      await standIn.fault('offline');
      const times = await races(crowd.slice(5, 9), guest);
      await waitingInDatabase('and it still does after the scans', AT_CREATION);
      return { call: waiting, serverOpen: times };
    }
  );
  check(bodyOf(await call, 'request with the ledger away').nft.state === 'pending', 'the request exists and waits for the ledger');
  await standIn.fault('clear');

  // The strongest locks an NFT transaction may hold: a request's row and, through its foreign key, the admission's.
  const rowsHeld = await whileOpen(
    async (tx) => {
      await tx.$executeRaw`UPDATE "TicketNftMint" SET "updatedAt" = "updatedAt" WHERE "id" = ${row.id}`;
      await tx.$queryRaw`SELECT "id" FROM "TicketAdmission" WHERE "id" = ${row.admissionId} FOR KEY SHARE`;
    },
    () => races(crowd.slice(9), saved)
  );

  nearlyAsFast('the server\'s transaction open', serverOpen, idle);
  nearlyAsFast('rows held', rowsHeld, idle);
  for (const one of [...crowd, saved, guest]) await admittedOnce(one);
  await savedOnce(guest, facts);
  Object.assign(facts, { idleMs: idle, serverTransactionOpenMs: serverOpen, rowsHeldMs: rowsHeld });
}

// ---------------------------------------------------------------- 4. Creating the one request

async function whatOneSaveLeaves(facts) {
  const { origin } = await secondApi();
  const guest = await newGuest({ pilot: true });
  const signed = await proof(guest);
  bodyOf(await nft(guest, 'request', signed), 'request');
  const row = await savedOnce(guest, facts);
  check(row.realm === 'simulation' && row.ledger === 'simulated' && row.consentVersion === 'v2' && !!row.savedAt, 'labelled as a simulation, with the consent');
  const [attempt] = row.tries;
  const bytes = bytesOf(attempt.unsignedXdr);
  check(sha256(Buffer.from(attempt.unsignedXdr, 'base64')) === attempt.txHash, 'the stored bytes have the stored hash');
  check(bytes.to === row.destination && bytes.tokenNumber === Number(row.tokenNumber) && bytes.source === row.deployment.issuer, 'and are this request\'s mint');
  check(bytes.maxTime * 1000 === attempt.txMaxTime.getTime(), 'with the stored latest valid time');
  const { admissionId } = row;
  const challenges = await db.ticketNftChallenge.findMany({ where: { admissionId } });
  check(challenges.length === 1 && !!challenges[0].usedAt, 'the proof was used once');
  const logged = await db.ticketNftLog.findMany({ where: { admissionId }, orderBy: { at: 'asc' } });
  check(logged.map(({ code }) => code).join(' ') === 'REQUESTED SAVED', 'logged as requested, then saved');
  const elsewhere = await view(guest, origin);
  check(elsewhere.state === 'saved' && elsewhere.editionNumber === Number(row.tokenNumber) && elsewhere.txHash === row.issuedTxHash, 'another process answers the same from the database');
  facts.logCodes = logged.map(({ code }) => code);
}

async function sameWallet(facts) {
  const guest = await newGuest({ pilot: true });
  const signed = await proof(guest);
  const { origin } = await secondApi();
  const { id } = await deploymentOf(env.PASS_NFT_COLLECTION);
  const { sends } = await ledgerCalls();
  const { asked } = await whileOpen(
    (tx) => creationLock(tx, id),
    async () => {
      const calls = [rig.web, rig.web, origin].map((at) => begin(nft(guest, 'request', signed, at)));
      await waitingInDatabase('all three requests wait at the same lock', AT_CREATION, 3);
      return { asked: calls };
    }
  );
  const answers = await Promise.all(asked);
  const numbers = new Set(answers.map((answer) => bodyOf(answer, 'parallel request').nft.editionNumber));
  check(numbers.size === 1 && !numbers.has(undefined), 'every tab sees the same request');
  await closeSecond();
  await savedOnce(guest, facts, { ask: (await secondApi()).origin });
  const repeated = bodyOf(await nft(guest, 'request', signed), 'the same request again').nft;
  check(repeated.state === 'saved', 'the same request again answers what exists');
  await savedOnce(guest, facts);
  facts.sends = (await ledgerCalls()).sends - sends;
  check(facts.sends === 1, `one mint was sent (${facts.sends})`);
}

async function differentWallets(facts) {
  const guest = await newGuest({ pilot: true });
  const admissionId = await admissionOf(guest);
  const keys = [Keypair.random(), guest.key];
  // A new challenge replaces the unused one of the other tab, so that one is put back by hand: two tabs whose
  // challenges were made at the same moment both keep theirs. Both proofs are valid when the requests arrive.
  const first = await proof(guest, { key: keys[0] });
  const stored = await db.ticketNftChallenge.findFirstOrThrow({ where: { admissionId } });
  const other = await proof(guest, { key: keys[1] });
  await db.ticketNftChallenge.create({ data: stored });
  const usable = { admissionId, usedAt: null, expiresAt: { gt: new Date() } };
  check((await db.ticketNftChallenge.count({ where: usable })) === 2, 'two valid proofs for two wallets');

  const { id } = await deploymentOf(env.PASS_NFT_COLLECTION);
  const proofs = [first, other];
  const { asked } = await whileOpen(
    (tx) => creationLock(tx, id),
    async () => {
      const calls = [];
      for (const [i, signed] of proofs.entries()) {
        calls.push(begin(nft(guest, 'request', signed)));
        await waitingInDatabase('the request waits at the lock', AT_CREATION, i + 1);
      }
      return { asked: calls };
    }
  );
  const answers = await Promise.all(asked);
  const won = answers.findIndex((answer) => answer.status === 200);
  check(won >= 0 && answers.filter((answer) => answer.status === 200).length === 1, 'exactly one of the two tabs wins');
  const [winner, loser] = [proofs[won], proofs[1 - won]];
  guest.key = keys[won];
  const row = await mintOf(guest);
  check(row.destination === winner.destination, 'the winner\'s wallet is the one');
  conflicts(answers[1 - won], row, 'the other tab');
  await savedOnce(guest, facts);

  const saved = await mintOf(guest);
  const bothRefused = async (when) => {
    conflicts(await nft(guest, 'request', loser), saved, `the other wallet's proof ${when}`);
    conflicts(await nft(guest, 'challenge', { destination: loser.destination }), saved, `a new challenge for it ${when}`);
    check(bodyOf(await nft(guest, 'request', winner), 'the first wallet again').nft.state === 'saved', `the first wallet's own proof still answers its request ${when}`);
  };
  await bothRefused('afterwards');
  await decide(guest, 'HOLD');
  await bothRefused('on HOLD');
  await pilot.set(null);
  await bothRefused('with the pilot off');
  check((await db.ticketNftChallenge.count({ where: { admissionId, usedAt: { not: null } } })) === 1, 'one proof was used, the other never');
  await savedOnce(guest, facts);
}

async function guestReplyLost(facts) {
  const guest = await newGuest({ pilot: true });
  const signed = await proof(guest);
  await standIn.stall('send', 2); // the server is still busy with the request when the guest hangs up
  const hangUp = new AbortController();
  const lost = begin(nft(guest, 'request', signed, rig.web, { signal: hangUp.signal }));
  await stalledIn('send');
  const before = await mintOf(guest);
  hangUp.abort();
  check(await lost.then(() => false, () => true), 'the guest never got the answer');
  const again = bodyOf(await nft(guest, 'request', signed), 'the same proof again').nft;
  check(again.state === 'pending' || again.state === 'saved', 'the same proof answers the request, not challenge_used');
  check(again.editionNumber === Number(before.tokenNumber), 'with the same number');
  const row = await savedOnce(guest, facts);
  check(row.id === before.id && row.tokenNumber === before.tokenNumber && row.issuedTxHash === before.txHash, 'the same row, number and transaction');
  facts.sameRow = true;
}

async function raceForOneNumber(facts) {
  const [first, rival] = [await newGuest({ pilot: true }), await newGuest()];
  const { origin } = await secondApi();
  const signed = await proof(first);
  await pilot.set(rival);
  const other = await proof(rival, { origin });
  await pilot.set(first);
  // The first request has worked out its number and holds the creation lock; it stops where it uses up its proof. The
  // pilot has one guest at a time, so it moves on now: the rival asks another process, which works out the same number.
  const { asked } = await whileOpen(
    (tx) => tx.$queryRaw`SELECT "id" FROM "TicketNftChallenge" WHERE "destination" = ${signed.destination} FOR UPDATE`,
    async () => {
      const calls = [begin(nft(first, 'request', signed))];
      await waitingInDatabase('the first request has its number and waits', '%"TicketNftChallenge"%');
      await pilot.set(rival);
      calls.push(begin(nft(rival, 'request', other, origin)));
      await waitingInDatabase('the rival\'s request waits for the first', AT_CREATION);
      return { asked: calls };
    }
  );
  for (const answer of await Promise.all(asked)) bodyOf(answer, 'racing request');
  const b = await savedOnce(rival, facts, { ask: origin });
  await pilot.set(first);
  const a = await savedOnce(first, facts);
  check(b.tokenNumber === a.tokenNumber + 1n, 'two different, consecutive numbers');
  check(b.deploymentId === a.deploymentId && b.deployment.state === 'ACTIVE', 'and the deployment is still in step');
}

async function closeSuccession(facts) {
  const [first, next] = [await newGuest({ pilot: true }), await newGuest()];
  await request(first);
  await pilot.set(next);
  await request(next);
  const a = await savedOnce(first, {});
  const b = await savedOnce(next, facts);
  check(b.tokenNumber === a.tokenNumber + 1n, 'consecutive numbers');
  check(b.deploymentId === a.deploymentId && b.deployment.state === 'ACTIVE', 'the deployment is still in step');
}

/** A request that left nothing: no row, its proof still unused, nothing logged. */
async function leftNothing(guest) {
  await noRequest(guest);
  const admissionId = await admissionOf(guest);
  const [challenge] = await db.ticketNftChallenge.findMany({ where: { admissionId } });
  check(challenge && !challenge.usedAt, 'the proof is unused');
  check((await db.ticketNftLog.count({ where: { admissionId, code: 'REQUESTED' } })) === 0, 'nothing was logged as requested');
}

async function rolledBack(facts) {
  const guest = await newGuest({ pilot: true });
  const signed = await proof(guest);
  const { id } = await deploymentOf(env.PASS_NFT_COLLECTION);
  // The proof is used up inside the transaction; then the new row's foreign key waits for a row locked here, and the
  // database cancels the statement, as it would when it runs out of time.
  const { answer } = await whileOpen(
    (tx) => tx.$queryRaw`SELECT "id" FROM "TicketNftDeployment" WHERE "id" = ${id} FOR UPDATE`,
    async () => {
      const call = begin(nft(guest, 'request', signed));
      const [{ pid }] = await waitingInDatabase('the new request\'s row waits', '%INSERT INTO%"TicketNftMint"%');
      await db.$queryRaw`SELECT pg_cancel_backend(${pid}::int) AS "cancelled"`;
      return { answer: await call };
    }
  );
  check(answer.status === 500, `the request failed (HTTP ${answer.status})`);
  await leftNothing(guest);
  bodyOf(await nft(guest, 'request', signed), 'the same proof again');
  const { admissionId } = await savedOnce(guest, facts);
  check((await db.ticketNftLog.count({ where: { admissionId, code: 'REQUESTED' } })) === 1, 'logged as requested once');
}

async function proofExpires(facts) {
  const guest = await newGuest({ pilot: true });
  const signed = await proof(guest);
  const admissionId = await admissionOf(guest);
  // The proof gets five more seconds, committed before the request is made. The request finds it valid and then waits
  // for the proof's own row, which is locked here until those seconds are over. That is the lock `consume` in
  // challenge.ts takes, so only a server that takes the time after it has the row can refuse the proof.
  const expiresAt = new Date(Date.now() + 5000);
  const { count } = await db.ticketNftChallenge.updateMany({ where: { admissionId }, data: { expiresAt } });
  check(count === 1, `the guest's one proof is given a short life (${count})`);
  const atTheProof = '%FROM "TicketNftChallenge"%FOR UPDATE%';
  const { asked } = await whileOpen(
    (tx) => tx.$queryRaw`SELECT "id" FROM "TicketNftChallenge" WHERE "admissionId" = ${admissionId} FOR UPDATE`,
    async () => {
      const call = begin(nft(guest, 'request', signed));
      await waitingInDatabase('the request waits for its proof\'s row', atTheProof);
      const left = expiresAt.getTime() - Date.now();
      check(left > 0, `the proof was still valid when the request began to wait (${left} ms left)`);
      await sleep(left + 500);
      await waitingInDatabase('and it still waits once the proof has run out', atTheProof);
      return { asked: call };
    }
  );
  refused(await asked, 401, 'challenge_expired', 'a proof that ran out while the request waited');
  await leftNothing(guest);
  await request(guest); // a new proof
  await savedOnce(guest, facts);
}

// ---------------------------------------------------------------- 5. Lost, late and refused sends

async function savedByTheSweepAlone(facts) {
  await secondApi({ PASS_NFT_SWEEP: '1' });
  const guest = await newGuest({ pilot: true });
  await standIn.fault('apply-then-drop');
  check((await request(guest)).state === 'pending', 'pending when the ledger\'s reply is lost');
  await savedOnce(guest, facts, { ask: null });
}

/** A send that cannot land until its time is over: rebuilt for the SAME number, and one token in the end. */
async function rebuiltAfterExpiry(guest, facts) {
  const first = await mintOf(guest);
  check(first.status === 'SUBMITTED' && first.tries.length === 1, 'pending with one reserved transaction');
  // The fault stays on while the clock moves, so the first transaction can never land.
  await passMaxTime(first);
  const next = await until(
    'a second transaction is reserved',
    async () => {
      await view(guest);
      const row = await mintOf(guest);
      return row.tries.length === 2 ? row : null;
    },
    { everyMs: 800 }
  );
  check(next.tokenNumber === first.tokenNumber && next.txHash !== first.txHash, 'a new transaction for the same number');
  await standIn.fault('clear');
  const row = await savedOnce(guest, facts, { attempts: 2 });
  check(row.tries[0].outcome === 'expired_unissued', `the first attempt is closed as expired_unissued (${row.tries[0].outcome})`);
  check((await standIn.state()).transactions[row.tries[0].txHash] === undefined, 'the ledger never knew the first transaction');
}

async function neverArrived(facts) {
  const guest = await newGuest({ pilot: true });
  await standIn.fault('drop-before-apply', MANY);
  check((await request(guest)).state === 'pending', 'pending when the send is lost');
  await rebuiltAfterExpiry(guest, facts);
}

async function refusedSend(facts) {
  const guest = await newGuest({ pilot: true });
  await standIn.fault('reject', MANY);
  check((await request(guest)).state === 'pending', 'pending, not failed, when the ledger refuses the send');
  const { sends } = await ledgerCalls();
  await sleep(RESEND_MS);
  await view(guest);
  check((await ledgerCalls()).sends > sends, 'the same transaction was sent again');
  const row = await mintOf(guest);
  check(row.status === 'SUBMITTED' && row.tries.length === 1, 'still pending with the same transaction');
  check(row.tries[0].outcome === 'rejected_at_submission', 'the refusal is recorded on the attempt');
  await rebuiltAfterExpiry(guest, facts);
}

async function lateSend(facts) {
  const guest = await newGuest({ pilot: true });
  const { sends } = await ledgerCalls();
  await standIn.fault('hold');
  await standIn.stall('send', 8); // the server gives up after 3 seconds; the send arrives after 8 all the same
  check((await request(guest)).state === 'pending', 'pending while nobody knows whether the send arrived');
  const { txHash } = await mintOf(guest);
  check((await standIn.state()).transactions[txHash] === undefined, 'it has not arrived yet');
  await landed(txHash, 'PENDING');
  await view(guest);
  check((await ledgerCalls()).sends - sends === 2, 'the server sent the same transaction a second time');
  await standIn.fault('clear');
  const row = await savedOnce(guest, facts);
  check(row.issuedTxHash === txHash, 'and it landed once');
  facts.sends = 2;
}

/** A lookup that answers about some other transaction says nothing, whatever that one's outcome is. */
async function wrongTransaction(facts, status) {
  const { origin } = await sharedStage();
  const guest = await newGuest({ pilot: true });
  await request(guest, origin);
  const before = await mintOf(guest);
  await landed(before.txHash);
  await standIn.fault('wrong-tx', 1, { status });
  const seen = await view(guest, origin);
  check(!(await standIn.state()).faults.lookups.length, 'the server got the wrong answer');
  const after = await mintOf(guest);
  check(seen.state === 'pending' && after.status === 'SUBMITTED' && !after.issuedAt && !after.issuedTxHash, 'still pending');
  check(after.txHash === before.txHash && after.tries.length === 1 && OPEN.includes(after.tries[0].outcome), 'the same transaction still holds the turn');
  await savedOnce(guest, facts, { ask: origin });
}

async function startedWhileAway(facts) {
  const stage = await startStage();
  const guest = await newGuest({ pilot: true });
  await standIn.fault('drop-before-apply', MANY);
  await request(guest, stage.origin);
  const before = await mintOf(guest);
  await closeSecond();
  await standIn.fault('offline');
  const calls = await ledgerCalls();
  await stage.start();
  await sleep(Math.max(0, before.lastSentAt.getTime() + RESEND_MS - Date.now())); // so that a send would be due
  for (let i = 0; i < 3; i++) check((await view(guest, stage.origin)).state === 'pending', 'pending while the ledger is away');
  check(isDeepStrictEqual(await ledgerCalls(), calls), 'nothing was read or sent before the ledger said that it is there');
  const after = await mintOf(guest);
  check(after.txHash === before.txHash && after.tries.length === 1 && after.tries[0].outcome === 'reserved', 'the reserved transaction is kept and not called refused');
  await standIn.fault('clear');
  const row = await savedOnce(guest, facts, { ask: stage.origin });
  check(row.issuedTxHash === before.txHash, 'then the same transaction was sent');
}

async function readLate(facts) {
  const stage = await startStage();
  const guest = await newGuest({ pilot: true });
  await standIn.fault('apply-then-drop');
  await request(guest, stage.origin);
  const { txHash } = await mintOf(guest);
  await closeSecond('SIGKILL');
  await landed(txHash);
  await standIn.advance(50);
  await stage.start();
  const row = await savedOnce(guest, facts, { ask: stage.origin }); // compares ledger and time with the stand-in's
  facts.ledgersLater = row.observedLedger - row.issuedLedger;
  check(facts.ledgersLater >= 50, `although it was read ${facts.ledgersLater} ledgers later`);
}

async function clockFarAhead(facts) {
  const { origin } = await sharedStage();
  await standIn.advance(1000);
  const { latestLedgerCloseTime } = await standIn.state();
  const guest = await newGuest({ pilot: true });
  await request(guest, origin);
  const row = await savedOnce(guest, facts, { ask: origin });
  const { minTime, maxTime } = bytesOf(row.tries[0].unsignedXdr);
  check(minTime >= latestLedgerCloseTime && maxTime - minTime === 90, 'valid for 90 seconds from the ledger it was prepared on');
  check(minTime * 1000 - row.createdAt.getTime() > 900_000, 'which is far ahead of the server\'s own clock');
}

// ---------------------------------------------------------------- 6. Leases, kills and the last gate

async function lateWriteRefused(facts) {
  const { origin } = await sharedStage();
  const guest = await newGuest({ pilot: true });
  await request(guest, origin);
  const { id, txHash } = await mintOf(guest);
  await landed(txHash);
  // The worker is waiting for the lookup that will tell it about the success. Before the answer comes, its lease runs
  // out, or somebody else takes the request over.
  const changes = {
    'its lease ran out': () => ({ leaseUntil: new Date(Date.now() - 1000) }),
    'another worker has it': (held) => ({ leaseUntil: new Date(Date.now() + 30_000), leaseToken: randomUUID(), version: held.version + 1 }),
  };
  for (const [what, change] of Object.entries(changes)) {
    await standIn.stall('lookup', 2);
    const late = begin(view(guest, origin));
    await stalledIn('lookup');
    await db.ticketNftMint.update({ where: { id }, data: change(await workerHolds(guest)) });
    const before = plain(await mintOf(guest));
    await late;
    check(before === plain(await mintOf(guest)), `${what}: the late worker wrote nothing`);
  }
  await db.ticketNftMint.update({ where: { id }, data: { leaseUntil: new Date(Date.now() - 1000) } });
  await savedOnce(guest, facts, { ask: origin });
  facts.lateWritesRefused = Object.keys(changes);
}

async function takeover(facts) {
  const other = await secondApi();
  const guest = await newGuest({ pilot: true });
  await request(guest);
  const { txHash } = await mintOf(guest);
  await landed(txHash);
  await standIn.stall('lookup', 120);
  const late = begin(nft(guest, 'status', {}, other.origin, { signal: AbortSignal.timeout(120_000) }));
  await stalledIn('lookup');
  other.pause(); // our own child process, in the middle of its work on the request
  const held = await workerHolds(guest);
  check((await view(guest)).state === 'pending' && (await mintOf(guest)).version === held.version, 'nobody else moves the request during the lease');
  const row = await savedOnce(guest, facts, { timeoutMs: 90_000 });
  check(row.version > held.version && row.savedAt > held.leaseUntil, 'the other process took it over once the lease was up');
  const before = plain(await mintOf(guest));
  await standIn.fault('clear');
  other.resume();
  check(bodyOf(await late, 'the paused call').nft.state === 'saved', 'the late worker answers with what the other one wrote');
  check(before === plain(await mintOf(guest)), 'and changed nothing');
}

/**
 * Brings a worker to the last gate before a signature and keeps it there, waiting for the request's row, while
 * something happens. Answers how many sends came of it. The guest's request is reserved and every send is dropped.
 */
async function throughTheGate(guest, origin, meanwhile = async () => {}) {
  const before = await mintOf(guest);
  await sleep(Math.max(0, before.lastSentAt.getTime() + RESEND_MS - Date.now()));
  const { sends } = await ledgerCalls();
  await standIn.stall('lookup', 2);
  const read = begin(view(guest, origin));
  const held = await workerHolds(guest);
  await whileOpen(
    (tx) => tx.$queryRaw`SELECT "id" FROM "TicketNftMint" WHERE "id" = ${before.id} FOR UPDATE`,
    async () => {
      await waitingInDatabase('the last gate waits for the request\'s row', '%"TicketNftMint"%FOR UPDATE%');
      await meanwhile(held);
    }
  );
  await read;
  const after = await mintOf(guest);
  check(after.status === 'SUBMITTED' && after.txHash === before.txHash, 'the same transaction is still reserved');
  check(after.tries.length === 1 && after.tries[0].outcome === 'reserved', 'in its one attempt');
  check(!after.leaseUntil && !after.leaseToken, 'and nobody holds the request');
  const sent = (await ledgerCalls()).sends - sends;
  check((after.lastSentAt.getTime() !== before.lastSentAt.getTime()) === (sent > 0), 'a send is noted when there is one, and only then');
  return sent;
}

async function lastGate(facts) {
  const { origin } = await sharedStage();
  const guest = await newGuest({ pilot: true });
  await standIn.fault('drop-before-apply', MANY);
  await request(guest, origin);
  check((await throughTheGate(guest, origin)) === 1, 'with nothing in the way the gate lets it through');
  // From here on each decision is made, and committed, while the gate already waits for the row.
  check((await throughTheGate(guest, origin, () => decide(guest, 'HOLD'))) === 0, 'HOLD: nothing is sent');
  await decide(guest, 'HONOR');
  check((await throughTheGate(guest, origin, () => pilot.set(null))) === 0, 'the pilot switched off: nothing is sent');
  await pilot.set(guest);
  // Until 26 seconds after the lease of 30 seconds was taken: still the worker's own, but too close to its end.
  const nearlyOver = ({ leaseUntil }) => sleep(Math.max(0, leaseUntil.getTime() - 4000 - Date.now()));
  check((await throughTheGate(guest, origin, nearlyOver)) === 0, 'the lease nearly over: nothing is sent');
  await standIn.fault('clear');
  await savedOnce(guest, facts, { ask: origin });
  facts.stoppedAtTheGate = ['HOLD', 'pilot off', 'lease nearly over'];
}

async function lastGateDenied(facts) {
  const { origin } = await sharedStage();
  const guest = await newGuest({ pilot: true });
  await standIn.fault('drop-before-apply', MANY);
  await request(guest, origin);
  check((await throughTheGate(guest, origin, () => decide(guest, 'DENY'))) === 0, 'DENY: nothing is sent');
  check((await view(guest, origin)).message === SAYS.paused, 'the guest reads that saving is paused');
  await passMaxTime(await mintOf(guest));
  const row = await settled(guest, 'FAILED', { ask: origin });
  check(row.failure === 'admission_denied' && row.tries.length === 1 && letGo(row), 'failed only once its transaction is dead, with no second one');
  check((await view(guest, origin)).message === SAYS.failed, 'and the guest is told that it failed, not why');
  facts.failure = row.failure;
}

async function killedAfterADroppedSend(facts) {
  const stage = await startStage();
  const guest = await newGuest({ pilot: true });
  await standIn.fault('drop-before-apply', MANY);
  await request(guest, stage.origin);
  await closeSecond('SIGKILL');
  const before = await mintOf(guest);
  check(before.status === 'SUBMITTED' && before.tries.length === 1, 'the transaction is stored');
  check((await standIn.state()).transactions[before.txHash] === undefined, 'the ledger never saw it');
  await standIn.fault('clear');
  await stage.start({ PASS_NFT_SWEEP: '1' });
  const row = await savedOnce(guest, facts, { ask: null });
  check(row.issuedTxHash === before.txHash, 'the stored transaction itself was sent after the restart');
}

async function killedBeforeTheSend(facts) {
  const stage = await startStage();
  const guest = await newGuest({ pilot: true });
  const signed = await proof(guest, { origin: stage.origin });
  const { sends } = await ledgerCalls();
  // Two locks, one after the other, stop the worker between the commit of its reservation and its last gate:
  // 1. The preparation waits at the stand-in, after the permission was read for the first time. The pilot's table is
  //    locked meanwhile, so the reservation, which holds the request's row by then, waits where it reads that again.
  await standIn.stall('collection', 2);
  const cut = begin(nft(guest, 'request', signed, stage.origin));
  await stalledIn('collection');
  const { id } = await mintOf(guest);
  const { killed } = await whileOpen(
    (tx) => tx.$executeRaw`LOCK TABLE "TicketNftPilot" IN ACCESS EXCLUSIVE MODE`,
    async () => {
      await waitingInDatabase('the reservation reads the pilot once more', '%"TicketNftPilot"%');
      // 2. A lock on the same row is queued behind the reservation. It is granted when the reservation commits, before
      //    the gate can ask for the row: its other words tell the two apart in PostgreSQL's list.
      const next = begin(
        whileOpen(
          (tx) => tx.$queryRaw`SELECT "id" FROM "TicketNftMint" WHERE "id" = ${id} FOR NO KEY UPDATE`,
          async () => {
            await waitingInDatabase('the last gate waits for the request\'s row', '%"TicketNftMint"%FOR UPDATE%');
            const row = await mintOf(guest);
            await closeSecond('SIGKILL');
            return row;
          }
        )
      );
      await waitingInDatabase('our lock waits for the reservation to commit', '%"TicketNftMint"%FOR NO KEY UPDATE%');
      return { killed: next };
    }
  );
  const before = await killed;
  await cut.catch(() => {});
  check(before.status === 'SUBMITTED' && !!before.txHash && before.tries.length === 1, 'the reservation was committed');
  check(!before.lastSentAt && before.tries[0].outcome === 'reserved' && (await ledgerCalls()).sends === sends, 'and killed before anything was sent');
  await stage.start({ PASS_NFT_SWEEP: '1' });
  const row = await savedOnce(guest, facts, { ask: null, timeoutMs: 80_000 }); // the dead worker's lease has to run out
  check(row.issuedTxHash === before.txHash, 'the restart sent the stored bytes');
  facts.sends = (await ledgerCalls()).sends - sends;
  check(facts.sends === 1, `once (${facts.sends})`);
}

// ---------------------------------------------------------------- 7. Decisions, failures and the issuer's turn

async function waitingForTheTurn(facts) {
  const { origin } = await sharedStage();
  const [first, next, third] = [await newGuest({ pilot: true }), await newGuest(), await newGuest()];
  await standIn.fault('hold');
  await request(first, origin);

  // One transaction at a time may be on its way per issuer, so these two wait and reserve nothing.
  for (const guest of [next, third]) {
    await pilot.set(guest);
    await request(guest, origin);
    await decide(guest, 'HOLD');
    const row = await mintOf(guest);
    check(row.status === 'REQUESTED' && row.attempts === 0 && row.tries.length === 0, 'a waiting request reserves nothing');
  }
  await decide(third, 'DENY');
  await standIn.fault('clear');
  await savedOnce(first, {}, { ask: origin });

  const denied = await settled(third, 'FAILED', { ask: origin });
  check(denied.failure === 'admission_denied' && denied.tries.length === 0, 'DENY before any reservation ends it');
  check((await view(third, origin)).message === SAYS.failed, 'the guest is told that it failed, not why');

  await pilot.set(next);
  for (let i = 0; i < 3; i++) {
    const seen = await view(next, origin);
    check(seen.state === 'pending' && seen.paused === true && seen.message === SAYS.paused, 'on HOLD it stays pending and reads as paused, not why');
  }
  const held = await mintOf(next);
  check(held.attempts === 0 && held.tries.length === 0, 'on HOLD nothing is reserved although the turn is free');
  await decide(next, 'HONOR');
  await savedOnce(next, facts, { ask: origin });
  facts.denied = denied.failure;
}

async function deniedWhileOnItsWay(facts) {
  const guest = await newGuest({ pilot: true });
  await standIn.fault('hold');
  await request(guest);
  const before = await mintOf(guest);
  await decide(guest, 'DENY');
  const { sends } = await ledgerCalls();
  for (let i = 0; i < 8; i++) { // longer than the pause between two sends
    const seen = await view(guest);
    check(seen.state === 'pending' && seen.message === SAYS.paused, 'pending and paused');
    await sleep(1000);
  }
  const after = await mintOf(guest);
  check(after.status === 'SUBMITTED' && after.txHash === before.txHash && after.tries.length === 1, 'not failed, and nothing new reserved');
  check((await ledgerCalls()).sends === sends, 'nothing more is sent');
  await standIn.fault('clear');
  await savedOnce(guest, facts);
}

/** The souvenir as the guest gets it: "Save souvenir" pressed on their own page in a browser. Answers the saved file. */
async function exportedSouvenir(guest) {
  const { browser, outside } = await openBrowser(chromium, { args: ['--enable-unsafe-swiftshader'] });
  try {
    // No service worker: it could make requests that openBrowser's rules do not see. It is the sandbox that keeps the
    // browser on this machine, not this switch (sandbox.sh).
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }, baseURL: rig.web, timezoneId: 'America/Toronto', serviceWorkers: 'block',
    });
    context.setDefaultTimeout(20_000);
    // The session, and the test key as in browser.mjs: planted before the page loads, so the page never makes one.
    await context.addInitScript(
      ([session, key]) => {
        sessionStorage.setItem('ng.ticket.session', session);
        localStorage.setItem('novagift_dev_wallet_secret', key);
      },
      [guest.session, guest.key.secret()]
    );
    const page = await context.newPage();
    const button = (scope, name) => scope.getByRole('button', { name, exact: true });
    await page.goto('/passes');
    const consent = button(page, 'Necessary Only');
    await consent.waitFor({ timeout: 3500 }).catch(() => {});
    if (await consent.isVisible()) await consent.click();
    await button(page, 'View keepsake').click();
    const save = button(page.getByRole('dialog', { name: 'Your keepsake', exact: true }), 'Save souvenir');
    await save.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const [download] = await Promise.all([page.waitForEvent('download'), save.click()]);
    const file = readFileSync(await download.path());
    check(file.length > 10_000 && file.toString('latin1', 1, 4) === 'PNG', `the souvenir is a real picture (${file.length} bytes)`);
    check(!outside.size, 'its page asked for nothing outside this machine');
    return file;
  } finally {
    await browser.close();
  }
}

async function failsThreeTimes(facts) {
  const guest = await newGuest({ pilot: true });
  const all = async () => ({ stub: plain(await wallet(guest)), souvenir: await exportedSouvenir(guest), picture: await publishedPicture() });
  const before = await all();
  check(before.picture === env.PASS_NFT_ARTWORK_SHA256, 'the published picture is the recorded one');
  await standIn.fault('fail', 3);
  await request(guest);
  // Closing a dead transaction takes two passes, with a ledger closed between them. The clock runs on, so it does.
  const row = await settled(guest, 'FAILED', { timeoutMs: 90_000 });
  check(row.failure === 'three_attempts' && row.tries.length === 3, 'three attempt rows, then failed');
  check(row.tries.every((attempt) => attempt.outcome === 'failed_on_ledger'), 'every attempt failed on the ledger');
  const ledger = await onLedger(row);
  check(!ledger.token && ledger.applied.length === 0, 'no token');
  const seen = await view(guest);
  check(seen.state === 'failed' && seen.message === SAYS.failed, 'the guest is told');
  const after = await all();
  check(after.stub === before.stub, 'the stub has the same data');
  check(after.souvenir.equals(before.souvenir), 'the souvenir, saved again from the guest\'s page, is the same file, byte for byte');
  check(after.picture === before.picture, 'and so is the public picture');
  Object.assign(facts, { attemptRows: 3, tokens: 0, souvenirBytes: before.souvenir.length });
}

async function movedAtOnce(facts) {
  const { origin, collection } = await sharedStage();
  const guest = await newGuest({ pilot: true });
  await rememberDevice(guest);
  await request(guest, origin);
  const { txHash, tokenNumber } = await mintOf(guest);
  await landed(txHash);
  // No sweep runs here, so the server has not looked yet.
  await standIn.transfer(collection, Number(tokenNumber), Keypair.random().publicKey());
  const row = await settled(guest, 'MOVED', { ask: origin });
  check(row.issuedTxHash === txHash && (await view(guest, origin)).state === 'moved', 'issued by our transaction, then moved');
  await deviceSees(guest, 'saved', DEVICE_SAYS.saved, origin); // a device alone is not told that it moved
  Object.assign(facts, { attemptRows: row.tries.length, appliedTransactions: (await onLedger(row)).applied.length });
}

async function issuedWithoutProof(facts) {
  const { origin, collection } = await sharedStage();
  const guest = await newGuest({ pilot: true });
  await standIn.fault('hold');
  await request(guest, origin);
  const { txHash, tokenNumber, destination } = await mintOf(guest);
  await standIn.issue(collection, Number(tokenNumber), destination);
  await standIn.fault('clear');
  await landed(txHash, 'FAILED');
  const row = await settled(guest, 'BLOCKED', { ask: origin });
  check(row.failure === 'issued_without_proof' && !row.issuedTxHash && !row.savedAt, 'never called saved');
  check((await onLedger(row)).token?.owner === destination, 'although the chosen wallet does hold the number');
  check((await view(guest, origin)).message === SAYS.paused, 'and the guest reads that nothing more is sent');
  facts.failure = row.failure;
}

async function uriMismatch(facts) {
  const stage = await startStage();
  const guest = await newGuest({ pilot: true });
  await standIn.fault('drop-before-apply', MANY);
  await request(guest, stage.origin);
  const before = await mintOf(guest);
  // The same collection and issuer, but its tokens now name another address. Nobody asks in between.
  shared = null;
  await standIn.reset();
  await standIn.fault('clear');
  await deployPilotCollection();
  await standIn.deploy(stage.collection, stage.issuer, 'https://elsewhere.invalid/after-hours/');
  await standIn.submit(before.tries[0].unsignedXdr); // the bytes as the server stored them
  await landed(before.txHash);
  const row = await settled(guest, 'BLOCKED', { ask: stage.origin });
  check(row.failure === 'uri_mismatch' && row.issuedTxHash === before.txHash && !row.savedAt, 'issued, but blocked and never called saved');
  check((await onLedger(row)).token?.owner === row.destination, 'although the chosen wallet owns it');
  facts.failure = row.failure;
}

async function strangersMint(facts, landing) {
  const stage = await startStage();
  const saved = await newGuest({ pilot: true });
  await request(saved, stage.origin);
  const { tokenNumber: savedNumber } = await settled(saved, 'SAVED', { ask: stage.origin });
  check((await metadata(stage.collection, Number(savedNumber), stage.origin)).status === 200, 'the metadata of an earlier save is public');

  const waiting = await newGuest({ pilot: true });
  await (landing ? standIn.fault('hold') : standIn.fault('drop-before-apply', MANY));
  await request(waiting, stage.origin);
  const before = await mintOf(waiting);
  const guest = await newGuest({ pilot: true });
  const signed = await proof(guest, { origin: stage.origin });
  await standIn.issue(stage.collection, Number(before.tokenNumber) + 1, Keypair.random().publicKey());
  const answer = await nft(guest, 'request', signed, stage.origin);
  refused(answer, 409, 'nft_unavailable', 'request after a stranger\'s mint');
  check(answer.body.nft?.reason === 'out_of_step', 'reason out_of_step');
  await leftNothing(guest);
  const suspended = await mintOf(waiting);
  check(suspended.deployment.state === 'OUT_OF_STEP', 'the deployment is marked');
  check(suspended.status === 'SUSPENDED' && suspended.failure === 'out_of_step' && suspended.txHash === before.txHash, 'the unfinished request is suspended and keeps its transaction');
  const seen = await view(waiting, stage.origin);
  check(seen.state === 'suspended' && seen.message === SAYS.outOfStep, 'and is shown so');
  check((await metadata(stage.collection, Number(savedNumber), stage.origin)).status === 404, 'metadata is no longer served');

  // Another collection of the same issuer. Its first request has to wait for a transaction that may still land.
  const next = await startStage({ issuer: stage.issuer, PASS_NFT_SWEEP: '1' });
  const third = await newGuest({ pilot: true });
  await request(third, next.origin);
  await sleep(ONE_SWEEP_MS);
  const queued = await mintOf(third);
  check(queued.status === 'REQUESTED' && queued.attempts === 0 && queued.tries.length === 0, 'the second deployment reserves nothing');
  const forced = await refusalOf(`UPDATE "TicketNftMint" SET "txXdr" = 'x', "txHash" = 'x', "txMaxTime" = now() WHERE "id" = '${queued.id}'`);
  check(forced === '23505 TicketNftMint_one_live_tx', `and the database would refuse it (${forced})`);
  check((await mintOf(waiting)).txHash === before.txHash, 'the suspended request still holds the turn');

  if (landing) await standIn.fault('clear');
  else await passMaxTime(before);
  const outcome = landing ? 'succeeded' : 'expired';
  const over = await resolvedAs(waiting, outcome);
  check(over.status === 'SUSPENDED' && over.failure === 'out_of_step' && over.tries.length === 1, 'the request itself stays suspended');
  check(landing ? over.issuedTxHash === before.txHash : letGo(over) && !over.issuedTxHash, landing ? 'with the evidence that it landed' : 'and its transaction is let go');
  await standIn.fault('clear');
  await savedOnce(third, facts, { ask: null });
  Object.assign(facts, { deployment: suspended.deployment.state, suspendedAttempt: outcome, secondLiveTransaction: forced });
}

async function retiredWhilePreparing(facts) {
  const { origin, collection } = await startStage();
  const [first, next] = [await newGuest(), await newGuest({ pilot: true })];
  const other = await proof(next, { origin });
  await pilot.set(first);
  const signed = await proof(first, { origin });
  // Number 1 goes to the first request, so the next one runs into a stranger's number 2.
  await standIn.issue(collection, 2, Keypair.random().publicKey());
  const { sends } = await ledgerCalls();
  await standIn.stall('collection', 2);
  const slow = begin(nft(first, 'request', signed, origin));
  await stalledIn('collection');
  await pilot.set(next);
  const answer = await nft(next, 'request', other, origin);
  check(answer.body.nft?.reason === 'out_of_step', 'the next request puts the deployment out of step');
  check((await standIn.state()).faults.stalled.includes('collection'), 'while the first one is still being prepared');
  check(bodyOf(await slow, 'the first request').nft.state === 'suspended', 'the first one is suspended');
  const row = await mintOf(first);
  check(row.status === 'SUSPENDED' && row.failure === 'out_of_step', 'with that reason');
  check(row.attempts === 0 && row.tries.length === 0 && letGo(row), 'and nothing was reserved for it');
  check((await ledgerCalls()).sends === sends, 'or sent');
  facts.attemptRows = 0;
}

async function shortenedTime(facts) {
  const stage = await startStage();
  const first = await newGuest({ pilot: true });
  await standIn.fault('drop-before-apply', MANY);
  await request(first, stage.origin);
  const before = await mintOf(first);
  const missing = await refusalOf(`UPDATE "TicketNftMint" SET "txMaxTime" = NULL WHERE "id" = '${before.id}'`);
  check(missing === '23514 TicketNftMint_tx_whole_check', `the database refuses half a transaction (${missing})`);
  await db.ticketNftMint.update({ where: { id: before.id }, data: { txMaxTime: new Date(Date.now() + 1000) } });
  await view(first, stage.origin);
  const blocked = await mintOf(first);
  const kept = (row) => row.status === 'BLOCKED' && row.failure === 'stored_tx_mismatch' && row.txHash === before.txHash && row.tries[0].outcome === 'reserved';
  check(kept(blocked), 'blocked as stored_tx_mismatch, and the transaction is kept');

  const next = await startStage({ issuer: stage.issuer, PASS_NFT_SWEEP: '1' });
  const guest = await newGuest({ pilot: true });
  await request(guest, next.origin);
  await standIn.advance(10); // past the shortened time, not past the real one
  await sleep(ONE_SWEEP_MS);
  const [still, queued] = [await mintOf(first), await mintOf(guest)];
  check(kept(still) && still.txMaxTime.getTime() === blocked.txMaxTime.getTime(), 'the blocked request keeps the issuer\'s turn');
  check(queued.status === 'REQUESTED' && queued.attempts === 0 && queued.tries.length === 0, 'so the next one reserves nothing');

  await passMaxTime(before);
  const over = await resolvedAs(first, 'expired'); // by its own bytes
  check(over.status === 'BLOCKED' && over.failure === 'stored_tx_mismatch' && letGo(over), 'still blocked, without a transaction');
  await standIn.fault('clear');
  await savedOnce(guest, facts, { ask: null });
  Object.assign(facts, { halfATransaction: missing, blockedAttempt: over.tries[0].outcome });
}

/** The database itself, not only the server, keeps an attempt as it was written. */
async function attemptWrittenOnce(facts) {
  const guest = await newGuest({ pilot: true });
  await request(guest);
  const { tries: [attempt] } = await savedOnce(guest, facts);
  const change = (column, value) => refusalOf(`UPDATE "TicketNftAttempt" SET "${column}" = ${value} WHERE "id" = '${attempt.id}'`);
  const changes = {
    txHash: `'${'0'.repeat(64)}'`,
    unsignedXdr: '\'AAAA\'',
    txMaxTime: '"txMaxTime" + interval \'1 hour\'',
    mintId: '\'another-request\'',
    number: '"number" + 1',
    createdAt: '"createdAt" - interval \'1 hour\'',
    id: '\'another-attempt\'',
  };
  for (const [column, value] of Object.entries(changes)) {
    const answer = await change(column, value);
    check(answer.startsWith('P0001 TicketNftAttempt_immutable'), `an attempt's ${column} cannot be changed (${answer.slice(0, 60)})`);
  }
  check((await change('outcome', '\'failed_on_ledger\'')) === 'accepted', 'while its outcome can be written'); // undone at once
  check(plain((await mintOf(guest)).tries) === plain([attempt]), 'the attempt is as it was');
  facts.refusedByTheDatabase = Object.keys(changes);
}

/**
 * Writes another hash into a request's only attempt and into the request's own copy, as only a person with the database
 * could: the rule that forbids it is switched off inside this one transaction and on again before it commits. The same
 * transaction has just found the database to be this checkout's own.
 */
async function writeHashByHand(row, txHash) {
  await inOwn(async (tx) => {
    await tx.$executeRaw`ALTER TABLE "TicketNftAttempt" DISABLE TRIGGER "TicketNftAttempt_immutable"`;
    const attempts = await tx.$executeRaw`UPDATE "TicketNftAttempt" SET "txHash" = ${txHash} WHERE "id" = ${row.tries[0].id}`;
    const requests = await tx.$executeRaw`UPDATE "TicketNftMint" SET "txHash" = ${txHash} WHERE "id" = ${row.id}`;
    await tx.$executeRaw`ALTER TABLE "TicketNftAttempt" ENABLE TRIGGER "TicketNftAttempt_immutable"`;
    check(attempts === 1 && requests === 1, 'one attempt and one request are changed by hand');
  });
}

async function tamperedAttempt(facts) {
  const stage = await startStage();
  const [first, next] = [await newGuest({ pilot: true }), await newGuest()];
  await standIn.fault('drop-before-apply', MANY);
  await request(first, stage.origin);
  const before = await mintOf(first);
  check(before.status === 'SUBMITTED' && before.tries.length === 1, 'pending with one reserved transaction, whose send was lost');
  await standIn.fault('clear');

  // Another transaction for the same number and wallet, not the server's, lands. A server that trusted the hash alone
  // would find a success under it and call the request saved.
  const other = encodeSimTx({ ...bytesOf(before.tries[0].unsignedXdr), nonce: randomBytes(16).toString('hex') });
  check(other.hash !== before.txHash && (await standIn.submit(other.xdr)).status === 'PENDING', 'another transaction for the same number is sent');
  await landed(other.hash);
  await writeHashByHand(before, other.hash);
  const { sends } = await ledgerCalls();

  const seen = await view(first, stage.origin);
  const kept = (row) =>
    row.status === 'BLOCKED' && row.failure === 'attempt_record_mismatch' && row.txHash === other.hash && row.tries.length === 1 &&
    row.tries[0].outcome === 'reserved' && !row.issuedTxHash && !row.issuedAt && !row.savedAt;
  const blocked = await mintOf(first);
  check(kept(blocked), `blocked as attempt_record_mismatch, never saved, and the attempt stays open (${blocked.status}, ${blocked.failure ?? 'no code'})`);
  check(seen.message === SAYS.paused, 'and the guest reads that nothing more is sent');

  // Neither the ledger's clock nor a sweep gives the issuer's turn back.
  await stage.start({ PASS_NFT_SWEEP: '1' });
  await pilot.set(next);
  await request(next, stage.origin);
  await passMaxTime(before);
  await sleep(ONE_SWEEP_MS);
  const [still, queued] = [await mintOf(first), await mintOf(next)];
  check(kept(still), 'long after its latest valid time it is still blocked and still holds the turn');
  check(queued.status === 'REQUESTED' && queued.attempts === 0 && queued.tries.length === 0, 'so the next request reserves nothing');
  check((await ledgerCalls()).sends === sends, 'and nothing was sent');

  // Only a person ends this: with the real hash back, the attempt speaks for itself again.
  await writeHashByHand(before, before.txHash);
  const over = await resolvedAs(first, 'expired');
  check(over.status === 'BLOCKED' && over.failure === 'attempt_record_mismatch' && letGo(over) && !over.issuedTxHash, 'put right by hand, its transaction is let go, and the request stays blocked');
  await savedOnce(next, facts, { ask: null });
  Object.assign(facts, { failure: over.failure, turnKept: true, afterwards: over.tries[0].outcome });
}

async function unnamedDeployment(facts) {
  const stage = await startStage();
  const first = await newGuest({ pilot: true });
  await standIn.fault('drop-before-apply', MANY);
  await request(first, stage.origin);
  const before = await mintOf(first);
  const { sends } = await ledgerCalls();
  // The settings move on to another collection of the same issuer.
  const next = await startStage({ issuer: stage.issuer, PASS_NFT_SWEEP: '1' });
  const guest = await newGuest({ pilot: true });
  await request(guest, next.origin);
  await sleep(ONE_SWEEP_MS);
  const [open, queued] = [await mintOf(first), await mintOf(guest)];
  check(open.status === 'SUBMITTED' && open.txHash === before.txHash, 'while it may land, the old request stays open with its transaction');
  check(queued.status === 'REQUESTED' && queued.attempts === 0, 'and the new one waits');
  check((await ledgerCalls()).sends === sends, 'nothing is sent for either');

  await passMaxTime(before);
  const over = await settled(first, 'SUSPENDED', { ask: null });
  check(over.failure === 'deployment_not_configured' && over.tries[0].outcome === 'expired' && letGo(over), 'then it is suspended by reading only');
  check((await standIn.state()).transactions[before.txHash] === undefined, 'the ledger never knew its transaction');
  check((await view(first, next.origin)).message === SAYS.paused, 'and the guest reads that saving is paused');
  await standIn.fault('clear');
  await savedOnce(guest, facts, { ask: null });
  Object.assign(facts, { failure: over.failure, oldAttempt: over.tries[0].outcome });
}

async function unnamedLandedOrNever(facts) {
  const stage = await startStage();
  const [first, waiting] = [await newGuest({ pilot: true }), await newGuest()];
  await standIn.fault('hold');
  await request(first, stage.origin);
  await pilot.set(waiting);
  await request(waiting, stage.origin); // no transaction: the first one has the turn
  const { txHash } = await mintOf(first);

  const next = await startStage({ issuer: stage.issuer, PASS_NFT_SWEEP: '1' });
  const never = await settled(waiting, 'SUSPENDED', { ask: null, timeoutMs: 25_000 });
  check(never.failure === 'deployment_not_configured' && never.attempts === 0 && never.tries.length === 0, 'one that never had a transaction is suspended at once');
  await standIn.fault('clear');
  const over = await settled(first, 'SUSPENDED', { ask: null });
  check(over.failure === 'deployment_not_configured' && over.issuedTxHash === txHash && over.tries[0].outcome === 'succeeded', 'one that landed is recorded, then suspended');
  check(!over.savedAt, 'and not called saved');
  const guest = await newGuest({ pilot: true });
  await request(guest, next.origin);
  await savedOnce(guest, facts, { ask: null });
  facts.oldAttempt = over.tries[0].outcome;
}

// ---------------------------------------------------------------- 8. Reconcile mode, a reset network, a short memory

const RECONCILE = { ...FEATURE_OFF, PASS_NFT_RECONCILE: '1', PASS_NFT_SWEEP: '1', PASS_NFT_CHALLENGE_SECRET: 'unused' };

async function reconcileMode(facts) {
  const stage = await startStage();
  const sent = await newGuest({ pilot: true });
  await standIn.fault('apply-then-drop');
  await request(sent, stage.origin);
  await landed((await mintOf(sent)).txHash);
  const asked = await newGuest({ pilot: true });
  await request(asked, stage.origin); // it waits: the first one still has the turn
  const { sends } = await ledgerCalls();

  await stage.start(RECONCILE);
  check((await nft(sent, 'status', {}, stage.origin)).status === 404, 'the guest\'s route does not exist');
  check((await metadata(stage.collection, 1, stage.origin)).status === 404, 'nor does the public metadata');
  const [newcomer] = await addGuests(evening, 1);
  const [door] = await doorsOf(evening);
  check((await scan(door, newcomer.code, stage.origin)) === 'ADMITTED', 'the door works');
  await savedOnce(sent, facts, { ask: null });
  await sleep(ONE_SWEEP_MS);
  const untouchedRow = await mintOf(asked);
  check(untouchedRow.status === 'REQUESTED' && untouchedRow.attempts === 0 && untouchedRow.tries.length === 0, 'the turn is free, and still nothing is reserved');
  check((await ledgerCalls()).sends === sends, 'and nothing is sent');

  // Switched on for a moment: a transaction is reserved, and its send is lost.
  await standIn.fault('drop-before-apply', MANY);
  await stage.start();
  await view(asked, stage.origin);
  await stage.start(RECONCILE);
  const open = await mintOf(asked);
  check(open.status === 'SUBMITTED' && open.tries.length === 1, 'one more reserved transaction');
  await standIn.fault('clear');
  const later = await ledgerCalls();
  await sleep(ONE_SWEEP_MS);
  const now = await mintOf(asked);
  check((await ledgerCalls()).sends === later.sends && (await ledgerCalls()).reads > later.reads, 'it is looked up and not sent');
  check(now.txHash === open.txHash && now.attempts === 1 && now.lastSentAt.getTime() === open.lastSentAt.getTime(), 'and stays as it was');
  await stage.start({ PASS_NFT_SWEEP: '1' });
  const row = await savedOnce(asked, {}, { ask: null });
  check(row.issuedTxHash === open.txHash, 'switched on again, the same transaction is sent and saved');
  Object.assign(facts, { sentInReconcileMode: 0, reservedInReconcileMode: 0 });
}

async function networkReset(facts) {
  const stage = await startStage();
  const { origin, collection } = stage;
  const saved = await newGuest({ pilot: true });
  await request(saved, origin);
  const { tokenNumber } = await settled(saved, 'SAVED', { ask: origin });
  check((await metadata(collection, Number(tokenNumber), origin)).status === 200, 'its metadata is public');
  const late = await newGuest({ pilot: true });
  const signed = await proof(late, { origin });
  const waiting = await newGuest({ pilot: true });
  await standIn.fault('drop-before-apply', MANY);
  await request(waiting, origin);
  const before = await mintOf(waiting);
  await pilot.set(late);

  await standIn.fault('offline');
  refused(await nft(late, 'request', signed, origin), 503, 'ledger_unavailable', 'request while the ledger is away');
  check((await view(waiting, origin)).state === 'pending' && (await deploymentOf(collection)).state === 'ACTIVE', 'a ledger that is away is doubt, not a reset');

  // The new network begins now: it holds none of the old contracts and remembers nothing from before.
  shared = null;
  await standIn.reset();
  await standIn.fault('clear');
  await deployPilotCollection(); // only this stage's collection is to be missing
  const { latestLedger } = await standIn.advance(1);
  await standIn.forget(latestLedger);

  const answer = await nft(late, 'request', signed, origin);
  refused(answer, 409, 'nft_unavailable', 'request after the reset');
  check(answer.body.nft?.reason === 'deployment_lost', 'reason deployment_lost');
  await leftNothing(late);
  await unavailable(late, 'deployment_lost', origin);
  const lost = await mintOf(waiting);
  check(lost.deployment.state === 'LOST', 'the deployment is marked lost');
  check(lost.status === 'SUSPENDED' && lost.failure === 'deployment_lost' && lost.txHash === before.txHash, 'the unfinished request is suspended and keeps its transaction');
  for (const [guest, state] of [[waiting, 'suspended'], [saved, 'lost']]) {
    const seen = await view(guest, origin);
    check(seen.state === state && seen.message === SAYS.reset, `shown as ${state}, with the reset named`);
  }
  check((await metadata(collection, Number(tokenNumber), origin)).status === 404, 'and metadata is no longer served');

  await passMaxTime(before);
  await stage.start({ PASS_NFT_SWEEP: '1' });
  const over = await resolvedAs(waiting, 'expired_unseen');
  check(over.status === 'SUSPENDED' && letGo(over), 'it can never land, so the turn is given back; the request stays suspended');
  Object.assign(facts, { deployment: lost.deployment.state, oldAttempt: over.tries[0].outcome });
}

async function landedThenForgotten(facts) {
  await freshStandIn();
  const { origin, collection } = await startStage();
  const guest = await newGuest({ pilot: true });
  const { sends } = await ledgerCalls();
  await standIn.fault('apply-then-drop');
  check((await request(guest, origin)).state === 'pending', 'pending when the ledger\'s reply is lost');
  const before = await mintOf(guest);
  check(before.status === 'SUBMITTED', 'with a reserved transaction');
  await standIn.advance(1);
  await landed(before.txHash);
  const { latestLedger } = await standIn.advance(100);
  await standIn.forget(latestLedger);

  const { issued } = await standIn.token(collection, Number(before.tokenNumber));
  const lookup = await standIn.transaction(before.txHash);
  check(issued && lookup.status === 'NOT_FOUND', 'the number is issued, and the transaction is forgotten');
  const row = await settled(guest, 'BLOCKED', { ask: origin });
  check(row.failure === 'issued_history_gone', `blocked as issued_history_gone (${row.failure ?? 'no code'})`);
  check(!row.issuedTxHash && !row.savedAt && letGo(row), 'never called saved, and its transaction is let go');
  check(row.tries.length === 1 && row.tries[0].outcome === 'expired_unseen', `its attempt ends as expired_unseen (${row.tries[0].outcome})`);
  check((await ledgerCalls()).sends - sends === 1, 'it was sent once');

  const next = await newGuest({ pilot: true });
  await request(next, origin);
  await savedOnce(next, {}, { ask: origin });
  Object.assign(facts, { failure: row.failure, attempt: row.tries[0].outcome, turnFreeAfterwards: true });
  await freshStandIn();
}

// ---------------------------------------------------------------- 9. The migration, what is public, what is logged

const MIGRATION = '20261227210000_pass_nft';
/** The migration waits 3 seconds for its lock. Around that, the tool itself has to start and to end. */
const GIVES_UP = { from: 3000, to: 20_000 };
/** What PostgreSQL says when a lock_timeout has passed: its code, or its sentence. The migration tool prints both. */
const LOCK_TIMEOUT = /\b55P03\b|canceling statement due to lock timeout/;

/**
 * On the one empty database that outside.mjs made for this run, and that it drops when the run has ended, and on a copy
 * of the schema folder that this scenario makes and removes again.
 */
async function migrationBesideTheDoor(facts) {
  const folder = scratch.folder('migration');
  try {
    const name = scratch.database('migration');
    const address = new URL(env.DATABASE_URL);
    address.pathname = `/${name}`;
    const client = new PrismaClient({ datasourceUrl: address.href, log: [] });
    try {
      await migrateBesideTheDoor(facts, { folder, address, client });
    } finally {
      await client.$disconnect();
      scratch.remove(name); // off the list; nothing is dropped here
    }
  } finally {
    scratch.remove(folder);
  }
}

async function migrateBesideTheDoor(facts, { folder, address, client }) {
  const migrations = join(folder, 'migrations');
  const aside = join(folder, 'aside');
  /** Its exit code and its words. They name the database, so they are looked at here and never printed. */
  const migrate = (...words) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', ...words, '--schema', join(folder, 'schema.prisma')], {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, DATABASE_URL: address.href, DIRECT_URL: address.href },
      });
      let said = '';
      for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => (said += text));
      child.once('error', () => resolve({ code: 'not started', said }));
      child.once('close', (code) => resolve({ code, said }));
    });
  const succeeds = async (what, ...words) => {
    const { code } = await migrate(...words);
    check(code === 0, `${what} (exit ${code})`);
  };
  const count = async (query) => (await query)[0].found;

  cpSync(join(ROOT, 'prisma'), folder, { recursive: true });
  check(readdirSync(migrations).filter((one) => /^\d{14}_/.test(one)).sort().at(-1) === MIGRATION, 'it is the newest migration');
  renameSync(join(migrations, MIGRATION), aside);
  await succeeds('everything before it is applied', 'deploy');
  renameSync(aside, join(migrations, MIGRATION));

  // A check-in that has not committed yet holds this lock.
  const { value: gaveUp, ms } = await whileOpen(
    (tx) => tx.$executeRaw`LOCK TABLE "TicketAdmission" IN ROW EXCLUSIVE MODE`,
    () => timed(() => migrate('deploy')),
    client
  );
  check(gaveUp.code !== 0 && LOCK_TIMEOUT.test(gaveUp.said), `beside an open check-in it ends with PostgreSQL's lock timeout, and with no other error (exit ${gaveUp.code})`);
  check(ms >= GIVES_UP.from && ms <= GIVES_UP.to, `after its 3 seconds and not much later (${ms} ms)`);
  const left = await count(client.$queryRaw`
    SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'TicketNft%')::int
         + (SELECT count(*) FROM pg_type WHERE typname LIKE 'TicketNft%')::int
         + (SELECT count(*) FROM pg_proc WHERE proname LIKE 'TicketNft%')::int AS "found"`);
  check(left === 0, `and leaves no table, type or function behind (${left})`);

  await succeeds('it is marked as rolled back', 'resolve', '--rolled-back', MIGRATION);
  await succeeds('and applied when the door is idle', 'deploy');
  const keys = await count(client.$queryRaw`
    SELECT count(*)::int AS "found" FROM pg_constraint
    WHERE contype = 'f' AND conname LIKE 'TicketNft%' AND confupdtype = 'a' AND confdeltype = 'a'`);
  check(keys === 3, `three foreign keys, none of which cascades (${keys})`);
  const [index] = await client.$queryRaw`SELECT indexdef AS "text" FROM pg_indexes WHERE indexname = 'TicketNftMint_one_live_tx'`;
  check(index.text.endsWith('WHERE (("txHash" IS NOT NULL) AND ("issuedAt" IS NULL))'), 'one live transaction per issuer, whatever the status');
  const triggers = await count(client.$queryRaw`
    SELECT count(*)::int AS "found" FROM pg_trigger WHERE tgname = 'TicketNftAttempt_immutable' AND tgenabled = 'O'`);
  check(triggers === 1, `the rule that keeps an attempt as it was written is on (${triggers})`);
  Object.assign(facts, { gaveUpAfterMs: ms, because: 'lock timeout (55P03)', leftBehind: left, foreignKeys: keys });
}

async function publicMetadata(facts) {
  const guest = await newGuest({ pilot: true });
  await standIn.fault('hold');
  await request(guest);
  const number = Number((await mintOf(guest)).tokenNumber);
  const early = await metadata(env.PASS_NFT_COLLECTION, number);
  refused(early, 404, 'not_found', 'metadata before it is saved');
  check(early.cache === 'private, no-store', 'and that answer is not cached');
  await standIn.fault('clear');
  await savedOnce(guest, {});
  refused(await metadata('another-collection', number), 404, 'not_found', 'metadata of another collection');
  const { status, cache, body } = await metadata(env.PASS_NFT_COLLECTION, number);
  const event = samples[0].name;
  check(status === 200 && cache === 'public, max-age=60', 'public metadata once saved');
  const expected = {
    name: `${event} keepsake #${number} (simulation)`,
    description: `Simulation. Not on any blockchain. A keepsake of an evening at ${event}. It grants no admission, re-entry, payment or perk.`,
    image: `${rig.web}/pass-nft/after-hours-midnight-vinyl.png`,
    attributes: [
      { trait_type: 'Event', value: event },
      { trait_type: 'Artwork', value: 'Midnight Vinyl' },
      { trait_type: 'Ledger', value: 'Simulation (no blockchain)' },
      { display_type: 'number', trait_type: 'Edition', value: number },
    ],
  };
  check(isDeepStrictEqual(body, expected), 'exactly the allowed fields, marked as a simulation');
  facts.fields = Object.keys(body);
}

const sizeOf = (file) => (existsSync(file) ? statSync(file).size : 0);
/** What was written to a log after its first `from` bytes: by default, by this run. A file that is shorter is a new one. */
function textSince(file, from = logSizes[file] ?? 0) {
  if (!existsSync(file)) return '';
  const bytes = readFileSync(file);
  return bytes.subarray(bytes.length < from ? 0 : from).toString('utf8');
}
const began = new Date();
const logSizes = Object.fromEntries([API_LOG, EXTRA_API_LOG, STAND_IN_LOG].map((file) => [file, sizeOf(file)]));

/** What the line of any request holds, whatever the request is about. The numbers in these are small and mean nothing here. */
const OF_ANY_REQUEST = new Set(['id', 'headers', 'remotePort', 'statusCode', 'responseTime']);
/** Every value in a parsed log line, however deep, except those and the logger's own fields. */
const valuesIn = (value) =>
  value !== null && typeof value === 'object'
    ? Object.entries(value).flatMap(([name, one]) => (OF_ANY_REQUEST.has(name) ? [] : valuesIn(one)))
    : [String(value)];

const LOGGERS_OWN = new Set(['level', 'time', 'pid', 'hostname']);
/** The lines that hold a JSON object, each as { text, values }. Every other line is searched as text only. */
const jsonLines = (text) =>
  text.split('\n').flatMap((line) => {
    const start = line.indexOf('{');
    if (start < 0) return [];
    try {
      const entries = Object.entries(JSON.parse(line.slice(start))).filter(([name]) => !LOGGERS_OWN.has(name));
      return [{ text: line, values: valuesIn(Object.fromEntries(entries)) }];
    } catch {
      return [];
    }
  });

async function nothingPrivateInTheLogs(facts) {
  const logs = [API_LOG, EXTRA_API_LOG];
  const { origin, collection } = await startStage();
  const from = logs.map(sizeOf);
  // The usual edition numbers are small and could be anything in a log. The next number is one above the highest, so one
  // request gets a long one by hand, and the save after it has a number that is as easy to find as a name, wherever it
  // stands and whatever is around it. The one changed by hand is never saved: it waits while another request has the
  // issuer's turn, and it is denied before anything is reserved for it.
  const [first, denied, guest] = [await newGuest({ pilot: true }), await newGuest(), await newGuest()];
  await standIn.fault('hold');
  await request(first, origin);
  await pilot.set(denied);
  await request(denied, origin);
  await decide(denied, 'DENY');
  await standIn.fault('clear');
  await settled(first, 'SAVED', { ask: origin });
  const never = await settled(denied, 'FAILED', { ask: origin });
  check(never.failure === 'admission_denied' && never.tries.length === 0 && letGo(never) && !never.issuedTxHash && !never.savedAt,
    'the request that gets the long number was never saved, and never had a transaction');
  const highest = 3_000_000_000 + randomInt(1_000_000_000);
  await db.ticketNftMint.update({ where: { id: never.id }, data: { tokenNumber: BigInt(highest) } });
  for (const number of [highest, highest + 1]) keep('long edition number', String(number));

  // Every call below carries a mark of this run in a header, and a server's line about a call holds its headers. So the
  // lines of exactly these calls can be counted, and with fewer lines than calls this scenario fails.
  const mark = randomBytes(16).toString('hex');
  const sent = logs.map(() => 0);
  const marked = (at) => {
    sent[at] += 1;
    return { headers: { 'Content-Type': 'application/json', 'x-nft-log-check': mark } };
  };
  const withMark = (lines) => lines.filter(({ text }) => text.includes(mark)).length;
  const [atTheRig, atTheStage] = [0, 1]; // as in `logs`

  await pilot.set(guest);
  const signed = await proof(guest, { origin, options: marked(atTheStage) });
  bodyOf(await nft(guest, 'request', signed, origin, marked(atTheStage)), 'request');
  const { tokenNumber } = await savedOnce(guest, {}, { ask: origin });
  check(Number(tokenNumber) === highest + 1, 'the save after it has a number that nothing else has');
  bodyOf(await nft(guest, 'status', {}, origin, marked(atTheStage)), 'status');
  bodyOf(await nft(guest, 'status', {}, rig.web, marked(atTheRig)), 'status from the rig\'s own API');
  check((await metadata(collection, highest + 1, origin, marked(atTheStage))).status === 200, 'its metadata is read once from the API that has it');
  check((await metadata(env.PASS_NFT_COLLECTION, highest + 1, rig.web, marked(atTheRig))).status === 404, 'and asked for once at the other');
  await until(
    'both servers have written a line for each of these calls',
    () => logs.every((file, i) => withMark(jsonLines(textSince(file, from[i]))) >= sent[i]),
    { timeoutMs: 10_000 }
  );

  const since = { gte: began };
  const mints = await db.ticketNftMint.findMany({ where: { createdAt: since } });
  const attempts = await db.ticketNftAttempt.findMany({ where: { createdAt: since } });
  const challenges = await db.ticketNftChallenge.findMany({ where: { createdAt: since } });
  for (const { txHash, unsignedXdr } of attempts) {
    keep('transaction hash', txHash);
    keep('transaction', unsignedXdr);
  }
  for (const { txHash } of challenges) keep('transaction hash', txHash);
  // A name, an email or an address cut in two is still one. The words every address of this run shares are left out.
  for (const kind of ['name', 'email', 'address']) {
    for (const value of [...(privateValues.get(kind) ?? [])]) {
      const text = value.replace('@inbox.test', '').replace(/^nft-/, '');
      const middle = Math.ceil(text.length / 2);
      for (const half of [text.slice(0, middle), text.slice(middle)]) keep(`half ${kind}`, half.trim());
    }
  }

  const rows = await db.ticketNftLog.findMany({ where: { at: since } });
  check(rows.length > 0 && existsSync(API_LOG), 'there are log rows and a server log of this run');
  const details = new Set(rows.flatMap(({ detail }) => Object.keys(detail ?? {})));
  check([...details].every((name) => ['eventId', 'guestId', 'failure'].includes(name)), 'the NFT log table keeps ids and codes only');
  const texts = {
    'the NFT log table': JSON.stringify(rows.map(({ code, detail }) => [code, detail])),
    'the server output': `${textSince(API_LOG)}\n${textSince(EXTRA_API_LOG)}`,
    'the stand-in\'s output': `${earlierStandInLog}\n${textSince(STAND_IN_LOG)}`,
  };
  // Every private value in the raw text, whether a line is JSON or not and whatever stands around the value.
  for (const [where, text] of Object.entries(texts)) {
    for (const [kind, values] of privateValues) {
      const found = [...values].filter((value) => text.includes(value)).length;
      check(found === 0, `${where} holds no ${kind} of this run (${found} found)`);
    }
    check(!/"(token_?number|edition_?number|number)":/i.test(text), `${where} has no field for an edition number`);
  }
  // The small numbers of the other scenarios are looked for as whole values, in the lines that are about an NFT.
  const numbers = new Set(mints.map((mint) => String(mint.tokenNumber)));
  const lines = jsonLines(texts['the server output']);
  const aboutNfts = lines.filter(({ text }) => /nft/i.test(text));
  // Neither search ran on nothing: each marked call has its line in the text above and among these lines.
  const expected = sent.reduce((sum, one) => sum + one);
  check(withMark(aboutNfts) >= expected, `the lines about an NFT hold at least one for each marked call (${withMark(aboutNfts)} of ${expected})`);
  check(!aboutNfts.flatMap(({ values }) => values).some((value) => numbers.has(value)), 'no line about an NFT names an edition number');
  Object.assign(facts, {
    logRows: rows.length,
    serverLines: texts['the server output'].split('\n').filter(Boolean).length,
    serverLinesInJson: lines.length,
    serverLinesAboutNfts: aboutNfts.length,
    markedCalls: expected,
    linesOfMarkedCalls: withMark(aboutNfts),
    editionNumbers: numbers.size,
    valuesLookedFor: Object.fromEntries([...privateValues].map(([kind, values]) => [kind, values.size])),
  });
}

// ---------------------------------------------------------------- the run

/** In this order. `seconds` is what we expect, not a limit. The database, the pilot and the stand-in are shared, so never in parallel. */
const SCENARIOS = [
  // On the rig's own API.
  { name: 'Without a pilot row, check-in and keepsake work as before, with the stand-in offline', seconds: 5, run: doorWithoutThePilot },
  { name: 'Before admission nothing can be asked or changed', seconds: 3, run: beforeAdmission },
  { name: 'Another guest, another event\'s edition and the entry code are refused', seconds: 5, run: someoneElse },
  { name: 'A check-in on HOLD cannot make a request, and the guest is not told why', seconds: 3, run: disputeOnHold },
  { name: 'An admission without its stored keepsake leaves the NFT unavailable and reports the mismatch', seconds: 4, run: keepsakeMissing },
  { name: 'Another design cannot be saved', seconds: 3, run: anotherDesign },
  { name: 'One pilot guest only, by the server and by the database', seconds: 6, run: onePilot },
  { name: 'Metadata is public only once saved, with exactly the allowed fields', seconds: 5, run: publicMetadata },
  { name: 'The guest\'s reply is lost: the same proof gives the same request, number and transaction', seconds: 7, run: guestReplyLost },
  { name: 'Two guests in close succession get consecutive numbers', seconds: 8, run: closeSuccession },
  { name: 'A proof that runs out while the request waits is refused, and nothing is made', seconds: 11, run: proofExpires },
  { name: 'A request that fails after its proof was checked leaves the proof unused', seconds: 5, run: rolledBack },
  { name: 'A changed picture makes no request; with the recorded one back, the same proof is accepted', seconds: 6, run: changedPicture },
  { name: 'The database refuses any change to an attempt but its outcome', seconds: 5, run: attemptWrittenOnce },
  { name: 'Two doors beside an open NFT transaction, with the ledger away: as fast as when idle', seconds: 14, run: doorsBesideOpenTransactions },
  { name: 'Three failures on the ledger: failed, and stub, exported souvenir and picture are the same', seconds: 35, run: failsThreeTimes },
  { name: 'DENY while a transaction is on its way: nothing more is sent, and it ends saved', seconds: 13, run: deniedWhileOnItsWay },
  { name: 'A send that arrives late is the same transaction, sent twice and applied once', seconds: 14, run: lateSend },
  { name: 'A send that never arrived expires: a second transaction for the same number, one token', seconds: 10, run: neverArrived },
  { name: 'A refused send stays pending, then is rebuilt and saved', seconds: 16, run: refusedSend },
  // With a second API on the pilot collection.
  { name: 'What one save leaves behind, read again by another process', seconds: 10, run: whatOneSaveLeaves },
  { name: 'Two tabs and a second API with one wallet, then a restart: one mint', seconds: 13, run: sameWallet },
  { name: 'Two tabs with two valid proofs for two wallets: one wins, the other is refused', seconds: 8, run: differentWallets },
  { name: 'Two guests race for one number on two processes: two numbers, nothing out of step', seconds: 8, run: raceForOneNumber },
  { name: 'Lease takeover: a paused worker comes back late and changes nothing', seconds: 42, run: takeover },
  { name: 'PASS_NFT off at the server: no route, and the door and the wallet work', seconds: 10, run: switchedOffAtTheServer },
  { name: 'Smoke check only: sign-in and gift settings answer the same with the feature on and off', seconds: 3, run: smokeCheck },
  { name: 'The ledger\'s reply is lost: saved by the sweep alone, one token', seconds: 20, run: savedByTheSweepAlone },
  { name: 'A collection with another issuer switches the feature off', seconds: 9, run: wrongIssuer },
  // With a second API on a collection of its own, which these leave whole.
  { name: 'A remembered device is told two things, asks no ledger and changes nothing', seconds: 18, run: rememberedDevice },
  { name: 'Moved away before the server looked: moved, not saved', seconds: 5, run: movedAtOnce },
  { name: 'Owned without a transaction of ours: blocked, never saved', seconds: 5, run: issuedWithoutProof },
  { name: 'Waiting for the turn: HOLD reserves nothing, HONOR goes on, DENY ends it', seconds: 14, run: waitingForTheTurn },
  { name: 'A lookup that answers FAILED about another transaction changes nothing', seconds: 5, run: (facts) => wrongTransaction(facts, 'FAILED') },
  { name: 'A lookup that answers SUCCESS about another transaction changes nothing', seconds: 5, run: (facts) => wrongTransaction(facts, 'SUCCESS') },
  { name: 'A late worker\'s write is refused once its lease ran out or was taken over', seconds: 9, run: lateWriteRefused },
  { name: 'A HOLD, the pilot switched off or a lease nearly over, each committed while the last gate waits for its lock, stops the send', seconds: 55, run: lastGate },
  { name: 'A DENY committed while the last gate waits for its lock stops the send', seconds: 16, run: lastGateDenied },
  { name: 'The ledger\'s clock 1000 seconds ahead: valid for 90 seconds on that clock, and saved', seconds: 5, run: clockFarAhead },
  // Each with a second API on a collection of its own.
  { name: 'Two doors under a full guest queue and a flood of metadata reads: usual speed', seconds: 40, run: doorsUnderLoad },
  { name: 'An API started while the ledger is away sends nothing until it is back', seconds: 20, run: startedWhileAway },
  { name: 'Read 50 seconds late, a save keeps its own ledger and time', seconds: 14, run: readLate },
  { name: 'Killed after a send that was lost: the stored transaction is sent after a restart', seconds: 18, run: killedAfterADroppedSend },
  { name: 'Killed between the reservation and the send: the restart sends the stored bytes once', seconds: 50, run: killedBeforeTheSend },
  { name: 'A deployment retired while a reservation is prepared: nothing is reserved or sent', seconds: 11, run: retiredWhilePreparing },
  { name: 'A token that names another address: blocked, never saved', seconds: 10, run: uriMismatch },
  { name: 'A stranger\'s mint: a suspended request keeps the turn until its transaction lands', seconds: 48, run: (facts) => strangersMint(facts, true) },
  { name: 'A stranger\'s mint: a suspended request keeps the turn until its transaction is dead', seconds: 48, run: (facts) => strangersMint(facts, false) },
  { name: 'A latest valid time shortened by hand: blocked, and the turn is kept until the real one', seconds: 50, run: shortenedTime },
  { name: 'An attempt record changed by hand: blocked, never saved, and the turn is kept until a person puts it right', seconds: 50, run: tamperedAttempt },
  { name: 'The open request of an unnamed deployment ends suspended by reading only', seconds: 48, run: unnamedDeployment },
  { name: 'An unnamed deployment: landed is recorded, never reserved is let go, both suspended', seconds: 38, run: unnamedLandedOrNever },
  { name: 'Reconcile mode with the feature off resolves what was sent and sends nothing', seconds: 70, run: reconcileMode },
  // These empty the stand-in or shorten its memory, so they come last.
  { name: 'A realistic network reset: saved is lost, unfinished is suspended, nothing new', seconds: 32, run: networkReset },
  { name: 'Landed, then forgotten by the node: blocked, never saved, and the turn is free', seconds: 18, run: landedThenForgotten },
  { name: 'The migration beside an open check-in gives up after 3 seconds and leaves nothing', seconds: 25, run: migrationBesideTheDoor },
  { name: 'None of this run\'s private values is in a log', seconds: 20, run: nothingPrivateInTheLogs },
];

async function prepare() {
  check(!!env.PASS_NFT_ARTWORK_SHA256, 'the public picture is recorded (first: node scripts/pass-nft/outside.mjs run paint)');
  check((await publishedPicture()) === env.PASS_NFT_ARTWORK_SHA256, 'the published picture is the recorded one (first: node scripts/pass-nft/outside.mjs run paint)');
  await standIn.health().catch(() => {
    throw new Error('The stand-in ledger does not answer. inside.mjs starts it before this script (scripts/pass-nft/README.md)');
  });
  await standIn.fault('clear');
  await deployPilotCollection();
  const recorded = await db.ticketNftDeployment.findFirst({ where: { collection: env.PASS_NFT_COLLECTION } });
  check(
    !recorded || recorded.state === 'ACTIVE',
    `the pilot deployment is recorded as ${recorded?.state} in this rig's database, which is for ever: see "Start over" in scripts/pass-nft/README.md`
  );
  await clearPilot(); // left over when an earlier run was cut short
  await freeTheTurn(); // the same
  owner = await host(ownerKey);
  pilot = pilotSwitch(owner);
  evening = await newEvent();
}

const book = checkBook({
  after: () => standIn.fault('clear'),
  // Whatever a failed scenario left behind must not fail the ones after it.
  afterFailure: async () => {
    shared = null;
    await closeSecond().catch(() => {});
    await clearPilot(); // when this is not the rig's own database, the whole run stops here
    await freeTheTurn().catch(() => console.log('NOTE · an unfinished request still holds the issuer\'s turn'));
  },
});

async function cleanUp() {
  await standIn.fault('clear').catch(() => {});
  await pilot?.set(null).catch(() => {});
  for (const ticket of tickets) await ticket.release().catch(() => console.log('NOTE · one test event could not be closed'));
  try {
    await closeSecond();
    // The stand-in as the next proof needs it: real time, everything remembered, and only the pilot collection.
    const free = await freeTheTurn().then(() => true, () => false);
    if (free) await freshStandIn();
    else console.log('NOTE · an unfinished request still holds the issuer\'s turn, so the stand-in was not renewed');
  } finally {
    await closeSecond();
    await holder.$disconnect();
    if (scratch.left().length) console.log(`NOTE · made by this run and not removed: ${scratch.left().map((one) => one.split('/').at(-1)).join(', ')}`);
  }
}

async function main() {
  const chosen = chosenFrom(SCENARIOS);
  if (!chosen) return;
  firstCheck();
  try {
    await underWatch(() =>
      noLegacyChanges(async () => {
        await requireOwnDatabase(env.DATABASE_URL); // before anything is changed, and before there is anything to clean up
        try {
          await prepare();
          for (const one of chosen) await book.scenario(one);
        } finally {
          await cleanUp();
        }
      })
    );
  } catch (error) {
    stopped(error);
  }
  book.write(join(OUT, chosen.length === SCENARIOS.length ? 'checks.json' : 'checks-partial.json'));
}

await main().catch(stopped);
