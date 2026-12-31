// A judge's one way from this computer to Stellar Testnet, and a hard limit on what may be sent through it.
//
// The chain tool (chain/chain.mjs) and the app's server speak to Testnet only at an address http://127.0.0.1:<port>. The
// reviewed relay for that (reads-relay.mjs) listens on a socket file for a Linux sandbox, which a judge does not have.
// This one listens on 127.0.0.1 itself and keeps the properties that matter most:
//   - it passes only the transactions that this opening was made for (`intended`, below): for Testnet, from one of the
//     named accounts, signed with that account's key, and of the one kind that is named: one step of the setup, or one
//     function of one contract. Another program of this computer can reach the port, but it cannot use up the count with a
//     transaction of its own;
//   - a transaction is counted in a small file, the send record, and that file is on the disk BEFORE the transaction
//     leaves. The count is read from the file each time, so it holds across runs, and it never goes down here. When it
//     has reached the number that this opening allows, a new transaction is answered with an error and is not passed on;
//   - the fee that a transaction bids is written down with it. It is the most that the transaction can cost, whatever
//     the ledger charges in the end. A new one whose bid would take the sum of all bids above what this opening allows
//     is not passed on either;
//   - the faucet (Friendbot) is asked once in the life of a send record, for the one address that this opening names, and
//     that too is written down before it leaves.
//
// What is counted is transactions, not calls. The same signed bytes sent again cannot make a second transaction on the
// ledger, and the app's server does send them again when it goes on with a mint whose outcome it has not found yet. So
// where an opening says so (`mayRepeat`), bytes that are in the record already pass without using a place, at most 20
// times more each, so that a loop ends. The setup sends each of its transactions once, and in its openings nothing that is
// in the record leaves again. It could be anybody who sends it: a signed transaction is public once it was sent. The
// record holds for each transaction the SHA-256 of what was sent, the time of the first send, how often it was sent and
// the fee it bids, in stroops:
//   {"version":1,"friendbot":true,"sent":[{"sha256":"<64 hex>","first":"2026-01-01T00:00:00.000Z","times":1,"bidStroops":200}]}
// An entry without its bid is out of form. No setup of this kind had been made on any machine when the bid was added, so
// there is no older record to carry over. It never holds the bytes or a part of them. (What is hashed is the call's
// parameters exactly as they are passed on. A transaction has only one spelling that is passed on, see intendedSend.)
//
// Two processes may have the same record open. Each of them reads, counts and writes it while it holds a second file
// beside it (lockOf), which can be made only once and is taken away right after, before anything leaves.
//
// What it passes on: one JSON-RPC call a request, of the methods that the reviewed relay passes in its send mode
// (SEND_MODE_METHODS), written out again from what was checked; and Friendbot's one request with a valid public key.
// Everything else is refused here. It goes to the two fixed hosts of Testnet over TLS, with the certificate and the name
// verified, and follows no redirect. Once an answer names another protocol than the one the setup was reviewed for,
// nothing passes any more.
//
// What it does not do. It prints and logs no body, no address, no header and no key; `counts` holds numbers and fixed
// words. It has no ticket, because neither the tool nor the server could carry one: while it is open, another program of
// this computer can ask the reads through it, as it could ask Testnet itself. Where repeats pass, it could send again what
// was already sent. It cannot take a place, add to the bids or use up the faucet's one request. A page in a browser cannot
// even read: a request that carries an origin, or another host than this address, is refused.
//
// It is used in two ways:
//   - judge-setup.mjs opens it inside its own process for the length of one step (openJudgeRelay);
//   - the launcher of the demo runs this file as a process of its own, between the app's server and Testnet:
//       KEEPSAKE_RELAY_PORT=<1024 to 65535> KEEPSAKE_RELAY_SEND_RECORD=<a file in .rig/keepsake-testnet, not the setup's>
//       KEEPSAKE_RELAY_MOST_SENDS=<1 to 50> KEEPSAKE_RELAY_ISSUER=<G...> KEEPSAKE_RELAY_COLLECTION=<C...>
//       KEEPSAKE_RELAY_MINTS_STROOPS=<1 to 1000000000> node scripts/pass-nft/judge-relay.mjs
//     It passes that issuer's calls of `mint` on that collection, and Friendbot is out of reach. The record has to be
//     there: a new one would give the whole allowance a second time. It prints one line once it listens, and ends with 0
//     on SIGTERM or SIGINT.
// Loading this file starts nothing and needs no loader for TypeScript.
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Address, Keypair, StrKey, Transaction, xdr } from '@stellar/stellar-sdk';
import { ROOT } from '../rig/lib/config.mjs';
import { networkIn } from './part-one-script.mjs';
import { LIMITS, SELF_NAMING, SEND_MODE_METHODS, TESTNET_FRIENDBOT, TESTNET_RPC, checkCall } from './reads-relay.mjs';
import { MOST_SETUP_SENDS, NETWORK_PASSPHRASE, PROTOCOL } from './setup-steps.mjs';

