// What a Part One run may say to the ledger node, call by call (README, "The first contact").
// It is used OUTSIDE the sandbox, by the launcher and the reads-only relay, and decides nothing by what the sandbox
// tells it: everything here follows from the 32 bytes of the source address, the 32 of the salt, the program and the
// expected protocol, which the launcher holds before the sandbox starts, and from the node's own answers: one number
// in one of them (the ledger's clock, which the draft's time limit is counted from), and the network that two of them
// name. When the first or the fifth answer names another network or another protocol, the script is over. The fifth
// is asked by the server's own driver, which compares the passphrase only, so its protocol is looked at here.
//
// It imports nothing but node's own hashing. The few XDR structures are written out by hand, byte for byte, and
// part-one-script.test.mjs compares every one of them with what the Stellar library writes for the same values. So
// the big library is not loaded outside the sandbox, and nothing here can sign or send.

import { createHash } from 'node:crypto';

export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
/** The draft is valid this long after the ledger's clock, as chain/keyless.mjs sets it. A test holds the two together. */
export const VALID_SECONDS = 90;
/** The hash that no transaction has: the reader asks for it to learn the ledger's clock. */
export const NO_TRANSACTION = '0'.repeat(64);
/** The methods of a Part One run on an empty network, in their order. */
export const SCRIPT_METHODS = Object.freeze([
  'getNetwork', 'getHealth', 'getLatestLedger', 'getTransaction', 'getNetwork',
  'getLedgerEntries', 'getLedgerEntries', 'getLedgerEntries', 'getTransaction', 'simulateTransaction',
]);
/** The two calls whose answers name the network: the reader's own getNetwork, and the one of the server's driver. */
const NETWORK = Object.freeze([0, 4]);
/** Where the ledger's clock comes from (the second getTransaction), and the call that needs it (the simulation). */
const CLOCK = 8;
const SIMULATION = 9;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest();
const u32 = (number) => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(number); return bytes; };
const u64 = (number) => { const bytes = Buffer.alloc(8); bytes.writeBigUInt64BE(BigInt(number)); return bytes; };
const is32 = (bytes) => Buffer.isBuffer(bytes) && bytes.length === 32;

// XDR's numbers for the kinds named below (Stellar-types.x, Stellar-ledger-entries.x, Stellar-transaction.x,
// Stellar-contract.x). The test fails when one of them is not what the library writes.
const PUBLIC_KEY_ED25519 = 0;
const LEDGER_ENTRY_ACCOUNT = 0;
const LEDGER_ENTRY_CONTRACT_DATA = 6;
const LEDGER_ENTRY_CONTRACT_CODE = 7;
const ADDRESS_OF_AN_ACCOUNT = 0;
const ADDRESS_OF_A_CONTRACT = 1;
const VALUE_CONTRACT_INSTANCE_KEY = 20;
const DURABILITY_PERSISTENT = 1;
const ENVELOPE_TRANSACTION = 2;
const ENVELOPE_CONTRACT_ID = 8;
const CONTRACT_ID_FROM_ADDRESS = 0;
const PRECONDITION_TIME = 1;
const MEMO_NONE = 0;
const OPERATION_INVOKE_HOST_FUNCTION = 24;
const HOST_FUNCTION_UPLOAD = 2;
const BASE_FEE = 100;

/** The ledger key of an account: where the reader looks whether the source address exists. */
export function accountKey(source) {
  if (!is32(source)) throw new TypeError('The source address is 32 bytes');
  return Buffer.concat([u32(LEDGER_ENTRY_ACCOUNT), u32(PUBLIC_KEY_ED25519), source]);
}

/** The ledger key of a program, by the SHA-256 of its bytes. */
export function programKey(hash) {
  if (!is32(hash)) throw new TypeError('A program is known by 32 bytes');
  return Buffer.concat([u32(LEDGER_ENTRY_CONTRACT_CODE), hash]);
}

