// The only way from the sandbox to a ledger node, and it passes READS only, unless whoever opens it gives it a send
// record (the send mode, at the end of this text). It starts nothing by itself: first-contact.mjs opens it, outside
// the sandbox, for the length of one read-only first contact (README).
//
// A caller reaches it through one private socket file and can do one thing: make the calls of the run's script, each
// at its place and once. The script is worked out outside the sandbox (part-one-script.mjs) and says the exact text of
// each call. A call is one POST on a connection of its own, framed by its length, holding one JSON-RPC call whose
// method is one of the six that the chain tool's key-less half may call (chain/keyless.mjs, READS). It is written out
// again from what was checked, has to be the received text byte for byte and the script's text for this place, and is
// sent to ONE host on port 443, with the host's certificate and name verified against one named root file. The answer
// comes back unchanged. Of the caller's headers nothing is passed on: the names under which the library calls are
// written here (SELF_NAMING). Everything else is refused here and never leaves this machine:
//   a request without the run's ticket, which only the launcher and its own program inside the sandbox hold,
//   another method (sendTransaction among them), a batch, anything that is no single call, another path or verb,
//   another spelling of a right call, a right call at another place or while an earlier one is not finished,
//   any other framing, a second request on a connection, a call or an answer above its size.
// The first refusal, the first call that the node did not answer, and an answer that names another network than the
// script's stop the run: nothing passes after it. A first contact has no second attempt at anything.
// There is no other host: no option, argument or setting of the environment names one, a redirect is not followed,
// and a proxy or trust setting in the environment refuses the start. Friendbot is another host, so it is out of reach.
// The log has five words a line: time, phase, method, decision, outcome. Never an id, a parameter or an answer. A
// second log, when the caller gives one, holds the same lines and the digest and size of what was sent and heard.
//
// The send mode is the second way, for a longer run that writes to the ledger. It exists only when the relay is opened
// with `sends` in the place of a script. A call is then judged by a list (SEND_MODE_METHODS) and not by its place:
// reads in any order, several at once, and sendTransaction as many times as the send record allows. That record is a
// small file outside the sandbox which outlives the run. A send is written and synced there BEFORE it leaves, so it is
// spent whether or not an answer comes, and the next start goes on from what is counted. The number of sends can be
// lowered and never raised. What is said above holds here too, except the script, its order and the one call at a time.
// Friendbot is in reach only here, only when `sends` says so, and for one request in the life of a record.
import { X509Certificate, createHash, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, writeSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import tls from 'node:tls';
import { RIG_DIR } from '../rig/lib/config.mjs';
import { networkIn } from './part-one-script.mjs';
import { OFFSET } from './record.mjs';

/** The six reads, as in chain/keyless.mjs (READS). reads-relay.test.mjs compares the two lists. */
export const READ_METHODS = Object.freeze([
  'getHealth',
  'getNetwork',
  'getLatestLedger',
  'getLedgerEntries',
  'getTransaction',
  'simulateTransaction',
]);
/**
 * What the send mode passes: the reads that such a run needs, and the send. getLatestLedger is not among them: its
 * answer today carries a whole ledger, about 750 KB, and the node sets it no bound.
 */
export const SEND_MODE_METHODS = Object.freeze([
  'getHealth',
  'getNetwork',
  'getLedgerEntries',
  'getTransaction',
  'simulateTransaction',
  'sendTransaction',
]);
/** The one host. It is the RPC that the Testnet plan names; nothing on a command line or in the environment changes it. */
export const TESTNET_RPC = Object.freeze({ host: 'soroban-testnet.stellar.org', port: 443, path: '/' });
/** The second host, for one request in the life of a send record, and only when `sends` asks for it. As fixed as the first. */
export const TESTNET_FRIENDBOT = Object.freeze({ host: 'friendbot.stellar.org', port: 443, path: '/' });
/** The sandbox reaches the relay through this socket file and through nothing else. */
export const RPC_SOCKET_FILE = join(RIG_DIR, `pass-nft-rpc-${OFFSET}.sock`);
/** The one list of authorities for the real host: this system's root file. Which bytes it has to hold, the caller says. */
export const ROOTS_FILE = '/etc/ssl/certs/ca-certificates.crt';
const ROOTS_BYTES = 1024 * 1024;
export const LIMITS = Object.freeze({
  callBytes: 256 * 1024, // the largest call, the simulated upload, is about 22 KB
  answerBytes: 2 * 1024 * 1024,
  calls: 60, // an outer bound; the script's own length, ten, is what counts
  answerMs: 15_000,
  seconds: 300, // the relay closes itself after this, whoever forgot it
});
/** For a long run in the send mode. The relay uses it only when its caller gives it as `limits`. */
export const RUN_LIMITS = Object.freeze({
  ...LIMITS,
  calls: 2000,
  seconds: 1800,
  connections: 16, // at once
  friendbotMs: 25_000, // Friendbot answers when its transaction has closed, which can take longer than a read
});
const CONNECTIONS = 4; // at once, where the limits name no number
const FRIENDBOT_MS = 25_000; // where the limits name no time
const FRIENDBOT_ANSWER_BYTES = 256 * 1024;
/** The one request that is no call on "/", exactly. Any other spelling of it is refused as another verb or path is. */
const FRIENDBOT_REQUEST = /^\/friendbot\?addr=(G[A-Z2-7]{55})$/;

const MOST_SENDS = 20; // the largest number of sends that a record can begin with
const RECORD_BYTES = 64 * 1024;
const RECORD_FIRST = /^send-record 1 most ([1-9]\d?) friendbot ([01])$/;
const MOST_AGAIN = 20; // the most further passes of one send's bytes that an opening can allow
const RECORD_LINE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z (send|again|friendbot|lowered) (.+)$/;
const RECORD_SEND = /^([1-9]\d?) (sha256_[0-9a-f]{64}_bytes_[1-9]\d{0,8})$/;
const RECORD_AGAIN = /^([1-9]\d?) ([1-9]\d?)$/;
const RECORD_ADDRESS = /^G[A-Z2-7]{55}$/;
const RECORD_NUMBER = /^[1-9]\d?$/;

/** Settings that would send a request through a proxy or change whom this process trusts. With one of them, no start. */
const SETTINGS_REFUSED = [
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_USE_ENV_PROXY', 'NODE_OPTIONS',
  'NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'NODE_USE_SYSTEM_CA', 'OPENSSL_CONF',
];
/** The names a refused method may be logged under. Any other name is the caller's text and is logged as "other". */
const NAMED_IN_THE_LOG = new Set([...READ_METHODS, 'sendTransaction']);
/**
 * How the library names itself to the RPC, written here and sent with every call. What the caller says of itself is not
 * passed on, so it cannot carry anything out. The tests compare the three with the installed library and what it sends.
 */
export const SELF_NAMING = Object.freeze({
  'user-agent': 'axios/1.22.0',
  'x-client-name': 'js-stellar-sdk',
  'x-client-version': '14.6.1',
});
const MEMBERS = new Set(['jsonrpc', 'id', 'method', 'params']);
const HEX_32_BYTES = /^[0-9a-f]{64}$/; // a SHA-256, and the run's ticket
const digestOf = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * One call, or why it is refused. What is sent on is `call`, written out again from these four members, so the node
 * receives exactly what was checked here and nothing a second spelling of a member could hide. (Written out again, a
 * whole number beyond 2^53 in the parameters would lose digits. The relay then finds another text and refuses it.)
 * `methods` is the list that the method has to be on: the six reads, or the send mode's.
 */
export function checkCall(bytes, methods = READ_METHODS) {
  let read;
  try {
    read = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return { refused: 'not_json', method: '-' };
  }
  if (Array.isArray(read)) return { refused: 'batch', method: '-' };
  if (read === null || typeof read !== 'object') return { refused: 'not_a_call', method: '-' };
  const method = typeof read.method === 'string' && NAMED_IN_THE_LOG.has(read.method) ? read.method : 'other';
  if (!methods.includes(read.method)) return { refused: 'method', method };
  if (!Object.keys(read).every((member) => MEMBERS.has(member))) return { refused: 'member', method };
  if (read.jsonrpc !== '2.0') return { refused: 'version', method };
  const { id, params } = read;
  if (!(Number.isSafeInteger(id) || (typeof id === 'string' && id.length <= 64))) return { refused: 'id', method };
  const named = params !== null && typeof params === 'object' && !Array.isArray(params);
  if (!(params === undefined || params === null || named)) return { refused: 'params', method };
  const call = { jsonrpc: '2.0', id, method: read.method, ...(params === undefined ? {} : { params }) };
  return { call, method };
}

/** The text of a checked call as it would be sent on, or null when it is nested too deep to be written. */
function writtenOut(call) {
  try {
    return JSON.stringify(call);
  } catch {
    return null;
  }
}

/** Which of the settings above the environment holds, by name only. */
export const settingsRefused = (env) =>
  SETTINGS_REFUSED.filter((name) => [name, name.toLowerCase()].some((spelling) => (env[spelling] ?? '') !== ''));

/**
 * Whether node can read these bytes as authorities. It is asked when the relay opens, so that a file node cannot read
 * is not first met at a connection: each block of it has to be a certificate that node reads, there has to be one,
 * and the whole has to load as the authorities of a TLS context. Nothing is connected for this.
 */
function checkReadable(bytes) {
  const blocks = bytes.toString('latin1').match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g) ?? [];
  if (blocks.length === 0) throw new Error('The root file holds no certificate');
  try {
    if (!blocks.every((block) => new X509Certificate(block).raw.length > 0)) throw new Error('empty');
    tls.createSecureContext({ ca: bytes });
  } catch {
    throw new Error('The root file holds a certificate that node cannot read'); // the error's own text is not said
  }
}