/** What /health calls this program, so that whoever asks can tell it from anything else on the port. */
export const RELAY_KIND = 'novapass-keepsake-testnet-relay';
/** The setup's own send record in the folder of the records. The mints are counted in another file beside it. */
export const SETUP_RECORD = 'sends.json';
/** The folder of a checkout that holds its send records. It holds no key. */
export const recordHomeOf = (root = ROOT) => join(root, '.rig', 'keepsake-testnet');
/** The most transactions that any opening may allow. The setup needs three; a demo's mints have a record of their own. */
const MOST_SENDS = 50;
/** How often one transaction may be sent again after its first time, in an opening that lets it be. */
export const MOST_REPEATS = 20;
const MOST_BID = 0xffff_ffff; // the envelope has 32 bits for its fee
const MOST_MINTS_STROOPS = 1_000_000_000; // what the program may be allowed for all keepsakes of one record: 100 XLM
const RECORD_BYTES = 16_384; // fifty transactions take less than half of it
/** Sizes and times of one request, the reviewed relay's. Friendbot answers when its transaction has closed. */
export const RELAY_LIMITS = Object.freeze({
  callBytes: LIMITS.callBytes, answerBytes: LIMITS.answerBytes, answerMs: LIMITS.answerMs, friendbotMs: 25_000,
});
const CONNECTIONS = 16; // at once
/** Friendbot's one request, exactly. Any other spelling of it is another path. */
const FRIENDBOT_REQUEST = /^\/friendbot\?addr=(G[A-Z2-7]{55})$/;

// ---------------------------------------------------------------- the folder and the send record

/**
 * Whether the folder is there. When it is, it has to be a real folder of this user's own that nobody else can open, and
 * no link; otherwise this throws. `what` names it in the sentence.
 */
export function checkPrivateFolder(folder, what) {
  const found = lstatSync(folder, { throwIfNoEntry: false });
  if (!found) return false;
  if (!found.isDirectory() || found.uid !== process.getuid() || (found.mode & 0o7777) !== 0o700) {
    throw new Error(`${what} is no real folder of this user's own with mode 700 (it is a link, another user's, or open to others)`);
  }
  return true;
}

const isText = (value, form) => typeof value === 'string' && form.test(value);
const isBid = (value) => Number.isSafeInteger(value) && value >= 1 && value <= MOST_BID;
/** One transaction in a send record: its hash, when it was first sent, how often it was sent, and the fee it bids. */
const isSent = (one) =>
  isText(one?.sha256, /^[0-9a-f]{64}$/) &&
  isText(one.first, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/) && !Number.isNaN(Date.parse(one.first)) &&
  Number.isSafeInteger(one.times) && one.times >= 1 && one.times <= 1 + MOST_REPEATS &&
  isBid(one.bidStroops);

/** What the recorded transactions can cost at most, all together. */
const bidsOf = (sent) => sent.reduce((sum, { bidStroops }) => sum + bidStroops, 0);

/** What a send record holds when there is nothing in it. */
const NOTHING_SENT = Object.freeze({ sends: 0, friendbot: false, sent: Object.freeze([]) });

/**
 * What a send record holds: { sends, friendbot, sent }. `sent` has one entry for each transaction, in the order of their
 * first sends, { sha256, first, times, bidStroops }, and `sends` is how many there are. A record that is not there yet
 * holds nothing. Anything out of form throws.
 */
export const readSendRecord = (file) => recordAt(file) ?? { ...NOTHING_SENT, sent: [] };

