// What a finished setup on Stellar Testnet left behind (chain/chain.mjs, the step table in setup-steps.mjs), read for the
// Testnet journey: the settings with which the app's server mints on that collection, and the recipient's key pair with
// which the proof plays Maya. It is read-only: nothing here writes, makes a key or asks a network.
// Used inside the sandbox by inside.mjs (the server's settings) and by testnet-journey.mjs (the recipient's key), where
// sandbox.sh shows the state directory read-only. Loading this file reads nothing.
//
// WHO READS WHICH FILE. readSetup opens state.json and nothing else: no key file. So the run that only reads, whose
// sandbox is shown a folder with state.json alone, has no key in any process, and the launcher outside can read the
// setup's public details without touching a key. Each key has a reader of its own, for the one program that needs it:
// issuerSettings (inside.mjs, for the API process of a journey) and recipientKey (testnet-journey.mjs, for Maya's
// window). Neither opens the other's file.
//
// Nothing here prints. Every refusal is a fixed sentence of this file, without a value and without another program's own
// words: an error of the Stellar library, of JSON.parse or of the system could hold what it was given.
// The chain tool's own reader of this directory (loadState in chain/chain.mjs) is not used here, because it needs a
// loader for TypeScript, which the launcher and the program inside are started without. So its rules for a recorded
// transaction stand here a second time (isRecorded), and chain/chain.test.mjs holds the two readers together: what one
// refuses the other refuses too. What this file asks is stricter in one point: a setup that is not finished is no setup.
//
// THE PLACE IN A CHECKOUT. The keys of a judge's own setup lie inside the checkout (KEYS_FOLDER). placeProblem says
// whether they may: it asks git and looks at the folders. The chain tool asks it before it makes or uses anything there,
// and each reader of a key here asks it before it opens one there. For any other directory nothing of it is asked.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Address, Keypair, Operation, StrKey, Transaction, xdr } from '@stellar/stellar-sdk';
import { NETWORK, NETWORK_PASSPHRASE, STATE_DIR_INSIDE, STATE_DIR_NAME } from './setup-steps.mjs';
import { isBaseUri } from './sim-ledger.mjs';

/** The three steps of a setup, in their one order (STEPS in chain/chain.mjs). */
const STEPS = ['fund', 'upload', 'deploy'];
/** What `keys` writes and what is read here. Each is plain text. */
const SETTINGS = ['network', 'passphrase', 'issuer', 'baseUri', 'name', 'symbol', 'wasmSha256', 'salt'];
const HEX_32_BYTES = /^[0-9a-f]{64}$/;
const MOST_BYTES = 1024 * 1024; // state.json holds the whole upload, about 22 KB of program, in its record
const HIGHEST_MAX_FEE_STROOPS = 1_000_000_000; // the server's own bound (config.ts)
const isWhole = (value) => Number.isSafeInteger(value) && value >= 0;
const REFUSED = 'Nothing is started';

const refuse = (why) => { throw new Error(`The rig's Testnet settings: ${why}. ${REFUSED}`); };

// ---------------------------------------------------------------- the place for keys in a checkout

/** The one folder inside a checkout that may hold a state directory, and only one of the name STATE_DIR_NAME. */
export const KEYS_FOLDER = '.rig/keepsake-testnet-keys';
/** Every file that the chain tool ever writes into a state directory. */
const STATE_FILES = ['issuer.key', 'recipient.key', 'state.json', 'state.json.next', 'lock'];
/** The folders of that place, from the checkout inwards. */
const PLACE = [KEYS_FOLDER.split('/')[0], KEYS_FOLDER, `${KEYS_FOLDER}/${STATE_DIR_NAME}`];

/**
 * Git's answer to one question about a checkout: its exit code, null when it gave none, and what it printed. Nothing of
 * it is ever shown. It is asked without GIT_DIR and its like, which would have it answer for another repository. So it
 * looks for the repository as it does for a commit made there: the checkout's own, or the nearest one that holds it.
 */
export function askGit(checkout, words) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const { status, stdout } = spawnSync('git', words, { cwd: checkout, env, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] });
  return { code: status, text: stdout ?? '' };
}

