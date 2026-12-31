// node --import tsx --test scripts/pass-nft/chain/part-one.test.mjs
// The Part One mode against a made-up RPC on this machine's loopback (rpc-stand-in.mjs). No network.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Address, Contract, StrKey, xdr } from '@stellar/stellar-sdk';
import { PART_ONE_CALLS, TESTNET_PASSPHRASE, standInRpc } from '../rpc-stand-in.mjs';
import { MOST_STROOPS, partOne } from './part-one.mjs';

const PART_ONE = fileURLToPath(new URL('./part-one.mjs', import.meta.url));
const NO_TRANSACTION = '0'.repeat(64);
const REFERENCE = 'a reference that is printed nowhere';
const sha256 = (data) => createHash('sha256').update(data).digest();
/** A made-up program, and a record that names it. The real file is not in the repository. */
const WASM = Buffer.concat([Buffer.from('\0asm', 'latin1'), Buffer.alloc(300, 7)]);
const RECORD = { bytes: WASM.length, sha256: sha256(WASM).toString('hex') };

/** A stand-in on the loopback, a program file, and six words that are right for both. */
async function setUp(t, holds = {}) {
  const standIn = standInRpc(holds);
  const other = []; // whatever arrived that is no POST to "/" with one of the six reads
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    let reply = null;
    try {
      reply = request.method === 'POST' && request.url === '/' ? standIn.answer(JSON.parse(body)) : null;
    } catch {
      reply = null;
    }
    if (!reply) {
      other.push(`${request.method} ${request.url}`);
      response.writeHead(400);
      response.end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(reply));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const folder = mkdtempSync(join(tmpdir(), 'ng-pass-part-one-'));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
    rmSync(folder, { recursive: true, force: true });
    assert.deepEqual(other, [], 'nothing but the six reads arrived');
  });
  const wasm = join(folder, 'program.wasm');
  writeFileSync(wasm, WASM);
  const words = {
    source: randomBytes(32).toString('hex'),
    salt: randomBytes(32).toString('hex'),
    wasm,
    rpcUrl: `http://127.0.0.1:${server.address().port}`,
    protocol: '30',
    maxFeeStroops: '10900000',
  };
  const run = async (change = {}, env = { PASS_NFT_TESTNET_APPROVAL: REFERENCE }) => {
    const lines = [];
    const code = await partOne({ ...words, ...change }, { env, print: (line) => lines.push(String(line)), record: RECORD });
    return { code, text: lines.join('\n') };
  };
  return { standIn, world: standIn.world, folder, words, run, methods: () => standIn.asked.map(({ method }) => method) };
}

// The three places Part One looks at, worked out here from the words and not with the tool's own functions.
const addressOf = (sourceHex) => StrKey.encodeEd25519PublicKey(Buffer.from(sourceHex, 'hex'));
const accountKey = (sourceHex) =>
  xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: new Address(addressOf(sourceHex)).toScAddress().accountId() })).toXDR('base64');
const programKey = () => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: sha256(WASM) })).toXDR('base64');
function contractOf(sourceHex, saltHex) {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: sha256(Buffer.from(TESTNET_PASSPHRASE, 'utf8')),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(addressOf(sourceHex)).toScAddress(),
          salt: Buffer.from(saltHex, 'hex'),
        })
      ),
    })
  );
  return StrKey.encodeContract(sha256(preimage.toXDR()));
}
const instanceKey = (sourceHex, saltHex) => new Contract(contractOf(sourceHex, saltHex)).getFootprint().toXDR('base64');

const stopped = ({ code, text }, word) => {
  assert.equal(code, 1, text);
  assert.match(text, new RegExp(`STOP \\(${word}\\)`));
};
const notSimulated = (rig) => assert.ok(!rig.methods().includes('simulateTransaction'), 'no simulation was asked for');

