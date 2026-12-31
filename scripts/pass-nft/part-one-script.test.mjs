// node --import tsx --test scripts/pass-nft/part-one-script.test.mjs
// The script of a Part One run (part-one-script.mjs): its hand-written bytes against what the Stellar library writes,
// and its ten texts against what the mode itself sends to a made-up RPC on this machine's loopback. No network.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Account, Address, BASE_FEE, Contract, Networks, Operation, StrKey, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { VALID_SECONDS as THE_READERS_SECONDS, Reader, checkAccess, contractAddress } from './chain/keyless.mjs';
import { partOne } from './chain/part-one.mjs';
import {
  NO_TRANSACTION, SCRIPT_METHODS, TESTNET_PASSPHRASE, VALID_SECONDS,
  accountKey, clockIn, contractId, instanceKey, networkIn, partOneScript, programKey, uploadDraft,
} from './part-one-script.mjs';
import { SELF_NAMING } from './reads-relay.mjs';
import { PART_ONE_CALLS, standInRpc } from './rpc-stand-in.mjs';

const THE_FILE = fileURLToPath(new URL('./part-one-script.mjs', import.meta.url));
const REFERENCE = 'a reference that is printed nowhere';
const sha256 = (data) => createHash('sha256').update(data).digest();
const addressOf = (source) => StrKey.encodeEd25519PublicKey(source);
/** The library's own draft of an upload, as chain/keyless.mjs builds it. */
const theLibrarysDraft = (source, program, maxTime) =>
  new TransactionBuilder(new Account(addressOf(source), '0'), {
    fee: BASE_FEE, networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime },
  })
    .addOperation(Operation.uploadContractWasm({ wasm: program }))
    .build();
/** An answer to a getTransaction as the node writes it, with the ledger's clock as text. */
const answerWithClock = (seconds) =>
  Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { status: 'NOT_FOUND', latestLedgerCloseTime: String(seconds) } }));
/** An answer to a getNetwork. A member that is undefined is not in it. */
const answerOnNetwork = (passphrase, protocolVersion) =>
  Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { passphrase, protocolVersion } }));
/** A server on this machine's loopback that answers as the stand-in does. `hear` gets each request, its body and the answer. */
async function serve(t, standIn, hear = () => {}) {
  const server = createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    const body = Buffer.concat(parts);
    const reply = Buffer.from(JSON.stringify(standIn.answer(JSON.parse(body.toString('utf8')))));
    hear(request, body, reply);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(reply);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test('the passphrase, the time limit and the order of the methods are the library\'s, the reader\'s and the stand-in\'s', () => {
  assert.equal(TESTNET_PASSPHRASE, Networks.TESTNET);
  assert.equal(VALID_SECONDS, THE_READERS_SECONDS);
  assert.deepEqual([...SCRIPT_METHODS], [...PART_ONE_CALLS]);
  assert.equal(NO_TRANSACTION, '0'.repeat(64));
});

test('the file loads nothing but node\'s own hashing: no library that could sign or send is loaded outside the sandbox', () => {
  const loaded = [...readFileSync(THE_FILE, 'utf8').matchAll(/^import .* from '([^']+)';$/gm)].map(([, from]) => from);
  assert.deepEqual(loaded, ['node:crypto']);
  assert.doesNotMatch(readFileSync(THE_FILE, 'utf8'), /\bimport\(|\brequire\(/);
});

test('the three ledger keys and the contract address: byte for byte what the library writes, for random values', () => {
  for (let round = 0; round < 25; round += 1) {
    const [source, salt, hash] = [randomBytes(32), randomBytes(32), randomBytes(32)];
    const address = addressOf(source);
    assert.deepEqual(
      accountKey(source),
      xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: new Address(address).toScAddress().accountId() })).toXDR()
    );
    assert.deepEqual(programKey(hash), xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash })).toXDR());
    // The address as the reader itself works it out, with the library.
    const theReaders = contractAddress({ passphrase: Networks.TESTNET, issuer: address, salt: salt.toString('hex') });
    const contract = contractId(TESTNET_PASSPHRASE, source, salt);
    assert.equal(StrKey.encodeContract(contract), theReaders);
    assert.deepEqual(instanceKey(contract), new Contract(theReaders).getFootprint().toXDR());
  }
});

