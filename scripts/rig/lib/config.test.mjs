import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as rigConfig from './config.mjs';
import { test } from 'node:test';
import { boundGiftsRequested, verifiedNamesRequested, closedPort, parseMode, portOffset, publicOrigin, rigNames, rigPorts, simIdleCloses } from './config.mjs';

test('rig ports are fixed and shift together with RIG_PORT_OFFSET', () => {
  assert.deepEqual(rigPorts(0), { api: 24000, worker: 24002, scheduler: 24003, mail: 24025, sim: 24080, web: 25173, db: 25432 });
  assert.equal(rigPorts(1000).web, 26173);
  assert.equal(rigPorts(1000).db, 26432);
});

test('the keepsake\'s ledger, or the relay to it, has a port only in a copy that runs the keepsake; no other port changes with it', () => {
  const { keepsakeOn, keepsakePorts, NFT_SIM_BASE_PORT } = rigConfig;
  for (const offset of [0, 4089]) {
    assert.deepEqual(keepsakePorts(offset, false), rigPorts(offset));
    assert.deepEqual(keepsakePorts(offset, true), { ...rigPorts(offset), nftSim: 24090 + offset });
  }
  assert.ok(!Object.values(rigPorts(0)).includes(NFT_SIM_BASE_PORT));
  assert.ok(NFT_SIM_BASE_PORT + 20000 < closedPort(0), 'it is never the closed port of any copy');
  // The exact setting, in the rig's two modes: another spelling, another mode and no settings at all are no.
  for (const mode of ['sim', 'testnet']) {
    assert.equal(keepsakeOn(mode, { PASS_NFT: '1' }), true, mode);
    for (const settings of [{ PASS_NFT: 'true' }, { PASS_NFT: '0' }, {}, null, undefined]) assert.equal(keepsakeOn(mode, settings), false, `${mode} ${JSON.stringify(settings)}`);
  }
  for (const mode of ['docker', undefined]) assert.equal(keepsakeOn(mode, { PASS_NFT: '1' }), false, String(mode));
});

test('the closed port follows the offset and is never a port that any copy of the rig binds', () => {
  assert.equal(closedPort(4089) - closedPort(0), 4089);
  assert.ok(!Object.values(rigPorts(0)).includes(closedPort(0)));
  // Offsets run from 0 to 20000. The highest port any copy binds stays below the lowest closed one, so one
  // copy's closed port can never be another copy's open one. db-suites.mjs binds the database port + 8.
  assert.ok(Math.max(...Object.values(rigPorts(20000))) + 8 < closedPort(0));
  assert.ok(closedPort(20000) <= 65535);
});

test('RIG_PORT_OFFSET accepts only a small whole number', () => {
  assert.equal(portOffset({}), 0);
  assert.equal(portOffset({ RIG_PORT_OFFSET: '1000' }), 1000);
  for (const bad of ['-1', '1.5', 'abc', '99999']) assert.throws(() => portOffset({ RIG_PORT_OFFSET: bad }));
});

test('an offset copy gets its own container, volume and tmux session', () => {
  assert.equal(rigNames('sim', 0).container, 'novagift-orbit-db');
  assert.deepEqual(
    [rigNames('sim', 1000).container, rigNames('sim', 1000).volume, rigNames('testnet', 1000).tmuxSession],
    ['novagift-orbit-db-1000', 'novagift-orbit-pgdata-1000', 'ng-orbit-testnet-1000'],
  );
});

test('RIG_PUBLIC_ORIGIN accepts a bare http(s) origin only', () => {
  assert.equal(publicOrigin({}), null);
  assert.equal(publicOrigin({ RIG_PUBLIC_ORIGIN: 'http://192.168.1.20:25173' }), 'http://192.168.1.20:25173');
  assert.equal(publicOrigin({ RIG_PUBLIC_ORIGIN: 'https://demo.example.net/' }), 'https://demo.example.net');
  for (const bad of ['192.168.1.20:25173', 'ftp://host', 'http://host/path', 'http://host?x=1']) {
    assert.throws(() => publicOrigin({ RIG_PUBLIC_ORIGIN: bad }), /RIG_PUBLIC_ORIGIN/, bad);
  }
});

