// node --import tsx --test scripts/pass-nft/testnet-stand-in.test.mjs
// Mints on the rehearsal's made-up network, on the path of a real run: a finished setup is read, the server's own
// configuration and driver prepare, send and look up, and the independent read asks for the result. HTTP on 127.0.0.1, on
// ports that the system chooses. It shows that the stand-in answers what the driver and the reader ask, that both take
// its answers, that a transaction is applied and charged once however often it arrives, that it gets into a ledger when
// the timing says so, and that the first mint is dear and a later one cheap. It says nothing about a real network.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Account, Address, Contract, Keypair, Transaction, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { nftConfig } from '../../server/src/lib/tickets/nft/config.ts';
import { ledgerFor } from '../../server/src/lib/tickets/nft/ledger.ts';
import { FakeNetwork } from './chain/fake-network.mjs';
import { writeFinishedSetup } from './finished-setup.mjs';
import { isIssued, readIndependently } from './testnet-read.mjs';
import { issuerSettings, readSetup } from './testnet-settings.mjs';
import { FIRST_MINT_STROOPS, LATER_MINT_STROOPS, MintingNetwork, TIMINGS } from './testnet-stand-in.mjs';

const approval = 'a test, no network';
/** The highest fee of a mint in these tests: enough for the first one, which is the dear one. */
const MAX_FEE = '65000000';
const INCLUSION = 100; // what the server's driver offers beside the price of the resources (BASE_FEE of the library)
let folder;
let setup;
let network;
let ledger;
let way;

/** The server's own driver, with the settings of the finished setup, in front of the network at this address. */
function driverAt(rpcUrl, maxFeeStroops = MAX_FEE) {
  const { shared } = setup.serverSettings({ rpcUrl, approval, maxFeeStroops });
  return ledgerFor(nftConfig({
    PASS_NFT: '1',
    ...shared,
    ...issuerSettings(setup, join(folder, 'chain')),
    PASS_NFT_ARTWORK_SHA256: 'ab'.repeat(32),
    PASS_NFT_CHALLENGE_SECRET: Keypair.random().secret(),
    APP_BASE_URL: 'http://127.0.0.1:33023',
  }));
}

/** Another made-up network of the same setup for the length of one test, with a driver of its own. */
async function withAnother(timing, run) {
  const other = new MintingNetwork(setup, timing);
  await other.start(); // no clock here either: the test closes the ledgers
  try {
    await run(other, driverAt(other.url));
    assert.deepEqual(other.errors, []);
  } finally {
    await other.stop();
  }
}

before(async () => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'testnet-stand-in-test-')));
  writeFinishedSetup(join(folder, 'chain'));
  setup = readSetup(join(folder, 'chain'));
  network = new MintingNetwork(setup);
  await network.start(); // its clock is not started: the test closes the ledgers
  ledger = driverAt(network.url);
  way = { setup, rpcUrl: network.url, approval };
});

after(async () => {
  await network?.stop();
  rmSync(folder, { recursive: true, force: true });
});

const limits = () => ({ notAfter: new Date(Date.now() + 60_000), signBefore: performance.now() + 60_000 });
/** What the issuer has on this network, in stroops. */
const purseOf = (one) => BigInt(one.accounts.get(setup.settings.issuer).balance);
/** The most that a transaction may cost, read from its bytes. */
const mostOf = (transactionXdr) => Number(new Transaction(transactionXdr, setup.settings.passphrase).fee);
/** One call of the setup's contract from this account, in bytes that nobody has signed: only for a simulation. */
const callFrom = (source, name, ...args) =>
  new TransactionBuilder(new Account(source, '0'), { fee: '100', networkPassphrase: setup.settings.passphrase, timebounds: { minTime: 0, maxTime: 0 } })
    .addOperation(new Contract(setup.collection).call(name, ...args))
    .build()
    .toXDR();

test('before the mint: the contract of the setup, an ordinary wallet, and no token', async () => {
  const { issuer, baseUri, name, symbol } = setup.settings;
  assert.deepEqual(await ledger.collection(), { exists: true, issuer, baseUri, name, symbol });
  assert.equal(await ledger.accountControl(setup.recipient), 'single_key');
  assert.equal((await ledger.isIssued(1)).issued, false);
  assert.equal(await isIssued({ ...way, tokenNumber: 1 }), false);
});