test('the draft: byte for byte what the library builds, for programs of every length around a word boundary', () => {
  for (const length of [1, 2, 3, 4, 5, 6, 7, 8, 300, 16_262]) {
    const [source, program] = [randomBytes(32), randomBytes(length)];
    const maxTime = 1_800_000_000 + length;
    const theirs = theLibrarysDraft(source, program, maxTime).toEnvelope().toXDR();
    assert.deepEqual(uploadDraft(source, program, maxTime), theirs, `a program of ${length} bytes`);
  }
  // Our program's length gives the size the README names.
  assert.equal(uploadDraft(randomBytes(32), randomBytes(16_262), 1_800_000_000).length, 16_372);
});

test('values that a key or a draft cannot be built from are refused', () => {
  const [good, short] = [randomBytes(32), randomBytes(31)];
  assert.throws(() => accountKey(short), TypeError);
  assert.throws(() => accountKey(good.toString('hex')), TypeError);
  assert.throws(() => programKey(short), TypeError);
  assert.throws(() => contractId(TESTNET_PASSPHRASE, good, short), TypeError);
  assert.throws(() => contractId(null, good, good), TypeError);
  assert.throws(() => instanceKey(short), TypeError);
  assert.throws(() => uploadDraft(good, Buffer.alloc(0), 1_800_000_000), TypeError);
  assert.throws(() => uploadDraft(good, randomBytes(8), 0), TypeError);
  assert.throws(() => uploadDraft(good, randomBytes(8), 1.5), TypeError);
  assert.throws(() => uploadDraft(good, randomBytes(8), '1800000000'), TypeError);
  assert.throws(() => partOneScript({ source: good, salt: short, program: randomBytes(8), protocol: '30' }), /source address and the salt/);
  assert.throws(() => partOneScript({ source: good, salt: good, program: 'bytes', protocol: '30' }), /The program is its bytes/);
});

test('without the expected protocol, written as its digits, there is no script', () => {
  const [source, salt, program] = [randomBytes(32), randomBytes(32), randomBytes(8)];
  for (const protocol of [undefined, null, 30, '', '0', '030', '1000', '30 ', '30\n', '-1', '3e1', ['30']]) {
    assert.throws(() => partOneScript({ source, salt, program, protocol }), { name: 'TypeError', message: /The expected protocol/ }, JSON.stringify(protocol));
  }
  assert.equal(partOneScript({ source, salt, program, protocol: '30' }).length, 10);
});

test('the ledger\'s clock is read from an answer in the two forms a node gives it, and from nothing else', () => {
  const answer = (value) => Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { latestLedgerCloseTime: value } }));
  assert.equal(clockIn(answer('1800000000')), 1_800_000_000);
  assert.equal(clockIn(answer(1_800_000_000)), 1_800_000_000);
  for (const other of [['1800000000'], '0', 0, -5, '18e8', '1800000000.5', 1.5, ' 1800000000', '01800000000', null, {}, true]) {
    assert.equal(clockIn(answer(other)), null, JSON.stringify(other));
  }
  assert.equal(clockIn(Buffer.from('{"jsonrpc":"2.0","id":1,"result":{}}')), null);
  assert.equal(clockIn(Buffer.from('{"jsonrpc":"2.0","id":1,"error":{"code":-32603}}')), null);
  assert.equal(clockIn(Buffer.from('no answer at all')), null);
  assert.equal(clockIn(Buffer.from([0xff, 0xfe])), null);
  // Only one unambiguous success counts here too: a text that says two things, or a success and an error, is none.
  for (const [what, text] of [
    ['two clocks, the last one right', '{"jsonrpc":"2.0","id":1,"result":{"latestLedgerCloseTime":"1700000000","latestLedgerCloseTime":"1800000000"}}'],
    ['an error beside the result', '{"jsonrpc":"2.0","id":1,"result":{"latestLedgerCloseTime":"1800000000"},"error":{"code":-32603}}'],
    ['another id', '{"jsonrpc":"2.0","id":2,"result":{"latestLedgerCloseTime":"1800000000"}}'],
    ['no version', '{"id":1,"result":{"latestLedgerCloseTime":"1800000000"}}'],
  ]) {
    assert.equal(clockIn(Buffer.from(text)), null, what);
  }
});