test('an empty network: exactly the ten calls in their order, each with the planned content, and one simulation', async (t) => {
  const rig = await setUp(t);
  const { source, salt } = rig.words;
  const { code, text } = await rig.run();
  assert.equal(code, 0, text);
  assert.deepEqual(rig.methods(), [...PART_ONE_CALLS]);

  const params = rig.standIn.asked.map((call) => call.params);
  // The library writes a call without parameters as `params: null`.
  for (const index of [0, 1, 2, 4]) assert.equal(params[index], null, PART_ONE_CALLS[index]);
  assert.deepEqual(params[3], { hash: NO_TRANSACTION });
  assert.deepEqual(params[8], { hash: NO_TRANSACTION });
  assert.deepEqual(params[5], { keys: [accountKey(source)] });
  assert.deepEqual(params[6], { keys: [programKey()] });
  assert.deepEqual(params[7], { keys: [instanceKey(source, salt)] });

  // The one simulation: an unsigned upload of the recorded program from the source address, and nothing else in it.
  assert.deepEqual(Object.keys(params[9]), ['transaction']);
  const envelope = xdr.TransactionEnvelope.fromXDR(params[9].transaction, 'base64');
  assert.equal(envelope.toXDR('base64'), params[9].transaction);
  assert.equal(envelope.switch().name, 'envelopeTypeTx');
  assert.equal(envelope.v1().signatures().length, 0);
  const tx = envelope.v1().tx();
  assert.equal(StrKey.encodeEd25519PublicKey(tx.sourceAccount().ed25519()), addressOf(source));
  assert.equal(tx.fee(), 100);
  assert.equal(tx.seqNum().toString(), '1');
  assert.equal(tx.memo().switch().name, 'memoNone');
  assert.equal(tx.cond().switch().name, 'precondTime');
  assert.equal(tx.cond().timeBounds().minTime().toString(), '0');
  assert.equal(tx.ext().switch(), 0);
  assert.equal(tx.operations().length, 1);
  const [only] = tx.operations();
  assert.ok(!only.sourceAccount(), 'the operation names no source of its own'); // the library gives undefined for none
  const call = only.body().invokeHostFunctionOp();
  assert.equal(call.hostFunction().switch().name, 'hostFunctionTypeUploadContractWasm');
  assert.ok(call.hostFunction().wasm().equals(WASM));
  assert.equal(call.auth().length, 0);

  assert.match(text, new RegExp(`Source address ${addressOf(source)}: 32 random bytes`));
  assert.match(text, /RPC: "healthy", protocol "30"/);
  assert.match(text, /Source account: no such account\./);
  assert.match(text, /Program: not on the ledger\./);
  assert.match(text, new RegExp(`Contract address ${contractOf(source, salt)}: nothing there\\.`));
  assert.match(text, /Upload, simulated once: at most 2000100 stroops \(0\.2000100 XLM\), rent included\. Within the ceiling of 10900000/);
  assert.match(text, /Nothing was signed or sent/);
  assert.ok(!text.includes(REFERENCE), 'the approval\'s reference is not printed');
  assert.ok(!text.includes(rig.words.rpcUrl), 'the RPC address is not printed');
});

test('an RPC that does not call itself healthy: three calls, then nothing more', async (t) => {
  const rig = await setUp(t, { health: 'unhealthy' });
  const result = await rig.run();
  stopped(result, 'not_as_expected');
  assert.match(result.text, /the RPC does not call itself healthy/);
  assert.deepEqual(rig.methods(), PART_ONE_CALLS.slice(0, 3));
});

test('another protocol than the expected one, newer or older: three calls, then nothing more', async (t) => {
  for (const [network, expected] of [[31, '30'], [30, '23'], [23, '30']]) {
    const rig = await setUp(t, { protocol: network });
    const result = await rig.run({ protocol: expected });
    stopped(result, 'not_as_expected');
    assert.match(result.text, new RegExp(`the network is on protocol "${network}", and ${expected} was expected`));
    assert.deepEqual(rig.methods(), PART_ONE_CALLS.slice(0, 3));
  }
});