/**
 * The root file, read once: a plain file and no link, the system's own (root's), writable by nobody else, at most
 * 1 MB, with exactly the SHA-256 that the caller gave, and readable by node as certificates (checkReadable). `file`
 * and `owner` have other values only in the tests.
 */
function readRoots({ file = ROOTS_FILE, sha256, owner = 0 } = {}) {
  if (typeof sha256 !== 'string' || !HEX_32_BYTES.test(sha256)) throw new Error('The relay needs the SHA-256 of the root file it is to trust');
  let handle;
  try {
    handle = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); // a link is an error
  } catch (error) {
    throw new Error(`The root file is a link or cannot be opened (${error.code})`);
  }
  try {
    const is = fstatSync(handle);
    if (!is.isFile() || is.uid !== owner || (is.mode & 0o022) !== 0 || is.size > ROOTS_BYTES) {
      throw new Error('The root file is no plain file of the system\'s own, or others can write it, or it is above 1 MB');
    }
    const bytes = readFileSync(handle);
    if (digestOf(bytes) !== sha256) throw new Error('The root file is not the one whose SHA-256 was given');
    checkReadable(bytes);
    return { ca: bytes, said: `sha256_${sha256}` };
  } finally {
    closeSync(handle);
  }
}

/**
 * The settings of the send mode, each in its form, or an error. A member of another name is an error too: a bound that
 * is misspelled would otherwise be no bound. What each of them means is said at openReadsRelay.
 */