test('RIG_SIM_IDLE_CLOSES turns the simulated ledger\'s idle closes off only when it is 0', () => {
  assert.equal(simIdleCloses({}), true);
  assert.equal(simIdleCloses({ RIG_SIM_IDLE_CLOSES: '' }), true);
  assert.equal(simIdleCloses({ RIG_SIM_IDLE_CLOSES: '1' }), true);
  assert.equal(simIdleCloses({ RIG_SIM_IDLE_CLOSES: '0' }), false);
  for (const bad of ['false', 'no', 'off', '2']) assert.throws(() => simIdleCloses({ RIG_SIM_IDLE_CLOSES: bad }), /RIG_SIM_IDLE_CLOSES/, bad);
});

test('RIG_BOUND_GIFTS=1 asks for gifts to a wallet; unset, empty or 0 does not; anything else is refused', () => {
  for (const off of [{}, { RIG_BOUND_GIFTS: '' }, { RIG_BOUND_GIFTS: '0' }]) assert.equal(boundGiftsRequested(off), false);
  assert.equal(boundGiftsRequested({ RIG_BOUND_GIFTS: '1' }), true);
  // A typo must not leave the person believing the feature is on (or off): it stops the launch.
  for (const bad of ['true', 'yes', 'on', '2', ' 1']) {
    assert.throws(() => boundGiftsRequested({ RIG_BOUND_GIFTS: bad }), /RIG_BOUND_GIFTS/, bad);
  }
});

test('RIG_VERIFIED_NAMES=1 asks for verified names; unset, empty or 0 does not; anything else is refused', () => {
  for (const off of [{}, { RIG_VERIFIED_NAMES: '' }, { RIG_VERIFIED_NAMES: '0' }]) assert.equal(verifiedNamesRequested(off), false);
  assert.equal(verifiedNamesRequested({ RIG_VERIFIED_NAMES: '1' }), true);
  // A typo must not leave the person believing the feature is on (or off): it stops the launch.
  for (const bad of ['true', 'yes', 'on', '2', ' 1']) {
    assert.throws(() => verifiedNamesRequested({ RIG_VERIFIED_NAMES: bad }), /RIG_VERIFIED_NAMES/, bad);
  }
});

test('only sim and testnet are modes', () => {
  assert.equal(parseMode('testnet'), 'testnet');
  assert.throws(() => parseMode('mainnet'));
});

test('the Studio USDC switches are read from the launching shell: each is 1, 0 or unset, the numbers are whole and in range', () => {
  const read = (shell) => rigConfig.studioUsdcSwitches(shell);
  assert.deepEqual(read({}), { funding: false, demo: false, walletPrompt: false, usdcPayouts: true, quoteSeconds: null, toleranceBps: null });
  assert.deepEqual(read({ RIG_STUDIO_USDC_FUNDING: '0', RIG_STUDIO_USDC_DEMO: '', RIG_DEV_WALLET_PROMPT: '0' }), read({}));
  assert.deepEqual(
    read({ RIG_STUDIO_USDC_FUNDING: '1', RIG_STUDIO_USDC_DEMO: '1', RIG_DEV_WALLET_PROMPT: '1', STUDIO_USDC_QUOTE_SECONDS: '300', STUDIO_USDC_TOLERANCE_BPS: '10000' }),
    { funding: true, demo: true, walletPrompt: true, usdcPayouts: true, quoteSeconds: '300', toleranceBps: '10000' },
  );
  // Guests are offered USDC unless this switch says no: unset and 1 are the same.
  assert.deepEqual(['', '1', '0'].map((setting) => read({ RIG_USDC_PAYOUTS: setting }).usdcPayouts), [true, true, false]);
  // A quote that holds for less than 10 seconds is over before a person can approve it: 10 is the least.
  assert.deepEqual([read({ STUDIO_USDC_QUOTE_SECONDS: '10' }).quoteSeconds, read({ STUDIO_USDC_TOLERANCE_BPS: '0' }).toleranceBps], ['10', '0']);
  // The app's own names are no switches of the rig.
  assert.deepEqual(read({ STUDIO_USDC_FUNDING: 'true', VITE_DEV_WALLET_PROMPT: 'true', SIM_DEMO_USDC: '1' }), read({}));
  for (const name of ['RIG_STUDIO_USDC_FUNDING', 'RIG_STUDIO_USDC_DEMO', 'RIG_DEV_WALLET_PROMPT', 'RIG_USDC_PAYOUTS']) {
    for (const bad of ['true', 'false', 'yes', '2']) assert.throws(() => read({ [name]: bad }), new RegExp(name + ' must be 1 or 0'), name + '=' + bad);
  }
  for (const bad of ['0', '1', '4', '9', '301', '30.5', '-1', 'thirty']) assert.throws(() => read({ STUDIO_USDC_QUOTE_SECONDS: bad }), /STUDIO_USDC_QUOTE_SECONDS must be a whole number from 10 to 300/, bad);
  // Refused whether or not the funding switch is given: a value that would be written at the next launch with it.
  assert.throws(() => read({ RIG_STUDIO_USDC_FUNDING: '1', RIG_STUDIO_USDC_DEMO: '1', STUDIO_USDC_QUOTE_SECONDS: '4' }), /from 10 to 300/);
  for (const bad of ['-1', '10001', '0.5', 'half']) assert.throws(() => read({ STUDIO_USDC_TOLERANCE_BPS: bad }), /STUDIO_USDC_TOLERANCE_BPS must be a whole number from 0 to 10000/, bad);
});