/**
 * Why no key may be made or used in that place of a checkout as things stand, as { code, sentence }, or null when it may:
 *   - each folder on the way that is there is a real folder of this user's own. Nobody else can write in .rig, where they
 *     could put another folder in the keys' place, and nobody else can open the two inside it;
 *   - git has said that it ignores every file of a state directory there, and that it tracks nothing there. No answer is
 *     no yes: without git, or in a copy that no repository holds, such as a downloaded archive, no key is made or used.
 * The checkout's own folder is not looked at: a clone is often open to a group, and git asks nothing of it either.
 */
export function placeProblem(checkout, git = askGit) {
  const no = (code, sentence) => ({ code, sentence });
  for (const folder of PLACE) {
    const found = lstatSync(join(checkout, folder), { throwIfNoEntry: false });
    if (!found) break;
    if (!found.isDirectory()) return no('state_place_linked', `The folder ${folder} in the repository is a link or no folder. No key is kept there.`);
    if (found.uid !== process.getuid() || (found.mode & 0o022) !== 0) {
      return no(
        'state_place_shared',
        `The folder ${folder} in this checkout belongs to another user, or others can write in it, so they could put other keys there. ` +
          `Nothing was made or read. If it is yours, close it with \`chmod go-w ${folder}\` in this checkout.`
      );
    }
    if (folder !== PLACE[0] && (found.mode & 0o077) !== 0) {
      return no('state_not_private', `The folder ${folder} in this checkout can be opened by other users. Nothing was read from it.`);
    }
    if (lstatSync(join(checkout, folder, '.git'), { throwIfNoEntry: false })) {
      return no('state_place_tracked', `The folder ${folder} is a git repository of its own, so a commit in it could take the keys along. Nothing was made.`);
    }
  }
  const files = STATE_FILES.map((name) => `${KEYS_FOLDER}/${STATE_DIR_NAME}/${name}`);
  const ignored = git(checkout, ['check-ignore', '--no-index', '--', ...files]);
  const tracked = git(checkout, ['ls-files', '--', KEYS_FOLDER]);
  if (![0, 1].includes(ignored.code) || tracked.code !== 0) { // check-ignore ends with 1 when it ignores none of them
    return no(
      'state_place_git_silent',
      `Git did not say whether it ignores ${KEYS_FOLDER} and tracks nothing there, so no key is made or used there. Nothing was made. ` +
        'Use a clone made with git, or run `git init` in a copy that was downloaded as an archive; `git status` there shows what else keeps git from answering.'
    );
  }
  const named = ignored.text.split('\n');
  if (!files.every((file) => named.includes(file))) {
    return no('state_place_not_ignored', `Git does not ignore ${KEYS_FOLDER}, so a commit could take the keys along. Nothing was made.`);
  }
  if (tracked.text !== '') return no('state_place_tracked', `Git tracks a file under ${KEYS_FOLDER}, so a commit could take the keys along. Nothing was made.`);
  return null;
}

/** The checkout whose place for keys this directory is, or null for every other directory. */
function checkoutOf(dir) {
  const checkout = resolve(dir, ...PLACE.map(() => '..'));
  return resolve(dir) === join(checkout, PLACE.at(-1)) ? checkout : null;
}

// ---------------------------------------------------------------- what is recorded of the three transactions

/** What an account has to hold (MINIMUM_STROOPS in chain/keyless.mjs), and how long a transaction can land (VALID_SECONDS). */
const MINIMUM_STROOPS = 10_000_000;
const VALID_SECONDS = 90;
const isText = (form) => (value) => typeof value === 'string' && form.test(value);
const isHash = isText(HEX_32_BYTES);
const isTime = isText(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
const isCount = (value) => Number.isSafeInteger(value) && value >= 1;
const equals = (wanted) => (value) => value === wanted;

/** Does it have exactly these fields, no other, and does each value pass its own check? */
const hasForm = (value, form) =>
  typeof value === 'object' && value !== null && Object.keys(value).length === Object.keys(form).length &&
  Object.entries(form).every(([name, isRight]) => Object.hasOwn(value, name) && isRight(value[name]));

/**
 * The operations of one step, made from the settings alone. `given` is what the step has beside them: the budget of
 * `fund`, the program of `upload`. (finished-setup.mjs makes its transactions of these too, and the chain tool, which has
 * makers of its own, reads that setup in chain.test.mjs.)
 */
export function plannedOperations(step, { settings, recipient }, given) {
  if (step === 'fund') {
    const create = (destination, stroops) => Operation.createAccount({ destination, startingBalance: (stroops / 10_000_000).toFixed(7) });
    return [create(settings.issuer, given.budgetStroops + MINIMUM_STROOPS), create(recipient, MINIMUM_STROOPS)];
  }
  if (step === 'upload') return [Operation.uploadContractWasm({ wasm: given.wasm })];
  const creation = Operation.createCustomContract({
    address: new Address(settings.issuer),
    wasmHash: Buffer.from(settings.wasmSha256, 'hex'),
    salt: Buffer.from(settings.salt, 'hex'),
    constructorArgs: [new Address(settings.issuer).toScVal(), ...[settings.baseUri, settings.name, settings.symbol].map((text) => xdr.ScVal.scvString(text))],
  });
  const call = creation.body().invokeHostFunctionOp();
  call.auth([
    new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(call.hostFunction().createContractV2()),
        subInvocations: [],
      }),
    }),
  ]);
  return [creation];
}

