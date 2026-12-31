// The steps of the setup on a network, as setup-contact.mjs starts them: one step a run, each a command of the chain
// tool (chain/chain.mjs, CHAIN.md). This file is a table and three small functions. Loading it starts nothing and
// reads nothing. Both halves of a step use it: the launcher outside the sandbox, to know what a step may be given and
// what it may send; the program inside (setup-inside.mjs), to write the tool's own command line from it.
// What a step may SEND is said here and nowhere else, and the relay holds it to that (reads-relay.mjs, send mode):
//   fund     one transaction (the bank's, which creates the issuer and the recipient) and the one request to Friendbot;
//   upload   one transaction;       deploy   one transaction;
//   every other step: nothing. keys, plan and status need no ledger at all, so no relay is opened for them.
// Each of the three has its one place among the sends: fund is the first, upload the second, deploy the third. The
// relay opens for one of them only on a send record that counts exactly the sends before it (`before`), so a state
// that was put back to an earlier one cannot use a later step's send.

/** Where the sandbox shows the folder that holds the tool's state directory (sandbox.sh), and the directory in it. */
export const STATE_HOME_INSIDE = '/run/pass-nft-state';
/** The tool's state directory in that folder, and the one file in it that holds no key (chain.mjs writes it). */
export const STATE_DIR_NAME = 'chain';
export const STATE_FILE_NAME = 'state.json';
export const STATE_DIR_INSIDE = `${STATE_HOME_INSIDE}/${STATE_DIR_NAME}`;
/** The most sends a setup's record may allow: the bank's transaction, the upload, the creation. */
export const MOST_SETUP_SENDS = 3;
/**
 * The one protocol that the setup was reviewed for (SETUP_PROTOCOL in chain/keyless.mjs, which a test compares with
 * this). The tool asks it when it connects. The relay asks it of every later answer on the network, whoever asked.
 */
export const PROTOCOL = 30;
/** The one network of the setup. The tool refuses the public network's passphrase whatever is written here. */
export const NETWORK = 'testnet';
export const NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';

/**
 * What a value has to look like before it is put on a command line. None can begin with a dash, so none can be taken
 * for an option. The tool checks the three details again against the contract's own rules (keyless.mjs, checkDetails).
 */
export const FORMS = Object.freeze({
  name: /^[A-Za-z0-9][A-Za-z0-9 :.,'&()-]{0,39}$/,
  symbol: /^[A-Z0-9]{1,10}$/,
  'base-uri': /^https:\/\/[a-z0-9.-]{1,120}(?::\d{1,5})?\/(?:[A-Za-z0-9._~-]{1,80}\/){0,4}$/,
  'budget-stroops': /^[1-9]\d{0,8}$/,
  'max-fee-stroops': /^[1-9]\d{0,9}$/,
});

/**
 * Each step: the values it takes, in the order they are handed to the program inside; whether it needs the program
 * file; whether it speaks to the ledger (`rpc`); how many transactions it may send; whether it may ask Friendbot;
 * and, for a step that sends, exactly how many sends the record has to count before it (`before`).
 */
export const STEPS = Object.freeze({
  keys: Object.freeze({ takes: Object.freeze(['name', 'symbol', 'base-uri']), wasm: false, rpc: false, sends: 0, friendbot: false }),
  plan: Object.freeze({ takes: Object.freeze(['max-fee-stroops']), wasm: true, rpc: false, sends: 0, friendbot: false }),
  preflight: Object.freeze({ takes: Object.freeze(['max-fee-stroops']), wasm: true, rpc: true, sends: 0, friendbot: false }),
  fund: Object.freeze({ takes: Object.freeze(['budget-stroops']), wasm: false, rpc: true, sends: 1, friendbot: true, before: 0 }),
  upload: Object.freeze({ takes: Object.freeze(['max-fee-stroops']), wasm: true, rpc: true, sends: 1, friendbot: false, before: 1 }),
  deploy: Object.freeze({ takes: Object.freeze(['max-fee-stroops']), wasm: false, rpc: true, sends: 1, friendbot: false, before: 2 }),
  status: Object.freeze({ takes: Object.freeze([]), wasm: false, rpc: false, sends: 0, friendbot: false }),
  reconcile: Object.freeze({ takes: Object.freeze([]), wasm: false, rpc: true, sends: 0, friendbot: false }),
});

/** The step, or an error that names the steps. */
export function stepOf(name) {
  if (typeof name !== 'string' || !Object.hasOwn(STEPS, name)) throw new Error(`The steps are ${Object.keys(STEPS).join(', ')}`);
  return STEPS[name];
}

/**
 * The step's values in its own order, as plain texts. Every value the step takes has to be there and in its form, and
 * nothing else may be given: a value that a step does not take would otherwise be dropped without a word.
 */
export function valuesOf(name, given) {
  const { takes } = stepOf(name);
  const extra = Object.keys(given).filter((key) => given[key] !== undefined && !takes.includes(key));
  if (extra.length) throw new Error(`The step ${name} does not take --${extra.join(', --')}`);
  return takes.map((key) => {
    if (typeof given[key] !== 'string' || !FORMS[key].test(given[key])) throw new Error(`The step ${name} needs --${key} in its form`);
    return given[key];
  });
}

/**
 * The chain tool's command line for a step. `values` are the step's, in its order, checked once more here because the
 * program inside gets them as words; `url` is the address of the listener inside the sandbox, and `wasm` the program
 * file as the sandbox shows it. Friendbot is asked on the listener's own address: the relay outside passes that one
 * request on to Testnet's Friendbot and nothing else of that kind.
 */
export function toolWords(name, values, { url, wasm } = {}) {
  const step = stepOf(name);
  if (!Array.isArray(values) || values.length !== step.takes.length) throw new Error(`The step ${name} takes ${step.takes.length} values`);
  const given = Object.fromEntries(step.takes.map((key, index) => {
    if (typeof values[index] !== 'string' || !FORMS[key].test(values[index])) throw new Error(`A value of the step ${name} is not in its form`);
    return [key, values[index]];
  }));
  if (step.rpc && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(url ?? '')) throw new Error('A step that speaks to the ledger needs the address of the listener inside the sandbox');
  if (step.wasm && (typeof wasm !== 'string' || wasm === '')) throw new Error('This step needs the program file');
  const state = ['--state', STATE_DIR_INSIDE];
  const fee = ['--max-fee-stroops', given['max-fee-stroops']];
  switch (name) {
    case 'keys':
      return ['keys', ...state, '--network', NETWORK, '--passphrase', NETWORK_PASSPHRASE,
        '--base-uri', given['base-uri'], '--name', given.name, '--symbol', given.symbol];
    case 'plan': return ['plan', ...state, '--wasm', wasm, ...fee];
    case 'preflight': return ['preflight', ...state, '--wasm', wasm, '--rpc-url', url, ...fee];
    case 'fund': return ['fund', ...state, '--rpc-url', url, '--friendbot-url', `${url}/friendbot`, '--budget-stroops', given['budget-stroops']];
    case 'upload': return ['upload', ...state, '--wasm', wasm, '--rpc-url', url, ...fee];
    case 'deploy': return ['deploy', ...state, '--rpc-url', url, ...fee];
    case 'status': return ['status', ...state];
    default: return ['status', ...state, '--reconcile', '--rpc-url', url]; // reconcile: reads only, it sends nothing again
  }
}