test('the network is read from an answer by the types a node gives it: the passphrase as text, the protocol as a number or its digits', () => {
  assert.deepEqual(networkIn(answerOnNetwork(TESTNET_PASSPHRASE, 30)), { passphrase: TESTNET_PASSPHRASE, protocol: '30' });
  assert.deepEqual(networkIn(answerOnNetwork('another', '30')), { passphrase: 'another', protocol: '30' });
  for (const other of [[TESTNET_PASSPHRASE], null, undefined, 5, true, {}]) {
    assert.deepEqual(networkIn(answerOnNetwork(other, 30)), { passphrase: null, protocol: '30' }, JSON.stringify(other));
  }
  for (const nothing of ['{"jsonrpc":"2.0","id":1,"result":null}', '{"jsonrpc":"2.0","id":1,"error":{"code":-32603}}', '[]', 'null', 'no answer at all', '']) {
    assert.deepEqual(networkIn(Buffer.from(nothing)), { passphrase: null, protocol: null }, nothing);
  }
  assert.deepEqual(networkIn(Buffer.from([0xff, 0xfe])), { passphrase: null, protocol: null });
});

test('an answer counts only as one unambiguous success: its version, its id, a result, no error, and no member named twice', () => {
  const right = { passphrase: TESTNET_PASSPHRASE, protocol: '30' };
  const nothing = { passphrase: null, protocol: null };
  const named = JSON.stringify(TESTNET_PASSPHRASE);
  const result = `{"passphrase":${named},"protocolVersion":30}`;
  const answer = (members) => Buffer.from(`{${members}}`);
  assert.deepEqual(networkIn(answer(`"jsonrpc":"2.0","id":1,"result":${result}`)), right);
  assert.deepEqual(networkIn(answer(` "id" : 1 ,\n "result" :\t${result} , "jsonrpc" : "2.0" `)), right, 'white space and another order say nothing else');
  // A member's name and a colon inside a text are no member, and two names that differ in a letter's case are two.
  const note = '"note":"\\"protocolVersion\\": 29, \\\\","protocolversion":29';
  assert.deepEqual(networkIn(answer(`"jsonrpc":"2.0","id":1,"result":{"passphrase":${named},"protocolVersion":30,${note}}`)), right);
  for (const [what, members] of [
    ['no version', `"id":1,"result":${result}`],
    ['version 1.0', `"jsonrpc":"1.0","id":1,"result":${result}`],
    ['the version as a number', `"jsonrpc":2.0,"id":1,"result":${result}`],
    ['no id', `"jsonrpc":"2.0","result":${result}`],
    ['another id', `"jsonrpc":"2.0","id":2,"result":${result}`],
    ['the id as text', `"jsonrpc":"2.0","id":"1","result":${result}`],
    ['an id of null', `"jsonrpc":"2.0","id":null,"result":${result}`],
    ['an error beside the result', `"jsonrpc":"2.0","id":1,"result":${result},"error":{"code":-32603}`],
    ['an error of null beside the result', `"jsonrpc":"2.0","id":1,"result":${result},"error":null`],
    ['the result in a list', `"jsonrpc":"2.0","id":1,"result":[${result}]`],
    ['two protocols, the last one right', `"jsonrpc":"2.0","id":1,"result":{"passphrase":${named},"protocolVersion":29,"protocolVersion":30}`],
    ['two protocols, the first one right', `"jsonrpc":"2.0","id":1,"result":{"passphrase":${named},"protocolVersion":30,"protocolVersion":29}`],
    ['the same protocol twice', `"jsonrpc":"2.0","id":1,"result":{"passphrase":${named},"protocolVersion":30,"protocolVersion":30}`],
    ['two protocols, the name of one written with an escape', `"jsonrpc":"2.0","id":1,"result":{"passphrase":${named},"protocolVersion":29,"protocol\\u0056ersion":30}`],
    ['two passphrases, the last one right', `"jsonrpc":"2.0","id":1,"result":{"passphrase":"another","passphrase":${named},"protocolVersion":30}`],
    ['two results, the last one right', `"jsonrpc":"2.0","id":1,"result":{"passphrase":"another","protocolVersion":29},"result":${result}`],
    ['two ids, the last one right', `"jsonrpc":"2.0","id":2,"id":1,"result":${result}`],
    ['two versions, the last one right', `"jsonrpc":"1.0","jsonrpc":"2.0","id":1,"result":${result}`],
    ['a member named twice deeper inside', `"jsonrpc":"2.0","id":1,"result":{"passphrase":${named},"protocolVersion":30,"more":[{"a":1,"a":2}]}`],
  ]) {
    assert.doesNotThrow(() => JSON.parse(`{${members}}`), `${what}: it is JSON, and JSON.parse alone would take it`);
    assert.deepEqual(networkIn(answer(members)), nothing, what);
  }
  // The bound is on what lies in one another, asked when an array or object is entered: 64 of them are read, the
  // answer's own two included, and 65 are not.
  const nested = (arrays) => answer(`"jsonrpc":"2.0","id":1,"result":{"passphrase":${named},"protocolVersion":30,"more":${'['.repeat(arrays)}1${']'.repeat(arrays)}}`);
  assert.deepEqual(networkIn(nested(62)), right, '64 in one another');
  assert.deepEqual(networkIn(nested(63)), nothing, '65 in one another');
  // Nested deeper than can be looked through: no answer, and no error either.
  const deep = 200_000;
  assert.deepEqual(networkIn(Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"more":${'['.repeat(deep)}${']'.repeat(deep)}}}`)), nothing);
});

test('a protocol in an answer counts for the script exactly when the tool\'s reader takes it, and as the same text', async (t) => {
  // The reader's own rule for a protocol is not exported (chain/keyless.mjs, protocolOf). So the reader itself is asked:
  // it opens on a made-up RPC that reports the value with its passphrase and with its newest ledger, and says what it
  // read, or that this is no answer.
  const standIn = standInRpc();
  const settings = {
    network: 'testnet', passphrase: Networks.TESTNET, issuer: addressOf(randomBytes(32)),
    salt: randomBytes(32).toString('hex'), wasmSha256: randomBytes(32).toString('hex'),
  };
  const access = checkAccess(settings, await serve(t, standIn), { PASS_NFT_TESTNET_APPROVAL: REFERENCE });
  const theReaders = async () => {
    try {
      const reader = await Reader.open(settings, access);
      return (await reader.health()).networkProtocol;
    } catch (error) {
      assert.deepEqual([error.name, error.message], ['LedgerUnavailable', 'rpc_answer']);
      return null;
    }
  };
  const taken = [];
  for (const value of [
    1, 30, 999, '1', '30', '999', // the forms that a node gives
    0, -30, 1000, 30.5, 1e21, '0', '030', '1000', '-30', '+30', '30.0', ' 30', '30 ', '30\n', '3e1', '0x1e', '',
    [30], ['30'], [], {}, { 30: 30 }, true, false, null, undefined,
  ]) {
    standIn.world.protocol = value;
    const { protocol } = networkIn(answerOnNetwork(TESTNET_PASSPHRASE, value));
    assert.equal(protocol, await theReaders(), JSON.stringify(value));
    if (protocol !== null) taken.push(protocol);
  }
  assert.deepEqual(taken, ['1', '30', '999', '1', '30', '999']);
});

test('the first and the fifth answer have to name the network and the protocol as expected, or the script is over', () => {
  const words = { source: randomBytes(32), salt: randomBytes(32), program: randomBytes(300), protocol: '30' };
  for (const index of [0, 4]) {
    for (const right of [30, '30']) {
      const script = partOneScript(words);
      assert.equal(script.heard(index, answerOnNetwork(TESTNET_PASSPHRASE, right)), null, JSON.stringify(right));
      assert.equal(typeof script.expected(index + 1), 'string', 'and the script goes on');
    }
    // A right answer stays right however it is spaced and ordered, with members beside it whose names only resemble.
    for (const right of ['30', '"30"']) {
      const spaced = ` {\n "result" : { "friendbotUrl" : "https://friendbot.stellar.org/" , "protocolVersion" : ${right} , "passphrase" : ${JSON.stringify(TESTNET_PASSPHRASE)} , "inner" : { "protocol" : [ 31 , { "version" : 31 , "ProtocolVersion" : 31 } ] } } ,\t"id" : 1 , "jsonrpc" : "2.0" }\r\n`;
      const script = partOneScript(words);
      assert.equal(script.heard(index, Buffer.from(spaced)), null, spaced);
      assert.equal(typeof script.expected(index + 1), 'string', 'and the script goes on');
    }
    for (const [what, answer] of [
      ['protocol 29', answerOnNetwork(TESTNET_PASSPHRASE, 29)],
      ['the right protocol in a list', answerOnNetwork(TESTNET_PASSPHRASE, [30])],
      ['the right digits and a space', answerOnNetwork(TESTNET_PASSPHRASE, '30 ')],
      ['no protocol', answerOnNetwork(TESTNET_PASSPHRASE, undefined)],
      ['another passphrase', answerOnNetwork(Networks.PUBLIC, 30)],
      ['the right passphrase in a list', answerOnNetwork([TESTNET_PASSPHRASE], 30)],
      ['no passphrase', answerOnNetwork(undefined, 30)],
      ['an error of the node\'s', Buffer.from('{"jsonrpc":"2.0","id":1,"error":{"code":-32603}}')],
      ['two protocols, the last one right', Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":29,"protocolVersion":30}}`)],
      ['two results, the last one right', Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":29},"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":30}}`)],
      // JSON.parse makes 30 of each of these three. The text is asked before a number is made of it.
      ['a number that rounds to the right protocol', Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":30.0000000000000001}}`)],
      ['the right protocol with a fraction of nothing', Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":30.0}}`)],
      ['the right protocol as a power of ten', Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":3e1}}`)],
      ['the right protocol under a name written with an escape', Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocol\\u0056ersion":30}}`)],
      ['the right protocol, and another one deeper inside', Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"inner":{"protocolVersion":29},"protocolVersion":30}}`)],
      ['the right answer with a byte that is no UTF-8 in it', Buffer.concat([Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":30,"more":"`), Buffer.from([0xff]), Buffer.from('"}}')])],
      ['the right result and an error beside it', Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":30},"error":{"code":-32603}}`)],
      ['the right result for another id', Buffer.from(`{"jsonrpc":"2.0","id":2,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":30}}`)],
      // The reviewer's two: a name written with an escape counts as the name it reads as, wherever it stands.
      ['a number that rounds under an escaped name, and the right protocol deeper inside', Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocol\\u0056ersion":30.0000000000000001,"inner":{"protocolVersion":30}}}`)],
      ['the right protocol, and another one deeper inside under an escaped name', Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":30,"inner":{"protocol\\u0056ersion":31}}}`)],
      ['the right protocol, and the same once more inside a list', Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":30,"list":[{"protocolVersion":30}]}}`)],
      ['the right protocol beside the result and not in it', Buffer.from(`{"jsonrpc":"2.0","id":1,"protocolVersion":30,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)}}}`)],
      ['the right digits written with escapes', Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":"\\u0033\\u0030"}}`)],
      ['an id that rounds to the script\'s', Buffer.from(`{"jsonrpc":"2.0","id":1.0000000000000001,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":30}}`)],
      ['the script\'s id with a fraction of nothing', Buffer.from(`{"jsonrpc":"2.0","id":1.0,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":30}}`)],
      ['the script\'s id as a text', Buffer.from(`{"jsonrpc":"2.0","id":"1","result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":30}}`)],
      ['the version written with an escape', Buffer.from(`{"jsonrpc":"2\\u002e0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":30}}`)],
      ['the right answer after a byte-order mark', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), answerOnNetwork(TESTNET_PASSPHRASE, 30)])],
      ['the right answer and something after it', Buffer.concat([answerOnNetwork(TESTNET_PASSPHRASE, 30), Buffer.from('{}')])],
      ['the right answer with a comma too many', Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":${JSON.stringify(TESTNET_PASSPHRASE)},"protocolVersion":30,}}`)],
      ['no answer at all', Buffer.from('')],
    ]) {
      const script = partOneScript(words);
      script.heard(8, answerWithClock(1_800_000_000)); // so that the simulation could be said, too
      assert.equal(typeof script.expected(9), 'string');
      assert.equal(script.heard(index, answer), 'network_not_as_expected', `${what}, answer ${index + 1}`);
      const nothingMore = () => Array.from({ length: 10 }, (none, at) => script.expected(at)).every((text) => text === null);
      assert.ok(nothingMore(), `${what}: no further text`);
      script.heard(index, answerOnNetwork(TESTNET_PASSPHRASE, 30));
      assert.ok(nothingMore(), 'and a right answer after it does not bring one back');
    }
  }
  // At every other place an answer that names another network says nothing about the network.
  const script = partOneScript(words);
  for (const index of [1, 2, 3, 5, 6, 7, 8, 9]) assert.equal(script.heard(index, answerOnNetwork(Networks.PUBLIC, 29)), null, String(index));
  assert.equal(typeof script.expected(0), 'string');
});