/**
 * What the bytes of a recorded action say: its hash, its fee and its times. Null unless they are, whole, the unsigned
 * transaction that this step of this setup sends, as inspectRecorded in chain/keyless.mjs asks it: from the bank or the
 * issuer, with no memo and time bounds only, and with exactly the planned operations. An upload's program is taken from
 * the bytes and has to have the recorded hash.
 */
function factsOf({ step, unsignedXdr, bank, budgetStroops }, state) {
  try {
    const envelope = xdr.TransactionEnvelope.fromXDR(unsignedXdr, 'base64');
    const raw = envelope.v1().tx();
    const tx = new Transaction(envelope, state.settings.passphrase);
    const wasm = step === 'upload' ? raw.operations()[0].body().invokeHostFunctionOp().hostFunction().wasm() : null;
    const planned = plannedOperations(step, state, { budgetStroops, wasm });
    const isPlanned =
      envelope.toXDR('base64') === unsignedXdr && envelope.v1().signatures().length === 0 &&
      tx.source === (step === 'fund' ? bank : state.settings.issuer) &&
      raw.memo().switch().name === 'memoNone' && raw.cond().switch().name === 'precondTime' &&
      raw.ext().switch() === (step === 'fund' ? 0 : 1) && raw.operations().length === planned.length &&
      raw.operations().every((operation, index) => operation.toXDR('base64') === planned[index].toXDR('base64')) &&
      (step !== 'fund' || Number(tx.fee) === 200) && // the base fee for each of its two operations
      (step !== 'upload' || createHash('sha256').update(wasm).digest('hex') === state.settings.wasmSha256);
    if (!isPlanned) return null;
    const maxTime = Number(raw.cond().timeBounds().maxTime().toString());
    return { hash: tx.hash().toString('hex'), feeStroops: Number(tx.fee), maxTime, preparedAt: maxTime - VALID_SECONDS };
  } catch {
    return null; // not to be decoded
  }
}

/**
 * Is this exactly what the chain tool records of a transaction of Testnet that succeeded (isRecorded there): every field,
 * no other field, and the hash, the fee and the times that its own bytes say? So a word "succeeded" alone is nothing.
 */
function isRecorded(action, index, state) {
  const form = {
    n: equals(index + 1),
    step: equals(STEPS[index]),
    status: equals('succeeded'),
    at: isTime,
    approval: isText(/\S/),
    hash: isHash,
    feeStroops: (value) => isCount(value) && value <= HIGHEST_MAX_FEE_STROOPS,
    preparedAt: isCount,
    maxTime: isCount,
    unsignedXdr: isText(/^[A-Za-z0-9+/]+={0,2}$/),
    ledger: isCount,
    closedAt: isTime,
  };
  if (Object.hasOwn(action, 'feeChargedStroops')) form.feeChargedStroops = (value) => isWhole(value) && value <= action.feeStroops;
  if (action.step === 'fund') {
    const { issuer } = state.settings;
    form.budgetStroops = (value) => isCount(value) && value <= 100_000_000;
    form.bank = (value) => typeof value === 'string' && StrKey.isValidEd25519PublicKey(value) && value !== issuer && value !== state.recipient;
    if (Object.hasOwn(action, 'friendbotHash')) form.friendbotHash = isHash;
    // The two accounts were read back, and held exactly what was planned: without that no upload follows.
    form.accounts = (value) => hasForm(value, {
      at: isTime,
      same: equals(true),
      issuerStroops: equals(String(action.budgetStroops + MINIMUM_STROOPS)),
      issuerControl: equals('single_key'),
      recipientStroops: equals(String(MINIMUM_STROOPS)),
    });
  }
  if (!hasForm(action, form)) return false;
  const facts = factsOf(action, state);
  return facts !== null && Object.entries(facts).every(([name, value]) => action[name] === value);
}