/** The same, but null when there is no such file. */
function recordAt(file) {
  let handle;
  try {
    handle = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); // a link is an error
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`The send record is a link or cannot be opened (${error.code})`);
  }
  try {
    const is = fstatSync(handle);
    if (!is.isFile() || is.uid !== process.getuid() || (is.mode & 0o7777) !== 0o600 || is.size > RECORD_BYTES) {
      throw new Error('The send record is no plain file of this user\'s own with mode 600');
    }
    let held = null;
    try {
      held = JSON.parse(readFileSync(handle, 'utf8'));
    } catch { /* said below, without the file's own words */ }
    const { version, friendbot, sent } = held ?? {};
    const right =
      version === 1 && typeof friendbot === 'boolean' && Array.isArray(sent) && sent.length <= MOST_SENDS && sent.every(isSent) &&
      new Set(sent.map(({ sha256 }) => sha256)).size === sent.length;
    if (!right) throw new Error('The send record is not in its form');
    return { sends: sent.length, friendbot, sent: sent.map(({ sha256, first, times, bidStroops }) => ({ sha256, first, times, bidStroops })) };
  } finally {
    closeSync(handle);
  }
}

/**
 * Puts the new record in the old one's place, whole and on the disk, with its folder's entry, before it returns. It is
 * written first under a name that nobody can have prepared, into a file that is made here or not at all, and that one
 * takes the record's name. When this fails, it is taken away again. One that a killed process left is never read, and
 * hinders nobody. (It is exported for its test alone.)
 */