test('a health or a protocol in another form than an RPC gives it is no answer: a list holding the right word does not pass', async (t) => {
  const noAnswer = ({ code, text }) => {
    assert.equal(code, 1, text);
    assert.match(text, /STOP: the ledger could not be read \(rpc_answer\)/);
  };
  // The health as a list holding the right word.
  const health = await setUp(t, { health: ['healthy'] });
  noAnswer(await health.run());
  assert.deepEqual(health.methods(), PART_ONE_CALLS.slice(0, 3));

  // The protocol as a list holding the right number, in the first answer already, which carries the passphrase.
  const network = await setUp(t, { protocol: [30] });
  noAnswer(await network.run());
  assert.deepEqual(network.methods(), PART_ONE_CALLS.slice(0, 1));

  // The same in the newest ledger's answer only. The stand-in reads its world once for each answer, so the second
  // reading of the protocol is the newest ledger's.
  const newest = await setUp(t);
  let readings = 0;
  Object.defineProperty(newest.world, 'protocol', { get: () => ((readings += 1) === 2 ? [30] : 30) });
  noAnswer(await newest.run());
  assert.deepEqual(newest.methods(), PART_ONE_CALLS.slice(0, 3));

  // Its digits as text are the other form an RPC gives, and pass.
  const asText = await setUp(t, { protocol: '30' });
  const result = await asText.run();
  assert.equal(result.code, 0, result.text);
  assert.deepEqual(asText.methods(), [...PART_ONE_CALLS]);
});

test('the protocol that the RPC reports with its passphrase has to be the expected one too', async (t) => {
  const rig = await setUp(t);
  let readings = 0;
  Object.defineProperty(rig.world, 'protocol', { get: () => ((readings += 1) === 1 ? 29 : 30) });
  const result = await rig.run();
  stopped(result, 'not_as_expected');
  assert.match(result.text, /with its passphrase the RPC reported protocol "29", and 30 was expected/);
  assert.doesNotMatch(result.text, /the network is on protocol/);
  assert.deepEqual(rig.methods(), PART_ONE_CALLS.slice(0, 3));
  notSimulated(rig);
});

test('a source account that exists stops Part One before the program is asked for, and nothing is simulated', async (t) => {
  const rig = await setUp(t, { account: true });
  const result = await rig.run();
  stopped(result, 'not_empty');
  assert.match(result.text, /The source account exists/);
  notSimulated(rig);
  // The driver's look and the reader's own: both at the account, and no key after it.
  const keys = rig.standIn.asked.filter(({ method }) => method === 'getLedgerEntries').map(({ params }) => params.keys);
  assert.deepEqual(keys, [[accountKey(rig.words.source)], [accountKey(rig.words.source)]]);
});

test('a program that is on the ledger already stops Part One: no simulation of an upload, and no creation exists to simulate', async (t) => {
  const rig = await setUp(t, { program: WASM });
  const result = await rig.run();
  stopped(result, 'not_empty');
  assert.match(result.text, /The program is on this ledger already/);
  assert.deepEqual(rig.methods(), PART_ONE_CALLS.slice(0, 7));
  notSimulated(rig);
});

test('something at the contract address stops Part One before the simulation', async (t) => {
  const rig = await setUp(t, { instance: true });
  const result = await rig.run();
  stopped(result, 'not_empty');
  assert.match(result.text, /Something exists at the contract address/);
  assert.deepEqual(rig.methods(), PART_ONE_CALLS.slice(0, 8));
  notSimulated(rig);
});

test('a simulation that the network refuses is Part One\'s answer: asked once, and not again', async (t) => {
  const rig = await setUp(t, { simulationError: 'HostError: Error(Storage, MissingValue)\nmore lines\nthat are not printed' });
  const result = await rig.run();
  stopped(result, 'simulation_refused');
  assert.match(result.text, /HostError: Error\(Storage, MissingValue\)/);
  assert.ok(!result.text.includes('more lines'));
  assert.deepEqual(rig.methods(), [...PART_ONE_CALLS]);
});