function checkSends({ file, most, run, before, again, protocol, friendbotEver, friendbot = false, ...others }) {
  if (Object.keys(others).length > 0) throw new Error('The sends are given with a member that the relay does not know');
  if (typeof file !== 'string' || !isAbsolute(file) || normalize(file) !== file || file.endsWith('/')) {
    throw new Error('The send record needs the whole path of its file');
  }
  if (!Number.isSafeInteger(most) || most < 1 || most > MOST_SENDS) throw new Error(`The number of sends is a whole number from 1 to ${MOST_SENDS}`);
  if (run !== undefined && !(Number.isSafeInteger(run) && run >= 0 && run <= MOST_SENDS)) {
    throw new Error(`The number of sends in this run is a whole number from 0 to ${MOST_SENDS}`);
  }
  if (before !== undefined && !(Number.isSafeInteger(before) && before >= 0 && before < MOST_SENDS)) {
    throw new Error(`The number of sends counted before this run is a whole number from 0 to ${MOST_SENDS - 1}`);
  }
  if (again !== undefined && !(Number.isSafeInteger(again) && again >= 0 && again <= MOST_AGAIN)) {
    throw new Error(`The number of further passes of one send's bytes is a whole number from 0 to ${MOST_AGAIN}`);
  }
  if (protocol !== undefined && !(Number.isSafeInteger(protocol) && protocol >= 1 && protocol <= 999)) {
    throw new Error('The protocol that the run is for is a whole number from 1 to 999');
  }
  if (typeof friendbotEver !== 'boolean' || typeof friendbot !== 'boolean') throw new Error('Whether Friendbot may be asked, ever and in this run, is true or false');
  if (friendbot && !friendbotEver) throw new Error('Friendbot cannot be asked in this run when the send record may never hold it');
  return { file, most, run, before, again, protocol, friendbotEver, friendbot };
}

/**
 * The send mode's one look at an answer: what a node says of its protocol when it is asked for its network. A word when
 * that is not exactly the protocol the run is for; otherwise null. The answer is read by the script way's own rule
 * (networkIn in part-one-script.mjs): one unambiguous JSON-RPC success in strict UTF-8, no member named twice on any
 * level, and the protocol written in the text itself as the digits of a whole number, bare or as a text. An answer
 * that says 31 and then 30, or 30.0000000000000001, is not the protocol.
 */
const otherProtocol = (bytes, protocol) => (networkIn(bytes).protocol === String(protocol) ? null : 'another_protocol');

/**
 * Takes one line of a send record, one after the first, into what the record holds so far. False when the line is not
 * in its form or not in its place: the sends count 1, 2, 3 without a gap and not beyond the number in force, Friendbot
 * is there once at most and only when the first line allows it, and the number in force only falls, not below the sends.
 * A further pass names a send that is counted, and the passes of each send count 1, 2, 3 without a gap.
 * The two lists in `holds` are replaced and never changed, so a copy of `holds` from before still holds what it held.
 */
function takeRecordLine(holds, line) {
  const [, kind, what] = RECORD_LINE.exec(line) ?? [];
  if (kind === 'send') {
    const [, digits, bytes] = RECORD_SEND.exec(what) ?? [];
    const number = Number(digits); // NaN, which equals nothing, when it is not in its form
    if (number !== holds.sends + 1 || number > holds.most) return false;
    holds.sends = number;
    holds.sent = [...holds.sent, bytes];
    holds.again = [...holds.again, 0];
    return true;
  }
  if (kind === 'again') {
    const [, send, pass] = (RECORD_AGAIN.exec(what) ?? []).map(Number);
    if (!(send >= 1 && send <= holds.sends) || pass !== holds.again[send - 1] + 1 || pass > MOST_AGAIN) return false;
    holds.again = holds.again.with(send - 1, pass);
    return true;
  }
  if (kind === 'friendbot') {
    if (!holds.friendbotEver || holds.friendbotAsked || !RECORD_ADDRESS.test(what)) return false;
    holds.friendbotAsked = true;
    return true;
  }
  if (kind === 'lowered') {
    const number = RECORD_NUMBER.test(what) ? Number(what) : NaN;
    if (!(number < holds.most && number >= holds.sends)) return false;
    holds.most = number;
    return true;
  }
  return false;
}

/** Whether this is what the send record has to be: a plain file, this user's own, that nobody else can read or write. */
const isRecordFile = (is) => is.isFile() && is.uid === process.getuid() && (is.mode & 0o7777) === 0o600;

/** Begins a send record: a new file with its first line, on the disk with its folder's entry for it before this returns. */
function beginSendRecord(file, first) {
  const synced = (handle, write) => {
    try {
      write?.(handle);
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
  };
  try {
    synced(openSync(file, 'wx', 0o600), (handle) => writeSync(handle, first)); // never over something that is there
    synced(openSync(dirname(file), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW));
  } catch (error) {
    throw new Error(`The send record cannot be begun (${error.code})`);
  }
}

/** Reads a send record whole. Answers what it holds and which file it is; a line out of form or place is an error. */
function readSendRecord(file) {
  let handle;
  try {
    handle = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); // a link is an error
  } catch (error) {
    throw new Error(`The send record is a link or cannot be opened (${error.code})`);
  }
  try {
    const is = fstatSync(handle);
    if (!isRecordFile(is)) throw new Error('The send record is no plain file of this user\'s own with mode 600');
    const outOfForm = () => new Error('The send record is not in its form');
    if (is.size > RECORD_BYTES) throw outOfForm();
    const bytes = readFileSync(handle);
    const lines = bytes.toString('latin1').split('\n');
    if (lines.pop() !== '') throw outOfForm(); // its last line has no end: it was not written whole
    const [, most, friendbotEver] = RECORD_FIRST.exec(lines.shift() ?? '') ?? [];
    if (most === undefined || Number(most) > MOST_SENDS) throw outOfForm();
    const holds = { most: Number(most), sends: 0, sent: [], again: [], friendbotEver: friendbotEver === '1', friendbotAsked: false };
    if (!lines.every((line) => takeRecordLine(holds, line))) throw outOfForm();
    return { holds, dev: is.dev, ino: is.ino, size: bytes.length };
  } finally {
    closeSync(handle);
  }
}

/**
 * Opens the send record, or begins it when there is none, and keeps it open for adding lines. Answers:
 *   holds          what the file says: { most, sends, sent, again, friendbotEver, friendbotAsked }, `most` the number
 *                  in force, `sent` each send's digest and size as its line has them, `again` each send's further passes;
 *   numberOf       the number of the counted send that had exactly these bytes, or 0;
 *   addSend, addAgain, addFriendbot   add one line and sync it. They answer null when the line is there for certain, otherwise
 *                  the word for the refusal; nothing may leave then. The line may be in the file all the same (when it
 *                  was written and could not be synced): then the next opening counts a send that never left, or refuses
 *                  a record with half a line. Both err on the side of fewer sends;
 *   close          safe to call twice. No line can be added after it.
 * The folder has to be this user's own and closed to everybody else. That it lies outside the sandbox's sight is the
 * caller's to see to. An error here names no path.
 */
