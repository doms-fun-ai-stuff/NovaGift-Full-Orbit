// The inside half of one step of the setup (setup-contact.mjs starts it in sandbox.sh's sandbox; README).
//   node --import tsx scripts/pass-nft/setup-inside.mjs <step> "<reference of the approval>" [the step's values, in its order]
//        and, for a step that speaks to the ledger, the run's ticket on its standard input
//        (a rehearsal alone adds one last word, rehearsal-patience-ms=<milliseconds>: the tool's patience with an
//        outcome, so that a rehearsed failure does not take four minutes. No value of a step can look like it.)
// It runs ONE command of the chain tool (chain/chain.mjs) and nothing else. The command line is written here from the
// table in setup-steps.mjs: no word of it is free. The tool's state directory, the pilot's two disposable keys in it,
// is the one folder from outside this checkout that the sandbox shows (sandbox.sh).
// The sandbox has no network. A step that speaks to the ledger reaches it through the relay's socket file in .rig; this
// program puts a listener on the sandbox's own loopback in front of it (inside-listener.mjs), because the tool's
// library speaks to an address. The relay outside decides what passes, and counts what is sent. The ticket is printed
// nowhere and given to nobody but the relay. A step that needs no ledger gets no ticket, and no relay is open for it.
import { readFileSync, readSync } from 'node:fs';
import { TIMING, main } from './chain/chain.mjs';
import { WASM_COPY } from './first-contact.mjs';
import { openInsideListener } from './inside-listener.mjs';
import { insideSandbox } from './record.mjs';
import { SETUP_LIMITS } from './setup-contact.mjs';
import { STEPS, toolWords } from './setup-steps.mjs';

const say = (text) => console.log(`inside · ${text}`);

const [name, approval, ...rest] = process.argv.slice(2);
const rehearsed = /^rehearsal-patience-ms=([1-9]\d{3,5})$/.exec(rest.at(-1) ?? '');
const values = rehearsed ? rest.slice(0, -1) : rest;
if (process.env.PASS_NFT_SANDBOX !== '1' || !insideSandbox() || !Object.hasOwn(STEPS, name ?? '') || !approval) {
  say('STOPPED: this runs only in the sandbox, started by node scripts/pass-nft/setup-contact.mjs (README)');
  process.exit(1);
}
const step = STEPS[name];

/**
 * The run's ticket, read from the standard input up to its end, or null. What was there instead is not said. The
 * launcher writes it and ends the input before this program exists; should the input say "not yet" all the same, it
 * is asked again, every ten milliseconds for at most five seconds, and what was read before is kept.
 * (As in first-contact-inside.mjs, which is left as it was rehearsed.)
 */
function readTicket() {
  const bytes = Buffer.alloc(128);
  const wait = new Int32Array(new SharedArrayBuffer(4));
  let size = 0;
  for (let turn = 0; turn < 500; turn += 1) {
    let got;
    try {
      got = readSync(0, bytes, size, bytes.length - size, null);
    } catch (error) {
      if (error.code !== 'EAGAIN') return null;
      Atomics.wait(wait, 0, 0, 10);
      continue;
    }
    if (got === 0) break; // the end of the input
    size += got;
    if (size === bytes.length) return null; // more than a ticket
  }
  const given = bytes.subarray(0, size).toString('utf8').trim();
  return /^[0-9a-f]{64}$/.test(given) ? given : null;
}

let listener = null;
if (step.rpc) {
  const ticket = readTicket();
  if (ticket === null) {
    say('STOPPED: the run\'s ticket is not on the standard input');
    process.exit(1);
  }
  listener = await openInsideListener({ ticket, limits: SETUP_LIMITS });
}

let words;
try {
  words = toolWords(name, values, { url: listener?.url, wasm: WASM_COPY });
} catch (error) {
  say(`STOPPED: ${error.message}`);
  process.exit(1);
}
// How this process may leave a dump of its memory, as the system says it: the wrapper sets both limits to one byte,
// with which this system's kernel makes no dump for a collector either.
try {
  const limit = readFileSync('/proc/self/limits', 'utf8').split('\n').find((line) => line.startsWith('Max core file size'));
  say(`this process's limits: ${limit ? limit.replace(/\s+/g, ' ').trim() : 'the line on dumps is not there'}`);
} catch {
  say('this process\'s limits could not be read');
}
const timing = rehearsed ? { ...TIMING, patienceMs: Number(rehearsed[1]) } : TIMING;
if (rehearsed) say(`REHEARSAL: the tool's patience with an outcome is ${timing.patienceMs} ms here, not ${TIMING.patienceMs}`);
// The tool prints no key, and of the ledger's address only scheme, host and port: here the listener's own.
const code = await main(words, { env: { PASS_NFT_TESTNET_APPROVAL: approval }, print: say, timing });
say(`the step ${name} ended with ${code} (0 done; 1 stopped by something that was read, or a failure; 2 refused by a guard, nothing signed or sent; 3 an outcome is not known: reconcile before anything else)`);
listener?.close(); // not waited for: the exit ends whatever is left of it
process.exit(code);
