// node --import tsx --test tests/rig/usdc/support/loopback.test.mjs
// The USDC fixtures refuse to make any request unless every rig address is loopback (the USDC contract,
// section 12: local simulation only). No rig is needed, and no request leaves this process: fetch is replaced and must stay unused.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertLocalRig, isLoopback, localRigProblems } from './loopback.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const local = () => ({ mode: 'sim', web: 'http://127.0.0.1:27784', horizon: 'http://127.0.0.1:26691', mailSink: 'http://127.0.0.1:26636', networkPassphrase: 'Test SDF Network ; September 2015', clockFile: null, reminderIntervalMs: 5000 });
const TESTNET = 'https://horizon-testnet.stellar.org';

let requests;
const realFetch = globalThis.fetch;
const ENV = ['RIG_MODE', 'RIG_WEB_URL', 'RIG_MAIL_URL', 'RIG_HORIZON_URL', 'RIG_PORT_OFFSET'];
let savedEnv;
beforeEach(() => {
  requests = [];
  globalThis.fetch = async (input) => {
    requests.push(String(input instanceof Request ? input.url : input));
    throw new Error('a request was made');
  };
  savedEnv = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const name of ENV) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
});

test('isLoopback: http or https on 127.0.0.1, localhost or [::1] only', () => {
  for (const address of ['http://127.0.0.1:26691', 'http://localhost:27784/', 'http://[::1]:8000', 'https://127.0.0.1:8443']) assert.equal(isLoopback(address), true, address);
  for (const address of [TESTNET, 'http://10.1.2.3:8000', 'http://127.0.0.1.example.org', 'http://localhost.example.org:8000', 'http://user@127.0.0.1:8000', 'http://127.0.0.1:8000@example.org/', 'file:///etc/hosts', 'not a url', '', null, undefined]) {
    assert.equal(isLoopback(address), false, String(address));
  }
});

test('the local simulation with every address on loopback is accepted, and its description can no longer be changed', () => {
  const rig = local();
  assert.deepEqual(localRigProblems(rig), []);
  assert.equal(assertLocalRig(rig), rig);
  assert.throws(() => {
    'use strict';
    rig.horizon = TESTNET;
  });
  assert.equal(rig.horizon, 'http://127.0.0.1:26691');
});

for (const [what, change, says] of [
  ['the public Testnet Horizon', { horizon: TESTNET }, /the Horizon address \(horizon-testnet\.stellar\.org\) is not on this machine/],
  ['a web app on another machine', { web: 'http://192.168.1.20:25173' }, /the web address \(192\.168\.1\.20:25173\) is not on this machine/],
  ['a mail service on the internet', { mailSink: 'https://api.resend.com' }, /the mail address \(api\.resend\.com\) is not on this machine/],
  ['Testnet mode on loopback addresses', { mode: 'testnet' }, /the rig mode is "testnet", not "sim"/],
  ['a missing address', { horizon: undefined }, /the Horizon address \(no address\) is not on this machine/],
]) {
  test(`${what}: refused, naming the host only`, () => {
    assert.throws(() => assertLocalRig({ ...local(), ...change }), (error) => says.test(error.message) && /made no request/.test(error.message));
  });
}

test('an address that carries a password is refused without the password in the message', () => {
  assert.throws(
    () => assertLocalRig({ ...local(), horizon: 'https://user:hunter2@horizon.example.org/key/abc' }),
    (error) => !error.message.includes('hunter2') && !error.message.includes('/key/abc') && /horizon\.example\.org/.test(error.message),
  );
});

// The review's case: a stack described from the environment, where tests/rig/support/rig.ts takes the public
// Testnet Horizon as its default. The fixture's first step used to ask that address for /__sim/assets.
test('localRig(): an inherited RIG_WEB_URL without RIG_HORIZON_URL is refused before any request', async () => {
  process.env.RIG_MODE = 'sim';
  process.env.RIG_WEB_URL = 'http://127.0.0.1:27784';
  process.env.RIG_MAIL_URL = 'http://127.0.0.1:26636';
  delete process.env.RIG_HORIZON_URL;
  const { localRig } = await import('./local.ts');
  assert.throws(() => localRig(), /the Horizon address \(horizon-testnet\.stellar\.org\) is not on this machine/);
  assert.deepEqual(requests, []);
});

test('every request helper of the fixture refuses a rig that is not local, and makes no request', async () => {
  const fixture = await import('./fixture.ts');
  const { Keypair } = await import('@stellar/stellar-sdk');
  const account = Keypair.random().publicKey();
  const calls = {
    plantHost: (rig) => fixture.plantHost(rig),
    simAssets: (rig) => fixture.simAssets(rig),
    setMarket: (rig) => fixture.setMarket(rig, { usdcPerXlm: '0.2' }),
    freezeLine: (rig) => fixture.freezeLine(rig, account, true),
    closeLedger: (rig) => fixture.closeLedger(rig),
    giveDemoUsdc: (rig) => fixture.giveDemoUsdc(rig, false),
    pathRequests: (rig) => fixture.pathRequests(rig),
    resetPathRequests: (rig) => fixture.resetPathRequests(rig),
    trustlineOf: (rig) => fixture.trustlineOf(rig, account, account),
    latestLedger: (rig) => fixture.latestLedger(rig),
    operationsSentBy: (rig) => fixture.operationsSentBy(rig, account),
    submissionCounts: (rig) => fixture.submissionCounts(rig),
    payFromOutside: (rig) => fixture.payFromOutside(rig, Keypair.random(), account, 1),
    stranger: (rig) => fixture.stranger(rig),
    setFault: (rig) => fixture.setFault(rig, 'clear'),
    manyTransactions: (rig) => fixture.manyTransactions(rig, Keypair.random(), 1),
    openBooks: (rig) => fixture.openBooks(rig, { funding: async () => assert.fail('the API was asked') }, { host: Keypair.random(), issuer: account }, 'proj'),
  };
  for (const [name, call] of Object.entries(calls)) {
    for (const rig of [{ ...local(), horizon: TESTNET }, { ...local(), mode: 'testnet' }]) {
      await assert.rejects(async () => call(rig), /run on the local simulation only and made no request/, name);
    }
  }
  assert.deepEqual(requests, []);
});

test('no USDC spec loads its rig any other way than through localRig()', () => {
  const specs = resolve(here, '..');
  const files = [...readdirSync(specs).filter((f) => f.endsWith('.ts')).map((f) => resolve(specs, f)), ...readdirSync(here).filter((f) => f.endsWith('.ts') && f !== 'local.ts').map((f) => resolve(here, f))];
  // The journeys (tests/rig/usdc/*.spec.ts) are checked here as they arrive; the support files are checked now.
  assert.ok(files.length >= 1);
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /\bloadRig\b/, `${file} loads the rig without the loopback check`);
    assert.doesNotMatch(text, /process\.env\.RIG_(WEB|MAIL|HORIZON)_URL/, `${file} reads a rig address from the environment`);
    // A spec gets its rig from localRig() itself, or from the journeys' shared start(), which does.
    if (file.endsWith('.spec.ts')) assert.match(text, /\blocalRig\(\)|import \{[^}]*\bstart\b[^}]*\} from '\.\/support\/kit'/, `${file} does not get its rig from localRig()`);
    if (file.endsWith('/kit.ts')) assert.match(text, /export async function start\([\s\S]*?\n  const rig = localRig\(\);/, 'start() takes its rig from localRig()');
  }
});