function openSendRecord({ file, most, friendbotEver, before, again }) {
  const folder = lstatSync(dirname(file), { throwIfNoEntry: false });
  if (!folder?.isDirectory() || folder.uid !== process.getuid() || (folder.mode & 0o7777) !== 0o700) {
    throw new Error('The folder of the send record is no real folder of this user\'s own with mode 700');
  }
  if (lstatSync(file, { throwIfNoEntry: false }) === undefined) {
    // A run that comes after counted sends does not begin a record: there is nothing that it could come after.
    if (before) throw new Error(`There is no send record, and this run is the one after exactly ${before} counted sends`);
    beginSendRecord(file, `send-record 1 most ${most} friendbot ${Number(friendbotEver)}\n`);
  }
  // A record that was begun this moment is read like any other, so there is one way to know what it holds.
  const { holds, dev, ino, size: found } = readSendRecord(file);
  if (holds.friendbotEver !== friendbotEver) throw new Error('The send record was made with another word on Friendbot');
  if (most > holds.most) throw new Error('The number of sends can only be lowered');
  if (most < holds.sends) throw new Error('The number of sends cannot be below those already counted');
  // This run's place among the sends: a record that counts fewer or more is not the history that the run belongs to.
  if (before !== undefined && holds.sends !== before) {
    throw new Error(`The send record counts ${holds.sends} sends, and this run is the one after exactly ${before}`);
  }
  // Where every send counts, none was ever passed again: a record with such a line is another kind of run's.
  if (again === undefined && holds.again.some((passes) => passes > 0)) {
    throw new Error('The send record holds further passes of a send, and this opening counts every send');
  }

  let handle;
  try {
    handle = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
  } catch (error) {
    throw new Error(`The send record cannot be opened for writing (${error.code})`);
  }
  let size = found; // after this relay's own last write
  const isOurs = (is) => isRecordFile(is) && is.dev === dev && is.ino === ino && is.size === size;
  const close = () => {
    if (handle === null) return;
    const open = handle;
    handle = null; // its number may be another file's by the next line that somebody wants to add
    try { closeSync(open); } catch { /* every line was synced when it was added */ }
  };
  const add = (words) => {
    const line = `${new Date().toISOString()} ${words}`;
    const next = { ...holds };
    // What the next opening would not take is not written: the reader's own rules are asked before the file is touched.
    if (handle === null || !takeRecordLine(next, line)) return 'send_record_failed';
    try {
      if (!isOurs(lstatSync(file))) return 'send_record_changed';
    } catch {
      return 'send_record_changed'; // its name is gone
    }
    const bytes = Buffer.from(`${line}\n`);
    try {
      if (writeSync(handle, bytes) !== bytes.length) return 'send_record_failed';
      fsyncSync(handle);
      // Another writer in the moment between the look above and the write: then two lines have come, and not one.
      if (fstatSync(handle).size !== size + bytes.length) return 'send_record_changed';
    } catch {
      return 'send_record_failed';
    }
    size += bytes.length;
    Object.assign(holds, next);
    return null;
  };
  try {
    if (!isOurs(fstatSync(handle))) throw new Error('The send record was changed while it was opened');
    const why = most < holds.most ? add(`lowered ${most}`) : null;
    if (why) throw new Error(`The lower number of sends could not be written down (${why})`);
  } catch (error) {
    close();
    throw error;
  }
  return {
    holds,
    numberOf: (bytes) => holds.sent.indexOf(`sha256_${digestOf(bytes)}_bytes_${bytes.length}`) + 1,
    addSend: (bytes) => add(`send ${holds.sends + 1} sha256_${digestOf(bytes)}_bytes_${bytes.length}`),
    addAgain: (number) => add(`again ${number} ${holds.again[number - 1] + 1}`),
    addFriendbot: (address) => add(`friendbot ${address}`),
    close,
  };
}

/** Why a request is not framed in the one plain way that is taken, HTTP/1.1 with its length and nothing else, or null. */
function framingRefused({ httpVersion, headers }) {
  if (httpVersion !== '1.1') return 'http_version';
  if (headers['transfer-encoding'] !== undefined) return 'transfer_encoding';
  if (headers.expect !== undefined) return 'expect';
  if (headers.upgrade !== undefined || /upgrade/i.test(headers.connection ?? '')) return 'upgrade';
  if (headers.host === undefined) return 'no_host';
  if (!/^\d{1,9}$/.test(headers['content-length'] ?? '')) return 'no_length';
  return null;
}

/** The address in Friendbot's one request, when a request is exactly that (the send mode only), or null. */
const addressAsked = ({ method, url }) => (method === 'GET' && FRIENDBOT_REQUEST.exec(url)?.[1]) || null;

/** Whether a request carries the run's ticket. How long the comparison takes says nothing about where the two differ. */
function ticketIsRight({ headers }, ticket) {
  const given = Buffer.from(headers['x-run-ticket'] ?? '');
  const right = Buffer.from(ticket);
  return given.length === right.length && timingSafeEqual(given, right);
}

/**
 * A request's whole body, or null when it is above `most`: the rest is read and dropped, so that the refusal can be
 * answered. Undefined when the request is over before its body had arrived whole.
 */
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

/** A word for why the node gave no answer. The error's own text is not kept: it can name addresses. */
function kindOf(error) {
  const code = String(error?.code ?? '');
  if (/CERT|ALTNAME|ISSUER|SIGNATURE/.test(code)) return 'certificate_refused';
  if (/TLS|SSL|EPROTO|HANDSHAKE/.test(code)) return 'tls_failed';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'name_not_found';
  if (/^E(CONNREFUSED|CONNRESET|HOSTUNREACH|NETUNREACH|TIMEDOUT|PIPE)$/.test(code)) return 'not_reached';
  return 'failed';
}