test('a mint is pending until the next ledger, then the token is there, and both reads say so', async () => {
  const { unsignedXdr, txHash } = await ledger.prepareMint(setup.recipient, 1, 90);
  assert.equal(await ledger.submit(unsignedXdr, txHash, limits()), 'accepted');
  assert.equal((await ledger.lookup(txHash)).status, 'not_found');
  assert.equal(await ledger.submit(unsignedXdr, txHash, limits()), 'accepted', 'the same bytes again: a duplicate');
  network.closeLedger();

  const found = await ledger.lookup(txHash);
  assert.equal(found.status, 'success');
  assert.equal((await ledger.ownerOf(1)).owner, setup.recipient);
  assert.equal(network.ownerOf(setup.collection, 1), setup.recipient);
  assert.equal(network.sent.length, 1, 'a duplicate is not a second transaction');
  assert.equal(network.calls.filter((method) => method === 'sendTransaction').length, 2, 'but it is a second send');

  const uri = `${setup.settings.baseUri}1`;
  assert.deepEqual(await readIndependently({ ...way, tokenNumber: 1, txHash }), {
    collection: setup.collection,
    byTheTool: { owner: setup.recipient, uri, status: 'success', ledger: found.ledger },
    byItself: { owner: setup.recipient, uri, status: 'SUCCESS', ledger: found.ledger },
  });
});

test('a number that is issued is refused as the contract refuses it, and the next one is free', async () => {
  await assert.rejects(ledger.prepareMint(setup.recipient, 1, 90), { name: 'MintRefused', code: 'already_issued' });
  const { txHash } = await ledger.prepareMint(setup.recipient, 2, 90);
  assert.match(txHash, /^[0-9a-f]{64}$/);
});

test('the first mint is dear and a later one cheap: the price goes by whether a token is issued', async () => {
  await withAnother(undefined, async (other, driver) => {
    const first = await driver.prepareMint(setup.recipient, 1, 90);
    assert.deepEqual(other.priced, [{ number: 1, stroops: FIRST_MINT_STROOPS }]);
    assert.equal(mostOf(first.unsignedXdr), FIRST_MINT_STROOPS + INCLUSION);

    // Both places of the simulation's answer have the price: the transaction is made from one, and a reader may take the other.
    const { minResourceFee, transactionData } = other.simulateTransaction({ transaction: first.unsignedXdr });
    assert.equal(minResourceFee, String(FIRST_MINT_STROOPS));
    assert.equal(xdr.SorobanTransactionData.fromXDR(transactionData, 'base64').resourceFee().toString(), String(FIRST_MINT_STROOPS));

    // One that was taken and is in no ledger yet has extended nothing: another number would still be the first.
    assert.equal(await driver.submit(first.unsignedXdr, first.txHash, limits()), 'accepted');
    await driver.prepareMint(setup.recipient, 2, 90);
    assert.deepEqual(other.priced.at(-1), { number: 2, stroops: FIRST_MINT_STROOPS });

    other.closeLedger();
    assert.equal(other.ownerOf(setup.collection, 1), setup.recipient);
    const paid = other.charged.get(first.txHash);
    assert.ok(paid > 5_000_000 && paid < mostOf(first.unsignedXdr), `charged ${paid}, a little under its own maximum`);

    const later = await driver.prepareMint(setup.recipient, 2, 90);
    assert.deepEqual(other.priced.at(-1), { number: 2, stroops: LATER_MINT_STROOPS });
    assert.equal(mostOf(later.unsignedXdr), LATER_MINT_STROOPS + INCLUSION);
    assert.equal(other.priced.length, 4, 'one entry for each simulation');
  });
});

