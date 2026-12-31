import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { ROOT, TESTNET_HORIZON, rigNames, studioUsdcSwitches } from './config.mjs';
import { derivedSettings } from './envfile.mjs';
import { loadAccount } from './horizon.mjs';
import * as launcher from './launcher.mjs';
import { startRig } from './launcher.mjs';
import { IDENTITY } from './probe.mjs';
import { LEDGER_DIR, ledgerFileFor } from './sim-ledger.mjs';

test('the welcome names rig:down only where that command can prove what is its own', () => {
  assert.equal(launcher.stopLine(null, true), 'Stop: press Ctrl-C here (or run npm run rig:down in another terminal)');
  assert.equal(launcher.stopLine(null, false), 'Stop: press Ctrl-C here');
  for (const provable of [true, false]) assert.equal(launcher.stopLine('rig', provable), 'Watch: tmux attach -t rig    Stop: npm run rig:down'); // by the session's mark, without /proc
});

test('the launch pairs the database with its ledger and, with Studio USDC funding on, refuses one with an issuer of its own', () => {
  const names = { ...rigNames('sim', 3400), container: 'novagift-orbit-issuer-test' }; // no such container: what the database says is given below
  const pairId = '0123456789abcdef';
  const file = ledgerFileFor(names, pairId);
  const pair = (funding) => launcher.pairSimLedger(names, { funding, offset: 3400, pairId: () => pairId, moneyHistory: () => ({ deposits: 1, conversions: 0 }) });
  mkdirSync(LEDGER_DIR, { recursive: true, mode: 0o700 }); // the doctor refuses a .rig that other users can read
  try {
    writeFileSync(resolve(ROOT, file), JSON.stringify({ usdc: { issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' } }));
    assert.throws(() => pair(true), /RIG_PORT_OFFSET=3400 npm run rig:reset -- --yes/);
    assert.equal(pair(false), file);
    assert.ok(existsSync(resolve(ROOT, file)), 'the ledger is left as it is');
  } finally {
    rmSync(resolve(ROOT, file), { force: true });
  }
});

/**
 * One process of a rig that is up, as the launcher waits for it: a server on this computer that answers its health check
 * and stands for the simulated Friendbot too. The account that pays the gifts has a key made here and now, which no network
 * has heard of, and it is looked up with the launcher's own lookup (horizon.mjs) over an answer that the test gives, so
 * nothing here asks a network. Answers what became of the process, what was printed, and who was asked what.
 */
async function withOneProcess(t, run) {
  const pair = Keypair.random();
  const paths = [];
  const server = createServer((req, res) => {
    paths.push(req.url);
    res.setHeader('content-type', 'application/json').end(JSON.stringify({ services: { api: true } }));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  const printed = t.mock.method(console, 'log', () => {});
  const wait = async (mode, answer, asked) => {
    const lookups = [];
    const look = (horizon, account) => {
      lookups.push([horizon, account]);
      return loadAccount(horizon, account, { fetchImpl: async () => answer() });
    };
    paths.length = 0;
    printed.mock.resetCalls();
    const row = { name: mode === 'sim' ? 'sim' : 'api', port, identity: IDENTITY.api };
    const [{ ok, reason }] = await launcher.waitForProcesses([row], { isAlive: () => true }, mode, { sim: port }, { DISTRIBUTION_SECRET: pair.secret() }, { ...asked, look });
    return { ok, reason, said: printed.mock.calls.map(({ arguments: [line] }) => line), lookups, friendbot: paths.filter((path) => path.startsWith('/friendbot')) };
  };
  try {
    await run({ address: pair.publicKey(), simulated: `http://127.0.0.1:${port}`, wait });
  } finally {
    printed.mock.restore();
    await new Promise((done) => server.close(done));
  }
}

/** Horizon's answer with this HTTP status. */
const status = (code) => () => new Response('{}', { status: code });
/** What can come instead of an answer to the question whether the account is there, and the words the lookup has for it. */
const NO_ANSWER = [
  [status(429), 'Horizon account lookup answered HTTP 429'],
  [status(500), 'Horizon account lookup answered HTTP 500'],
  [status(503), 'Horizon account lookup answered HTTP 503'],
  [() => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }, 'The operation was aborted due to timeout'],
  [() => { throw new TypeError('fetch failed'); }, 'fetch failed'],
];
/** The starts that were not asked for the event pages on Testnet: startRig says so, or nothing is said. */
const NOT_ASKED = [{}, { eventPages: false }];

test('a Horizon that does not answer whether the account that pays the gifts is there is a warning in a Testnet start with --events, and that start goes on', async (t) => {
  await withOneProcess(t, async ({ address, wait }) => {
    const line = `[rig] WARNING: the app's account on Stellar Testnet (distribution account ${address}) could not be read just now. The gift pages may not work until it can be read. The event pages and the keepsake do not need it.`;
    for (const [answer, words] of NO_ANSWER) {
      assert.deepEqual(await wait('testnet', answer, { eventPages: true }), { ok: true, reason: undefined, said: [line], lookups: [[TESTNET_HORIZON, address]], friendbot: [] }, words);
    }
  });
});

test('without --events the same silence stops a Testnet start, and in the simulation it stops every start, each with the words of the lookup and no line', async (t) => {
  await withOneProcess(t, async ({ address, simulated, wait }) => {
    for (const [answer, words] of NO_ANSWER) {
      const stops = (horizon) => ({ ok: false, reason: words, said: [], lookups: [[horizon, address]], friendbot: [] });
      for (const asked of NOT_ASKED) assert.deepEqual(await wait('testnet', answer, asked), stops(TESTNET_HORIZON), `${words} ${JSON.stringify(asked)}`);
      for (const asked of [...NOT_ASKED, { eventPages: true }]) assert.deepEqual(await wait('sim', answer, asked), stops(simulated), `${words} ${JSON.stringify(asked)}`);
    }
  });
});

test('an account that is not there (HTTP 404) is told as ever in every start: on Testnet a warning with the command that funds it, in the simulation its Friendbot makes it', async (t) => {
  await withOneProcess(t, async ({ address, simulated, wait }) => {
    for (const asked of [...NOT_ASKED, { eventPages: true }]) {
      const goesOn = (horizon, line, friendbot = []) => ({ ok: true, reason: undefined, said: [`[rig] ${line}`], lookups: [[horizon, address]], friendbot });
      assert.deepEqual(await wait('testnet', status(404), asked), goesOn(TESTNET_HORIZON, `WARNING: distribution account ${address} does not exist on Testnet; run npm run wallets -- fund`));
      assert.deepEqual(await wait('testnet', status(200), asked), goesOn(TESTNET_HORIZON, `distribution account ${address} exists on Testnet`));
      assert.deepEqual(await wait('sim', status(404), asked), goesOn(simulated, `distribution account ${address} funded by the simulated Friendbot`, [`/friendbot?addr=${address}`]));
      assert.deepEqual(await wait('sim', status(200), asked), goesOn(simulated, `distribution account ${address} exists on the simulated ledger`));
    }
  });
});

test('startRig itself says to that lookup whether this is a Testnet start with --events', () => {
  // Read from its own words: a whole start needs a database, so no test here comes as far as the processes.
  const code = String(startRig);
  const at = (words) => {
    assert.equal(code.split(words).length, 2, `${words} stands in startRig once`);
    return code.indexOf(words);
  };
  assert.ok(at("const onTestnet = events && mode === 'testnet' ? await testnetEvents(") < at('waitForProcesses(rows, manager, mode, ports, env, { eventPages: Boolean(onTestnet) })'));
});

test('a mistyped RIG_BOUND_GIFTS stops the launch before anything starts', async () => {
  const before = process.env.RIG_BOUND_GIFTS;
  process.env.RIG_BOUND_GIFTS = 'true';
  try {
    await assert.rejects(startRig({ mode: 'sim', offset: 0 }), /RIG_BOUND_GIFTS must be 1/);
  } finally {
    if (before === undefined) delete process.env.RIG_BOUND_GIFTS;
    else process.env.RIG_BOUND_GIFTS = before;
  }
});

test('a mistyped RIG_VERIFIED_NAMES stops the launch before anything starts', async () => {
  const before = process.env.RIG_VERIFIED_NAMES;
  process.env.RIG_VERIFIED_NAMES = 'true';
  try {
    await assert.rejects(startRig({ mode: 'sim', offset: 0, realWallet: true }), /RIG_VERIFIED_NAMES must be 1/);
  } finally {
    if (before === undefined) delete process.env.RIG_VERIFIED_NAMES;
    else process.env.RIG_VERIFIED_NAMES = before;
  }
});

test('real accounts are refused outside Testnet before anything starts', async () => {
  await assert.rejects(startRig({ mode: 'sim', offset: 0, realWallet: true }), /Testnet mode only/);
  await assert.rejects(startRig({ mode: 'sim', offset: 0, realMail: true }), /Testnet mode only/);
});

test('RIG_SIM_IDLE_CLOSES is read at launch: a value that is neither 0 nor 1 is refused before anything starts', async () => {
  const before = process.env.RIG_SIM_IDLE_CLOSES;
  process.env.RIG_SIM_IDLE_CLOSES = 'sometimes';
  try {
    // realWallet in sim mode is refused in any case, so this call can never start a rig, whatever else changes.
    await assert.rejects(startRig({ mode: 'sim', offset: 0, realWallet: true }), /RIG_SIM_IDLE_CLOSES must be 1 .* or 0/);
  } finally {
    if (before === undefined) delete process.env.RIG_SIM_IDLE_CLOSES;
    else process.env.RIG_SIM_IDLE_CLOSES = before;
  }
});

test('the Studio USDC switches are read at launch: a value that is neither 1 nor 0 is refused before anything starts', async () => {
  const before = process.env.RIG_STUDIO_USDC_FUNDING;
  process.env.RIG_STUDIO_USDC_FUNDING = 'true';
  try {
    // realWallet in sim mode is refused in any case, so this call can never start a rig, whatever else changes.
    await assert.rejects(startRig({ mode: 'sim', offset: 0, realWallet: true }), /RIG_STUDIO_USDC_FUNDING must be 1 or 0/);
    await assert.rejects(startRig({ mode: 'sim', offset: 0, realWallet: true, offerUsdc: true }), /RIG_STUDIO_USDC_FUNDING must be 1 or 0/);
  } finally {
    if (before === undefined) delete process.env.RIG_STUDIO_USDC_FUNDING;
    else process.env.RIG_STUDIO_USDC_FUNDING = before;
  }
});

test('a quote lifetime under 10 seconds is refused at launch, before anything starts', async () => {
  const before = process.env.STUDIO_USDC_QUOTE_SECONDS;
  try {
    for (const short of ['1', '4', '9']) {
      process.env.STUDIO_USDC_QUOTE_SECONDS = short;
      // realWallet in sim mode is refused in any case, so this call can never start a rig, whatever else changes.
      await assert.rejects(startRig({ mode: 'sim', offset: 0, realWallet: true }), /STUDIO_USDC_QUOTE_SECONDS must be a whole number from 10 to 300/, short);
    }
  } finally {
    if (before === undefined) delete process.env.STUDIO_USDC_QUOTE_SECONDS;
    else process.env.STUDIO_USDC_QUOTE_SECONDS = before;
  }
});

test('a start says in plain lines whether an event can be paid from USDC, on which ledger, and where the USDC comes from', () => {
  /** What startRig prints for these switches: it reads them, writes the settings and speaks from both. */
  const said = (mode, shell = {}, { offered = false, ...browser } = {}) => {
    const asked = studioUsdcSwitches(shell, { offered });
    return launcher.studioUsdcLines(mode, asked, derivedSettings(mode, 0, { RIG_DB_PASSWORD: 'x' }, { ...browser, studioUsdc: asked }));
  };
  const FUNDING = { RIG_STUDIO_USDC_FUNDING: '1' };
  const OFF = { RIG_STUDIO_USDC_FUNDING: '0' };
  const phone = { origin: 'http://192.168.1.20:25173' };
  const on = (ledger, seconds, percent = '0.5') => `An event can be paid from USDC in this copy, on ${ledger}. A quote holds ${seconds} seconds and the price may move ${percent} %.`;
  const granted = 'Every new throwaway wallet in a browser on this computer starts with 250 simulated USDC.';
  const getSome = 'Open Swap in the app to get test USDC.';

  // npm run demo and npm run demo:testnet.
  assert.deepEqual(said('sim', {}, { offered: true }), [on('the simulated ledger', 90), granted]);
  assert.deepEqual(said('sim', {}, { offered: true, ...phone }), [on('the simulated ledger', 90), granted], 'a phone cannot reach the simulated faucet, so the line promises it to this computer only');
  assert.deepEqual(said('testnet', {}, { offered: true }), [on('Stellar Testnet', 90), getSome]);
  assert.deepEqual(said('testnet', { STUDIO_USDC_QUOTE_SECONDS: '45', STUDIO_USDC_TOLERANCE_BPS: '125' }, { offered: true }), [on('Stellar Testnet', 45, '1.25'), getSome]);
  // Switched off, or never asked for: nothing to say, as ever.
  for (const mode of ['sim', 'testnet']) assert.deepEqual([said(mode, OFF, { offered: true }), said(mode, OFF), said(mode)], [[], [], []], mode);

  // The other starts, with the switch.
  assert.deepEqual(said('sim', FUNDING), [on('the simulated ledger', 30), 'New wallets start without USDC in this copy.']);
  assert.deepEqual(said('testnet', FUNDING), [on('Stellar Testnet', 90), getSome]);
  assert.deepEqual(said('sim', { ...FUNDING, RIG_STUDIO_USDC_DEMO: '1' }), [
    on('the simulated ledger', 90), 'Walkthrough: each account the simulated Friendbot creates also holds 250 simulated USDC.', 'The throwaway wallet shows each transaction and asks before it signs.',
  ]);

  // On Testnet it stays off with a real wallet or a public origin, and one line says so, with the reason that applies.
  const stays = (why) => [`An event cannot be paid from USDC in this copy: on Stellar Testnet that is only for this computer's own browser with the throwaway wallet, not with ${why}.`];
  for (const [shell, offered] of [[{}, true], [FUNDING, false]]) {
    assert.deepEqual(said('testnet', shell, { offered, realWallet: true }), stays('--real-wallet'));
    assert.deepEqual(said('testnet', shell, { offered, ...phone }), stays('RIG_PUBLIC_ORIGIN'));
    assert.deepEqual(said('testnet', shell, { offered, realWallet: true, ...phone }), stays('--real-wallet or RIG_PUBLIC_ORIGIN'));
  }
  assert.deepEqual(said('testnet', {}, { realWallet: true }), [], 'npm run demo:real neither asks for it nor offers it');

  // A switch that does nothing where it was given is named.
  const simOnly = 'RIG_STUDIO_USDC_DEMO, RIG_DEV_WALLET_PROMPT and RIG_USDC_PAYOUTS apply to the simulated ledger only; ignored in Testnet mode.';
  for (const shell of [{ RIG_STUDIO_USDC_DEMO: '1' }, { RIG_DEV_WALLET_PROMPT: '1' }, { RIG_USDC_PAYOUTS: '0' }]) assert.deepEqual([said('testnet', shell), said('testnet', shell, { offered: true }).at(-1)], [[simOnly], simOnly]);
  assert.deepEqual(said('sim', { RIG_STUDIO_USDC_DEMO: '1' }), ['RIG_STUDIO_USDC_DEMO=1 needs RIG_STUDIO_USDC_FUNDING=1 as well; ignored.']);
  const local = 'RIG_STUDIO_USDC_DEMO=1 runs on this machine with the throwaway wallet only; ignored with RIG_PUBLIC_ORIGIN.';
  assert.deepEqual(said('sim', { ...FUNDING, RIG_STUDIO_USDC_DEMO: '1' }, phone).at(-1), local);
  assert.deepEqual(said('sim', { RIG_STUDIO_USDC_DEMO: '1' }, { offered: true, ...phone }).slice(1), [granted, local], 'the coins stay, the prompt does not come');
  assert.equal(said('sim', { RIG_USDC_PAYOUTS: '0' }).at(-1), 'RIG_USDC_PAYOUTS=0: the guests of this copy are paid in XLM only.');
});

test('a start with the keepsake says whether Save as NFT is on, or why not, and in the simulation that its ledger is a stand-in; any other start says nothing of it', () => {
  const asked = { PASS_NFT: '1', TICKET_EVENTS: '1' };
  const hash = { PASS_NFT_ARTWORK_SHA256: 'ab'.repeat(32) };
  const standIn = "The keepsake's ledger (nft-sim) is a simulated stand-in on this computer. Nothing of it is on a blockchain.";
  const never = () => assert.fail('the picture is looked at only when the server was given no hash');
  const without = (reason) => launcher.keepsakeLines('sim', asked, () => ({ reason }));

  assert.deepEqual(launcher.keepsakeLines('sim', { ...asked, ...hash }, never), ["Save as NFT is on for this start: in Studio, under Event Mode, a host can offer it to one guest at a time in an event's guest list.", standIn]);
  assert.deepEqual(without('no_picture'), ["Save as NFT is not offered in this start: the keepsake's picture is not in this checkout (no_picture).", standIn]);
  assert.deepEqual(without('other_picture'), ["Save as NFT is not offered in this start: the picture in this checkout is not the keepsake's recorded one (other_picture).", standIn]);
  assert.deepEqual(without('no_record'), ["Save as NFT is not offered in this start: this checkout has no record of the keepsake's picture (no_record).", standIn]);
  // PASS_NFT=1 alone in the shell, without the option: the pages it belongs to do not exist in that copy.
  assert.deepEqual(launcher.keepsakeLines('sim', { PASS_NFT: '1', ...hash }, never), ['Save as NFT is not offered in this start: the event pages are off (--events switches on both).', standIn]);

  // On Stellar Testnet the same first line, and not a word of a stand-in: what the ledger is, keepsake-testnet.mjs says.
  assert.deepEqual(launcher.keepsakeLines('testnet', { ...asked, ...hash }, never), launcher.keepsakeLines('sim', { ...asked, ...hash }, never).slice(0, 1));
  assert.deepEqual(launcher.keepsakeLines('testnet', asked, () => ({ reason: 'no_picture' })), without('no_picture').slice(0, 1));

  // Not asked for, and the event line alone.
  for (const mode of ['sim', 'testnet']) {
    for (const env of [{}, { TICKET_EVENTS: '1', ...hash }, { ...asked, PASS_NFT: '0' }]) assert.deepEqual(launcher.keepsakeLines(mode, env, never), [], `${mode} ${JSON.stringify(env)}`);
  }
});
