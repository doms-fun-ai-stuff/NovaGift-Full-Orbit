/**
 * Part One of the Testnet plan: the read-only first contact (README, "The first contact").
 *
 * It is a mode of its own and no option of `preflight`, so that what it must not do is absent, not switched off:
 *
 * - It makes and holds NO key. Its source address is 32 random bytes that the caller drew: no signing key was
 *   generated or is known for it. There is no state directory, no `keys`, no recipient. (This machine hands a
 *   crashed process to a collector, and a limit of 0 on dumps does not stop a piped collector. So no key is made
 *   at all, instead of one being guarded.)
 * - It knows NO name, symbol or base address and has no creation in it. `preflight` simulates a creation when it
 *   finds the program on the ledger; nothing here can.
 * - It makes exactly ONE simulation, of the upload, and only after everything it read was as expected: the RPC
 *   calls itself healthy, the network is on the expected protocol, and the source account, the program and the
 *   contract's address are all empty. Anything else stops it before the simulation, at the first thing found.
 * - Like keyless.mjs, which it reads with, it imports no type that can hold a signing key, and its RPC client stops
 *   every method that is not a read before it leaves the process.
 *
 * What it shares with Part Two: the reader of keyless.mjs with the server's own driver behind it, so the same code
 * makes the same reads; the guards on network, approval and program file; the preparation of the upload. What it
 * does not share: the `keys` step, the state file, and everything that signs or sends.
 *
 * On an empty network it makes ten calls, in this order: getNetwork, getHealth, getLatestLedger, getTransaction (of
 * a hash that no transaction has, for the ledger's clock), getNetwork (the server's driver asks for itself),
 * getLedgerEntries three times (account, program, contract instance), getTransaction, simulateTransaction.
 */
import { StrKey } from '@stellar/stellar-sdk';
import { LedgerUnavailable } from '../../../server/src/lib/tickets/nft/ledger.ts';
import { Failed, Reader, Refused, checkAccess, isoTime, quoted, readProgram, readRecord, xlm } from './keyless.mjs';

/** Part One exists for Testnet. A rehearsal's stand-in has to call itself by this passphrase too. */
const TESTNET = Object.freeze({ network: 'testnet', passphrase: 'Test SDF Network ; September 2015' });
/** No ceiling for one upload can be above the whole fee budget of the Testnet plan, 5 test XLM. */
export const MOST_STROOPS = 50_000_000;
const HEX_32_BYTES = /^[0-9a-f]{64}$/;

/** The six words, each plain text and in its form, or a refusal before anything is read. */
function readWords({ source, salt, wasm, rpcUrl, protocol, maxFeeStroops }) {
  if (![source, salt, wasm, rpcUrl, protocol, maxFeeStroops].every((word) => typeof word === 'string')) {
    throw new Refused('usage', 'Part One takes six words: source, salt, wasm, rpcUrl, protocol, maxFeeStroops.');
  }
  if (!HEX_32_BYTES.test(source) || !HEX_32_BYTES.test(salt)) {
    throw new Refused('usage', 'The source address and the salt are 32 bytes each, written as 64 hex digits.');
  }
  if (!/^[1-9]\d{0,2}$/.test(protocol)) throw new Refused('usage', 'The expected protocol is a whole number.');
  const ceiling = /^[1-9]\d{0,9}$/.test(maxFeeStroops) ? Number(maxFeeStroops) : 0;
  if (ceiling < 1 || ceiling > MOST_STROOPS) {
    throw new Refused('usage', `The ceiling is a whole number of stroops from 1 to ${MOST_STROOPS}.`);
  }
  return ceiling;
}

