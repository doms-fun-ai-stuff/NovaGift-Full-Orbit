#!/usr/bin/env node
// A rehearsal of the setup with NO network (README, "The setup"). Everything of setup-contact.mjs runs as it is, step
// after step: its reading of the command line, its checks, the run's name, the lock, the two witness sums, the state
// folder shown in the sandbox, the relay in its send mode with its send record and its own log, the listener inside,
// the chain tool's commands. One thing differs: the relay's two hosts are stand-ins on this machine, servers with a
// throwaway certificate (tls-stand-in.mjs) reached over real TLS on the loopback, and behind them is the fake network
// of the tool's own tests (chain/fake-network.mjs). So the relay trusts that certificate. The system's root file is
// read and checked all the same, with the SHA-256 given here. And one number differs: the tool's patience with an
// outcome is 6 seconds here, not 240, so that a rehearsed failure does not take four minutes (the launcher hands it on
// for a rehearsal alone, and the program inside says so).
// It shows that the path works, counts and ends tidily before it is ever pointed at a real network. It shows nothing
// about Testnet: what the fake answers is modelled on the SDK's types.
//   node scripts/pass-nft/setup-rehearsal.mjs --revision <the reviewed commit, 40 digits> --wasm <the program file>
//        --roots-sha256 <the root file's SHA-256, 64 digits> --relay-log <whole path that ends in .relay.log>
//        [--show refusal|lost-reply|rollback|protocol]
// The state folder and the send record are made here, in a new private folder under the system's temporary folder,
// with keys that the tool makes for this rehearsal alone; the folder is removed at the end. Each step that has a relay
// gets a log of its own: the name given, with the step's number and name before `.relay.log`.
// THE REHEARSAL IS THE WITNESS between two steps: after each one it takes the SHA-256 of the state file and of the
// send record by its own reading, and gives both to the next step, as the lead session does for the real setup.
// Without --show: keys, plan, preflight, fund, upload, deploy, status, reconcile, on a send record that allows 3.
// Expected: every step ends with 0; Friendbot's stand-in was asked once; three transactions arrived, each counted in
// the send record before it left, each exactly the operation that was planned and within its fee, each signed by the
// key it had to be signed by (the signature is verified here, against the transaction's own hash), and each applied
// by the fake ledger exactly once.
// The four shows are runs of their own, each of something that has to go wrong in the right way:
//   refusal     the send record allows 2. fund and upload use them; the relay refuses deploy's send, which never
//               arrives, and passes nothing more; the tool ends by itself and says that it does not know the outcome;
//   lost-reply  the upload arrives and is applied, and its answer is lost. The send is spent, the relay passes nothing
//               more, the tool ends by itself with "outcome not known" and gives its lock back. `reconcile` then
//               finds the outcome by reading alone, and deploy follows;
//   rollback    after such a spent upload the state folder is put back to what it was before it. A second upload is
//               refused twice before anything is started: by the witness, whose sum of the state file is another; and,
//               were the witness deceived, by the relay, which opens for an upload only on a record that counts one send;
//   protocol    in the step upload the node's stand-in answers the second question for its network (the one that the
//               server's driver asks, which compares only the passphrase) with protocol 31. The relay stops the run
//               at that answer; no call after it reaches the stand-in, and nothing is sent.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Keypair, Transaction, scValToNative } from '@stellar/stellar-sdk';
import { FakeNetwork } from './chain/fake-network.mjs';
import { readCommandLine, setupStep } from './setup-contact.mjs';
import { NETWORK_PASSPHRASE, STATE_DIR_NAME, STATE_FILE_NAME, STEPS } from './setup-steps.mjs';
import { thisMachine, throwawayCertificate } from './tls-stand-in.mjs';

const NAME = 'setup.rehearsal.invalid'; // a name that exists nowhere: only the lookup given to the relay finds it
/** The steps' values. The fake asks about 2,000,000 stroops for a contract call, so two of them fit the budget. */
const VALUES = Object.freeze({
  name: 'Rehearsal Hours', symbol: 'RHRS', 'base-uri': 'https://novapass.invalid/rehearsal/',
  'budget-stroops': '30000000', 'max-fee-stroops': '5000000',
});
const PATIENCE_MS = 6_000;
const MINIMUM_STROOPS = 10_000_000n; // what an account keeps locked; the tool has the same number (keyless.mjs)
const say = (text) => console.log(`rehearsal · ${text}`);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const xlm = (stroops) => `${stroops / 10_000_000n}.${String(stroops % 10_000_000n).padStart(7, '0')}`;