// ---------------------------------------------------------------- the files of a state directory

/** One file of the directory: a plain file of this user's own with mode 600, opened without following a link. */
function readPrivate(dir, name) {
  let handle;
  try {
    handle = openSync(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    refuse(`${name} is missing, a link or cannot be opened`);
  }
  try {
    const is = fstatSync(handle);
    if (!is.isFile() || is.uid !== process.getuid() || (is.mode & 0o7777) !== 0o600) {
      refuse(`${name} is no plain file of this user's own with mode 600`);
    }
    if (is.size > MOST_BYTES) refuse(`${name} is larger than such a file can be`);
    return readFileSync(handle, 'utf8');
  } finally {
    closeSync(handle);
  }
}

/** The directory itself: a real folder of this user's own with mode 700, named by its whole real path. */
function checkFolder(dir) {
  const found = lstatSync(dir, { throwIfNoEntry: false });
  if (!found) refuse('there is no state directory');
  if (!found.isDirectory() || found.uid !== process.getuid() || (found.mode & 0o7777) !== 0o700) {
    refuse('the state directory is no real folder of this user\'s own with mode 700');
  }
  if (realpathSync(dir) !== dir) refuse('the state directory is not named by its whole real path');
}

/** state.json, with everything this file goes by checked. */
function readState(dir) {
  let state;
  const text = readPrivate(dir, 'state.json');
  try {
    state = JSON.parse(text);
  } catch {
    refuse('state.json cannot be read');
  }
  const { version, settings, recipient, actions, readBack } = state ?? {};
  // That each value is plain text comes first: a list with one word in it would pass a pattern or a comparison by key.
  if (
    version !== 1 || typeof settings !== 'object' || settings === null || !Array.isArray(actions) ||
    !SETTINGS.every((name) => Object.hasOwn(settings, name) && typeof settings[name] === 'string')
  ) {
    refuse('state.json is not in the form that the chain tool writes');
  }
  if (settings.network !== NETWORK || settings.passphrase !== NETWORK_PASSPHRASE) refuse('the setup is not one on Stellar Testnet');
  if (
    !StrKey.isValidEd25519PublicKey(settings.issuer) || typeof recipient !== 'string' || !StrKey.isValidEd25519PublicKey(recipient) ||
    !HEX_32_BYTES.test(settings.salt) || !HEX_32_BYTES.test(settings.wasmSha256) || !isBaseUri(settings.baseUri)
  ) {
    refuse('state.json is not in the form that the chain tool writes');
  }
  if (recipient === settings.issuer) refuse('the recipient is the issuer itself');
  const finished = actions.length === STEPS.length && STEPS.every((step, index) => actions[index]?.step === step && actions[index].status === 'succeeded');
  if (!finished) refuse('the setup is not complete: fund, upload and deploy are not each recorded as succeeded');
  // After `deploy` the tool reads the contract back. Without its word that all of it is as planned nobody has looked.
  if (readBack?.same !== true) refuse('the setup is not complete: the contract is not recorded as read back and as planned');
  // The fees, as the tool counts them itself (feeOf in chain/chain.mjs): what a transaction was charged where the
  // ledger's answer said so, and otherwise the most it could have cost. And the budget that `fund` was given: the
  // issuer's account was made with it, so it is fixed for the life of this setup.
  if (!actions.every(({ feeStroops, feeChargedStroops }) => isWhole(feeStroops) && (feeChargedStroops === undefined || (isWhole(feeChargedStroops) && feeChargedStroops <= feeStroops)))) {
    refuse('state.json does not record the fee of each of the three transactions');
  }
  const budgetStroops = actions[0].budgetStroops;
  if (!isWhole(budgetStroops) || budgetStroops === 0) refuse('state.json does not record the budget that the setup was made with');
  // Last, what makes the words above more than words: each transaction's own bytes, and the hash that follows from them.
  const { maxTransactions, mostSetupStroops = 1 } = state; // the second one is there only when the setup was given it
  const within = (text, most) => text !== '' && Buffer.byteLength(text, 'utf8') <= most;
  const isWritten =
    isCount(maxTransactions) && maxTransactions <= STEPS.length && isCount(mostSetupStroops) && mostSetupStroops <= 100_000_000 &&
    within(settings.name, 40) && within(settings.symbol, 10) &&
    actions.every((action, index) => isRecorded(action, index, state)) && hasForm(readBack, { at: isTime, same: equals(true) });
  if (!isWritten) refuse('state.json does not hold each of the three transactions as the chain tool records it, with its hash and its own bytes');
  const countedStroops = actions.reduce((sum, { feeStroops, feeChargedStroops }) => sum + (feeChargedStroops ?? feeStroops), 0);
  return { settings, recipient, budgetStroops, countedStroops, bidStroops: actions.map(({ feeStroops }) => feeStroops) };
}

/** The key pair in one of the two key files, only when it is the key of that address. In a checkout git is asked first. */
function readKey(dir, name, address, git) {
  const checkout = checkoutOf(dir);
  if (checkout && placeProblem(checkout, git)) refuse('the keys in this checkout do not lie in a folder of this user\'s own that git ignores, or git did not say so');
  const text = readPrivate(dir, name).trim();
  let pair = null;
  try {
    pair = Keypair.fromSecret(text);
  } catch {
    // The library's own words are not repeated. What follows is the same answer as for another key.
  }
  if (pair?.publicKey() !== address) refuse(`${name} does not hold the key of its address in state.json`);
  return pair;
}

/**
 * The address of the contract. The tool does not write it down: it follows from the network, the issuer and the salt
 * (contractAddress in chain/keyless.mjs, which the test compares with this one).
 */
export function collectionAddress({ passphrase, issuer, salt }) {
  const sha256 = (bytes) => createHash('sha256').update(bytes).digest();
  const from = new xdr.ContractIdPreimageFromAddress({ address: new Address(issuer).toScAddress(), salt: Buffer.from(salt, 'hex') });
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: sha256(Buffer.from(passphrase, 'utf8')),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(from),
    })
  );
  return StrKey.encodeContract(sha256(preimage.toXDR()));
}