/** The 32 bytes of the address a contract would get, created from `source` with `salt` on the network of `passphrase`. */
export function contractId(passphrase, source, salt) {
  if (typeof passphrase !== 'string' || !is32(source) || !is32(salt)) throw new TypeError('A passphrase, and 32 bytes each for source and salt');
  return sha256(Buffer.concat([
    u32(ENVELOPE_CONTRACT_ID), sha256(Buffer.from(passphrase, 'utf8')),
    u32(CONTRACT_ID_FROM_ADDRESS), u32(ADDRESS_OF_AN_ACCOUNT), u32(PUBLIC_KEY_ED25519), source, salt,
  ]));
}

/** The ledger key of a contract's instance: where the reader looks whether something is at the address. */
export function instanceKey(contract) {
  if (!is32(contract)) throw new TypeError('A contract address is 32 bytes');
  return Buffer.concat([
    u32(LEDGER_ENTRY_CONTRACT_DATA), u32(ADDRESS_OF_A_CONTRACT), contract,
    u32(VALUE_CONTRACT_INSTANCE_KEY), u32(DURABILITY_PERSISTENT),
  ]);
}

/**
 * The one draft a Part One run has simulated: an unsigned upload of `program` from `source`. Every byte of it:
 * the envelope's kind; the source; the smallest fee; sequence number 1 (an account that does not exist has 0); a
 * time limit from 0 to `maxTime`; no memo; one operation without a source of its own, the upload, with no
 * authorization; no resource data; and no signature.
 */
export function uploadDraft(source, program, maxTime) {
  if (!is32(source)) throw new TypeError('The source address is 32 bytes');
  if (!Buffer.isBuffer(program) || program.length === 0) throw new TypeError('The program is its bytes');
  if (!Number.isSafeInteger(maxTime) || maxTime <= 0) throw new TypeError('The latest valid time is a whole number of seconds');
  return Buffer.concat([
    u32(ENVELOPE_TRANSACTION),
    u32(PUBLIC_KEY_ED25519), source,
    u32(BASE_FEE),
    u64(1),
    u32(PRECONDITION_TIME), u64(0), u64(maxTime),
    u32(MEMO_NONE),
    u32(1), // one operation
    u32(0), // which names no source of its own
    u32(OPERATION_INVOKE_HOST_FUNCTION), u32(HOST_FUNCTION_UPLOAD),
    u32(program.length), program, Buffer.alloc((4 - (program.length % 4)) % 4),
    u32(0), // no authorization entry
    u32(0), // no resource data yet: the simulation is asked for it
    u32(0), // no signature
  ]);
}

/** A call as the library writes it and as the relay writes a checked call out again: four members in this order. */
const call = (method, params) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });

/** The deepest that the arrays and objects of a text may lie in one another here. A node's answers are a few levels deep. */
const DEEPEST = 64;
const ESCAPES = new Map([['"', '"'], ['\\', '\\'], ['/', '/'], ['b', '\b'], ['f', '\f'], ['n', '\n'], ['r', '\r'], ['t', '\t']]);
const LITERALS = [['true', true], ['false', false], ['null', null]];

/**
 * A JSON text read token by token, by the grammar of RFC 8259 and nothing more lenient, keeping what JSON.parse throws
 * away. JSON.parse takes the last of two members of one name and says nothing, reads 30.0000000000000001 as 30, and
 * resolves a name's escapes without a trace, so one text can say two things. Here
 *   - a member's name is the name once its escapes are resolved, and an object that has one name twice is no JSON;
 *   - every scalar keeps `raw`, the characters of its own token as the text writes them, and a member keeps `nameRaw`,
 *     those of its name;
 *   - `names` counts how often each resolved name is a member's name anywhere in the text, on every level.
 * Answers { top, names }. A node is { value } (what JSON.parse would have made of it) with `raw` for a text, a number
 * or a literal and `members` (a Map from the resolved name to the member's node) for an object. Throws for whatever is
 * not one JSON value from the first character to the last, and for a text nested deeper than DEEPEST.
 */