/**
 * What each run does, in order, and how many sends its record allows. A step ends like `good` (0) when nothing else is
 * said; `unknown`: the tool's own 3; `no-start`: the launcher refuses before anything is started, with `says`;
 * `stopped`: anything but 0. `lose`: the stand-in loses the answer to the send. `otherProtocolAt`: from this question
 * for the network on, counted within the step, the stand-in says protocol 31. `then`: what the rehearsal does to the
 * folder after the step.
 * `witness: 'kept'`: the step is given the sums that the true witness took before the state was put back.
 */
const RUNS = Object.freeze({
  whole: { most: 3, steps: [{ name: 'keys' }, { name: 'plan' }, { name: 'preflight' }, { name: 'fund' }, { name: 'upload' }, { name: 'deploy' }, { name: 'status' }, { name: 'reconcile' }] },
  refusal: { most: 2, steps: [{ name: 'keys' }, { name: 'plan' }, { name: 'preflight' }, { name: 'fund' }, { name: 'upload' }, { name: 'deploy', like: 'unknown' }, { name: 'status' }] },
  'lost-reply': { most: 3, steps: [{ name: 'keys' }, { name: 'plan' }, { name: 'preflight' }, { name: 'fund' }, { name: 'upload', like: 'unknown', lose: true }, { name: 'reconcile' }, { name: 'deploy' }, { name: 'status' }] },
  rollback: {
    most: 3,
    steps: [
      { name: 'keys' }, { name: 'plan' }, { name: 'preflight' }, { name: 'fund', then: 'keep' },
      { name: 'upload', like: 'unknown', lose: true, then: 'put-back' },
      { name: 'upload', like: 'no-start', witness: 'kept', says: /^The state file is not the bytes that its witness took/ },
      { name: 'upload', like: 'no-start', says: /^The send record counts 2 sends, and this run is the one after exactly 1/ },
      { name: 'status' },
    ],
  },
  protocol: { most: 3, steps: [{ name: 'keys' }, { name: 'plan' }, { name: 'preflight' }, { name: 'fund' }, { name: 'upload', like: 'stopped', otherProtocolAt: 2 }, { name: 'status' }] },
});
const OTHER_PROTOCOL = 31;

async function rehearse({ revision, wasm, rootsSha256, relayLog, show }) {
  if (show !== undefined && (show === 'whole' || !Object.hasOwn(RUNS, show))) throw new Error('--show is refusal, lost-reply, rollback or protocol. Nothing is started');
  if (typeof relayLog !== 'string' || !relayLog.endsWith('.relay.log')) throw new Error('--relay-log is a whole path that ends in .relay.log. Nothing is started');
  const plan = RUNS[show ?? 'whole'];

  // The rehearsal's own folder, with the keys that the tool makes for it: removed, whatever the run ends like.
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'pass-nft-setup-rehearsal-')));
  let removed = false;
  const removeScratch = () => { try { rmSync(scratch, { recursive: true }); removed = true; } catch { /* said among the conditions */ } };
  try {
    return await run({ revision, wasm, rootsSha256, relayLog, show, plan, scratch, removeScratch, wasRemoved: () => removed });
  } catch (error) {
    removeScratch(); // nothing is left behind of a rehearsal that could not go on either
    throw error;
  }
}