/**
 * Reads a finished setup, or refuses it. It opens state.json and no key file. Answers
 *   settings       the public details as the tool's Reader takes them (chain/keyless.mjs);
 *   collection     the contract's address;       recipient   the address of "Maya's wallet";
 *   budgetStroops  the budget that the setup was made with;
 *   countedStroops what the setup's three transactions cost, as the tool counts it: each one's charge, or its highest
 *                  fee where no charge is recorded;
 *   isAllSent      answers whether a send record (readSendRecord in judge-relay.mjs) counts exactly these three and the
 *                  one request to the faucet. An entry is held against its transaction by its place and by the fee that
 *                  it bid. Its hash cannot be: it is taken over the signed form, which is kept nowhere. This file does not
 *                  know where such a record lies, so whoever starts something on the setup asks this with the record;
 *   serverSettings answers what the server is to run with, all of it public. The names are those of config.ts. The
 *                  issuer's key is not among it: issuerSettings below reads that, for the one process that signs.
 * (Another directory is given only by the tests, the rehearsal and the launcher outside.)
 */
export function readSetup(dir = STATE_DIR_INSIDE) {
  checkFolder(dir);
  const { settings, recipient, budgetStroops, countedStroops, bidStroops } = readState(dir);
  const collection = collectionAddress(settings);
  return Object.freeze({
    settings: Object.freeze(Object.fromEntries(SETTINGS.map((name) => [name, settings[name]]))),
    collection,
    recipient,
    budgetStroops,
    countedStroops,
    isAllSent: ({ friendbot, sent }) =>
      friendbot === true && sent.length === bidStroops.length && sent.every((one, index) => one.bidStroops === bidStroops[index]),
    serverSettings({ rpcUrl, approval, maxFeeStroops }) {
      // The one address the server is ever given is the listener's on the sandbox's own loopback (inside-listener.mjs).
      if (typeof rpcUrl !== 'string' || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(rpcUrl)) refuse('the ledger\'s address is not that of the listener inside the sandbox');
      if (typeof approval !== 'string' || approval.trim() === '') refuse('there is no reference of an approval');
      if (typeof maxFeeStroops !== 'string' || !/^[1-9]\d{0,9}$/.test(maxFeeStroops) || Number(maxFeeStroops) > HIGHEST_MAX_FEE_STROOPS) {
        refuse('the highest fee is not a whole number of stroops from 1 to 1000000000');
      }
      return {
        shared: {
          PASS_NFT_LEDGER: NETWORK,
          PASS_NFT_RPC_URL: rpcUrl,
          PASS_NFT_NETWORK_PASSPHRASE: settings.passphrase,
          PASS_NFT_TESTNET_APPROVAL: approval,
          PASS_NFT_COLLECTION: collection,
          PASS_NFT_ISSUER: settings.issuer,
          PASS_NFT_BASE_URI: settings.baseUri,
          PASS_NFT_MAX_FEE_STROOPS: maxFeeStroops,
          // One Save is one prepared transaction, ever: a transaction that died ends the request, and nothing is
          // prepared a second time. The owner's limit counts attempts, and the account counts one for a journey.
          PASS_NFT_MAX_ATTEMPTS: '1',
        },
      };
    },
  });
}