test('the script: nine texts that are fixed from the start, and the simulation only after the ninth answer gave the clock', () => {
  const [source, salt, program] = [randomBytes(32), randomBytes(32), randomBytes(300)];
  const script = partOneScript({ source, salt, program, protocol: '30' });
  assert.equal(script.length, 10);
  const call = (method, params) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
  const key = (bytes) => bytes.toString('base64');
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map((index) => script.expected(index)), [
    call('getNetwork', null),
    call('getHealth', null),
    call('getLatestLedger', null),
    call('getTransaction', { hash: NO_TRANSACTION }),
    call('getNetwork', null),
    call('getLedgerEntries', { keys: [key(accountKey(source))] }),
    call('getLedgerEntries', { keys: [key(programKey(sha256(program)))] }),
    call('getLedgerEntries', { keys: [key(instanceKey(contractId(TESTNET_PASSPHRASE, source, salt)))] }),
    call('getTransaction', { hash: NO_TRANSACTION }),
  ]);
  for (const none of [-1, 10, 11, 1.5, '3', null, undefined]) assert.equal(script.expected(none), null, String(none));

  // No simulation can be said before the clock. An answer to another call, or one without a clock, changes nothing.
  assert.equal(script.expected(9), null);
  script.heard(3, answerWithClock(1_800_000_000));
  assert.equal(script.expected(9), null);
  script.heard(8, Buffer.from('{"jsonrpc":"2.0","id":1,"result":{}}'));
  assert.equal(script.expected(9), null);

  script.heard(8, answerWithClock(1_800_000_000));
  const theirs = theLibrarysDraft(source, program, 1_800_000_000 + VALID_SECONDS);
  assert.equal(script.expected(9), call('simulateTransaction', { transaction: theirs.toXDR() }));
  // A later ninth answer without a clock takes the simulation away again: it is said from the last one heard.
  script.heard(8, Buffer.from('{}'));
  assert.equal(script.expected(9), null);
});

