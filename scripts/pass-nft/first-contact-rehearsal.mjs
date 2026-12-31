#!/usr/bin/env node
// A rehearsal of the first contact with NO network (README, "The first contact"). Everything of first-contact.mjs runs
// as it is: its checks, the run's name, the run's script, the program's copy, the reads-only relay and its own log, the
// sandbox, the adapter inside, the tool's Part One mode. One thing differs: the relay's one host is a stand-in on this
// machine, a server with a throwaway certificate (tls-stand-in.mjs), reached over real TLS on the loopback. So the
// relay trusts that certificate. The system's root file is read and checked all the same, as the real command does it,
// with the SHA-256 given here: a file that would stop the real command stops the rehearsal first. It shows that the
// path works and ends tidily before it is ever pointed at a real network. It shows nothing about Testnet.
//   node scripts/pass-nft/first-contact-rehearsal.mjs --revision <the reviewed commit, 40 digits> --wasm <the program file>
//        --roots-sha256 <the root file's SHA-256, 64 digits> --relay-log <a new file for the relay's own log, whole path>
//        [--show refusal|interruption]
// The stand-in (rpc-stand-in.mjs) answers as an empty network on Protocol 30 would: no account, no program, no
// contract, and a simulated upload of 2,000,000 stroops. The ceiling is the plan's for the upload, 10,900,000.
// Expected: Part One ends with 0, and the stand-in was asked exactly the ten calls of the mode, in their order.
// The two shows are runs of their own, each of something that has to go wrong in the right way:
//   refusal       the relay refuses a call that arrives through the listener inside the sandbox: the script is changed
//                 in one character of the eighth call, the third ledger entry, so the right call is not the script's;
//   interruption  this process is asked to end (SIGTERM) while the fourth call is out at the stand-in, which never answers it.
import { realpathSync } from 'node:fs';
import https from 'node:https';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { firstContact } from './first-contact.mjs';
import { PART_ONE_CALLS, standInRpc } from './rpc-stand-in.mjs';
import { thisMachine, throwawayCertificate } from './tls-stand-in.mjs';

const NAME = 'rpc.rehearsal.invalid'; // a name that exists nowhere: only the lookup given to the relay finds it
const PROTOCOL = '30';
const CEILING = '10900000';
const say = (text) => console.log(`rehearsal · ${text}`);

/** The script with one character of the eighth call's ledger key changed. Everything else of it is the real one. */
function spoilTheEighth(script) {
  const changed = (text) => {
    const at = text.indexOf('"keys":["') + '"keys":["'.length + 20;
    return `${text.slice(0, at)}${text[at] === 'A' ? 'B' : 'A'}${text.slice(at + 1)}`;
  };
  return { ...script, expected: (index) => (index === 7 ? changed(script.expected(7)) : script.expected(index)) };
}

/** What each run has to end with. `asked` is how many of the mode's ten calls reach the stand-in, from the first on. */
const RUNS = Object.freeze({
  whole: { asked: 10, good: true, relay: { passed: 10, refused: 0, unanswered: 0, cancelled: 0 }, stoppedBy: null },
  refusal: { asked: 7, good: false, relay: { passed: 7, refused: 1, unanswered: 0, cancelled: 0 }, stoppedBy: 'not_in_the_script' },
  // The fourth call is still out when the launcher closes the relay, so it is cancelled and not unanswered.
  interruption: { asked: 4, good: false, relay: { passed: 3, refused: 0, unanswered: 0, cancelled: 1 }, ended: true },
});

