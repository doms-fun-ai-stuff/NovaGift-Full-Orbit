#!/usr/bin/env node
// A rehearsal of the Testnet journey with NO network. runTestnet of outside.mjs runs as it is: its checks, the run's name,
// the database container, the setup's state shown in the sandbox read-only, the relay in its send mode with its send
// record and its own log, the mints' account, the listener inside, the rig with the server's real driver, the page, the
// journey and the independent read. One thing differs: the relay's one host is a stand-in on this machine, a server with
// a throwaway certificate (tls-stand-in.mjs) reached over real TLS on the loopback, and behind it is a made-up network on
// which the contract of a finished setup can mint (testnet-stand-in.mjs). So the relay trusts that certificate. The
// system's root file is read and checked all the same, with the SHA-256 given here.
// It shows that the path works, counts and ends tidily before it is ever pointed at a real network. It shows nothing
// about Testnet: the stand-in's answers are modelled on the library's types and on what the server's driver asks for.
//   node scripts/pass-nft/testnet-rehearsal.mjs --revision <the reviewed commit, 40 digits>
//        --roots-sha256 <the root file's SHA-256, 64 digits> --relay-log <a new file for the relay's own log, whole path>
//        [--show duplicate|refusal|budget|interrupted|price]
// It is started as the real command is, with an environment of PATH and HOME alone. The state directory of a finished
// setup, the send record and the account are made in a new private folder under the system's temporary folder, with keys
// made for this rehearsal alone; the folder is removed at the end. A second run of the launcher gets a relay log of its
// own: the name given, with the run's number and name before `.relay.log` (or at its end).
// What stays: the relay logs, the journey's own folder under test-results/pass-nft/testnet (the reading run's under
// test-results/pass-nft/testnet-reads), and in this checkout's private
// database the requests of guests who were not on any network. A real run has a collection and an issuer of its own, so
// neither its numbers nor its turn depend on them. (A run that is cut short, in the shows refusal and interrupted, also
// leaves its test event open. The next journey clears the pilot row that it left. The one request of the show price stays
// BLOCKED for good: it has no transaction, so no later run looks it up.)
// THE REHEARSAL IS THE WITNESS between two runs: it takes the SHA-256 of the state file, of the send record and of the
// account by its own reading and gives them to the next run, as the lead session does for the real ones.
// Without --show: one journey, from the camera at the door to the reload, and the independent read. Expected: the journey
// passes in all its parts; one send arrived, counted in the record before it left; it is the issuer's mint of token 1
// for the recipient, its signature verified here, within the fee; the made-up ledger applied and charged it once.
// THE FIRST MINT IS DEAR and the later ones are cheap: by the contract's code the first one that lands extends the
// collection's own life, and the stand-in has a price for each of the two (testnet-stand-in.mjs). So every first journey
// that is to mint runs with the highest fee of such a mint, 65,000,000 stroops, needs it, and has it reserved whole in
// the account; a journey after it runs with 5,000,000.
// The five shows are runs of their own, each of something that has to go right although something is in the way:
//   duplicate    the ledger takes the mint late, so the server sends the very same bytes again. Every arrival has a line
//                of its own in the record, one `send` and then `again`; the ledger applies the mint once; the journey passes;
//   refusal      the record allows one send, and a first journey has used it. The relay refuses the send of a second
//                journey, which never arrives, and stops that run;
//   budget       the highest fee is one stroop above what the approved budget has left. Nothing is started;
//   interrupted  this process is asked to end (SIGTERM) when the send has arrived and before anybody hears the answer. A
//                second run, which only reads and has no key, finds what became of the mint. Nothing is sent again;
//   price        the highest fee is one stroop below the first mint's whole fee, which is what the stand-in asks for
//                its resources and what the server offers for its inclusion: so it is above the resources' price alone.
//                The server asks the price and refuses before it signs: no send is even tried, and the request is
//                BLOCKED. The attempt counts in the account all the same. A second run, which only reads, finds the
//                request like that.
// THE STAND-IN'S TIME is chosen for each (TIMINGS in testnet-stand-in.mjs). The whole run and four of the shows use the
// QUICK one on purpose: the mint is in a ledger before the server may send it again, so that one mint is one arrival.
// Only `duplicate` uses the SLOW one, which provokes the repeat.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Address, BASE_FEE, Keypair, Transaction } from '@stellar/stellar-sdk';
import { ROOT, rigFiles } from '../rig/lib/config.mjs';
import { SETUP_BUDGET_STROOPS, SETUP_CHARGED_STROOPS, writeFinishedSetup } from './finished-setup.mjs';
import { readAccount } from './mint-account.mjs';
import { runTestnet } from './outside.mjs';
import { OFFSET } from './record.mjs';
import { NETWORK_PASSPHRASE, STATE_DIR_NAME, STATE_FILE_NAME } from './setup-steps.mjs';
import { readSetup } from './testnet-settings.mjs';
import { FIRST_MINT_STROOPS, LATER_MINT_STROOPS, MintingNetwork, TIMINGS } from './testnet-stand-in.mjs';
import { thisMachine, throwawayCertificate } from './tls-stand-in.mjs';

const NAME = 'testnet.rehearsal.invalid'; // a name that exists nowhere: only the lookup given to the relay finds it
const APPROVAL = 'rehearsal with no network';
/** As for a real run: the server sends the same bytes again every 5 seconds while its transaction may land, for 90. */
const AGAIN = '18';
/** The highest fee of a journey when a token is issued already: the stand-in then asks LATER_MINT_STROOPS for a mint. */
const CEILING = '5000000';
/**
 * The highest fee of a journey whose mint extends the collection's life: the owner's bound for such an attempt. The first
 * journey on a setup is one. The stand-in asks FIRST_MINT_STROOPS for its mint, which is far above CEILING.
 */
const FIRST_CEILING = '65000000';
/**
 * The whole fee of the first mint, the most that its transaction may cost the issuer: what the stand-in asks for its
 * resources, and what the server's driver offers for its inclusion, the library's BASE_FEE (ledger-rpc.ts). The server
 * holds this whole fee against the highest fee, and not the resources' price alone.
 */