test('a person\'s start (--offer-usdc) changes defaults only: every switch and number the shell gives still wins, and 0 is not read as unset', () => {
  const read = (shell) => rigConfig.studioUsdcSwitches(shell);
  const offered = (shell) => rigConfig.studioUsdcSwitches(shell, { offered: true });
  assert.deepEqual(offered({}), { ...read({}), funding: true, grant: true, quoteSeconds: '90' });
  assert.deepEqual(['', '1', '0'].map((setting) => offered({ RIG_STUDIO_USDC_FUNDING: setting }).funding), [true, true, false]);
  assert.deepEqual(['', '1', '0'].map((setting) => read({ RIG_STUDIO_USDC_FUNDING: setting }).funding), [false, true, false], 'without it, as ever');
  // The faucet's USDC is offered; the walkthrough with its prompt is not. RIG_STUDIO_USDC_DEMO answers for both.
  assert.deepEqual(['', '1', '0'].map((setting) => offered({ RIG_STUDIO_USDC_DEMO: setting })).map(({ grant, demo }) => [grant, demo]), [[true, false], [true, true], [false, false]]);
  const own = { RIG_DEV_WALLET_PROMPT: '1', RIG_USDC_PAYOUTS: '0', STUDIO_USDC_QUOTE_SECONDS: '45', STUDIO_USDC_TOLERANCE_BPS: '0' };
  assert.deepEqual(offered(own), { ...read(own), funding: true, grant: true });
  // The app's own names are no switches here either, and a typo stops the launch as it always did.
  assert.deepEqual(offered({ STUDIO_USDC_FUNDING: 'false', SIM_DEMO_USDC: '0', VITE_DEV_WALLET_PROMPT: 'true', STUDIO_USDC_FUNDING_TESTNET: 'false', VITE_STUDIO_USDC_TESTNET_ROUTE: 'false' }), offered({}));
  for (const name of ['RIG_STUDIO_USDC_FUNDING', 'RIG_STUDIO_USDC_DEMO', 'RIG_DEV_WALLET_PROMPT', 'RIG_USDC_PAYOUTS']) {
    for (const bad of ['true', 'false', 'no', ' 0']) assert.throws(() => offered({ [name]: bad }), new RegExp(name + ' must be 1 or 0'), name + '=' + bad);
  }
  for (const bad of ['9', '301']) assert.throws(() => offered({ STUDIO_USDC_QUOTE_SECONDS: bad }), /from 10 to 300/, bad);
});

test('only the two start commands of a person offer funding from USDC; every other one keeps its defaults', () => {
  const { scripts } = JSON.parse(readFileSync(join(rigConfig.ROOT, 'package.json'), 'utf8'));
  assert.equal(scripts.demo, 'node scripts/rig/up.mjs --mode sim --offer-usdc');
  assert.equal(scripts['demo:testnet'], 'node scripts/rig/up.mjs --mode testnet --offer-usdc');
  assert.deepEqual(Object.keys(scripts).filter((name) => /offer/.test(scripts[name])), ['demo', 'demo:testnet']);
  // Nor do the programs behind the others ask for it: the checks, the human run, the walkthrough, the browser suite, the rehearsals, Docker.
  const rehearsals = readdirSync(join(rigConfig.ROOT, 'scripts/rehearsal')).filter((name) => name.endsWith('.mjs')).map((name) => 'scripts/rehearsal/' + name);
  const programs = ['scripts/rig/verify.mjs', 'scripts/rig/real.mjs', 'scripts/rig/docker.mjs', 'scripts/optc/demo.mjs', 'tests/rig/usdc/run.mjs', 'docker-compose.yml', ...rehearsals];
  assert.deepEqual(programs.filter((name) => /offer-?usdc/i.test(readFileSync(join(rigConfig.ROOT, name), 'utf8'))), []);
});
