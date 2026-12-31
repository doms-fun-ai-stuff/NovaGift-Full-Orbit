// The inside half of the read-only first contact (first-contact.mjs starts it in sandbox.sh's sandbox; README).
//   node --import tsx scripts/pass-nft/first-contact-inside.mjs "<reference of the approval>" <source address, 64 hex digits>
//        <salt, 64 hex digits> <the expected protocol> <max fee in stroops>        and on its standard input the run's ticket
// The sandbox has no network. Its one way out is the reads-only relay's socket file in .rig; this program puts a
// listener on the sandbox's own loopback in front of it (inside-listener.mjs), because the tool's library speaks to an
// address and not to a socket file. For each request of the library the listener makes ONE new request to the relay:
// the same verb, the same path and the same body, byte for byte, with headers of its own and the ticket by which the
// relay knows this run's program. Nothing of the library's headers goes on. The relay's status and body come back to
// the library as they are.
// Then it runs the tool's Part One mode (chain/part-one.mjs), and nothing else: reads, and one simulation of the
// upload. It makes no key and no state folder, and knows no name, symbol or base address: the source address is 32
// random bytes that first-contact.mjs drew. The ticket is printed nowhere and given to nobody but the relay.
import { readSync } from 'node:fs';
import { partOne } from './chain/part-one.mjs';
import { WASM_COPY } from './first-contact.mjs';
import { openInsideListener } from './inside-listener.mjs';
import { insideSandbox } from './record.mjs';

const say = (text) => console.log(`inside · ${text}`);

const [approval, source, salt, protocol, maxFeeStroops, ...more] = process.argv.slice(2);
if (process.env.PASS_NFT_SANDBOX !== '1' || !insideSandbox() || !approval || !source || !salt || !protocol || !maxFeeStroops || more.length) {
  say('STOPPED: this runs only in the sandbox, started by node scripts/pass-nft/first-contact.mjs (README)');
  process.exit(1);
}

/**
 * The run's ticket, read from the standard input up to its end, or null. What was there instead is not said. The
 * launcher writes it and ends the input before this program exists; should the input say "not yet" all the same, it
 * is asked again, every ten milliseconds for at most five seconds, and what was read before is kept.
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
const ticket = readTicket();
if (ticket === null) {
  say('STOPPED: the run\'s ticket is not on the standard input');
  process.exit(1);
}

const listener = await openInsideListener({ ticket });

const code = await partOne(
  { source, salt, wasm: WASM_COPY, rpcUrl: listener.url, protocol, maxFeeStroops },
  { env: { PASS_NFT_TESTNET_APPROVAL: approval }, print: say }
);
say(`Part One ended with ${code} (0 as expected and within the ceiling; 1 stopped by something that was read, or no answer; 2 refused by a guard)`);
listener.close(); // not waited for: the exit ends whatever is left of it
process.exit(code);