export function writeSendRecord(file, { friendbot, sent }) {
  const synced = (handle, write) => {
    try {
      write?.(handle);
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
  };
  const next = `${file}.${randomBytes(16).toString('hex')}.next`;
  const opened = openSync(next, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    synced(opened, (handle) => writeFileSync(handle, `${JSON.stringify({ version: 1, friendbot, sent })}\n`));
    renameSync(next, file);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
  synced(openSync(dirname(file), constants.O_RDONLY));
}

/** The file beside a send record that is there while a process reads, counts and writes the record. */
export const lockOf = (sendRecord) => `${sendRecord}.lock`;

/**
 * Does `work` while this process alone holds the record's lock, and answers what it answers. When the lock is there
 * already it does nothing and answers `taken`.
 *
 * Making the file is what the system gives to one process only. `work` waits for nothing, so the lock is held for
 * moments, and it is gone before a transaction leaves. One that stays was left by a process that was killed in the
 * middle. Nothing here takes that away, however old it is and whether or not some process still runs: everything is
 * refused until a person removes the file. That loses no count, because what was being counted then had not left yet.
 */
function underLock(sendRecord, work, taken) {
  const lock = lockOf(sendRecord);
  try {
    closeSync(openSync(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600));
  } catch (error) {
    if (error.code === 'EEXIST') return taken;
    throw error;
  }
  try {
    return work();
  } finally {
    unlinkSync(lock);
  }
}

// ---------------------------------------------------------------- what an opening was made for

const isAccount = (value) => typeof value === 'string' && StrKey.isValidEd25519PublicKey(value);
const isContract = (value) => typeof value === 'string' && StrKey.isValidContract(value);

/** A copy of what the caller says that this opening is for (openJudgeRelay), or a throw when a part is missing or out of form. */
function intentionOf(given) {
  const { signers, friendbot, contract, call, step, mayRepeat } = given ?? {};
  const right =
    Array.isArray(signers) && signers.length > 0 && signers.every(isAccount) &&
    (friendbot === null || isAccount(friendbot)) &&
    (step === null
      ? isContract(contract) && isText(call, /^[A-Za-z0-9_]{1,32}$/)
      : typeof step === 'string' && Object.hasOwn(IS_STEP, step) && contract === null && call === null) &&
    typeof mayRepeat === 'boolean';
  if (!right) {
    throw new Error(
      'The relay has to be told whose transactions it may pass, of which step or to which contract and function, ' +
        'whether one may be sent again, and whom the faucet may fund'
    );
  }
  return { signers: [...signers], friendbot, contract, call, step, mayRepeat };
}

/** The operations of a transaction that are of this type and for its own source account, or null when one of them is not. */
function operationsOf(envelope, type) {
  const operations = envelope.v1().tx().operations();
  return operations.every((one) => !one.sourceAccount() && one.body().switch().name === type) ? operations : null;
}

/** What a transaction asks of the contracts' host when that is its one operation, and when it is of this kind; otherwise null. */
function onlyHostCall(envelope, kind) {
  const operations = operationsOf(envelope, 'invokeHostFunction');
  if (operations?.length !== 1) return null;
  const asked = operations[0].body().invokeHostFunctionOp();
  return asked.hostFunction().switch().name === kind ? asked : null;
}

/**
 * Whether a transaction has the form of a step of the setup, as the chain tool makes it (fundingOperations and operationFor
 * in chain/keyless.mjs, and what `inspect` there asks of them):
 *   fund     two operations, each the creation of an account;
 *   upload   one operation, the upload of a program, with no authorization;
 *   deploy   one operation, the creation of a contract with arguments, with one authorization.
 * Which accounts, which program and which contract they are is not asked here. The tool holds the bytes against its plan
 * before it signs, and nobody else has the key.
 */
const IS_STEP = Object.freeze({
  fund: (envelope) => operationsOf(envelope, 'createAccount')?.length === 2,
  upload: (envelope) => onlyHostCall(envelope, 'hostFunctionTypeUploadContractWasm')?.auth().length === 0,
  deploy: (envelope) => onlyHostCall(envelope, 'hostFunctionTypeCreateContractV2')?.auth().length === 1,
});

/** Whether a transaction does one thing only: it calls this function of this contract, for its own source account. */
function isOneCallOf(envelope, contract, call) {
  const invocation = onlyHostCall(envelope, 'hostFunctionTypeInvokeContract')?.hostFunction().invokeContract();
  if (!invocation) return false;
  return Address.fromScAddress(invocation.contractAddress()).toString() === contract && invocation.functionName().toString() === call;
}

/**
 * What the parameters of a send hold, when it is a transaction that this opening was made for: { sha256, bidStroops },
 * the hash of what would leave and the fee it bids. Otherwise null, and nothing says which part was wrong.
 *
 * The signature is asked over the hash that this transaction has on Testnet. So it proves the network too, and that the
 * holder of the account's key made exactly this transaction. There has to be one signature and no more, the envelope in
 * the one form that its bytes have, and no other parameter: otherwise somebody could take a transaction off the public
 * ledger, spell it anew and have it counted a second time. A transaction that wraps another one to raise its fee is not
 * taken: neither the tool nor the server makes one.
 */
function intendedSend(params, { signers, contract, call, step }) {
  try {
    const { transaction: text, ...others } = params;
    if (typeof text !== 'string' || Object.keys(others).length > 0) return null;
    const envelope = xdr.TransactionEnvelope.fromXDR(text, 'base64');
    if (envelope.toXDR('base64') !== text || envelope.switch().name !== 'envelopeTypeTx') return null;
    const transaction = new Transaction(envelope, NETWORK_PASSPHRASE);
    if (!signers.includes(transaction.source) || transaction.signatures.length !== 1) return null;
    const [signed] = transaction.signatures;
    const key = Keypair.fromPublicKey(transaction.source);
    if (!signed.hint().equals(key.signatureHint()) || !key.verify(transaction.hash(), signed.signature())) return null;
    if (!(step === null ? isOneCallOf(envelope, contract, call) : IS_STEP[step](envelope))) return null;
    const bidStroops = Number(transaction.fee);
    if (!isBid(bidStroops)) return null;
    return { sha256: createHash('sha256').update(JSON.stringify(params)).digest('hex'), bidStroops };
  } catch {
    return null; // no transaction at all
  }
}

// ---------------------------------------------------------------- one request in, one request out

/** A request's whole body; null when it is above `most` (the rest is dropped); undefined when the caller went away. */
const bodyOf = (request, most) =>
  new Promise((whole) => {
    let parts = [];
    let size = 0;
    request.on('data', (part) => {
      size += part.length;
      if (size > most) parts = [];
      else parts.push(part);
    });
    request.once('end', () => whole(size > most ? null : Buffer.concat(parts)));
    request.once('close', () => whole(undefined)); // after an end it changes nothing
  });

/**
 * Sends one request to one of the two hosts: a POST with `body`, or a GET with `query`. Answers { status, bytes }, and
 * rejects without a word of what was sent. While it has no outcome, the way to cancel it is in `out`. A redirect is a
 * status like any other: node's own request follows none.
 */
function forward({ target, tls, body = null, query = '', ms, mostBytes, out }) {
  return new Promise((answered, failed) => {
    const request = (tls ? https : http).request({
      host: target.host,
      port: target.port,
      path: `${target.path}${query}`,
      method: body === null ? 'GET' : 'POST',
      agent: false, // a connection of its own, and no shared agent that could have been given a proxy
      ...(tls ? { servername: target.host, rejectUnauthorized: true, minVersion: 'TLSv1.2' } : {}),
      headers: {
        ...SELF_NAMING, accept: 'application/json',
        ...(body === null ? {} : { 'content-type': 'application/json', 'content-length': body.length }),
      },
    });
    // Only the first outcome counts: a later error of a request that was given up says nothing.
    const settle = (tell, what) => {
      if (!out.delete(giveUp)) return;
      clearTimeout(clock);
      tell(what);
    };
    const giveUp = () => {
      settle(failed, new Error('no answer'));
      request.destroy();
    };
    const clock = setTimeout(giveUp, ms);
    out.add(giveUp);
    request.on('error', giveUp);
    request.once('response', (answer) => {
      const parts = [];
      let size = 0;
      answer.on('error', giveUp);
      answer.on('data', (part) => {
        size += part.length;
        if (size > mostBytes) return giveUp();
        parts.push(part);
      });
      answer.once('end', () => (answer.complete ? settle(answered, { status: answer.statusCode, bytes: Buffer.concat(parts) }) : giveUp()));
    });
    if (body === null) request.end();
    else request.end(body);
  });
}

/**
 * Whether an answer to getNetwork reports another protocol than the reviewed one. An answer that is an error reports
 * none, so it ends nothing. One with a result has to say it in the strict form that the reviewed relay asks (networkIn).
 */
function namesAnotherProtocol(bytes) {
  let hasResult = false;
  try {
    hasResult = JSON.parse(bytes.toString('utf8'))?.result !== undefined;
  } catch { /* no JSON: the caller will not take it for an answer either */ }
  return hasResult && networkIn(bytes).protocol !== String(PROTOCOL);
}

// ---------------------------------------------------------------- the relay

/**
 * Opens the relay on 127.0.0.1. What the caller gives:
 *   sendRecord       the whole path of the send record. It is made when the first thing is counted, in a private folder;
 *   recordMustBeThere  true: a record that is not there does not open the relay, and none is ever made. Either way, one
 *                    that was there and is gone lets nothing be sent;
 *   mostSends        how many transactions the record may hold in all, 0 to 50. A new one above it is not passed on. With 0
 *                    nothing at all is sent, no repeat either, and the record is not touched;
 *   mostBidStroops   the most that all transactions of the record together may bid as their fees, or null for no such
 *                    bound. A new one that would go above it is not passed on. A repeat adds nothing;
 *   intended         what this opening is for: { signers, friendbot, step, contract, call, mayRepeat }. A transaction is
 *                    passed on only when its source is one of the addresses in `signers`, which also signed it
 *                    (intendedSend), and when it is of the one kind that is named: with a `step`, 'fund', 'upload' or
 *                    'deploy', it has the form of that step of the setup (IS_STEP), and `contract` and `call` are null;
 *                    with `step` null it is the one call of the function `call` of `contract`. With `mayRepeat` true,
 *                    one that is in the record is passed on up to MOST_REPEATS times more; with false it is not passed
 *                    on again. Friendbot is asked only for the address `friendbot`, or for none when that is null. All
 *                    six have to be given, unless mostSends is 0. They are taken as they are at the opening;
 *   mayAskFriendbot  false: every request for Friendbot is refused. It is also refused when mostSends is 0;
 *   port             0 lets the system choose;
 *   rpc, friendbot, tls   the two hosts. With `tls` they can be nothing but Testnet's own; without it, which only the
 *                    tests use, nothing but this computer.
 * Answers { url, counts(), close() }. `counts()` gives { passed, refused, unanswered, sends, repeats, friendbot, why,
 * stopped }: what this opening passed on and had answered, refused, and passed on without an answer; the new transactions,
 * the repeats and Friendbot's request that it counted; the fixed words of its refusals; and whether another protocol
 * ended its passing.
 * `close()` ends the listener and every connection, and is safe to call twice.
 */
export async function openJudgeRelay({
  sendRecord, recordMustBeThere = false, mostSends = MOST_SETUP_SENDS, mostBidStroops = null, intended = null, mayAskFriendbot = true, port = 0,
  rpc = TESTNET_RPC, friendbot = TESTNET_FRIENDBOT, tls = true, limits = RELAY_LIMITS,
} = {}) {
  if (typeof sendRecord !== 'string' || !isAbsolute(sendRecord)) throw new Error('The relay needs the whole path of its send record');
  if (!Number.isSafeInteger(mostSends) || mostSends < 0 || mostSends > MOST_SENDS) {
    throw new Error(`The number of sends is a whole number from 0 to ${MOST_SENDS}`);
  }
  if (mostBidStroops !== null && !(Number.isSafeInteger(mostBidStroops) && mostBidStroops >= 0)) {
    throw new Error('The most that the transactions may bid is a whole number of stroops, or null');
  }
  if (typeof recordMustBeThere !== 'boolean') throw new Error('Whether the send record must be there is true or false');
  const isHost = (given, fixed) => given.host === fixed.host && given.port === fixed.port && given.path === fixed.path;
  const right = tls
    ? isHost(rpc, TESTNET_RPC) && isHost(friendbot, TESTNET_FRIENDBOT)
    : [rpc, friendbot].every(({ host }) => host === '127.0.0.1');
  if (!right) throw new Error('The relay speaks to Stellar Testnet\'s two hosts over TLS and to nothing else');
  const purpose = mostSends > 0 ? intentionOf(intended) : null;
  if (mostSends > 0 && !checkPrivateFolder(dirname(sendRecord), 'The folder of the send record')) {
    throw new Error('The folder of the send record is not there');
  }
  if (mostSends > 0 && lstatSync(lockOf(sendRecord), { throwIfNoEntry: false })) {
    throw new Error(
      `The send record is locked by the file ${basename(lockOf(sendRecord))} beside it. Another relay is counting at this moment, or one was ` +
        'killed while it did. When no relay of this checkout runs, remove that file by hand'
    );
  }
  // What this opening knows of the record, or null as long as there is none. A file that says less later was put back, and
  // one that is gone was removed: nothing is sent then.
  let known = recordAt(sendRecord);
  if (!known && recordMustBeThere) throw new Error('The send record is not there, and no new count is begun in its place');

  const counts = { passed: 0, refused: 0, unanswered: 0, sends: 0, repeats: 0, friendbot: 0 };
  const why = new Set();
  const out = new Set(); // the requests to the two hosts that have no outcome yet
  let stopped = false; // an answer named another protocol

  /** The record as it is now, or null when it is not the known one with nothing or something more. */
  const readAgain = () => {
    const now = recordAt(sendRecord);
    if (!known) return now ?? NOTHING_SENT;
    if (!now) return null;
    const holdsAll = known.sent.every(({ sha256, times }, at) => now.sent[at]?.sha256 === sha256 && now.sent[at].times >= times);
    return holdsAll && (now.friendbot || !known.friendbot) ? now : null;
  };
  const keep = ({ friendbot: asked, sent }) => {
    writeSendRecord(sendRecord, { friendbot: asked, sent });
    known = { friendbot: asked, sent };
    return null;
  };

  // Each of the two answers null when the thing is counted, on the disk, and may leave; otherwise the word for its
  // refusal. Nothing in them waits, and each is done under the record's lock (counted). So two requests at once are
  // counted one after the other, in this process and across processes.
  /** `sha256` is that of the transaction as it would leave. A new one takes a place and adds its bid, a recorded one does not. */
  const countSend = ({ sha256, bidStroops }) => {
    const now = readAgain();
    if (!now) return 'send_record_changed';
    const before = now.sent.find((one) => one.sha256 === sha256);
    if (before && !purpose.mayRepeat) return 'repeat_not_allowed';
    if (!before && now.sends >= mostSends) return 'send_budget_spent';
    if (!before && mostBidStroops !== null && bidsOf(now.sent) + bidStroops > mostBidStroops) return 'bid_budget_spent';
    if (before && before.times > MOST_REPEATS) return 'repeats_spent';
    const sent = before
      ? now.sent.map((one) => (one === before ? { ...one, times: one.times + 1 } : one))
      : [...now.sent, { sha256, first: new Date().toISOString(), times: 1, bidStroops }];
    keep({ ...now, sent });
    counts[before ? 'repeats' : 'sends'] += 1;
    return null;
  };
  const countFriendbot = () => {
    const now = readAgain();
    if (!now) return 'send_record_changed';
    if (now.friendbot) return 'friendbot_asked_already';
    return keep({ ...now, friendbot: true });
  };
  const counted = (count) => {
    try {
      return underLock(sendRecord, count, 'send_record_locked');
    } catch {
      return 'send_record_failed'; // the error's own words can name a path
    }
  };
  // What is not of this opening is refused before the record or its lock is touched.
  const wordForSend = (params) => {
    if (mostSends === 0) return 'send_budget_spent';
    const send = intendedSend(params, purpose);
    return send ? counted(() => countSend(send)) : 'not_an_intended_transaction';
  };
  const wordForFriendbot = (address) => {
    if (!mayAskFriendbot || mostSends === 0 || purpose.friendbot === null) return 'friendbot_not_in_this_run';
    return address === purpose.friendbot ? counted(countFriendbot) : 'friendbot_for_another_address';
  };

  const handle = async (request, response) => {
    request.on('error', () => {}); // a caller that goes away in the middle
    response.on('error', () => {});
    const reply = (status, bytes) => {
      if (response.destroyed || response.headersSent) return;
      response.writeHead(status, { 'content-type': 'application/json', 'content-length': bytes.length, connection: 'close' });
      response.end(bytes);
    };
    /** An error in the form of the protocol that the callers speak, with a fixed word and nothing of the request. */
    const replyError = (status, word, id = null) =>
      reply(status, Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: `keepsake relay: ${word}` } })));
    const refuse = (status, word, id) => {
      counts.refused += 1;
      why.add(word);
      replyError(status, word, id);
    };

    const { method, url, headers } = request;
    if (headers.host !== `127.0.0.1:${server.address()?.port}` || headers.origin !== undefined) return refuse(403, 'not_a_program_of_this_computer');
    if (stopped) return refuse(503, 'another_protocol');
    if (method === 'GET' && url === '/health') {
      let now;
      try {
        now = readAgain();
      } catch {
        return refuse(500, 'send_record_failed');
      }
      if (!now) return refuse(500, 'send_record_changed');
      const sends = { used: now.sends, most: mostSends };
      const bids = { used: bidsOf(now.sent), most: mostBidStroops }; // in stroops
      return reply(200, Buffer.from(JSON.stringify({ ok: true, kind: RELAY_KIND, sends, bids })));
    }
    const isCall = method === 'POST' && url === '/';
    const [, address] = (method === 'GET' && FRIENDBOT_REQUEST.exec(url)) || [];
    if (!isCall && address === undefined) return refuse(404, 'path');

    const bytes = await bodyOf(request, limits.callBytes);
    if (bytes === undefined) return; // the caller is gone, and nothing was passed on
    if (bytes === null) return refuse(413, 'call_too_large');
    if (stopped) return refuse(503, 'another_protocol'); // asked again, now that the body has arrived

    let asked;
    let id = null;
    let name = null;
    if (isCall) {
      const one = checkCall(bytes, SEND_MODE_METHODS);
      if (one.refused) return refuse(400, one.refused);
      ({ id, method: name } = one.call);
      const body = Buffer.from(JSON.stringify(one.call)); // before it is counted: a call that cannot be written counts nothing
      if (name === 'sendTransaction') {
        const word = wordForSend(one.call.params);
        if (word) return refuse(200, word, id); // the answer of a JSON-RPC server that did not take the transaction
      }
      asked = { target: rpc, body, ms: limits.answerMs };
    } else {
      if (bytes.length > 0) return refuse(400, 'with_a_body');
      if (!StrKey.isValidEd25519PublicKey(address)) return refuse(400, 'not_a_public_key');
      const word = wordForFriendbot(address);
      if (word) return refuse(403, word);
      counts.friendbot += 1;
      asked = { target: friendbot, query: `?addr=${address}`, ms: limits.friendbotMs };
    }

    let answer = null;
    try {
      answer = await forward({ ...asked, tls, mostBytes: limits.answerBytes, out });
    } catch { /* no answer in time, cut off, or too large: said below in one word */ }
    // Anything but 200 is no answer of the RPC's. Friendbot's status goes back whatever it is: its word is no outcome.
    if (!answer || (isCall && answer.status !== 200)) {
      counts.unanswered += 1;
      return replyError(502, 'no_answer_from_testnet', id);
    }
    counts.passed += 1;
    if (name === 'getNetwork' && namesAnotherProtocol(answer.bytes)) stopped = true; // before the caller has the answer
    reply(answer.status, answer.bytes);
  };

  const server = http.createServer({ maxHeaderSize: 8192, headersTimeout: 10_000, requestTimeout: 20_000 }, (request, response) => {
    handle(request, response).catch(() => response.destroy());
  });
  server.maxConnections = CONNECTIONS;
  await new Promise((ready, failed) => server.once('error', failed).listen(port, '127.0.0.1', ready));

  let closing = null;
  const close = () => {
    closing ??= new Promise((done) => {
      for (const cancel of [...out]) cancel();
      server.close(() => done());
      server.closeAllConnections();
    });
    return closing;
  };
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    counts: () => ({ ...counts, why: [...why], stopped }),
    close,
  };
}