test('the mode itself: every call it sends is, byte for byte, the script\'s text for that place', async (t) => {
  const WASM = Buffer.concat([Buffer.from('\0asm', 'latin1'), randomBytes(301)]);
  const standIn = standInRpc();
  const sent = []; // each call's body exactly as it arrived
  const named = []; // what the library said of itself with each call
  const answered = []; // each answer's bytes exactly as they left
  const rpcUrl = await serve(t, standIn, ({ headers }, body, reply) => {
    sent.push(body.toString('utf8'));
    named.push(Object.fromEntries(Object.keys(SELF_NAMING).map((name) => [name, headers[name]])));
    answered.push(reply);
  });
  const folder = mkdtempSync(join(tmpdir(), 'ng-pass-script-'));
  t.after(() => { rmSync(folder, { recursive: true, force: true }); });
  const wasm = join(folder, 'program.wasm');
  writeFileSync(wasm, WASM);
  const [source, salt] = [randomBytes(32), randomBytes(32)];
  const lines = [];
  const code = await partOne(
    {
      source: source.toString('hex'), salt: salt.toString('hex'), wasm,
      rpcUrl, protocol: '30', maxFeeStroops: '10900000',
    },
    {
      env: { PASS_NFT_TESTNET_APPROVAL: REFERENCE },
      print: (line) => lines.push(String(line)),
      record: { bytes: WASM.length, sha256: sha256(WASM).toString('hex') },
    }
  );
  assert.equal(code, 0, lines.join('\n'));
  assert.equal(sent.length, 10);

  // The script is built from what the launcher holds before the sandbox starts, and hears each answer as the relay would.
  const script = partOneScript({ source, salt, program: WASM, protocol: '30' });
  for (let index = 0; index < script.length; index += 1) {
    assert.equal(sent[index], script.expected(index), `call ${index + 1}, ${SCRIPT_METHODS[index]}`);
    assert.equal(script.heard(index, answered[index]), null);
    // The relay writes these three itself and passes on none of the library's. They are what the library would have said.
    assert.deepEqual(named[index], { ...SELF_NAMING }, `call ${index + 1}, how the library names itself`);
  }
  assert.equal(script.expected(10), null);
});