/** 'answered' when somebody listens on the socket file, otherwise the error's code ('ENOENT' when there is no file). */
export const askSocket = (file) =>
  new Promise((tell) => {
    const call = net.connect(file);
    call.once('connect', () => { call.destroy(); tell('answered'); }).once('error', (error) => tell(error.code));
  });

/**
 * Sends one checked call to the one host, or Friendbot's one request to its own. Resolves with the answer's status and
 * bytes or rejects with a word for the log. For as long as the request has no outcome it is in `out`, with the way to
 * cancel it. What goes out is { body } for a call: a POST, which only a 200 answers. For Friendbot it is { query }: a
 * GET without a body, which any status answers.
 */
function ask({ target, ca, limits, out }, method, { body = null, query = '' }) {
  const isCall = body !== null;
  return new Promise((answered, failed) => {
    const request = https.request({
      host: target.host,
      servername: target.host, // the name the certificate has to be for
      port: target.port,
      path: `${target.path}${query}`,
      method: isCall ? 'POST' : 'GET',
      agent: false, // a connection of its own for each call, and no shared agent that could have been given a proxy
      ca, // the only authorities: a list given here takes the place of node's own (by reading)
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2', // by reading
      ...(target.lookup ? { lookup: target.lookup } : {}), // tests only: the stand-in's name has no address
      // All that is said beside the body. The transport adds the host's name and its own word about the connection.
      headers: {
        ...SELF_NAMING, accept: 'application/json',
        ...(isCall ? { 'content-type': 'application/json', 'content-length': body.length } : {}),
      },
    });
    const one = { method, cancel: () => giveUp('cancelled') };
    // Only the first word counts, and with it the request is no longer out: a later error of a request that was
    // given up says nothing.
    const settle = (tell, what) => {
      if (!out.delete(one)) return;
      clearTimeout(clock);
      tell(what);
    };
    const giveUp = (word) => { settle(failed, word); request.destroy(); };
    const clock = setTimeout(() => giveUp('no_answer_in_time'), limits.answerMs);
    out.add(one);
    request.on('error', (error) => settle(failed, kindOf(error)));
    request.once('response', (answer) => {
      answer.on('error', () => giveUp('answer_cut_off'));
      // Anything but 200 is no answer of the RPC's. A redirect is such a status: it is reported, never followed. (From
      // Friendbot it goes back to the caller as a status like any other, without the place that it points to.)
      if (isCall && answer.statusCode !== 200) { answer.resume(); return giveUp(`status_${answer.statusCode}`); }
      const parts = [];
      let size = 0;
      answer.on('data', (part) => {
        size += part.length;
        if (size > limits.answerBytes) return giveUp('answer_too_large');
        parts.push(part);
      });
      answer.once('end', () => (answer.complete ? settle(answered, { status: answer.statusCode, bytes: Buffer.concat(parts) }) : giveUp('answer_cut_off')));
    });
    if (isCall) request.end(body);
    else request.end();
  });
}

/**
 * Opens the relay on `socketFile`. What the caller gives:
 *   ticket   64 hex digits drawn for this run. Without one the relay does not open, and a request that does not carry
 *            it as `x-run-ticket` is refused. It is passed on to nobody and is in neither log;
 *   script   the run's calls: { length, expected(index), heard(index, answer) } (part-one-script.mjs). Without one
 *            the relay does not open (`sends` below is the one other way). `heard` gets the node's answer to a call
 *            before the caller has it. When it answers with a word (a text), the answer is not what the script can go
 *            on with: the run is stopped as "answer_not_as_expected". The caller still gets that answer, and the call
 *            counts as passed;
 *   sends    the send mode, in the place of a script and never beside one: { file, most, run, before, again, protocol,
 *            friendbotEver, friendbot }.
 *            file: the whole path of the send record (openSendRecord), begun when it is not there. most: 1 to 20, the
 *            sends that the record allows over its whole life; on a record that exists it may be lower than the number
 *            in force, which is then lowered for good, and never higher. run: 0 to 20, or left out: how many of them
 *            THIS opening may let through at most. before: 0 to 19, or left out: the relay opens only on a record
 *            that counts exactly this many sends, so that a run has its one place among them (a record that is not
 *            there counts none, and is begun only for a run that comes after none). again: 0 to 20, or left out.
 *            Left out, every send counts, the same bytes too (the setup). Given, the sends that count are DIFFERENT
 *            transactions: the very bytes of a counted send are passed again without a new send, at most this many
 *            times for each send over the record's whole life, each with a line of its own in the record before it
 *            leaves; one more is refused as "send_repeated_too_often". An opening with `run` 0 passes none of them.
 *            An opening that leaves it out does not open on a record with such a line. protocol: 1 to 999, or left out:
 *            every answer to getNetwork has to report exactly this protocol, or the run is stopped as
 *            "answer_not_as_expected" before the next call; the caller still gets that answer. friendbotEver: whether the record
 *            may ever hold Friendbot's line; it is written when the record is begun and has to be the same at every
 *            opening. friendbot: whether THIS opening may let Friendbot's one request through (false when left out);
 *   log     gets one line a decision, five words;
 *   record   a second log, or none: the same lines, and for each call passed on the digest and size of the body sent
 *            and of the answer heard. It throws when it cannot write; then the run is stopped, and a call whose
 *            digest could not be written is not sent;
 *   onStop   called once, with the word that stopped the run: of the first refusal, of the first call that was not
 *            answered, or of an answer that the script does not take. From then on every call is refused as
 *            "run_stopped" without being looked at. (Friendbot's request without an answer is the one that does not
 *            stop the run);
 *   roots    { sha256 }: the SHA-256 that this system's root file has to have. The file is read and checked whenever
 *            this is given, also beside `trust`.
 * Returns { close, counts, evidence }; `close` is safe to call twice, and answers { why, listenerClosed }: the word it
 * closed under, and whether the listener itself was closed (not so when its socket name no longer holds its own socket).
 * `counts`: passed (passed on and answered), refused, unanswered (passed on, and the node failed or gave no answer in
 * time), cancelled (passed on, and still out when the relay closed). `evidence`: { failed }, how many lines and digests
 * the second log did not take, whenever that was, the closing line included.
 * `target`, `trust` (authorities that are trusted in the place of the root file's), `limits` and `env` have other values
 * only in reads-relay.test.mjs and in the rehearsal (first-contact-rehearsal.mjs): first-contact.mjs gives none of them,
 * and no option of its command line reaches them. `friendbotTarget` is to Friendbot what `target` is to the node, and
 * has another value only in tests. A long run in the send mode gives RUN_LIMITS as its `limits`.
 * The caller sets the umask (077) before this, so that the socket file is the user's alone.
 */