const FIRST_WHOLE_FEE = FIRST_MINT_STROOPS + Number(BASE_FEE);
/** One stroop less than that whole fee, and still more than the resources alone cost: the server may not sign that mint. */
const BELOW_THE_PRICE = String(FIRST_WHOLE_FEE - 1);
/** One stroop more than the setup left of the approved budget. */
const ABOVE_THE_BUDGET = String(BigInt(SETUP_BUDGET_STROOPS) - BigInt(SETUP_CHARGED_STROOPS) + 1n);
/** Where the journey writes its checks and pictures, in a folder for each run (OUT in testnet-journey.mjs). */
const JOURNEYS = join(ROOT, 'test-results/pass-nft/testnet');
/** Where the run that only reads writes what it found, in a folder for each run (OUT in testnet-reconcile.mjs). */
const READS = join(ROOT, 'test-results/pass-nft/testnet-reads');
/** The journey's parts, by how the name of each begins, from the camera at the door to the reload and the last read. */
const PARTS = [
  /^The door admits Maya/, /^The page offers the optional save/, /^She reads the consent/, /^She confirms/,
  /^The saved view names the ledger/, /^After a reload it is still saved/, /^The ledger, asked by other code/,
];
const PICTURES = 6; // the stamped stub, the keepsake, the consent, the confirm screen, the pending view, the saved view
const say = (text) => console.log(`rehearsal · ${text}`);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * What each rehearsal does: how many sends its record allows, the stand-in's timing, and the runs of the launcher in
 * their order. `attempt` is the journey's number, 0 for the run that only reads. A run ends with 0 when nothing else is
 * said; `stopped`: with anything but 0; `no-start`: the launcher refuses before anything is started. `endsAtItsSend`:
 * this process is asked to end as soon as the run's send has arrived and is taken, and nobody hears the answer to it.
 * `ceiling`: the highest fee that the launcher is given, CEILING when nothing else is said. (It asks the run that only
 * reads for one too, and neither reserves nor uses it there.)
 */
const RUNS = Object.freeze({
  // Three sends over the record's whole life: a run in which all goes well needs one.
  whole: { most: 3, timing: TIMINGS.quick, steps: [{ name: 'journey', attempt: 1, ceiling: FIRST_CEILING }] },
  duplicate: { most: 3, timing: TIMINGS.slow, steps: [{ name: 'journey', attempt: 1, ceiling: FIRST_CEILING }] },
  // LEAD: if runTestnet comes to refuse by itself to start a journey on a record that is full, this second run no longer
  // reaches the relay. The show then needs another way to a send that the record does not allow.
  refusal: {
    most: 1, timing: TIMINGS.quick,
    steps: [{ name: 'journey', attempt: 1, ceiling: FIRST_CEILING }, { name: 'next-journey', attempt: 2, like: 'stopped', ceiling: CEILING }],
  },
  budget: { most: 3, timing: TIMINGS.quick, steps: [{ name: 'journey', attempt: 1, like: 'no-start', ceiling: ABOVE_THE_BUDGET }] },
  interrupted: {
    most: 3, timing: TIMINGS.quick,
    steps: [{ name: 'journey', attempt: 1, like: 'stopped', endsAtItsSend: true, ceiling: FIRST_CEILING }, { name: 'reads-only', attempt: 0 }],
  },
  price: {
    most: 3, timing: TIMINGS.quick,
    // The second run ends with anything but 0 as well: a BLOCKED request is no end that nobody has to look at again.
    steps: [{ name: 'journey', attempt: 1, like: 'stopped', ceiling: BELOW_THE_PRICE }, { name: 'reads-only', attempt: 0, like: 'stopped', ceiling: BELOW_THE_PRICE }],
  },
});

/** What takes the answer that nobody is to hear. It is all that the fake network asks of a response. */
const NOBODY = Object.freeze({ writeHead() {}, end() {} });

/**
 * The node's stand-in: the made-up network's own answers. `sendArrives` gets the bytes of each send before the network
 * takes it. It answers null, or what is to be done once the network has taken it; the answer is then told to nobody.
 * `lookedUp` gets the hash of each lookup. Anything that is no call on "/" is counted and cut off.
 */
async function openStandIn(network, { sendArrives, lookedUp }) {
  const { key, cert } = throwawayCertificate(NAME);
  let somethingElse = 0;
  const server = https.createServer({ key, cert }, async (request, response) => {
    try {
      if (request.method !== 'POST' || request.url !== '/') {
        somethingElse += 1;
        response.writeHead(400);
        response.end();
        return;
      }
      const parts = [];
      for await (const part of request) parts.push(part);
      const body = Buffer.concat(parts);
      const { method, params } = JSON.parse(body.toString('utf8'));
      if (method === 'getTransaction') lookedUp(params.hash);
      const afterwards = method === 'sendTransaction' ? sendArrives(body, params.transaction) : null;
      // The fake reads a request as a stream of texts: here it gets the one that has arrived whole.
      const whole = { method: request.method, url: request.url, socket: request.socket, async* [Symbol.asyncIterator]() { yield body.toString('utf8'); } };
      await network.handle(whole, afterwards ? NOBODY : response);
      afterwards?.();
    } catch {
      somethingElse += 1;
      response.destroy();
    }
  });
  network.url = `https://${NAME}`; // only for reading a request's path; nothing is ever sent there
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  network.begin();
  return {
    cert,
    port: server.address().port,
    somethingElse: () => somethingElse,
    close: () => new Promise((closed) => {
      network.end();
      server.close(closed);
      server.closeAllConnections();
    }),
  };
}

/**
 * What a relay's own log says of the sends, read here: how many lines the file has; the digest of each send that left,
 * and whether each of those has its "counted" line directly before its "sent" line (the relay writes "counted" when the
 * line is in the send record and synced, and "sent" with the digest of what it then passes on); the word of each send
 * that was refused; and whether any line speaks of a send at all.
 */
function sendsIn(file) {
  const text = existsSync(file) ? readFileSync(file, 'utf8').trimEnd() : '';
  const lines = text === '' ? [] : text.split('\n').map((line) => line.split(' ').slice(2)); // the method, what was done, the outcome
  const those = (wanted) => lines.flatMap(([method, what, outcome], at) => (method === 'sendTransaction' && what === wanted ? [{ at, outcome }] : []));
  const left = those('sent');
  return {
    lines: lines.length,
    left: left.map(({ outcome }) => outcome),
    counted: left.every(({ at }) => lines[at - 1]?.[0] === 'sendTransaction' && lines[at - 1][1] === 'counted'),
    refused: those('refused').map(({ outcome }) => outcome),
    any: lines.some(([method]) => method === 'sendTransaction'),
  };
}

const journeyFolders = () => (existsSync(JOURNEYS) ? readdirSync(JOURNEYS) : []);
const readsFolders = () => (existsSync(READS) ? readdirSync(READS) : []);