/**
 * The issuer's key as the one setting that holds it, for the one process that signs (the API of a journey). It opens
 * issuer.key and no other key, and answers only when that is the key of the setup's issuer. In a checkout it asks
 * placeProblem first. (Another `git` is given only by the tests.)
 */
export function issuerSettings(setup, dir = STATE_DIR_INSIDE, git = askGit) {
  return Object.freeze({ PASS_NFT_ISSUER_SECRET: readKey(dir, 'issuer.key', setup.settings.issuer, git).secret() });
}

/**
 * The recipient's key pair, for the proof that plays Maya. It opens recipient.key and no other key, and answers only
 * when that is the key of the setup's recipient. In a checkout it asks placeProblem first too.
 */
export function recipientKey(setup, dir = STATE_DIR_INSIDE, git = askGit) {
  return readKey(dir, 'recipient.key', setup.recipient, git);
}

/** Whether a key file lies in the directory. The run that only reads is shown a directory in which none does. */
export function holdsAKey(dir = STATE_DIR_INSIDE) {
  return ['issuer.key', 'recipient.key'].some((name) => lstatSync(join(dir, name), { throwIfNoEntry: false }) !== undefined);
}

/**
 * The rig's settings with the NFT ledger on Testnet: nothing is left of the stand-in ledger, nor of the one setting with
 * which the pages say to a host that a keepsake is a simulation (VITE_PASS_NFT_SIMULATED), and the rest is as it was.
 * It is a new object. Nobody writes it to a file. `setup` is readSetup's answer and `shared` its server settings.
 *
 * Two of the server's own refusals (config.ts) are asked here as well, because there they would only show as "not
 * available" in the middle of the run: the issuer may be neither the stand-in's, whose key anybody can make, nor hold
 * a key that this app uses for something else. Every seed among the settings is asked, and about the recipient too.
 */
export function onTestnet(rigSettings, setup, shared) {
  if (rigSettings.PASS_NFT !== '1' || rigSettings.PASS_NFT_SWEEP !== '0') refuse('the rig\'s settings are not the pilot\'s, or they have a background sweep');
  if (rigSettings.PASS_NFT_ISSUER === setup.settings.issuer) refuse('the issuer is the one of the stand-in ledger');
  const inUse = Object.values(rigSettings).filter((value) => StrKey.isValidEd25519SecretSeed(value)).map((seed) => Keypair.fromSecret(seed).publicKey());
  if (inUse.includes(setup.settings.issuer) || inUse.includes(setup.recipient)) refuse('a key of the setup is also a key of the rig');
  const rest = Object.entries(rigSettings).filter(([name]) => !name.startsWith('PASS_NFT_SIM_') && name !== 'VITE_PASS_NFT_SIMULATED');
  return { ...Object.fromEntries(rest), ...shared };
}