async function contact(words, { env, print, record }) {
  const ceiling = readWords(words);
  const program = readProgram(words.wasm, record);
  const source = StrKey.encodeEd25519PublicKey(Buffer.from(words.source, 'hex'));
  // No name, symbol or base address: the reader needs none for these reads, and nothing here could send one.
  const settings = { ...TESTNET, issuer: source, salt: words.salt, wasmSha256: program.sha256 };
  const access = checkAccess(settings, words.rpcUrl, env);
  print(`Part One. Source address ${source}: 32 random bytes; no signing key was generated or is known for that address.`);
  print(`Program: ${program.bytes.length} bytes, SHA-256 ${program.sha256}. Expected protocol: ${words.protocol}.`);
  const reader = await Reader.open(settings, access);

  const { status, protocol, networkProtocol } = await reader.health();
  print(`RPC: ${quoted(status)}, protocol ${quoted(protocol)}, and it reports the planned network ${quoted(settings.passphrase)}.`);
  const unexpected = [];
  if (status !== 'healthy') unexpected.push('the RPC does not call itself healthy');
  if (protocol !== words.protocol) unexpected.push(`the network is on protocol ${quoted(protocol)}, and ${words.protocol} was expected`);
  // The same number as the RPC gave it with its passphrase. (The server's driver asks for the network once more by
  // itself, the fifth call, and compares the passphrase only: that third reading is not looked at here.)
  if (networkProtocol !== words.protocol) {
    unexpected.push(`with its passphrase the RPC reported protocol ${quoted(networkProtocol)}, and ${words.protocol} was expected`);
  }
  if (unexpected.length > 0) {
    throw new Failed('not_as_expected', `Stopped before any further read: ${unexpected.join('; ')}. Nothing was simulated.`);
  }

  const newest = await reader.newest();
  print(`Newest ledger: ${newest.ledger}, closed ${isoTime(newest.closedAt)}. This RPC remembers back to ${isoTime(newest.oldestClosedAt)}.`);

  // Each of the three has to be empty. The first one that is not ends Part One, before the simulation.
  const emptyOr = (found, what) => {
    if (found) throw new Failed('not_empty', `${what} Stopped before the simulation: nothing was simulated. Report it; what follows is a decision.`);
  };
  emptyOr(await reader.account(), 'The source account exists, which 32 random bytes cannot explain.');
  print('Source account: no such account.');
  emptyOr(await reader.program(), 'The program is on this ledger already.');
  print('Program: not on the ledger.');
  emptyOr(await reader.instance(), `Something exists at the contract address ${reader.contract} already.`);
  print(`Contract address ${reader.contract}: nothing there.`);

  let prepared;
  try {
    prepared = await reader.prepare('upload', program.bytes, null);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    // The network's answer to the one simulation is a result of Part One, not a guard of this tool's.
    throw new Failed('simulation_refused', `The one simulation, of the upload, did not give a fee. ${error.message} It is not asked again.`);
  }
  const { feeStroops, resources } = prepared;
  const over = !(feeStroops <= ceiling);
  print(`Upload, simulated once: at most ${feeStroops} stroops (${xlm(feeStroops)}), rent included. ${over ? 'ABOVE' : 'Within'} the ceiling of ${ceiling} (${xlm(ceiling)}).`);
  print(`  Resources: ${resources.instructions} instructions, ${resources.readBytes} bytes read, ${resources.writeBytes} bytes written.`);
  print('Only reads were made, one of them a simulation. Nothing was signed or sent: this mode has no key and no way to send.');
  if (over) throw new Failed('over_the_ceiling', 'The upload would cost more than the ceiling. That is Part One\'s answer; nothing is raised here.');
}

/**
 * Exit codes: 0 everything read was as expected and the simulated upload is within the ceiling; 1 stopped by
 * something that was read, or the ledger could not be read; 2 refused by a guard (before anything was asked, or
 * because the RPC serves another network). The options in the last argument exist for the tests.
 */
export async function partOne(words, { env = process.env, print = console.log, record } = {}) {
  try {
    await contact(words ?? {}, { env, print, record: record ?? readRecord() });
    return 0;
  } catch (error) {
    if (error instanceof Refused) {
      print(`REFUSED (${error.code}): ${error.message} Nothing was signed or sent: this mode cannot.`);
      return 2;
    }
    if (error instanceof Failed) {
      print(`STOP (${error.code}): ${error.message}`);
      return 1;
    }
    if (error instanceof LedgerUnavailable) {
      print(`STOP: the ledger could not be read (${error.message}). That is no answer, neither yes nor no.`);
      return 1;
    }
    // Only its kind and place: the text of an unknown error could hold anything.
    const [place = 'an unknown place'] = String(error?.stack).match(/(?:part-one|keyless)\.mjs:\d+/) ?? [];
    print(`STOP: unexpected ${error?.name ?? 'error'} ${error?.code ?? ''} at ${place}.`);
    return 1;
  }
}