/** What a run that only reads wrote in its folder: its verdict and each request with its attempts, or null. */
function readIn(folder) {
  const file = join(READS, folder, 'reconcile.json');
  let report = null;
  try { report = JSON.parse(readFileSync(file, 'utf8')); } catch { /* said among the conditions */ }
  return { folder, file, report };
}

/**
 * What a journey wrote in its folder. The lines that it prints go to the terminal and not through this program, so its
 * verdicts are read where it writes them down beside those lines: checks.json has one entry for each part's PASS or FAIL.
 */
function writtenIn(folder) {
  const dir = join(JOURNEYS, folder);
  let report = null;
  try { report = JSON.parse(readFileSync(join(dir, 'checks.json'), 'utf8')); } catch { /* said among the conditions */ }
  return { folder, file: join(dir, 'checks.json'), report, pictures: readdirSync(dir).filter((name) => name.endsWith('.png')).length };
}

/** Those of these files that hold one of these texts. One that is there and cannot be read counts as holding it. */
const holding = (files, texts) => files.filter((file) => {
  if (!existsSync(file)) return false;
  try {
    const bytes = readFileSync(file);
    return texts.some((text) => bytes.includes(text));
  } catch {
    return true;
  }
});

/** The rig's own logs. They are written on from run to run, and are asked only for what this rehearsal made. */
function rigLogs() {
  const folder = rigFiles('sim', OFFSET).logs;
  return existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.log')).map((name) => join(folder, name)) : [];
}

/**
 * One signature, and it is the signature of this very transaction by the key of this address: verified here, with the
 * address's public key, against the transaction's hash for this network. A count of signatures would not say so.
 */
function signedBy(tx, address) {
  try {
    return tx.signatures.length === 1 && Keypair.fromPublicKey(address).verify(tx.hash(), tx.signatures[0].signature());
  } catch {
    return false; // no signature that can be read
  }
}

/** What was signed, read here from the bytes that arrived, or null when they are not one call of a contract. */
function mintIn(transaction, issuer) {
  try {
    const tx = new Transaction(transaction, NETWORK_PASSPHRASE);
    const [operation] = tx.operations;
    const call = operation.func.invokeContract();
    const args = call.args();
    return {
      verified: signedBy(tx, issuer),
      alone: tx.operations.length === 1 && operation.type === 'invokeHostFunction' && tx.source === issuer && args.length === 2,
      contract: Address.fromScAddress(call.contractAddress()).toString(),
      name: call.functionName().toString(),
      to: Address.fromScVal(args[0]).toString(),
      number: args[1].u32(),
      feeStroops: BigInt(tx.fee),
    };
  } catch {
    return null;
  }
}

async function rehearse({ revision, rootsSha256, relayLog, show }) {
  if (show !== undefined && (show === 'whole' || !Object.hasOwn(RUNS, show))) throw new Error('--show is duplicate, refusal, budget, interrupted or price. Nothing is started');
  if (typeof relayLog !== 'string' || relayLog === '') throw new Error('--relay-log is the whole path of a new file. Nothing is started');

  // The rehearsal's own folder, with the keys made for it: removed, whatever the runs end like.
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'pass-nft-testnet-rehearsal-')));
  const removeScratch = () => { try { rmSync(scratch, { recursive: true }); } catch { /* said among the conditions */ } };
  try {
    return await run({ revision, rootsSha256, relayLog, show, plan: RUNS[show ?? 'whole'], scratch, removeScratch });
  } catch (error) {
    removeScratch(); // nothing is left behind of a rehearsal that could not go on either
    throw error;
  }
}