async function run({ revision, wasm, rootsSha256, relayLog, show, plan, scratch, removeScratch, wasRemoved }) {
  // The state folder and the send record's folder, side by side: neither holds the other, and neither is in the checkout.
  const stateHome = join(scratch, 'state');
  const stateDir = join(stateHome, STATE_DIR_NAME);
  const stateFile = join(stateDir, STATE_FILE_NAME);
  const kept = join(scratch, 'kept');
  const sendRecord = join(scratch, 'counts', 'setup.record');
  for (const folder of [stateHome, join(scratch, 'counts')]) mkdirSync(folder, { mode: 0o700 });
  /** What a witness takes: by this program's own reading, not the launcher's. */
  const witnessed = () => ({
    state: existsSync(stateFile) ? sha256(readFileSync(stateFile)) : 'new',
    record: existsSync(sendRecord) ? sha256(readFileSync(sendRecord)) : 'new',
  });
  const recordLines = () => (existsSync(sendRecord) ? readFileSync(sendRecord, 'utf8').trimEnd().split('\n') : []);

  const fake = new FakeNetwork(NETWORK_PASSPHRASE);
  fake.url = `https://${NAME}`; // only for reading a request's path; nothing is ever sent there
  fake.friendbotUrl = `${fake.url}/friendbot`;
  const protocol = fake.protocolVersion; // what the fake says of itself: 30
  // How often the fake ledger APPLIED each transaction, by its hash: counted here, where the fake does it.
  const applied = new Map();
  const applyOf = fake.apply.bind(fake);
  fake.apply = (tx, envelopeXdr, hash) => {
    applied.set(hash, (applied.get(hash) ?? 0) + 1);
    return applyOf(tx, envelopeXdr, hash);
  };
  const lookups = []; // the hash that each getTransaction asked for
  let networkAsked = 0; // questions for the network within the step that runs
  let otherFrom = null; // from this one on the stand-in says another protocol (the show `protocol`)
  let afterOther = 0; // calls that reached the stand-in after it had said so
  let somethingElse = 0;
  const friendbotAsked = []; // each request, and whether its line was in the send record when it arrived
  const arrivals = []; // each send that arrived: whether its own line was the record's last when it did
  const { key, cert } = throwawayCertificate(NAME);
  // The node's stand-in: the fake network's own answers to the calls. Anything it cannot read is counted and cut off.
  const node = https.createServer({ key, cert }, async (request, response) => {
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
      let method = null;
      let params = null;
      try { ({ method, params } = JSON.parse(body.toString('utf8'))); } catch { /* the fake says what it makes of it */ }
      if (fake.protocolVersion !== protocol) afterOther += 1;
      if (method === 'getNetwork') {
        networkAsked += 1;
        if (otherFrom !== null && networkAsked >= otherFrom) fake.protocolVersion = OTHER_PROTOCOL;
      }
      if (method === 'getTransaction') lookups.push(params?.hash ?? null);
      if (method === 'sendTransaction') {
        // The relay writes a send's line, with the digest of exactly these bytes, before it lets the send leave.
        const last = recordLines().at(-1) ?? '';
        arrivals.push(new RegExp(`^\\S+ send ${arrivals.length + 1} sha256_${sha256(body)}_bytes_${body.length}$`).test(last));
      }
      // The fake reads a request as a stream of texts: here it gets the one that has arrived whole.
      const whole = { method: request.method, url: request.url, socket: request.socket, async* [Symbol.asyncIterator]() { yield body.toString('utf8'); } };
      await fake.handle(whole, response);
    } catch {
      somethingElse += 1;
      response.destroy();
    }
  });
  // Friendbot's stand-in: the one request as the relay passes it on, GET /?addr=<address>, creates that account.
  const friendbot = https.createServer({ key, cert }, (request, response) => {
    request.resume();
    request.on('end', () => {
      const asked = new URL(request.url, `https://${NAME}`);
      const address = asked.searchParams.get('addr');
      const counted = recordLines().some((line) => line.endsWith(` friendbot ${address}`));
      friendbotAsked.push({ how: `${request.method} ${asked.pathname}`, address, counted });
      if (request.method !== 'GET' || asked.pathname !== '/' || !address || [...asked.searchParams.keys()].length !== 1) {
        somethingElse += 1;
        response.writeHead(400);
        return response.end();
      }
      fake.createAccount(address);
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(JSON.stringify({ hash: 'f'.repeat(64), successful: true }));
    });
  });
  await Promise.all([node, friendbot].map((server) => new Promise((ready) => server.listen(0, '127.0.0.1', ready))));
  say(`the stand-ins listen on 127.0.0.1:${node.address().port} (the node) and :${friendbot.address().port} (Friendbot) as ${NAME}; no network is reached`);
  const seam = (name) => ({
    phase: `rehearsal-${name}`,
    patienceMs: PATIENCE_MS,
    target: { host: NAME, port: node.address().port, path: '/', lookup: thisMachine },
    friendbotTarget: { host: NAME, port: friendbot.address().port, path: '/', lookup: thisMachine },
    trust: cert,
  });

  /**
   * From a relay's own log, read here: how many requests left that have to be counted first (a send, Friendbot's one),
   * and whether each of them has its "counted" line directly before its "sent" line. The relay writes "counted" when
   * the request's line is in the send record and synced, and "sent" with the digest of what it then passes on.
   */
  const leftCounted = (file) => {
    const lines = readFileSync(file, 'utf8').trimEnd().split('\n').map((line) => line.split(' ').slice(2, 4)); // the method, and what was done
    const left = lines.flatMap(([method, what], at) => (['sendTransaction', 'friendbot'].includes(method) && what === 'sent' ? [at] : []));
    return { left: left.length, counted: left.every((at) => lines[at - 1]?.[0] === lines[at][0] && lines[at - 1][1] === 'counted') };
  };
  const done = []; // each step: its name, what it had to end like, how it ended, and what the launcher heard
  let witness = witnessed(); // new, new
  let keptWitness = null; // what the true witness took before the state was put back
  let asPrinted = true; // the launcher's own two sums at each step's end are the ones read here
  try {
    for (const [index, { name, like = 'good', lose = false, otherProtocolAt = null, then, witness: which, says }] of plan.steps.entries()) {
      const step = STEPS[name];
      const heard = {};
      const number = String(index + 1).padStart(2, '0');
      say(`STEP ${number} ${name}${like === 'good' ? '' : ` (it has to go wrong: ${like}${lose ? ', the answer to its send is lost' : ''}${otherProtocolAt ? `, the stand-in says protocol ${OTHER_PROTOCOL} from its question ${otherProtocolAt} for the network on` : ''})`}`);
      const given = which === 'kept' ? keptWitness : witness;
      const stepLog = relayLog.replace(/\.relay\.log$/, `.${number}-${name}.relay.log`);
      // The step's words, as a command line gives them, read by the launcher's own reading of a command line.
      const words = [
        '--step', name, '--approval', 'rehearsal with no network', '--revision', revision, '--state-home', stateHome,
        '--send-record', sendRecord, '--state-sha256', given.state, '--record-sha256', given.record,
        ...(step.wasm ? ['--wasm', wasm] : []),
        ...(step.rpc ? ['--roots-sha256', rootsSha256, '--relay-log', stepLog, '--sends', String(plan.most)] : []),
        ...step.takes.flatMap((value) => [`--${value}`, VALUES[value]]),
      ];
      const callsBefore = fake.calls.length;
      const lookupsBefore = lookups.length;
      const before = witnessed();
      if (lose) fake.loseReply = true;
      networkAsked = 0;
      otherFrom = otherProtocolAt;
      let code = null;
      let refusal = null;
      try {
        code = await setupStep(readCommandLine(words), step.rpc ? seam(name) : { patienceMs: PATIENCE_MS }, heard);
      } catch (error) {
        refusal = error.message;
        say(`the launcher refused: ${refusal}`);
      } finally {
        fake.loseReply = false;
        otherFrom = null;
        fake.protocolVersion = protocol;
      }
      const after = witnessed();
      if (heard.witness && (heard.witness.state !== after.state || heard.witness.record !== after.record)) asPrinted = false;
      done.push({
        name, like, code, refusal, says, heard, calls: fake.calls.slice(callsBefore), lookups: lookups.slice(lookupsBefore),
        unchanged: before.state === after.state && before.record === after.record,
        left: step.rpc && existsSync(stepLog) ? leftCounted(stepLog) : null,
      });
      witness = after;
      // A step that did not end as it had to ends the rehearsal: what follows would show nothing.
      const asPlanned = { good: code === 0, unknown: code === 3, stopped: refusal === null && code !== 0, 'no-start': refusal !== null }[like];
      if (!asPlanned) {
        say(`the step ${name} ended with ${refusal === null ? code : 'a refusal'}, which is not what it had to; no further step is started`);
        break;
      }
      if (then === 'keep') cpSync(stateDir, kept, { recursive: true });
      if (then === 'put-back') {
        keptWitness = witness;
        rmSync(stateDir, { recursive: true });
        cpSync(kept, stateDir, { recursive: true });
        witness = witnessed();
        say('the state folder was put back to what it was after fund; its true witness keeps the sums of a moment ago');
      }
    }
  } finally {
    for (const server of [node, friendbot]) {
      server.closeAllConnections();
      await new Promise((closed) => server.close(closed));
    }
  }

  // What reached the stand-ins, what the send record holds, and what the launcher heard of each step.
  const sent = fake.calls.filter((method) => method === 'sendTransaction').length;
  const methods = [...new Set(fake.calls)].sort().join(', ') || 'none';
  const [first = 'no record', ...lines] = recordLines();
  const kinds = lines.map((line) => line.split(' ').slice(1, 3));
  const sends = kinds.filter(([kind]) => kind === 'send').map(([, number]) => number);
  say(`the node's stand-in was asked ${fake.calls.length} calls (${methods}), ${sent} of them sends: ${fake.bankSent.length} of a bank, ${fake.sent.length} of the issuer; anything else: ${somethingElse}`);
  say(`Friendbot's stand-in was asked ${friendbotAsked.length} times${friendbotAsked.length ? ` (${friendbotAsked.map(({ how }) => how).join(', ')})` : ''}`);
  say(`the send record: "${first}"; then ${kinds.map(([kind, word]) => (kind === 'send' ? `send ${word}` : kind)).join(', ') || 'nothing'}`);
  say(`the fake ledger applied ${applied.size} transactions: ${[...applied].map(([hash, times]) => `${hash} ${times} time${times === 1 ? '' : 's'}`).join(', ') || 'none'}`);
  for (const { name, lookups: asked, left } of done) {
    if (asked.length) say(`  ${name} looked up ${asked.length} time${asked.length === 1 ? '' : 's'}: ${[...new Set(asked)].join(', ')}`);
    if (left?.left) say(`  ${name}: in the relay's own log ${left.left} request${left.left === 1 ? '' : 's'} left that had to be counted first; "counted" directly before "sent" for each: ${left.counted}`);
  }
  for (const { name, code, refusal, heard } of done) {
    const relay = heard.relay ? `relay ${heard.relay.passed} passed, ${heard.relay.refused} refused, ${heard.relay.unanswered} not answered, ${heard.relay.cancelled} cancelled, stopped: ${heard.stoppedBy ?? 'no'}` : 'no relay';
    say(`  ${name}: ${refusal === null ? `ended with ${code}; the sandbox ${heard.sandbox}${heard.endedFromOutside ? ' (ended from outside)' : ''}` : 'refused before anything was started'}; ${relay}; tidying ${heard.tidied === true ? 'complete' : 'NOT complete'}`);
  }

  // What was signed, read from the bytes that arrived: each is exactly the planned operation, within its fee.
  let state = null;
  try { state = JSON.parse(readFileSync(stateFile, 'utf8')); } catch { /* said among the conditions */ }
  const actionOf = (step) => state?.actions?.find((action) => action.step === step) ?? {};
  const issuer = state?.settings?.issuer;
  const recipient = state?.recipient;
  const signed = { bank: null, upload: null, create: null };
  // The upload that arrived: one signature verified against the issuer's address, and exactly the program file. This
  // asks nothing of the state, so it holds in the show that puts the state back to before the upload, too.
  let uploadVerified = null;
  const hashes = { bank: null, upload: null, create: null }; // of the transactions that arrived, worked out here
  /**
   * One signature, and it is the signature of this very transaction by the key of this address: verified here, with
   * the address's public key, against the transaction's hash for this network. A count of signatures would not say so.
   */
  const signedBy = (tx, address) => {
    try {
      return tx.signatures.length === 1 && Keypair.fromPublicKey(address).verify(tx.hash(), tx.signatures[0].signature());
    } catch {
      return false; // no address, or no signature that can be read
    }
  };
  try {
    const budget = BigInt(VALUES['budget-stroops']);
    if (fake.bankSent[0]) {
      const tx = new Transaction(fake.bankSent[0], NETWORK_PASSPHRASE);
      const [toIssuer, toRecipient] = tx.operations;
      const bank = friendbotAsked[0]?.address;
      const verified = signedBy(tx, bank);
      hashes.bank = tx.hash().toString('hex');
      signed.bank = tx.operations.length === 2 && verified && tx.fee === '200'
        && tx.source === bank && tx.source === lines[0]?.split(' ')[2]
        && toIssuer.type === 'createAccount' && toIssuer.destination === issuer && toIssuer.startingBalance === xlm(budget + MINIMUM_STROOPS)
        && toRecipient.type === 'createAccount' && toRecipient.destination === recipient && recipient !== issuer && toRecipient.startingBalance === xlm(MINIMUM_STROOPS)
        && hashes.bank === actionOf('fund').hash;
      say(`the bank's transaction ${hashes.bank}: ${tx.operations.length} operations (${tx.operations.map((op) => `${op.type} ${op.startingBalance} for ${op.destination}`).join(', ')}), fee ${tx.fee}; its one signature verified against the bank's address ${bank}: ${verified}`);
      say(`  the state's issuer is ${issuer} and its recipient ${recipient}; the state's hash for fund is ${actionOf('fund').hash}`);
    }
    const program = sha256(readFileSync(wasm));
    const contractCall = (index, step) => {
      const tx = new Transaction(fake.sent[index], NETWORK_PASSPHRASE);
      const fee = Number(tx.fee);
      const verified = signedBy(tx, issuer);
      const hash = tx.hash().toString('hex');
      const within = tx.operations.length === 1 && verified && tx.source === issuer
        && tx.operations[0].type === 'invokeHostFunction' && fee <= Number(VALUES['max-fee-stroops']) && fee === actionOf(step).feeStroops
        && hash === actionOf(step).hash;
      say(`the issuer's transaction for ${step} ${hash}: ${tx.operations.length} operation (${tx.operations[0].type}, ${tx.operations[0].func.switch().name}), fee at most ${tx.fee}; its one signature verified against the issuer's address: ${verified}; the state's hash for ${step} is ${actionOf(step).hash}`);
      return { func: tx.operations[0].func, within, hash, verified, alone: tx.operations.length === 1 && tx.source === issuer };
    };
    if (fake.sent[0]) {
      const { func, within, hash, verified, alone } = contractCall(0, 'upload');
      hashes.upload = hash;
      const theProgram = func.switch().name === 'hostFunctionTypeUploadContractWasm' && sha256(func.wasm()) === program;
      uploadVerified = verified && alone && theProgram;
      signed.upload = within && theProgram;
    }
    if (fake.sent[1]) {
      const { func, within, hash } = contractCall(1, 'deploy');
      hashes.create = hash;
      const made = func.switch().name === 'hostFunctionTypeCreateContractV2' ? func.createContractV2() : null;
      const args = made ? made.constructorArgs().map((value) => scValToNative(value)) : [];
      signed.create = within && made !== null && made.executable().wasmHash().toString('hex') === program
        && args.length === 4 && args[0] === issuer && args[1] === VALUES['base-uri'] && args[2] === VALUES.name && args[3] === VALUES.symbol;
    }
  } catch (error) {
    say(`what was signed could not be read (${error.message})`);
  }

  const by = (name, nth = 0) => done.filter((step) => step.name === name)[nth];
  const clean = ({ heard }) => heard.tidied === true && (heard.withRelay === false || (
    heard.stoppedBy === null && heard.unrecorded === 0 && heard.relay?.refused === 0 && heard.relay?.unanswered === 0 && heard.relay?.cancelled === 0));
  const good = done.filter(({ like }) => like === 'good');
  const ran = done.filter(({ refusal }) => refusal === null);
  const lefts = done.map(({ left }) => left).filter(Boolean);
  /** The fake ledger applied exactly these transactions, each once: the hashes are worked out here from what arrived. */
  const appliedOnce = (...names) => applied.size === names.length && names.every((name) => hashes[name] !== null && applied.get(hashes[name]) === 1);
  const conditions = [
    [done.length === plan.steps.length, `all ${plan.steps.length} steps of this run were started or refused as planned`],
    [good.every(({ code }) => code === 0), 'every step that had to end with 0 did'],
    [good.every(clean), 'in each of those the relay refused nothing, left no call unanswered or out, wrote its whole log, and the tidying was complete'],
    [ran.every(({ name, heard }) => heard.withRelay === STEPS[name].rpc), 'a relay was open for exactly the steps that speak to the ledger'],
    [done.every(({ heard }) => heard.tidied === true), 'after every step the launcher closed its relay, removed its copy, gave the run\'s name back and removed its lock'],
    [done.every(({ heard }) => heard.endedFromOutside !== true), 'no sandbox was ended from outside: every tool ended by itself'],
    [ran.every(({ heard }) => heard.witness !== undefined) && asPrinted,
      'after every step that was started, also one that had to go wrong, the launcher printed the two sums, and they are the ones this rehearsal read itself'],
    [ran.every(({ heard }) => heard.withRelay !== true || heard.unrecorded === 0), 'in every step with a relay, also one that had to go wrong, the relay\'s own log is whole: no line and no digest is missing'],
    [lefts.every(({ counted }) => counted) && lefts.reduce((sum, { left }) => sum + left, 0) === sent + friendbotAsked.length,
      'in the relays\' own logs every request that left and has to be counted, each send and Friendbot\'s one, has its "counted" line directly before its "sent" line'],
    [sent === applied.size && [...applied.values()].every((times) => times === 1), 'the fake ledger applied every transaction that arrived exactly once, by its hash'],
    [fake.errors.length === 0 && somethingElse === 0, 'the stand-ins made no mistake and were asked nothing else'],
    [!fake.calls.includes('getLatestLedger'), 'no call for the newest whole ledger was made'],
    [friendbotAsked.length === 1 && friendbotAsked[0].how === 'GET /' && friendbotAsked[0].counted && kinds.filter(([kind]) => kind === 'friendbot').length === 1,
      'Friendbot\'s stand-in was asked once, by GET /, and its line was in the send record when the request arrived'],
    [first === `send-record 1 most ${plan.most} friendbot 1`, `the send record allows ${plan.most} and may hold Friendbot's line`],
    [kinds[0]?.[0] === 'friendbot', 'Friendbot\'s line is in the record before the first send'],
    [arrivals.length === sent && arrivals.every(Boolean), 'every send that arrived found its own line, with the digest of its very bytes, as the record\'s last: counted before it left'],
    [fake.bankSent.length === 1 && signed.bank === true,
      'one transaction of the bank arrived, the one whose hash the state records: two accounts created, exactly the state\'s issuer with the budget and 1 XLM and exactly the state\'s recipient with 1 XLM, fee 200; its one signature is verified here against the address that Friendbot was asked for'],
    [actionOf('fund').accounts?.same === true && actionOf('fund').feeChargedStroops === 200, 'the state records that both accounts were read back as planned, and the bank\'s fee as the ledger charged it'],
    [existsSync(join(stateDir, 'lock')) === false, 'the tool\'s own lock is not left in the state directory'],
  ];
  if (show === 'refusal') {
    const deploy = by('deploy') ?? { heard: {} };
    conditions.push(
      [deploy.code === 3, 'the step deploy ended with 3: the tool does not know an outcome'],
      [deploy.heard.stoppedBy === 'send_budget_spent' && deploy.heard.relay?.refused >= 1, 'the relay refused deploy\'s send (send_budget_spent) and passed nothing more'],
      [sent === 2 && fake.sent.length === 1 && sends.join() === '1,2' && signed.upload === true, 'two sends arrived and are counted, 1 and 2, the second the issuer\'s upload with its signature verified; the third never left'],
      [appliedOnce('bank', 'upload'), 'the fake ledger applied the bank\'s transaction and the upload, each once, and nothing else'],
      [fake.contracts.size === 0, 'no contract was created'],
    );
  } else if (show === 'lost-reply') {
    const upload = by('upload') ?? { heard: {} };
    const reconcile = by('reconcile') ?? { calls: ['none'] };
    conditions.push(
      [upload.code === 3, 'the step upload ended with 3: the tool does not know the outcome'],
      [upload.heard.relay?.unanswered === 1 && typeof upload.heard.stoppedBy === 'string', 'the relay counted the send as passed and not answered, and passed nothing more'],
      [reconcile.calls.includes('getTransaction') && !reconcile.calls.includes('sendTransaction') && !reconcile.calls.includes('simulateTransaction'),
        'reconcile looked the transaction up and neither simulated nor sent anything'],
      [hashes.upload !== null && reconcile.lookups?.length >= 1 && reconcile.lookups.every((hash) => hash === hashes.upload) && hashes.upload === actionOf('upload').hash,
        'every lookup of reconcile asked for exactly the hash of the upload that arrived, which is the hash the state had reserved'],
      [appliedOnce('bank', 'upload', 'create'), 'the fake ledger applied the bank\'s transaction, the upload whose answer was lost and the creation, each exactly once'],
      [actionOf('upload').status === 'succeeded' && actionOf('deploy').status === 'succeeded', 'the state records the upload as succeeded, found by reconcile, and the creation after it'],
      [sent === 3 && fake.sent.length === 2 && sends.join() === '1,2,3' && signed.upload === true && signed.create === true,
        'three sends arrived and are counted, 1, 2 and 3: the one whose answer was lost was spent and not sent again'],
      [fake.programs.size === 1 && fake.contracts.size === 1, 'the fake ledger holds the program and one contract'],
    );
  } else if (show === 'rollback') {
    const lost = by('upload', 0) ?? { heard: {} };
    const second = by('upload', 1) ?? {};
    const third = by('upload', 2) ?? {};
    const refusedAs = (step) => typeof step.refusal === 'string' && step.says.test(step.refusal) && step.unchanged === true && step.calls.length === 0;
    conditions.push(
      [lost.code === 3 && lost.heard.relay?.unanswered === 1, 'the first upload was sent, its answer was lost, and the tool ended with 3'],
      [refusedAs(second), 'the upload on the state that was put back is refused by the witness: the state file is not the bytes that were witnessed. Nothing was changed, and the stand-in was not asked'],
      [refusedAs(third), 'with the sums of the state that was put back it is refused by the relay: the record counts 2 sends, and an upload is the one after exactly 1. Nothing was changed, and the stand-in was not asked'],
      [sent === 2 && fake.sent.length === 1 && sends.join() === '1,2', 'two sends arrived and are counted, 1 and 2, and no third'],
      [uploadVerified === true, 'the second is the issuer\'s upload of exactly the program file, its one signature verified against the issuer\'s address (the state that was put back no longer records it)'],
      [appliedOnce('bank', 'upload'), 'the fake ledger applied the bank\'s transaction and the first upload, each once, and nothing else'],
      [fake.programs.size === 1 && fake.contracts.size === 0, 'the fake ledger holds the program of the first upload and no contract'],
    );
  } else if (show === 'protocol') {
    const upload = by('upload') ?? { heard: {}, calls: [] };
    const asked = upload.calls.filter((method) => method === 'getNetwork').length;
    conditions.push(
      [typeof upload.code === 'number' && upload.code !== 0, `the step upload did not end with 0 (${upload.code})`],
      [upload.heard.stoppedBy === 'answer_not_as_expected', 'the relay stopped the run at the answer that reported another protocol (answer_not_as_expected)'],
      [asked === 2 && upload.calls.at(-1) === 'getNetwork' && afterOther === 0,
        `that answer, to the step's second question for the network, was the last thing the stand-in was asked: no call reached it after it had said protocol ${OTHER_PROTOCOL}`],
      [!upload.calls.includes('sendTransaction') && !upload.calls.includes('simulateTransaction'), 'nothing was simulated or sent in that step'],
      [sent === 1 && fake.sent.length === 0 && sends.join() === '1' && appliedOnce('bank'), 'one send is counted and arrived in the whole run, the bank\'s, applied once; the issuer sent nothing'],
      [actionOf('upload').status !== 'succeeded' && fake.programs.size === 0 && fake.contracts.size === 0, 'the state records no upload as succeeded, and the fake ledger holds neither a program nor a contract'],
    );
  } else {
    conditions.push(
      [sent === 3 && fake.sent.length === 2 && sends.join() === '1,2,3', 'three sends arrived, each counted in the send record: 1, 2 and 3'],
      [signed.upload === true, 'the second is the issuer\'s upload of exactly the program file, the transaction whose hash the state records, within the fee that was reserved and the ceiling given, its one signature verified here against the issuer\'s address'],
      [signed.create === true, 'the third is the issuer\'s creation of the contract from that program, the transaction whose hash the state records, with the issuer, the base address, the name and the symbol that were given, within its fee, its one signature verified here against the issuer\'s address'],
      [appliedOnce('bank', 'upload', 'create'), 'the fake ledger applied exactly these three, each once'],
      [['fund', 'upload', 'deploy'].every((step) => actionOf(step).status === 'succeeded' && Number.isSafeInteger(actionOf(step).feeChargedStroops)),
        'the state records all three as succeeded, each with the fee that the ledger charged'],
      [fake.accounts.size === 3 && fake.programs.size === 1 && fake.contracts.size === 1, 'the fake ledger holds three accounts, the program and one contract'],
    );
  }
  removeScratch();
  conditions.push([wasRemoved(), 'the rehearsal\'s own folder, with the keys made for it, was removed']);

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
      options: {
        revision: { type: 'string' }, wasm: { type: 'string' }, 'roots-sha256': { type: 'string' },
        'relay-log': { type: 'string' }, show: { type: 'string' },
      },
    });
    process.exitCode = await rehearse({
      revision: values.revision, wasm: values.wasm, rootsSha256: values['roots-sha256'], relayLog: values['relay-log'], show: values.show,
    });
  } catch (error) {
    console.error(`rehearsal · STOPPED: ${error.message}`);
    process.exitCode = 1;
  }
}