async function rehearse({ revision, wasm, rootsSha256, relayLog, show }) {
  if (show !== undefined && show !== 'refusal' && show !== 'interruption') throw new Error('--show is refusal or interruption. Nothing is started');
  const run = RUNS[show ?? 'whole'];
  const made = standInRpc();
  let somethingElse = 0;
  const { key, cert } = throwawayCertificate(NAME);
  const standIn = https.createServer({ key, cert }, (request, response) => {
    const parts = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', () => {
      let reply = null;
      try {
        reply = request.method === 'POST' && request.url === '/' ? made.answer(JSON.parse(Buffer.concat(parts).toString('utf8'))) : null;
      } catch {
        reply = null;
      }
      if (!reply) {
        somethingElse += 1;
        response.writeHead(400);
        response.end();
        return;
      }
      if (show === 'interruption' && made.asked.length === 4) {
        say('the fourth call has arrived and gets no answer; this process is asked to end now (SIGTERM)');
        process.kill(process.pid, 'SIGTERM'); // the launcher's own handler takes it, as it would the wrapper's
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(reply));
    });
  });
  await new Promise((ready) => standIn.listen(0, '127.0.0.1', ready));
  say(`the stand-in listens on 127.0.0.1:${standIn.address().port} as ${NAME}, on protocol ${PROTOCOL}; no network is reached`);
  let code = 1;
  const heard = {};
  try {
    code = await firstContact(
      { approval: 'rehearsal with no network', revision, wasm, protocol: PROTOCOL, maxFeeStroops: CEILING, rootsSha256, relayLog },
      {
        phase: 'rehearsal', target: { host: NAME, port: standIn.address().port, path: '/', lookup: thisMachine }, trust: cert,
        ...(show === 'refusal' ? { spoil: spoilTheEighth } : {}),
      },
      heard
    );
  } finally {
    standIn.closeAllConnections(); // the call that was never answered among them
    await new Promise((closed) => standIn.close(closed));
  }
  const asked = made.asked.map(({ method }) => method);
  say(`the stand-in was asked ${asked.length} calls, in this order: ${asked.join(', ') || 'none'}; anything else: ${somethingElse}`);
  // What reached the stand-in says nothing about a call that the relay refused or left unanswered, so the relay's
  // own counts are asked too, whether its own log is whole, and whether the launcher's tidying was complete.
  const relay = heard.relay ?? {};
  const shown = ({ passed = '?', refused = '?', unanswered = '?', cancelled = '?' }) =>
    `${passed} passed and answered, ${refused} refused, ${unanswered} not answered, ${cancelled} cancelled`;
  say(`the relay counted ${shown(relay)}; it stopped the run: ${heard.stoppedBy ?? 'no'}; the launcher's tidying was ${heard.tidied === true ? 'complete' : 'NOT complete'}`);
  const conditions = [
    [run.good ? code === 0 : code !== 0, run.good ? 'the run ended with 0' : 'the run did not end with 0'],
    // The command's code alone would not say it: it is not 0 either when the program inside ended with 0 and the relay
    // stopped the run. A show is one only when the run inside failed itself.
    [
      run.good ? heard.sandbox === 0 : Number.isInteger(heard.sandbox) && heard.sandbox !== 0,
      run.good ? 'the program inside the sandbox ended with 0' : 'the program inside the sandbox did not end with 0',
    ],
    [
      asked.join() === PART_ONE_CALLS.slice(0, run.asked).join() && somethingElse === 0,
      `the stand-in was asked ${run.good ? 'the ten calls of the mode' : `the first ${run.asked} of the mode's ten calls`} in their order and nothing else`,
    ],
    [Object.entries(run.relay).every(([name, count]) => relay[name] === count), `the relay counted ${shown(run.relay)}`],
    [heard.unrecorded === 0, 'every line of the relay\'s own log was written'],
    [heard.tidied === true, 'the launcher closed the relay, removed its copy and gave the run\'s name back'],
  ];
  if (run.stoppedBy !== undefined) {
    conditions.push([heard.stoppedBy === run.stoppedBy, run.stoppedBy === null ? 'the relay did not stop it' : `the relay stopped it (${run.stoppedBy})`]);
  }
  if (run.ended) conditions.push([heard.endedFromOutside === true, 'the launcher said that the sandbox was ended from outside']);
  const missing = conditions.filter(([held]) => !held).map(([, what]) => what);
  const which = show ? ` (show ${show})` : '';
  say(missing.length === 0
    ? `PASS${which} · all of this held: ${conditions.map(([, what]) => what).join('; ')}`
    : `FAIL${which} · this did not hold: ${missing.join('; ')}. The run ended with ${code}`);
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