test('a simulated fee above the ceiling: said, exit 1, one simulation', async (t) => {
  const rig = await setUp(t, { resourceFee: 10_900_000 });
  const result = await rig.run();
  stopped(result, 'over_the_ceiling');
  assert.match(result.text, /at most 10900100 stroops .* ABOVE the ceiling of 10900000/);
  assert.equal(rig.methods().filter((method) => method === 'simulateTransaction').length, 1);

  // Exactly at the ceiling is within it.
  const atIt = await setUp(t, { resourceFee: 10_899_900 });
  const within = await atIt.run();
  assert.equal(within.code, 0, within.text);
  assert.match(within.text, /at most 10900000 stroops .* Within the ceiling of 10900000/);
});

test('an RPC that serves another network is asked nothing else', async (t) => {
  const rig = await setUp(t, { passphrase: 'Standalone Network ; February 2017' });
  const result = await rig.run();
  assert.equal(result.code, 2, result.text);
  assert.match(result.text, /REFUSED \(rpc_on_another_network\)/);
  assert.deepEqual(rig.methods(), ['getNetwork']);
});

test('without the approval, or with a word out of its form, nothing is asked at all', async (t) => {
  const rig = await setUp(t);
  const refused = async (change, env, word) => {
    const result = await rig.run(change, env);
    assert.equal(result.code, 2, result.text);
    assert.match(result.text, new RegExp(`REFUSED \\(${word}\\)`));
    assert.deepEqual(rig.methods(), [], JSON.stringify(change));
  };
  for (const env of [{}, { PASS_NFT_TESTNET_APPROVAL: '' }, { PASS_NFT_TESTNET_APPROVAL: '   ' }]) await refused({}, env, 'testnet_not_approved');

  const other = join(rig.folder, 'other.wasm');
  writeFileSync(other, Buffer.concat([WASM, Buffer.from([0])]));
  await refused({ wasm: other }, undefined, 'wasm_not_recorded');
  await refused({ wasm: join(rig.folder, 'no-such-file') }, undefined, 'wasm_unreadable');
  await refused({ rpcUrl: 'http://rpc.example.invalid' }, undefined, 'rpc_url');
  await refused({ rpcUrl: rig.words.rpcUrl.replace('http://', 'http://user:word@') }, undefined, 'rpc_url');

  const usage = [
    { source: rig.words.source.slice(2) }, { source: rig.words.source.toUpperCase() }, { source: addressOf(rig.words.source) },
    { salt: '' }, { salt: `${rig.words.salt}00` }, { salt: [rig.words.salt] },
    { protocol: '0' }, { protocol: '30x' }, { protocol: 30 }, { protocol: '' },
    { maxFeeStroops: '0' }, { maxFeeStroops: String(MOST_STROOPS + 1) }, { maxFeeStroops: '1e6' }, { maxFeeStroops: 10_900_000 },
    { wasm: undefined }, { rpcUrl: undefined },
  ];
  for (const change of usage) await refused(change, undefined, 'usage');
});

test('the file itself: no key, no state, no creation, no way to send, and one place that simulates', () => {
  const text = readFileSync(PART_ONE, 'utf8');
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); // what runs, without the comments
  assert.doesNotMatch(code, /Keypair|fromSecret|sendTransaction|\.sign\(|issuer\.key|recipient\.key|state\.json|loadState|friendbot/i);
  assert.doesNotMatch(code, /deploy|createCustomContract|constructor|baseUri|base-uri|symbol/);
  assert.equal(code.match(/\.prepare\(/g).length, 1);
  assert.match(code, /reader\.prepare\('upload', program\.bytes, null\)/);
  // From the library it takes the address encoding and nothing else.
  assert.match(code, /import \{ StrKey \} from '@stellar\/stellar-sdk';/);
  assert.equal(code.match(/from '@stellar\/stellar-sdk'/g).length, 1);
  assert.doesNotMatch(code, /chain\.mjs/);
});