test('the highest fee is held against the whole fee: one stroop less than it is not enough, and the driver refuses and sends nothing', async () => {
  await withAnother(undefined, async (other) => {
    const purse = purseOf(other);
    const whole = FIRST_MINT_STROOPS + INCLUSION;
    // More than the resources cost and less than the whole fee: refused, so the inclusion counts too.
    const tight = driverAt(other.url, String(whole - 1));
    await assert.rejects(tight.prepareMint(setup.recipient, 1, 90), { name: 'MintRefused', code: 'fee_over_ceiling' });
    assert.deepEqual(other.priced, [{ number: 1, stroops: FIRST_MINT_STROOPS }]);
    assert.equal(other.calls.includes('sendTransaction'), false);
    other.closeLedger();
    assert.deepEqual([other.sent.length, other.applied.size, purseOf(other)], [0, 0, purse]);

    // Exactly the whole fee is enough: the bound is the fee itself.
    const exact = await driverAt(other.url, String(whole)).prepareMint(setup.recipient, 1, 90);
    assert.equal(mostOf(exact.unsignedXdr), whole);
    assert.equal(other.calls.includes('sendTransaction'), false);
  });
});

test('a mint that the contract refuses has no price, and a call that is no mint is answered as the fake network answers it', () => {
  const { issuer } = setup.settings;
  const mint = (source, number) => callFrom(source, 'mint', new Address(setup.recipient).toScVal(), xdr.ScVal.scvU32(number));
  const priced = [...network.priced];
  // Token 1 is issued by now, and number 3 is free. The recipient may not mint.
  assert.match(network.simulateTransaction({ transaction: mint(issuer, 1) }).error, /Error\(Contract, #1\)/);
  assert.match(network.simulateTransaction({ transaction: mint(setup.recipient, 3) }).error, /Error\(Auth, InvalidAction\)/);
  assert.deepEqual(network.priced, priced);

  const transaction = callFrom(issuer, 'is_issued', xdr.ScVal.scvU32(3));
  const answer = network.simulateTransaction({ transaction });
  assert.deepEqual(answer, FakeNetwork.prototype.simulateTransaction.call(network, { transaction }));
  assert.equal(answer.minResourceFee, String(network.resourceFee));
  assert.deepEqual(network.priced, priced);

  // The same call from the issuer, for the same free number, has its price: only the two above had none.
  assert.equal(network.simulateTransaction({ transaction: mint(issuer, 3) }).error, undefined);
  assert.deepEqual(network.priced, [...priced, { number: 3, stroops: LATER_MINT_STROOPS }]);
});

test('the driver repeats a transaction in the very same bytes, and however often they arrive it is applied and charged once', async () => {
  await withAnother(undefined, async (other, driver) => {
    const arrived = [];
    const said = [];
    const take = other.sendTransaction.bind(other);
    other.sendTransaction = (params) => {
      const answer = take(params);
      arrived.push(params.transaction);
      said.push(answer.status);
      return answer;
    };
    const purse = purseOf(other);
    const { unsignedXdr, txHash } = await driver.prepareMint(setup.recipient, 1, 90);
    const send = async () => assert.equal(await driver.submit(unsignedXdr, txHash, limits()), 'accepted');
    await send();
    await send(); // it still waits
    other.closeLedger();
    await send(); // a ledger has it
    other.closeLedger();
    other.closeLedger();

    assert.deepEqual(said, ['PENDING', 'DUPLICATE', 'DUPLICATE']);
    assert.equal(new Set(arrived).size, 1, 'the same signed bytes each time');
    assert.deepEqual(other.repeats, [{ hash: txHash, inLedger: false }, { hash: txHash, inLedger: true }]);
    assert.deepEqual([...other.applied], [[txHash, 1]]);
    assert.equal(other.sent.length, 1);
    assert.equal(other.ownerOf(setup.collection, 1), setup.recipient);
    assert.equal((await driver.lookup(txHash)).status, 'success');

    // Paid once, and what the ledger says it charged is what the issuer has less.
    const most = mostOf(arrived[0]);
    const paid = other.charged.get(txHash);
    assert.ok(paid > 0 && paid <= most, `${paid} of at most ${most}`);
    assert.equal(purseOf(other), purse - BigInt(paid));
    const { resultXdr } = other.getTransaction({ hash: txHash });
    assert.equal(xdr.TransactionResult.fromXDR(resultXdr, 'base64').feeCharged().toString(), String(paid));
  });
});

test('the timing says in which ledger a mint is: not found before it, and there from it on', async () => {
  await withAnother({ secondsPerLedger: 7, ledgersUntilIn: 3 }, async (other, driver) => {
    const { closedAt } = other;
    const { unsignedXdr, txHash } = await driver.prepareMint(setup.recipient, 1, 90);
    assert.equal(await driver.submit(unsignedXdr, txHash, limits()), 'accepted');
    for (let closed = 1; closed <= 2; closed += 1) {
      other.closeLedger();
      assert.equal((await driver.lookup(txHash)).status, 'not_found', `after ${closed} ledgers`);
      assert.equal(other.ownerOf(setup.collection, 1), null);
    }
    assert.equal(other.applied.size, 0);
    other.closeLedger();
    assert.equal(other.closedAt, closedAt + 21, 'three ledgers, seven seconds apart');
    const found = await driver.lookup(txHash);
    assert.deepEqual([found.status, found.ledger], ['success', other.ledger]);
    assert.deepEqual([...other.applied], [[txHash, 1]]);
  });
});

test('a mint whose time is over before its ledger closes is in none, and costs nothing', async () => {
  await withAnother({ secondsPerLedger: 40, ledgersUntilIn: 3 }, async (other, driver) => {
    const purse = purseOf(other);
    const { unsignedXdr, txHash } = await driver.prepareMint(setup.recipient, 1, 90);
    assert.equal(await driver.submit(unsignedXdr, txHash, limits()), 'accepted');
    for (let closed = 1; closed <= 4; closed += 1) other.closeLedger(); // the third closes after 120 seconds
    assert.equal((await driver.lookup(txHash)).status, 'not_found');
    assert.deepEqual([other.applied.size, other.charged.size, other.accepted.length], [0, 0, 0]);
    assert.equal(other.ownerOf(setup.collection, 1), null);
    assert.equal(purseOf(other), purse);
  });
});

test('a timing is two whole numbers from 1 on', () => {
  for (const wrong of [{}, { secondsPerLedger: 4 }, { secondsPerLedger: 0, ledgersUntilIn: 1 }, { secondsPerLedger: 4, ledgersUntilIn: 1.5 }, { secondsPerLedger: '4', ledgersUntilIn: 1 }]) {
    assert.throws(() => new MintingNetwork(setup, wrong), /a timing is two whole numbers from 1 on/, JSON.stringify(wrong));
  }
});

test('the rehearsal\'s two timings lie on their two sides of the server\'s pause, by the numbers in the server and the page', () => {
  const numberIn = (file, name) => {
    const [, digits] = new RegExp(`const ${name} = ([\\d_]+);`).exec(readFileSync(new URL(file, import.meta.url), 'utf8')) ?? [];
    assert.ok(digits, `${name} is a plain number in ${file}`);
    return Number(digits.replaceAll('_', ''));
  };
  const resend = numberIn('../../server/src/lib/tickets/nft/decide.ts', 'RESEND_MS');
  const valid = numberIn('../../server/src/lib/tickets/nft/mint.ts', 'VALID_SECONDS') * 1000;
  const pause = numberIn('../../src/pages/tickets/pass/nft/nftFlow.ts', 'ASK_AGAIN_MS');
  // Taken at any moment between two ledgers, a mint waits for one ledger's time less than this, or for all of it.
  const longest = ({ secondsPerLedger, ledgersUntilIn }) => secondsPerLedger * ledgersUntilIn * 1000;
  const shortest = ({ secondsPerLedger, ledgersUntilIn }) => secondsPerLedger * (ledgersUntilIn - 1) * 1000;
  assert.ok(longest(TIMINGS.quick) < resend, 'the whole run: found before the server may send again');
  assert.ok(shortest(TIMINGS.slow) > resend + pause, 'the show `duplicate`: still not found when the page asks next after that');
  assert.ok(longest(TIMINGS.slow) < valid / 2, 'and long before its time is over');
});

test('the fake made no mistake, and was asked only what the relay\'s send mode passes', () => {
  assert.deepEqual(network.errors, []);
  const passed = ['getHealth', 'getNetwork', 'getLedgerEntries', 'getTransaction', 'simulateTransaction', 'sendTransaction'];
  assert.deepEqual([...new Set(network.calls)].filter((method) => !passed.includes(method)), []);
});