// ---------------------------------------------------------------- as a process of its own, between the server and Testnet

/**
 * What the program opens the relay with, made from its six settings, or what is wrong with them: { problem } with one
 * sentence, which names the setting and not its value, or the options of openJudgeRelay. All six are public values. The
 * record has to lie directly in the folder of this checkout's records and may not be the setup's own, whose count belongs
 * to the setup's three transactions. A path that is not whole counts from the checkout. (Another `root` is given only by
 * the test.)
 */
export function relayProgramSettings(env, root = ROOT) {
  const whole = (text, least, most) => {
    const number = /^[1-9]\d{0,9}$/.test(text ?? '') ? Number(text) : 0;
    return number >= least && number <= most ? number : null;
  };
  const port = whole(env.KEEPSAKE_RELAY_PORT, 1024, 65535);
  if (port === null) return { problem: 'KEEPSAKE_RELAY_PORT has to be a port from 1024 to 65535.' };
  const given = env.KEEPSAKE_RELAY_SEND_RECORD ?? '';
  const sendRecord = resolve(root, given);
  const name = basename(sendRecord);
  if (given === '' || dirname(sendRecord) !== recordHomeOf(root) || !/^[a-z0-9][a-z0-9-]*\.json$/.test(name)) {
    return { problem: 'KEEPSAKE_RELAY_SEND_RECORD has to be a .json file directly in .rig/keepsake-testnet of this checkout.' };
  }
  if (name === SETUP_RECORD) return { problem: `KEEPSAKE_RELAY_SEND_RECORD may not be ${SETUP_RECORD}, which counts the setup's own transactions.` };
  const mostSends = whole(env.KEEPSAKE_RELAY_MOST_SENDS, 1, MOST_SENDS);
  if (mostSends === null) return { problem: `KEEPSAKE_RELAY_MOST_SENDS has to be a whole number from 1 to ${MOST_SENDS}.` };
  const { KEEPSAKE_RELAY_ISSUER: issuer, KEEPSAKE_RELAY_COLLECTION: collection } = env;
  if (!isAccount(issuer)) return { problem: 'KEEPSAKE_RELAY_ISSUER has to be the address of the issuer\'s account (G...).' };
  if (!isContract(collection)) return { problem: 'KEEPSAKE_RELAY_COLLECTION has to be the address of the collection (C...).' };
  const mostBidStroops = whole(env.KEEPSAKE_RELAY_MINTS_STROOPS, 1, MOST_MINTS_STROOPS);
  if (mostBidStroops === null) return { problem: `KEEPSAKE_RELAY_MINTS_STROOPS has to be a whole number from 1 to ${MOST_MINTS_STROOPS}.` };
  return {
    port, sendRecord, recordMustBeThere: true, mostSends, mostBidStroops, mayAskFriendbot: false,
    intended: { signers: [issuer], friendbot: null, step: null, contract: collection, call: 'mint', mayRepeat: true },
  };
}

async function runAsProgram() {
  const stop = (sentence) => {
    console.error(`keepsake relay: ${sentence}`);
    process.exitCode = 1;
  };
  const { problem, ...settings } = relayProgramSettings(process.env);
  if (problem) return stop(problem);
  let relay;
  let used;
  try {
    ({ sends: used } = readSendRecord(settings.sendRecord));
    relay = await openJudgeRelay(settings);
  } catch (error) {
    return stop(error.code ? `it cannot listen on port ${settings.port} (${error.code}).` : `${error.message}.`);
  }
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => void relay.close().then(() => process.exit(0)));
  console.log(`keepsake relay on 127.0.0.1:${settings.port}: Stellar Testnet, ${used} of ${settings.mostSends} sends used`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await runAsProgram();