function tokensOf(text) {
  let at = 0;
  const names = new Map();
  const fail = () => { throw new SyntaxError('This is no JSON text'); };
  const space = () => { while (at < text.length && ' \t\n\r'.includes(text[at])) at += 1; };
  const string = () => {
    const from = at;
    if (text[at] !== '"') fail();
    at += 1;
    let value = '';
    while (text[at] !== '"') {
      const one = text[at];
      if (one === undefined || one < ' ') fail(); // the text ends in it, or a control character is in it unescaped
      if (one !== '\\') {
        value += one;
        at += 1;
      } else if (text[at + 1] === 'u') {
        const hex = text.slice(at + 2, at + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail();
        value += String.fromCharCode(Number.parseInt(hex, 16));
        at += 6;
      } else {
        if (!ESCAPES.has(text[at + 1])) fail();
        value += ESCAPES.get(text[at + 1]);
        at += 2;
      }
    }
    at += 1;
    return { value, raw: text.slice(from, at) };
  };
  const number = () => {
    const form = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    form.lastIndex = at;
    const [raw] = form.exec(text) ?? fail();
    at += raw.length;
    return { value: Number(raw), raw };
  };
  const literal = () => {
    const [raw, value] = LITERALS.find(([word]) => text.startsWith(word, at)) ?? fail();
    at += raw.length;
    return { value, raw };
  };
  // `depth` is how many arrays and objects are open around this value. One more may open only below DEEPEST: the
  // bound is asked when a container is entered, so never more than DEEPEST of them lie in one another.
  const value = (depth) => {
    const one = text[at];
    if ((one === '{' || one === '[') && depth >= DEEPEST) fail();
    if (one === '{') return object(depth);
    if (one === '[') return array(depth);
    if (one === '"') return string();
    if (one === '-' || (one >= '0' && one <= '9')) return number();
    return literal();
  };
  const object = (depth) => {
    at += 1;
    const members = new Map();
    const plain = {};
    space();
    if (text[at] === '}') {
      at += 1;
      return { value: plain, members };
    }
    for (;;) {
      space();
      const name = string();
      space();
      if (text[at] !== ':') fail();
      at += 1;
      space();
      const node = value(depth + 1);
      if (members.has(name.value)) fail(); // one name twice in one object: a text that says two things
      members.set(name.value, { ...node, nameRaw: name.raw });
      Object.defineProperty(plain, name.value, { value: node.value, enumerable: true, writable: true, configurable: true });
      names.set(name.value, (names.get(name.value) ?? 0) + 1);
      space();
      if (text[at] === '}') {
        at += 1;
        return { value: plain, members };
      }
      if (text[at] !== ',') fail();
      at += 1;
    }
  };
  const array = (depth) => {
    at += 1;
    const items = [];
    space();
    if (text[at] === ']') {
      at += 1;
      return { value: items };
    }
    for (;;) {
      space();
      items.push(value(depth + 1).value);
      space();
      if (text[at] === ']') {
        at += 1;
        return { value: items };
      }
      if (text[at] !== ',') fail();
      at += 1;
    }
  };
  space();
  const top = value(0);
  space();
  if (at !== text.length) fail();
  return { top, names };
}

/**
 * The result in the node's answer to one of the script's calls, as tokensOf reads it, or undefined when the answer is
 * not ONE unambiguous success: JSON in strict UTF-8 with no byte-order mark, an object whose version is written "2.0"
 * and whose id is written 1 (the script's; the token itself is asked, so 1.0000000000000001, 1.0 and "1" are other
 * ids), with a result that is an object, with no error beside it, and with no object on any level that names a member
 * twice. The result's node comes with `names`, the count of every member name in the whole text. Whatever cannot be
 * read at all is no answer either.
 */
function resultIn(answer) {
  try {
    const { top, names } = tokensOf(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(answer));
    if (top.members === undefined || top.members.has('error')) return undefined;
    if (top.members.get('jsonrpc')?.raw !== '"2.0"' || top.members.get('id')?.raw !== '1') return undefined;
    const result = top.members.get('result');
    return result?.members === undefined ? undefined : { ...result, names };
  } catch {
    return undefined; // no UTF-8, no JSON, a name twice, or nested too deep
  }
}

/** The ledger's clock in the node's answer to a getTransaction, as chain/keyless.mjs reads it; null when it is not there. */
export function clockIn(answer) {
  const given = resultIn(answer)?.members.get('latestLedgerCloseTime')?.value;
  const seconds = typeof given === 'string' && /^[1-9]\d{0,14}$/.test(given) ? Number(given) : given;
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

/** A protocol number written as text: its digits and nothing else. */
const isProtocol = (value) => typeof value === 'string' && /^[1-9]\d{0,2}$/.test(value);

/**
 * The network that the node's answer to a getNetwork names. The answer counts only as one unambiguous success
 * (resultIn), and the passphrase only as a text that is the result's own member. The protocol counts only when
 *   - exactly one member in the whole text is named protocolVersion, on whatever level and however the name is written
 *     (names are counted with their escapes resolved),
 *   - that one is the result's own member, and its name is written without an escape, and
 *   - its value's own token is the digits of a whole number from 1 to 999 and nothing else, bare or as a text: `30` or
 *     `"30"`. Nothing that only becomes 30 once a number is made of it (30.0000000000000001, 30.0, 3e1), and no text
 *     with an escape in it.
 * It is given back as those digits. Null for whatever else is there.
 */
export function networkIn(answer) {
  const result = resultIn(answer);
  if (result === undefined) return { passphrase: null, protocol: null };
  const passphrase = result.members.get('passphrase')?.value;
  const member = result.members.get('protocolVersion');
  const alone = result.names.get('protocolVersion') === 1 && member?.nameRaw === '"protocolVersion"' && typeof member.raw === 'string';
  const [, , digits] = (alone ? /^("?)([1-9]\d{0,2})\1$/.exec(member.raw) : null) ?? [];
  return { passphrase: typeof passphrase === 'string' ? passphrase : null, protocol: isProtocol(digits) ? digits : null };
}

/**
 * The script of one run. `expected(index)` is the exact text of call number `index` (from 0), or null when there is
 * no such call, or when it cannot be said yet (the simulation before the ledger's clock was heard). `heard(index,
 * answer)` gives the script the node's answer to a call. It keeps the clock from the ninth, and compares what the
 * first and the fifth say of the network with `passphrase` and `protocol`. It answers null, or
 * 'network_not_as_expected': after that word the run is over, and there is no further text.
 */
export function partOneScript({ source, salt, program, protocol, passphrase = TESTNET_PASSPHRASE }) {
  if (!is32(source) || !is32(salt)) throw new TypeError('The source address and the salt are 32 bytes each');
  if (!Buffer.isBuffer(program) || program.length === 0) throw new TypeError('The program is its bytes');
  if (!isProtocol(protocol)) throw new TypeError('The expected protocol is a whole number from 1 to 999, as text');
  const text = (bytes) => bytes.toString('base64');
  const fixed = [
    call('getNetwork', null),
    call('getHealth', null),
    call('getLatestLedger', null),
    call('getTransaction', { hash: NO_TRANSACTION }),
    call('getNetwork', null),
    call('getLedgerEntries', { keys: [text(accountKey(source))] }),
    call('getLedgerEntries', { keys: [text(programKey(sha256(program)))] }),
    call('getLedgerEntries', { keys: [text(instanceKey(contractId(passphrase, source, salt)))] }),
    call('getTransaction', { hash: NO_TRANSACTION }),
  ];
  let closedAt = null;
  let over = false; // an answer named another network or another protocol
  return Object.freeze({
    length: SCRIPT_METHODS.length,
    expected(index) {
      if (over) return null;
      if (Number.isInteger(index) && index >= 0 && index < fixed.length) return fixed[index];
      if (index !== SIMULATION || closedAt === null) return null;
      return call('simulateTransaction', { transaction: text(uploadDraft(source, program, closedAt + VALID_SECONDS)) });
    },
    heard(index, answer) {
      if (index === CLOCK) closedAt = clockIn(answer);
      if (!NETWORK.includes(index)) return null;
      const said = networkIn(answer);
      if (said.passphrase === passphrase && said.protocol === protocol) return null;
      over = true;
      return 'network_not_as_expected';
    },
  });
}
