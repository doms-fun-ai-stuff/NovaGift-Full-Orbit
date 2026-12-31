// The USDC funding specs run on the local simulation on this machine and nowhere else (the USDC
// contract, section 12): its fixtures refuse to make any request unless every rig address is loopback.
//
// tests/rig/support/rig.ts can describe a stack from the environment (RIG_WEB_URL, RIG_MAIL_URL, RIG_HORIZON_URL)
// and then takes the public Testnet Horizon as its default. A USDC spec that inherited such a setting would
// have set up its fixture against that address before any browser interception exists. Every USDC spec therefore
// gets its rig through localRig() (support/local.ts), and every request helper of support/fixture.ts checks
// again: nothing is requested unless the mode is sim and the web, Horizon and mail addresses are all loopback.

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** http or https on 127.0.0.1, localhost or [::1], with no user name or password in it. */
export function isLoopback(address) {
  if (typeof address !== 'string' || !address) return false;
  try {
    const url = new URL(address);
    return (url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK_HOSTS.has(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Only the host of an address, for a message: an address can carry a password or a key in its path. */
const hostOf = (address) => {
  try {
    return new URL(address).host || 'an address without a host';
  } catch {
    return typeof address === 'string' && address ? 'an address that cannot be read' : 'no address';
  }
};

/** Why this rig may not be used by a USDC spec; empty when it may. */
export function localRigProblems(rig) {
  const problems = [];
  if (!rig || typeof rig !== 'object') return ['there is no rig description'];
  if (rig.mode !== 'sim') problems.push(`the rig mode is ${JSON.stringify(rig.mode)}, not "sim"`);
  for (const [what, address] of [['web', rig.web], ['Horizon', rig.horizon], ['mail', rig.mailSink]]) {
    if (!isLoopback(address)) problems.push(`the ${what} address (${hostOf(address)}) is not on this machine`);
  }
  return problems;
}

const checked = new WeakSet();

/** Throws, before any request is made, unless the rig is the local simulation with every address on loopback. */
export function assertLocalRig(rig) {
  if (rig && typeof rig === 'object' && checked.has(rig)) return rig;
  const problems = localRigProblems(rig);
  if (problems.length) {
    throw new Error(`The USDC funding specs run on the local simulation only and made no request: ${problems.join('; ')}. Unset RIG_WEB_URL, RIG_MAIL_URL and RIG_HORIZON_URL and start the rig with tests/rig/usdc/run.mjs.`);
  }
  checked.add(Object.freeze(rig));
  return rig;
}