async function run({ revision, rootsSha256, relayLog, show, plan, scratch, removeScratch }) {
  // The state folder and the folder of the two counts, side by side: neither holds the other, neither is in the checkout.
  const [stateHome, counts] = [join(scratch, 'state'), join(scratch, 'counts')];
  const stateDir = join(stateHome, STATE_DIR_NAME);
  const histories = { state: join(stateDir, STATE_FILE_NAME), record: join(counts, 'mints.record'), account: join(counts, 'mints.account') };
  for (const folder of [stateHome, counts]) mkdirSync(folder, { mode: 0o700 });
  // LEAD: the two key pairs of its answer are used below, only to look for their private halves in what was written.
  const made = writeFinishedSetup(stateDir);
  const setup = readSetup(stateDir);
  const { issuer } = setup.settings;
  /** What a witness takes of the three: by this program's own reading, not the launcher's. */
  const witnessed = () => Object.fromEntries(Object.entries(histories).map(([name, file]) => [name, existsSync(file) ? sha256(readFileSync(file)) : 'new']));
  const recordLines = () => (existsSync(histories.record) ? readFileSync(histories.record, 'utf8').trimEnd().split('\n') : []);
  const withoutTime = (line) => line.split(' ').slice(1).join(' ');

  const network = new MintingNetwork(setup, plan.timing);
  const purse = () => BigInt(network.accounts.get(issuer).balance);
  const purseBefore = purse();
  const lookups = []; // the hash that each getTransaction asked for
  const arrivals = []; // each send that arrived, a repeat too
  let endNow = false; // this process is asked to end at the next send
  /**
   * The relay writes a send's line, with the digest of exactly these bytes, before it lets the send leave; for bytes that
   * the record counts already the line is `again <send> <pass>`. So that line is the last one in the file by now.
   */
  const sendArrives = (body, transaction) => {
    const digest = `sha256_${sha256(body)}_bytes_${body.length}`;
    const lines = recordLines().slice(1).map(withoutTime);
    const earlier = arrivals.filter((one) => one.digest === digest);
    const number = earlier[0]?.number ?? new Set(arrivals.map((one) => one.digest)).size + 1;
    const first = `send ${number} ${digest}`;
    const own = earlier.length === 0 ? first : `again ${number} ${earlier.length}`;
    const hash = new Transaction(transaction, NETWORK_PASSPHRASE).hash().toString('hex');
    arrivals.push({ digest, number, own, hash, transaction, recorded: lines.includes(first) && lines.at(-1) === own });
    if (!endNow) return null;
    endNow = false;
    return () => {
      // The launcher's own handler takes the signal, as it would an operator's. Without one it would end this program
      // with the rehearsal's folder left behind.
      if (process.listenerCount('SIGTERM') === 0) throw new Error('nobody listens to the signal');
      say('the send has arrived and the made-up network has taken it; nobody hears the answer, and this process is asked to end now (SIGTERM)');
      process.kill(process.pid, 'SIGTERM');
    };
  };

  // runTestnet asks for an environment of PATH and HOME alone, and then adds settings of its own. The next run in this
  // process has to find what this program was started with: that and nothing else, so a wrong start is still refused.
  const startedWith = { ...process.env };
  const asStarted = () => {
    for (const name of Object.keys(process.env)) if (!Object.hasOwn(startedWith, name)) delete process.env[name];
    Object.assign(process.env, startedWith);
  };

  const done = []; // each run of the launcher: what it had to end like, how it ended, what it heard and what it left
  const settled = []; // what each finished attempt was charged, in the words of --settle
  let standIn = null;
  try {
    standIn = await openStandIn(network, { sendArrives, lookedUp: (hash) => lookups.push(hash) });
    say(`the stand-in listens on 127.0.0.1:${standIn.port} as ${NAME}; no network is reached`);
    say(`a mint is in the ledger number ${plan.timing.ledgersUntilIn} after it arrived, and a ledger closes every ${plan.timing.secondsPerLedger} seconds`);
    for (const [index, { name, attempt, like = 'good', endsAtItsSend = false, ceiling = CEILING }] of plan.steps.entries()) {
      const number = String(index + 1).padStart(2, '0');
      const stepLog = index === 0 ? relayLog : relayLog.replace(/(?:\.relay\.log)?$/, (end) => `.${number}-${name}${end}`);
      say(`RUN ${number} ${name}${like === 'good' ? '' : ` (it has to go wrong: ${like}${endsAtItsSend ? ', ended from outside at its send' : ''})`}`);
      const before = witnessed();
      const heard = {};
      const [callsBefore, lookupsBefore, arrivalsBefore, readsOfTokensBefore] = [network.calls.length, lookups.length, arrivals.length, network.reads.length];
      const foldersBefore = journeyFolders();
      const readsBefore = readsFolders();
      endNow = endsAtItsSend;
      let code = null;
      let refusal = null;
      try {
        code = await runTestnet(
          {
            approval: APPROVAL, revision, 'roots-sha256': rootsSha256, 'relay-log': stepLog, 'state-home': stateHome,
            'send-record': histories.record, sends: String(plan.most), mints: attempt === 0 ? '0' : '1', again: AGAIN,
            'max-fee-stroops': ceiling, 'state-sha256': before.state, 'record-sha256': before.record,
            account: histories.account, 'account-sha256': before.account,
            'budget-stroops': String(SETUP_BUDGET_STROOPS), 'setup-charged-stroops': String(SETUP_CHARGED_STROOPS),
            attempt: String(attempt),
            // LEAD: a second journey names what the first was charged, as the stand-in charged it. The run that only reads
            // names nothing: what an ended run was charged is not known before it. If that run is to settle, say it here.
            settle: attempt > 1 && settled.length > 0 ? settled.join(',') : 'none',
            'expect-hash': attempt === 0 ? arrivals.at(-1)?.hash ?? 'none' : 'none',
          },
          { phase: `rehearsal-${name}`, target: { host: NAME, port: standIn.port, path: '/', lookup: thisMachine }, trust: standIn.cert },
          heard
        );
      } catch (error) {
        refusal = error.message;
        say(`the launcher refused, or stopped with an error: ${refusal}`);
      } finally {
        endNow = false;
        asStarted();
      }
      const arrived = arrivals.slice(arrivalsBefore);
      done.push({
        name, ceiling, code, refusal, heard, before, after: witnessed(), arrived, stepLog, log: sendsIn(stepLog),
        calls: network.calls.slice(callsBefore), lookups: lookups.slice(lookupsBefore), tokenReads: network.reads.slice(readsOfTokensBefore),
        wrote: journeyFolders().filter((folder) => !foldersBefore.includes(folder)).map(writtenIn),
        read: readsFolders().filter((folder) => !readsBefore.includes(folder)).map(readIn),
      });
      const paid = network.charged.get(arrived[0]?.hash);
      if (attempt > 0 && paid !== undefined) settled.push(`${attempt}=${paid}`);
      // A run that did not end as it had to ends the rehearsal: what follows would show nothing.
      const asPlanned = {
        good: code === 0,
        stopped: refusal === null && code !== 0 && (!endsAtItsSend || (arrived.length > 0 && heard.endedFromOutside === true)),
        'no-start': refusal !== null,
      }[like];
      if (!asPlanned) {
        say(`the run ${name} ended with ${refusal === null ? code : 'a refusal'}, which is not what it had to; no further run is started`);
        break;
      }
    }
  } finally {
    await standIn?.close();
  }

  // What reached the stand-in, what the record holds, and what the launcher heard of each run.
  const times = (method) => network.calls.filter((one) => one === method).length;
  const [first = 'no record', ...lines] = recordLines();
  const inRecord = lines.map(withoutTime);
  say(`the stand-in was asked ${network.calls.length} calls: ${[...new Set(network.calls)].sort().map((method) => `${method} ${times(method)}`).join(', ') || 'none'}; anything else: ${standIn.somethingElse()}`);
  say(`the stand-in priced the mints that it was asked to simulate: ${network.priced.map(({ number, stroops }) => `token ${number} at ${stroops} stroops`).join(', ') || 'none'}`);
  for (const error of network.errors) say(`the stand-in's own mistake, or a transaction that a network would refuse: ${error.split('\n')[0]}`);
  say(`the send record: "${first}"; then ${inRecord.map((line) => line.replace(/ sha256_.*$/, '')).join(', ') || 'nothing'}`);
  for (const { name, code, refusal, heard, wrote } of done) {
    const relay = heard.relay ? `relay ${heard.relay.passed} passed, ${heard.relay.refused} refused, ${heard.relay.unanswered} not answered, ${heard.relay.cancelled} cancelled, stopped: ${heard.stoppedBy ?? 'no'}` : 'no relay';
    say(`  ${name}: ${refusal === null ? `ended with ${code}; the sandbox ${heard.sandbox}${heard.endedFromOutside ? ' (ended from outside)' : ''}` : 'refused, or stopped with an error'}; ${relay}; tidying ${heard.tidied === undefined ? 'not reached' : heard.tidied ? 'complete' : 'NOT complete'}`);
    for (const { folder, report, pictures } of wrote) say(`  ${name}: the journey wrote ${report?.passed ?? '?'} passed, ${report?.failed ?? '?'} failed and ${pictures} pictures to test-results/pass-nft/testnet/${folder}`);
  }

  // What was signed, read from the bytes that arrived; and what the made-up ledger did with it.
  const hashes = [...new Set(arrivals.map(({ hash }) => hash))];
  const mintOf = (hash) => mintIn(arrivals.find((one) => one.hash === hash)?.transaction, issuer);
  for (const hash of hashes) {
    const mint = mintOf(hash);
    say(`transaction ${hash}: ${mint ? `${mint.name} of token ${mint.number} for ${mint.to}, fee at most ${mint.feeStroops}; its one signature verified against the issuer's address: ${mint.verified}` : 'not one call of a contract'}`);
    say(`  it arrived ${arrivals.filter((one) => one.hash === hash).length} times; the ledger applied it ${network.applied.get(hash) ?? 0} times and charged ${network.charged.get(hash) ?? 0} stroops`);
  }
  const owners = network.contracts.get(setup.collection).owners;
  const charged = [...network.charged.values()].reduce((sum, stroops) => sum + BigInt(stroops), 0n);

  const nothing = { ceiling: '0', heard: {}, calls: [], lookups: [], tokenReads: [], arrived: [], wrote: [], read: [], before: {}, after: {}, log: sendsIn('') };
  // The mints' account as this rehearsal reads the file itself, after the last run; null when it cannot be read as one.
  let accountNow = null;
  try { accountNow = readAccount(histories.account); } catch { /* said among the conditions */ }
  const by = (name) => done.find((one) => one.name === name) ?? nothing;
  const started = done.filter(({ refusal }) => refusal === null);
  const sameIn = (one, name) => one.before[name] !== undefined && one.before[name] === one.after[name];
  /** Whether an account holds the budget, the setup's charge and exactly these attempts, `charged` null for one that is not settled. */
  const accountIs = (account, wanted) =>
    String(account?.budget) === String(SETUP_BUDGET_STROOPS) && String(account.setup) === String(SETUP_CHARGED_STROOPS) && account.attempts.length === wanted.length
      && wanted.every(({ reserved, charged: paid }, at) => String(account.attempts[at].reserved) === reserved && String(account.attempts[at].charged) === String(paid));
  /** What an account has taken of its budget, added up here: the setup's charge, and each attempt's charge or else its whole reservation. */
  const takenOf = (account) => (account ? account.attempts.reduce((sum, one) => sum + BigInt(one.charged ?? one.reserved), BigInt(account.setup)) : null);
  const inBudget = (taken) => taken !== null && taken <= BigInt(SETUP_BUDGET_STROOPS);

  /** One journey that went well, with the token of this number as its result. */
  const journeyHeld = ({ ceiling, code, heard, calls, arrived, wrote, tokenReads }, number) => {
    const { relay = {} } = heard;
    const [one] = wrote;
    const report = one?.report;
    const checks = Array.isArray(report?.checks) ? report.checks : [];
    const hash = arrived[0]?.hash;
    const mint = hash === undefined ? null : mintOf(hash);
    const last = checks.at(-1)?.facts ?? {}; // what the independent read wrote down: asked twice there, by the tool and by itself
    const uri = `${setup.settings.baseUri}${number}`;
    // What the made-up ledger was asked itself, in this run, about this token while it was issued here.
    const askedHere = (name) => tokenReads.filter((read) => read.name === name && read.number === number && read.issued).length;
    return [
      [code === 0, `the run for token ${number} ended with 0`],
      [heard.sandbox === 0 && heard.endedFromOutside === false, 'its journey inside the sandbox ended with 0, by itself'],
      [wrote.length === 1 && report?.failed === 0 && checks.length === PARTS.length && PARTS.every((name, at) => name.test(checks[at].scenario) && checks[at].result === 'PASS'),
        `its own verdicts are PASS for all ${PARTS.length} parts, in their order: the door's camera, the offer, the consent, pending and saved, the saved view, the reload, the independent read`],
      [Array.isArray(report?.scriptErrors) && report.scriptErrors.length === 0 && one?.pictures === PICTURES && report.approval === APPROVAL,
        `it saw no script error in either window and kept its ${PICTURES} pictures`],
      [hash !== undefined && report?.issued?.tokenNumber === number && report.issued.txHash === hash && report.issued.attempts === 1 && report.collection === setup.collection && checks.at(-1)?.facts?.owner === setup.recipient,
        `what it says was issued is token ${number}, in one attempt, by exactly the transaction that arrived here, and the owner that it read is the recipient`],
      [report?.issued?.requests === 1, `it found exactly one request for this admission in the database (${report?.issued?.requests ?? 'not said'})`],
      // Two readings of the token, each written down by itself, and both seen here where they were asked.
      [last.byTheTool?.uri === uri && last.byItself?.uri === uri && last.byTheTool.owner === setup.recipient && last.byItself.owner === setup.recipient
        && Number.isSafeInteger(last.byTheTool.ledger) && last.byTheTool.ledger === last.byItself.ledger,
      `its two readings, the chain tool's and its own with nothing of the server's, each say the address text ${uri}, the recipient as owner, and the same ledger`],
      [askedHere('token_uri') >= 2 && askedHere('owner_of') >= 2,
        `the made-up ledger itself was asked for that token's address text ${askedHere('token_uri')} times and for its owner ${askedHere('owner_of')} times after it was issued: twice each at least`],
      [last.transactionStatus === 'SUCCESS' && Number.isSafeInteger(last.ledger) && last.ledger === report?.issued?.issuedLedger && last.collection === setup.collection && last.uri === uri,
        `the independent read says SUCCESS for that transaction, in the ledger that the server recorded, for the setup's collection, and the token's address text is the base address and ${number}`],
      [mint !== null && mint.alone && mint.name === 'mint' && mint.contract === setup.collection && mint.to === setup.recipient && mint.number === number,
        `that transaction is one call of the collection's contract, mint, for the recipient and token ${number}, from the issuer's account`],
      [mint?.verified === true, 'its one signature is verified here against the address of the setup\'s issuer'],
      [mint !== null && mint.feeStroops > 0n && mint.feeStroops <= BigInt(ceiling), `the most that it may cost is not above the ceiling given to the launcher, ${ceiling}`],
      [relay.passed === calls.length && relay.refused === 0 && relay.unanswered === 0 && relay.cancelled === 0 && heard.stoppedBy === null,
        'the relay passed on every call that arrived, refused none, left none unanswered, cancelled none, and did not stop the run'],
    ];
  };

  /** Of a journey that went well and whose mint was the collection's first: its large price was asked, allowed, charged and counted. */
  const firstPriceHeld = ({ heard, arrived }, number) => {
    const hash = arrived[0]?.hash;
    const asked = network.priced.filter((one) => one.number === number);
    const most = (hash === undefined ? null : mintOf(hash))?.feeStroops ?? 0n;
    const paid = BigInt(network.charged.get(hash) ?? 0);
    const taken = takenOf(heard.account);
    /** More than a later mint may cost, and not more than a first one may. */
    const onlyAsFirst = (stroops) => stroops > BigInt(CEILING) && stroops <= BigInt(FIRST_CEILING);
    return [
      [asked.length >= 1 && asked.every(({ stroops }) => stroops === FIRST_MINT_STROOPS),
        `the stand-in priced the mint of token ${number} as the collection's first: ${FIRST_MINT_STROOPS} stroops for its resources`],
      [onlyAsFirst(most), `the most that this transaction may cost, ${most} stroops, is above ${CEILING} and not above ${FIRST_CEILING}: the large ceiling was needed, and it held`],
      [onlyAsFirst(paid), `what the made-up ledger charged for it, ${paid} stroops, is above ${CEILING} and not above ${FIRST_CEILING}`],
      // The launcher tells the account as it is when the attempt's line is written, before the sandbox starts. Nothing in
      // the same run settles it: only the --settle of a later line does (planFor in mint-account.mjs).
      [accountIs(heard.account, [{ reserved: FIRST_CEILING, charged: null }]),
        `the mints' account, as the launcher told it in that run, holds this one attempt beside the budget and the setup's charge: ${FIRST_CEILING} stroops reserved, and not settled, which only a later run's line can do`],
      [inBudget(taken), `added up here, the setup's charge of ${SETUP_CHARGED_STROOPS} and that reservation make ${taken} stroops, not more than the budget of ${SETUP_BUDGET_STROOPS}`],
    ];
  };

  const conditions = [
    [done.length === plan.steps.length, `all ${plan.steps.length} runs of the launcher were started, or refused, as planned`],
    [done.every(({ heard }) => heard.tidied !== false) && started.every(({ heard }) => heard.tidied === true),
      'after every run the launcher\'s tidying was complete: both relays closed, the scratch database dropped, the container stopped, its lock removed'],
    [done.every((one) => sameIn(one, 'state')), 'no run changed the setup\'s state file'],
    [network.errors.length === 0 && standIn.somethingElse() === 0, 'the stand-in made no mistake and was asked nothing else'],
  ];
  if (show !== 'budget') {
    conditions.push(
      [started.every(({ heard, after }) => Object.keys(histories).every((name) => heard.witness?.[name] === after[name])),
        'the three sums that the launcher took at the end of every run (state file, send record, account) are the ones this rehearsal read itself'],
      [started.every(({ heard }) => heard.unrecorded === 0), 'every relay wrote its whole log: no line and no digest is missing'],
    );
  }
  // These are about sends that arrived. In the show price none does, and they would fail there or hold of nothing: that
  // show asks further down, in its own words, that there was no send, no line of one in the record, no charge and no token.
  if (show !== 'budget' && show !== 'price') {
    conditions.push(
      [times('sendTransaction') === arrivals.length && arrivals.every(({ recorded }) => recorded),
        'every send that arrived found its line in the send record, with the digest and size of its very bytes, as the last one: written before it left'],
      [first === `send-record 1 most ${plan.most} friendbot 0` && inRecord.join('\n') === arrivals.map(({ own }) => own).join('\n'),
        `the send record allows ${plan.most} and holds the lines of these arrivals, in their order, and nothing else`],
      [started.every(({ log }) => log.counted) && started.flatMap(({ log }) => log.left).join() === arrivals.map(({ digest }) => digest).join(),
        'in the relays\' own logs every send that left has its "counted" line directly before its "sent" line, with the digest of what arrived here'],
      [hashes.length === 1 && network.sent.length === 1 && network.applied.size === 1 && network.applied.get(hashes[0]) === 1,
        'one transaction arrived, and the made-up ledger applied it exactly once'],
      [charged > 0n && purseBefore - purse() === charged && charged <= BigInt(by('journey').ceiling),
        `the issuer was charged for it once, ${charged} stroops, not more than the ceiling of the run that sent it, ${by('journey').ceiling}`],
      [owners.size === 1 && network.ownerOf(setup.collection, 1) === setup.recipient, 'token 1 of the collection is the recipient\'s, and no other token was issued'],
    );
  }

  if (show === 'duplicate') {
    const waited = network.repeats.filter(({ inLedger }) => !inLedger).length;
    conditions.push(
      ...journeyHeld(by('journey'), 1),
      ...firstPriceHeld(by('journey'), 1),
      [arrivals.length >= 2 && new Set(arrivals.map(({ digest }) => digest)).size === 1, `the very same bytes arrived ${arrivals.length} times, which has to be twice at least`],
      [network.repeats.length === arrivals.length - 1 && waited >= 1, `the stand-in answered every further arrival as a duplicate, and at least one while the mint still waited for its ledger (${waited} of ${network.repeats.length})`],
      [inRecord.length >= 2 && /^send 1 /.test(inRecord[0]) && inRecord.slice(1).every((line, at) => line === `again 1 ${at + 1}`),
        'the record counts one send, and then one line `again 1 <pass>` for each repeat, 1, 2, 3 without a gap'],
    );
  } else if (show === 'refusal') {
    const refused = by('next-journey');
    const paid = network.charged.get(by('journey').arrived[0]?.hash);
    const later = network.priced.filter(({ number }) => number === 2);
    const taken = takenOf(refused.heard.account);
    conditions.push(
      ...journeyHeld(by('journey'), 1),
      ...firstPriceHeld(by('journey'), 1),
      [arrivals.length === 1, 'one send arrived in the two runs together, the first journey\'s'],
      [typeof refused.code === 'number' && refused.code !== 0, `the second run did not end with 0 (${refused.code})`],
      [refused.heard.stoppedBy === 'send_budget_spent' && refused.heard.relay?.refused >= 1, 'the relay stopped it with its word, send_budget_spent'],
      [refused.log.refused.join() === 'send_budget_spent' && refused.log.left.length === 0, 'in that relay\'s own log one send was asked for and refused with this word, and none left'],
      [refused.calls.length > 0 && !refused.calls.includes('sendTransaction') && refused.arrived.length === 0, 'the stand-in answered that run\'s reads and got no send from it'],
      [sameIn(refused, 'record'), 'the send record is unchanged by the refused run, byte for byte'],
      [typeof refused.heard.sandbox === 'number' && refused.heard.sandbox !== 0, `its sandbox did not end with 0 either (${refused.heard.sandbox})`],
      // The account after the second run: the first journey settled with what the ledger charged it, the second reserved whole.
      [paid !== undefined && accountIs(refused.heard.account, [{ reserved: by('journey').ceiling, charged: paid }, { reserved: refused.ceiling, charged: null }]),
        `the account holds two attempts: the first settled with its actual charge of ${paid}, the second with its whole reservation of ${refused.ceiling}, although nothing of it was sent`],
      [inBudget(taken), `added up here, the setup's charge of ${SETUP_CHARGED_STROOPS}, the first attempt's charge and the second's reservation make ${taken} stroops, not more than the budget of ${SETUP_BUDGET_STROOPS}`],
      [later.length >= 1 && later.every(({ stroops }) => stroops === LATER_MINT_STROOPS), `the stand-in priced the mint of token 2 as a later one: ${LATER_MINT_STROOPS} stroops for its resources`],
    );
  } else if (show === 'budget') {
    const refused = by('journey');
    conditions.push(
      // LEAD: the two halves of the sentence are the ones you named; the words between them are not asked.
      [/The budget does not hold this mint/.test(refused.refusal ?? '') && /\. Nothing is started$/.test(refused.refusal ?? '')
        && (refused.refusal ?? '').includes(`its highest fee is ${ABOVE_THE_BUDGET} stroops, and ${BigInt(ABOVE_THE_BUDGET) - 1n} are left of the budget of ${SETUP_BUDGET_STROOPS}`),
        `the launcher refused a highest fee of ${ABOVE_THE_BUDGET} stroops, one more than the budget has left, and named the budget`],
      [(refused.heard.sandbox ?? null) === null && refused.wrote.length === 0, 'no sandbox was started, and no journey wrote anything'],
      [network.calls.length === 0 && arrivals.length === 0, 'the stand-in was asked nothing'],
      [sameIn(refused, 'record') && refused.after.record === 'new', 'there is no send record, as before'],
      // LEAD: this asks that a refused start does not begin the account either (it is `new` before, and still not there).
      [sameIn(refused, 'account') && refused.after.account === 'new', 'there is no account file, as before'],
      [refused.log.lines <= 1, 'the relay\'s own log was not made, or holds its first line alone'],
      [owners.size === 0 && purse() === purseBefore, 'no token was issued and the issuer was charged nothing'],
    );
  } else if (show === 'interrupted') {
    const [ended, reading] = [by('journey'), by('reads-only')];
    conditions.push(
      [arrivals.length === 1 && ended.arrived.length === 1, 'one send arrived in the two runs together, the first run\'s'],
      [ended.arrived.length === 1 && mintOf(ended.arrived[0].hash)?.verified === true, 'it is signed by the setup\'s issuer: its one signature is verified here'],
      [typeof ended.code === 'number' && ended.code !== 0 && ended.heard.endedFromOutside === true && ended.heard.stoppedBy === null,
        `the first run was ended by the signal and not by the relay, and did not end with 0 (${ended.code})`],
      [ended.heard.relay?.cancelled >= 1 && ended.wrote.length === 0, 'its send was still without an answer when the relay closed, so nobody inside heard one, and its journey came to no verdict'],
      [ended.heard.tidied === true, 'it was tidied all the same'],
      [reading.code === 0 && reading.heard.sandbox === 0 && reading.heard.endedFromOutside === false, 'the second run, which only reads, ended with 0, by itself'],
      [reading.calls.length > 0 && !reading.calls.includes('sendTransaction') && reading.log.lines > 1 && reading.log.any === false, 'in it no send arrived, and its relay\'s own log speaks of none: none was tried'],
      [reading.heard.stoppedBy === null && reading.heard.relay?.passed === reading.calls.length && reading.heard.relay.refused === 0 && reading.heard.relay.unanswered === 0 && reading.heard.relay.cancelled === 0,
        'its relay passed on every call that arrived, refused none, left none unanswered and cancelled none'],
      [ended.arrived.length === 1 && reading.lookups.includes(ended.arrived[0].hash), 'it looked up exactly the transaction that the first run had sent'],
      [sameIn(reading, 'record'), 'the send record is unchanged by it, byte for byte'],
      // Set by the launcher for a run that only reads: the sandbox was shown a folder with state.json alone.
      [reading.heard.keyless === true, 'the sandbox of the second run was shown no key file'],
      [sameIn(reading, 'account'), 'the account is unchanged by it too: the first run\'s reservation stays as it was'],
      // And what that unchanged account holds, by the launcher's word in the reading run and by this rehearsal's own reading of the file.
      [[reading.heard.account, accountNow].every((account) => accountIs(account, [{ reserved: ended.ceiling, charged: null }])),
        `that account holds the first run's attempt, and only it: ${ended.ceiling} stroops reserved, not settled, beside the budget and the setup's charge`],
      // What the reading run wrote down of the database: one request, saved, by exactly that transaction, in one attempt.
      (() => {
        const [found] = reading.read;
        const [request, ...others] = found?.report?.requests ?? [];
        const hash = ended.arrived[0]?.hash;
        const held = reading.read.length === 1 && found.report?.verdict === 'PASS' && found.report.expected === hash && hash !== undefined
          && others.length === 0 && request?.tokenNumber === 1 && request.status === 'SAVED' && request.issuedTxHash === hash && request.attempts === 1
          && request.tries.length === 1 && request.tries[0].outcome === 'succeeded' && request.tries[0].txHash === hash;
        return [held, 'the second run\'s own record says PASS: the one request of this issuer is SAVED as token 1, issued by exactly that transaction, in its one attempt, recorded as succeeded: nothing was prepared or sent again'];
      })(),
    );
  } else if (show === 'price') {
    const [ended, reading] = [by('journey'), by('reads-only')];
    const relayWas = ({ heard, calls }) => heard.relay?.passed === calls.length && heard.relay.refused === 0 && heard.relay.unanswered === 0 && heard.relay.cancelled === 0;
    const endedByItself = ({ code, refusal, heard }) => refusal === null && typeof code === 'number' && code !== 0 && heard.endedFromOutside === false && heard.stoppedBy === null;
    const [wrote] = ended.wrote;
    const checks = Array.isArray(wrote?.report?.checks) ? wrote.report.checks : [];
    conditions.push(
      [ended.ceiling === BELOW_THE_PRICE && BigInt(FIRST_WHOLE_FEE) === BigInt(ended.ceiling) + 1n && BigInt(ended.ceiling) >= BigInt(FIRST_MINT_STROOPS),
        `the first mint's whole fee, ${FIRST_MINT_STROOPS} stroops that the stand-in asks for its resources and ${BASE_FEE} that the server offers for its inclusion, is ${FIRST_WHOLE_FEE}: one stroop more than the ceiling given to the launcher, ${ended.ceiling}, which the resources' price alone is not above`],
      [network.priced.length >= 1 && network.priced.every(({ number, stroops }) => number === 1 && stroops === FIRST_MINT_STROOPS),
        `the server asked the price: the stand-in was asked to simulate the mint of token 1, and of no other, and priced it as the first (asked: ${network.priced.length})`],
      [arrivals.length === 0 && times('sendTransaction') === 0 && network.sent.length === 0, 'no send arrived in either run'],
      [network.applied.size === 0 && network.charged.size === 0 && owners.size === 0, 'the made-up ledger applied and charged nothing, and no token was issued'],
      [purse() === purseBefore, 'the issuer has exactly what it had before'],
      [endedByItself(ended), `the journey's run did not end with 0 (${ended.code}), by itself: no signal ended it, and the relay did not stop it`],
      [typeof ended.heard.sandbox === 'number' && ended.heard.sandbox !== 0, `its sandbox did not end with 0 either (${ended.heard.sandbox})`],
      [ended.calls.length > 0 && relayWas(ended), 'its relay passed on every call that arrived, refused none, left none unanswered and cancelled none'],
      [ended.log.lines > 1 && ended.log.any === false, 'its relay\'s own log speaks of no send: none was even tried, so the server refused before it signed'],
      // The relay begins the record when it opens (openSendRecord in reads-relay.mjs), and adds a line only for a send.
      [first === `send-record 1 most ${plan.most} friendbot 0` && inRecord.length === 0, 'the send record holds its first line alone: no send was counted'],
      // A journey stops at its first part that fails (`journey` in testnet-journey.mjs), and writes down what it tried.
      [ended.wrote.length === 1 && checks.length === 4 && checks.every(({ scenario, result }, at) => PARTS[at].test(scenario) && result === (at < 3 ? 'PASS' : 'FAIL')),
        'its journey wrote down four parts in their order: the door\'s camera, the offer and the consent PASS, and her confirmation, after which nothing was saved, FAIL. It tried no part after that, the saved view included'],
      [wrote?.report?.issued === null, 'and it reports nothing as issued'],
      [[ended.heard.account, accountNow].every((account) => accountIs(account, [{ reserved: ended.ceiling, charged: null }])),
        `the mints' account holds that attempt, and only it, beside the budget and the setup's charge: ${ended.ceiling} stroops reserved, not settled, although nothing was sent`],
      [endedByItself(reading), `the second run, which only reads, did not end with 0 either (${reading.code}), by itself: a BLOCKED request is one that a person looks at`],
      [reading.heard.keyless === true, 'the sandbox of the second run was shown no key file'],
      // It may have asked the ledger nothing at all: a request without a transaction has nothing to look up.
      [relayWas(reading) && reading.log.lines > 1 && reading.log.any === false, `its relay passed on every call that arrived (${reading.calls.length}) and refused none, and its own log speaks of no send: none was tried`],
      [sameIn(reading, 'record') && sameIn(reading, 'account'), 'the send record and the account are unchanged by it, byte for byte'],
      (() => {
        const [found] = reading.read;
        const [request, ...others] = found?.report?.requests ?? [];
        // `attempts` counts reservations (Hold.reserve in mint.ts), and this mint was refused while it was prepared.
        const held = reading.read.length === 1 && found.report?.verdict === 'FAIL' && found.report.expected === 'none' && others.length === 0
          && request?.tokenNumber === 1 && request.status === 'BLOCKED' && request.failure === 'fee_over_ceiling' && request.attempts === 0 && request.tries.length === 0
          && request.issuedTxHash === null && request.issuedLedger === null && request.currentTxHash === null;
        return [held, 'the second run\'s own record says FAIL, and of the one request of this issuer: token 1, BLOCKED with the word fee_over_ceiling, no attempt, no transaction reserved, none issued'];
      })(),
    );
  } else {
    conditions.push(
      ...journeyHeld(by('journey'), 1),
      ...firstPriceHeld(by('journey'), 1),
      [arrivals.length === 1 && network.repeats.length === 0 && inRecord.length === 1, 'exactly one send arrived, and the record holds that one line'],
    );
  }

  // What was written, asked for what may be nowhere: the private halves of the two keys, and a signed transaction.
  const nowhere = [made.issuer.secret(), made.recipient.secret(), ...new Set(arrivals.map(({ transaction }) => transaction))];
  const written = [...Object.values(histories), ...done.map(({ stepLog }) => stepLog), ...done.flatMap(({ wrote, read }) => [...wrote, ...read].map(({ file }) => file)), ...rigLogs()];
  const spoiled = holding(written, nowhere);
  if (spoiled.length > 0) say(`a key or a signed transaction is in: ${spoiled.map((file) => basename(file)).join(', ')}`);
  conditions.push([spoiled.length === 0, 'neither key and no signed transaction is in the state file, the record, the account, the relays\' logs, the journey\'s checks or the rig\'s logs']);

  // LEAD: if the launcher keeps one more file beside the account on purpose, it belongs in this list.
  const belongs = new Set([
    'state', `state/${STATE_DIR_NAME}`, `state/${STATE_DIR_NAME}/${STATE_FILE_NAME}`, `state/${STATE_DIR_NAME}/issuer.key`, `state/${STATE_DIR_NAME}/recipient.key`,
    'counts', ...[histories.record, histories.account].map((file) => `counts/${basename(file)}`),
  ]);
  const left = readdirSync(scratch, { recursive: true }).filter((name) => !belongs.has(name));
  if (left.length > 0) say(`left in the rehearsal's folder: ${left.join(', ')}`);
  conditions.push([left.length === 0, 'beside the setup, the record and the account the launcher left nothing in the rehearsal\'s folder: no lock and no half-written file']);
  removeScratch();
  conditions.push([!existsSync(scratch), 'that folder, with the keys made for this rehearsal, was removed']);

  const missing = conditions.filter(([held]) => !held).map(([, what]) => what);
  const which = show ? ` (show ${show})` : '';
  say(missing.length === 0
    ? `PASS${which} · all of this held: ${conditions.map(([, what]) => what).join('; ')}`
    : `FAIL${which} · this did not hold: ${missing.join('; ')}`);
  return missing.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: { revision: { type: 'string' }, 'roots-sha256': { type: 'string' }, 'relay-log': { type: 'string' }, show: { type: 'string' } },
    });
    process.exitCode = await rehearse({ revision: values.revision, rootsSha256: values['roots-sha256'], relayLog: values['relay-log'], show: values.show });
  } catch (error) {
    console.error(`rehearsal · STOPPED: ${error.message}`);
    process.exitCode = 1;
  }
}