export async function openReadsRelay({
  socketFile = RPC_SOCKET_FILE, phase, log, record = null, ticket, script, sends = null, onStop = null, roots = null,
  target = TESTNET_RPC, friendbotTarget = TESTNET_FRIENDBOT, trust = null, limits = LIMITS, env = process.env,
}) {
  if (!/^[a-z][a-z0-9-]{0,23}$/.test(phase ?? '')) throw new Error('The relay needs a phase name for its log');
  const set = settingsRefused(env);
  if (set.length) throw new Error(`The environment holds ${set.join(', ')}: with a proxy or trust setting the relay does not start`);
  if (sends !== null && script !== undefined && script !== null) throw new Error('The relay takes the script of a run or its sends, not both');
  if (sends === null && (!Number.isSafeInteger(script?.length) || typeof script.expected !== 'function' || typeof script.heard !== 'function')) {
    throw new Error('The relay needs the script of the run: which calls, in which order');
  }
  const mode = sends === null ? null : checkSends(sends); // null: the script way
  if (typeof ticket !== 'string' || !HEX_32_BYTES.test(ticket)) throw new Error('The relay needs the ticket of the run, 64 hex digits');
  // The root file is read and checked beside other authorities too: so a rehearsal does with the real file what the
  // real command does. Only a test gives authorities and no root file.
  const checked = trust && !roots ? null : readRoots(roots ?? {});
  const ca = trust || checked.ca;
  const said = !trust ? checked.said : checked ? `${checked.said}_checked_and_the_callers_trust_used` : 'given_by_the_caller';

  // The name in .rig. Nothing that this relay did not make is ever removed by it: a socket file found there is a relay
  // at work or a killed run's, and either stops the start. Removing a killed run's file is a step of its own, asked
  // for by name (README), so that no start can take away what another run is using.
  const found = lstatSync(socketFile, { throwIfNoEntry: false });
  if (found) {
    if (!found.isSocket()) throw new Error('The relay\'s name in .rig is taken by something that is no socket');
    const answer = await askSocket(socketFile);
    if (answer === 'answered') throw new Error('A relay of this checkout is at work');
    if (answer !== 'ECONNREFUSED') throw new Error(`The relay's socket file in .rig cannot be asked (${answer})`);
    throw new Error('A relay\'s socket file is left in .rig by a run that was killed. It is not removed here');
  }
  // After every other check, so that a start that fails one of them neither begins a record nor lowers its number.
  const sendRecord = mode && openSendRecord(mode);

  const counts = { passed: 0, refused: 0, unanswered: 0, cancelled: 0 };
  const evidence = { failed: 0 }; // what the second log did not take; it is counted on after the run was stopped too
  const reading = new Set(); // the callers' requests whose head was taken and whose body has not arrived whole
  const out = new Set(); // the requests to the node that have no outcome yet
  let sent = 0; // calls that left for the node, answered or not: the place in the script is counted on these
  let sendsHere = 0; // the sends that this opening counted in the send record
  let busy = false; // the script way only: a call is being handled, from its arrival until its answer is given back
  let over = false; // the relay is closing
  let stoppedBy = null; // the word that stopped the run

  const stopRun = (word) => {
    if (stoppedBy !== null) return;
    stoppedBy = word;
    onStop?.(word);
  };
  const keep = (text) => {
    try {
      record?.(text);
      return true;
    } catch {
      evidence.failed += 1;
      return false; // the error's text is not said: it can name a path
    }
  };
  const worded = (method, decision, outcome) => `${new Date().toISOString()} ${phase} ${method} ${decision} ${outcome}`;
  const line = (method, decision, outcome) => {
    const text = worded(method, decision, outcome);
    log(text);
    if (!keep(text)) stopRun('not_recorded');
  };
  const keepDigest = (method, what, bytes) => keep(worded(method, what, `sha256_${digestOf(bytes)}_bytes_${bytes.length}`));
  /** Counts and logs one refusal, and stops the run with it. Answers the word that the caller is told. */
  const refusal = (why, method = '-') => {
    const first = stoppedBy === null;
    const word = first ? why : 'run_stopped';
    counts.refused += 1;
    line(first ? method : '-', 'refused', word);
    stopRun(word);
    return word;
  };

  const taken = new WeakMap(); // connections, each with the one request it is there for
  const refusedOn = new WeakSet(); // connections that a refusal was counted for: what else node finds wrong is not counted again
  /** What gets no answer is counted, named and cut off. */
  const turnAway = (socket, why) => {
    if (!refusedOn.has(socket)) {
      refusedOn.add(socket);
      refusal(why);
    }
    socket.on('error', () => {});
    socket.destroy();
  };

  // Who judges what. Each of the three below answers { refused }, with the status, the word and the method of a refusal,
  // or what is passed on: { method, digested (the bytes whose digest is kept as "sent"), where, what (for `ask`), heard }.
  // Nothing in them waits, so what they found still holds when the request leaves.
  const toNode = { target, ca, limits, out };
  const toFriendbot = {
    target: friendbotTarget, ca, out, limits: { answerMs: limits.friendbotMs ?? FRIENDBOT_MS, answerBytes: FRIENDBOT_ANSWER_BYTES },
  };
  /** What both ways ask of a call: its form, a method on the way's own list, the run's outer number, the one spelling. */
  const readCall = (bytes, methods) => {
    const { call, refused, method } = checkCall(bytes, methods);
    if (refused) return { refused: [403, refused, method] };
    if (sent >= limits.calls) return { refused: [429, 'calls_used_up', method] };
    // One rule for a duplicate member, another spelling, white space, another order and a hidden level: what would be
    // sent on is what was received, byte for byte. So it is not larger than what was received either.
    const text = writtenOut(call);
    if (text === null || !bytes.equals(Buffer.from(text))) return { refused: [403, 'not_as_written', method] };
    return { method, text, digested: bytes, where: toNode, what: { body: bytes } };
  };
  /** The script way: the call has to be the script's own text for this place, and the script hears its answer. */
  const judgeByScript = (bytes) => {
    const one = readCall(bytes, READ_METHODS);
    if (one.refused) return one;
    const index = sent;
    if (index >= script.length || script.expected(index) !== one.text) return { refused: [403, 'not_in_the_script', one.method] };
    return { ...one, heard: (answer) => script.heard(index, answer) };
  };
  /**
   * The send mode's list way: any call of a method on the list, in any order. One answer is judged, when the caller
   * names a protocol: every answer to getNetwork has to report that protocol, whoever in the sandbox asked, or the run
   * is stopped before the next call. A send is counted here: its line is in the record and synced when this says that
   * it may leave. This opening's own bound is asked first, so that a run that may send nothing never touches the record.
   */
  const judgeByList = (bytes) => {
    const one = readCall(bytes, SEND_MODE_METHODS);
    if (one.refused) return one;
    if (one.method === 'getNetwork' && mode.protocol !== undefined) return { ...one, heard: (answer) => otherProtocol(answer, mode.protocol) };
    if (one.method !== 'sendTransaction') return one;
    // With `again`, the very bytes of a counted send are that send once more and no new one: the network takes a
    // transaction once, however often it hears it. Each further pass has its own line, synced before it leaves, and
    // their number is bounded for each send. A run that may send nothing passes none of them either.
    const known = mode.again === undefined ? 0 : sendRecord.numberOf(bytes);
    if (known > 0) {
      if (mode.run === 0) return { refused: [403, 'send_not_in_this_run', one.method] };
      if (sendRecord.holds.again[known - 1] >= mode.again) return { refused: [403, 'send_repeated_too_often', one.method] };
      const failed = sendRecord.addAgain(known);
      if (failed) return { refused: [500, failed, one.method] };
      line(one.method, 'counted', `send_${known}_again_${sendRecord.holds.again[known - 1]}_of_${mode.again}`);
      return stoppedBy === null ? one : { refused: [503, 'run_stopped'] };
    }
    if (sendsHere >= (mode.run ?? Infinity)) return { refused: [403, 'send_not_in_this_run', one.method] };
    if (sendRecord.holds.sends >= sendRecord.holds.most) return { refused: [403, 'send_budget_spent', one.method] };
    const why = sendRecord.addSend(bytes);
    if (why) return { refused: [500, why, one.method] };
    sendsHere += 1;
    line(one.method, 'counted', `send_${sendRecord.holds.sends}_of_${sendRecord.holds.most}`);
    // That line was not taken by the second log, which stopped the run: the send is spent, and it does not leave.
    return stoppedBy === null ? one : { refused: [503, 'run_stopped'] };
  };
  /** Friendbot's one request: no body, only when this opening may, and once in the life of the record. */
  const judgeFriendbot = (address, bytes) => {
    const method = 'friendbot';
    if (bytes.length > 0) return { refused: [400, 'with_a_body', method] };
    if (!mode.friendbot) return { refused: [403, 'friendbot_not_in_this_run', method] };
    if (sent >= limits.calls) return { refused: [429, 'calls_used_up', method] };
    if (sendRecord.holds.friendbotAsked) return { refused: [403, 'friendbot_asked_already', method] };
    const why = sendRecord.addFriendbot(address);
    if (why) return { refused: [500, why, method] };
    // Like a send: its line is in the record, and that is said in the log, before the request leaves.
    line(method, 'counted', 'friendbot_asked_once');
    if (stoppedBy !== null) return { refused: [503, 'run_stopped'] }; // the second log did not take that line
    return { method, digested: Buffer.from(`addr=${address}`), where: toFriendbot, what: { query: `?addr=${address}` } };
  };

  const handle = async (request, response) => {
    const { socket } = request;
    // A caller that goes away in the middle. When its call had not arrived whole, `clientError` below counts it.
    request.on('error', () => {});
    response.on('error', () => {});
    const reply = (status, body) => {
      if (response.destroyed) return; // nobody is there any more
      response.writeHead(status, { 'content-type': 'application/json', 'content-length': body.length, connection: 'close' });
      response.end(body);
    };
    const refuse = (status, why, method) => {
      refusedOn.add(socket);
      reply(status, Buffer.from(JSON.stringify({ error: 'refused_by_the_relay', reason: refusal(why, method) })));
    };

    if (stoppedBy !== null) return refuse(503, 'run_stopped');
    if (over) return refuse(503, 'closing');
    if (taken.has(socket)) return refuse(400, 'second_request');
    taken.set(socket, request);
    if (mode === null) { // the script's calls come one after the other; in the send mode several may be out at once
      if (busy) return refuse(409, 'not_in_turn');
      busy = true; // after a refusal it stays so, and the run is stopped anyway
    }
    const address = mode === null ? null : addressAsked(request); // null: this is not Friendbot's one request
    if (address === null && request.method !== 'POST') return refuse(405, 'not_a_post');
    if (address === null && request.url !== '/') return refuse(404, 'path');
    const framing = framingRefused(request);
    if (framing) return refuse(400, framing);
    if (!ticketIsRight(request, ticket)) return refuse(403, 'not_the_runs_caller'); // before its body is read

    const givenBack = new Promise((done) => { response.once('finish', done).once('close', done); });
    reading.add(request);
    const bytes = await bodyOf(request, limits.callBytes);
    // Who takes a request off the list counts it, so each is counted once. It is off already when it broke off
    // (`clientError`) or when the relay began to close while the body was waited for (`close`).
    if (!reading.delete(request)) return;
    if (bytes === undefined) return refuse(400, 'not_http'); // its connection ended in some other way
    // Asked again now that the body has arrived. From here to the sending nothing waits, so nothing comes between.
    if (stoppedBy !== null) return refuse(503, 'run_stopped');
    if (bytes === null) return refuse(413, 'call_too_large');
    const judgeCall = mode === null ? judgeByScript : judgeByList;
    const { refused, method, digested, where, what, heard } = address === null ? judgeCall(bytes) : judgeFriendbot(address, bytes);
    if (refused) return refuse(...refused);
    if (!keepDigest(method, 'sent', digested)) return refuse(500, 'not_recorded', method);

    sent += 1;
    let answer;
    try {
      answer = await ask(where, method, what);
    } catch (word) {
      if (word === 'cancelled') return; // close() cancelled it, and has counted and logged it
      const why = typeof word === 'string' ? word : 'failed';
      counts.unanswered += 1;
      line(method, 'passed', why);
      // The one missing answer that does not stop the run. Friendbot's word is no outcome: the caller reads the account
      // afterwards, whatever Friendbot said or did not say. It is asked in the record all the same, and not again.
      if (address !== null) return reply(504, Buffer.from(JSON.stringify({ error: 'no_answer_from_friendbot' })));
      reply(502, Buffer.from(JSON.stringify({ error: 'no_answer_through_the_relay' })));
      stopRun(why);
      return;
    }
    counts.passed += 1;
    if (!keepDigest(method, 'heard', answer.bytes)) stopRun('not_recorded');
    line(method, 'passed', 'answered');
    // Before the caller has the answer, so that the script knows it, or the run is stopped, when the next call comes.
    const end = heard?.(answer.bytes);
    if (typeof end === 'string') {
      line('-', 'stopped', 'answer_not_as_expected');
      stopRun('answer_not_as_expected');
    }
    reply(answer.status, answer.bytes); // 200, or whatever status Friendbot answered with
    await givenBack; // or its connection is gone
    busy = false;
  };
  // Something that went wrong in here is a refusal like any other: it stops the run and ends the connection.
  const take = (request, response) => { handle(request, response).catch(() => turnAway(request.socket, 'failed_inside')); };

  const server = http.createServer({
    maxHeaderSize: 8192, headersTimeout: 10_000, requestTimeout: 20_000, keepAliveTimeout: 1,
    requireHostHeader: false, // node would answer such a request by itself, uncounted; framingRefused refuses it
  });
  server.maxConnections = limits.connections ?? CONNECTIONS;
  server.on('request', take);
  // An `expect` header: with these two node leaves the request to the relay, which refuses it, and answers nothing itself.
  server.on('checkContinue', take);
  server.on('checkExpectation', take);
  // No tunnel and no other protocol: node hands over the bare connection, and it is cut off.
  server.on('connect', (request, socket) => turnAway(socket, 'connect'));
  server.on('upgrade', (request, socket) => turnAway(socket, 'upgrade'));
  server.on('drop', () => refusal('too_many_connections')); // one connection too many at once: node has closed it already
  // What is no HTTP at all, or breaks off, or does not arrive in time.
  server.on('clientError', (error, socket) => {
    const request = taken.get(socket);
    // A connection that breaks after its one call had arrived whole is the caller's going away. That is no request.
    if (request?.complete && !String(error?.code).startsWith('HPE_')) return socket.destroy();
    if (!request?.complete) reading.delete(request); // counted here and not where its body is waited for
    turnAway(socket, 'not_http');
  });
  try {
    await new Promise((ready, failed) => server.once('error', failed).listen(socketFile, ready)); // fails when the name exists
  } catch (error) {
    sendRecord?.close();
    throw error;
  }
  const made = lstatSync(socketFile);

  let closed = null;
  const close = (why = 'closed') => {
    closed ??= new Promise((done) => {
      over = true;
      clearTimeout(lifetime);
      // What is still out at the node is ended here, and counted before the counts are said.
      for (const { method, cancel } of [...out]) {
        cancel();
        counts.cancelled += 1;
        line(method, 'passed', 'cancelled');
      }
      // A call that is still being read is refused here, once and before the counts are said, whether the rest of its
      // body is on its way or never comes. (After a run that was stopped its word is "run_stopped", like any other's.)
      for (const request of [...reading]) {
        reading.delete(request);
        refusedOn.add(request.socket);
        refusal('closing');
      }
      sendRecord?.close(); // no call is left that could still be counted
      const last = (outcome) => {
        if (sendRecord) line('-', 'sends', `counted_${sendRecord.holds.sends}_of_${sendRecord.holds.most}`);
        line('-', why, outcome);
      };
      const now = lstatSync(socketFile, { throwIfNoEntry: false });
      const own = now && now.dev === made.dev && now.ino === made.ino;
      // server.close() removes the name it listened on. When the name no longer holds this relay's socket, it is
      // somebody else's by now and stays: then the listener is left to end with the process, which it no longer holds up.
      // What close() answers: the word it closed under, and whether the listener itself was closed, which is the
      // case exactly when the line with the four counts was written.
      if (!own) { server.unref(); server.closeAllConnections(); last('the_socket_name_is_not_ours_any_more'); return done({ why, listenerClosed: false }); }
      // The counts are said one turn later: a call whose answer had just arrived when the closing began is counted by then.
      server.close(() => setImmediate(() => {
        last(`passed_${counts.passed}_refused_${counts.refused}_unanswered_${counts.unanswered}_cancelled_${counts.cancelled}`);
        done({ why, listenerClosed: true });
      }));
      server.closeAllConnections();
    });
    return closed;
  };
  const lifetime = setTimeout(() => close('closed_by_its_clock'), limits.seconds * 1000);
  line('-', 'roots', said);
  line('-', 'opened', `${target.host}:${target.port}`);
  if (sendRecord) {
    const { most, sends: counted } = sendRecord.holds;
    line('-', 'sends', `most_${most}_counted_${counted}_run_${mode.run ?? 'any'}_friendbot_${Number(mode.friendbot)}`);
  }
  return { close, counts, evidence };
}
