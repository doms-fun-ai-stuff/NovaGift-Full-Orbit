import assert from 'node:assert/strict';
import { test } from 'node:test';
import dotenv from 'dotenv';
import { composeEnv, serializeEnv } from './envfile.mjs';
import { KEEPSAKE_BASE_URI, databaseProblems, networkProblems, productionProblems } from './safety.mjs';

const testnet = {
  NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
  HORIZON_URL: 'https://horizon-testnet.stellar.org',
  VITE_FRIENDBOT_URL: 'http://127.0.0.1:24080/friendbot',
};

test('Testnet and loopback endpoints pass', () => {
  assert.deepEqual(networkProblems(testnet), []);
  assert.deepEqual(networkProblems({ ...testnet, HORIZON_URL: 'http://127.0.0.1:24080' }), []);
});

test('the Mainnet passphrase and Mainnet Horizon are refused', () => {
  assert.equal(networkProblems({ ...testnet, NETWORK_PASSPHRASE: 'Public Global Stellar Network ; September 2015' }).length, 1);
  assert.match(networkProblems({ ...testnet, HORIZON_URL: 'https://horizon.stellar.org' })[0], /not Testnet or loopback/);
  assert.match(networkProblems({})[0], /not set/);
});

test('only a loopback PostgreSQL database and a non-production NODE_ENV are accepted', () => {
  assert.deepEqual(databaseProblems({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:25432/novagift_sim' }), []);
  assert.match(databaseProblems({ DATABASE_URL: 'postgresql://u:p@db.example.com:5432/x' })[0], /loopback/);
  assert.match(databaseProblems({ DIRECT_URL: 'mysql://u:p@127.0.0.1/x' })[0], /PostgreSQL/);
  assert.deepEqual(productionProblems({ NODE_ENV: 'production' }), ['NODE_ENV is production']);
});

const sim = {
  RIG_MODE: 'sim',
  NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
  HORIZON_URL: 'http://127.0.0.1:24080',
  VITE_HORIZON_URL: 'http://127.0.0.1:24080',
  VITE_FRIENDBOT_URL: 'http://127.0.0.1:24080/friendbot',
  SOROBAN_RPC_URL: 'http://127.0.0.1:45532',
  VITE_SOROBAN_RPC_URL: 'http://127.0.0.1:45532',
};
const NETWORK_NAMES = ['HORIZON_URL', 'VITE_HORIZON_URL', 'VITE_FRIENDBOT_URL', 'SOROBAN_RPC_URL', 'VITE_SOROBAN_RPC_URL'];

test('sim mode refuses a Testnet host as well as a Mainnet one, for every Stellar endpoint', () => {
  assert.deepEqual(networkProblems(sim), []);
  for (const name of NETWORK_NAMES) {
    for (const host of ['horizon-testnet.stellar.org', 'friendbot.stellar.org', 'soroban-testnet.stellar.org', 'horizon.stellar.org', 'soroban.stellar.org', '192.168.1.20']) {
      const problems = networkProblems({ ...sim, [name]: `https://${host}` });
      assert.equal(problems.length, 1, `${name} ${host}`);
      assert.match(problems[0], new RegExp(`^${name} points at ${host.replaceAll('.', '\\.')}, `));
    }
  }
});

test('sim mode refuses any other web address off this machine, except the public origin that was asked for', () => {
  assert.match(networkProblems({ ...sim, REFLECTOR_FALLBACK_URLS: 'http://127.0.0.1:1,https://rpc.example.org' })[0], /^REFLECTOR_FALLBACK_URLS points at rpc\.example\.org/);
  const origin = 'http://192.168.1.20:25173';
  assert.deepEqual(networkProblems({ ...sim, RIG_PUBLIC_ORIGIN: origin, APP_BASE_URL: origin }), []);
  assert.equal(networkProblems({ ...sim, APP_BASE_URL: origin }).length, 1);
  // The public origin is for the app's own pages. It never excuses a Stellar endpoint.
  assert.equal(networkProblems({ ...sim, RIG_PUBLIC_ORIGIN: 'https://horizon.stellar.org', SOROBAN_RPC_URL: 'https://horizon.stellar.org' }).length, 1);
});

test('outside sim mode the rules are the ones they were: Testnet passes, Mainnet does not', () => {
  for (const mode of [undefined, 'testnet', 'docker']) {
    const env = { ...testnet, SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org', ...(mode ? { RIG_MODE: mode } : {}) };
    assert.deepEqual(networkProblems(env), []);
    assert.deepEqual(networkProblems({ ...env, SOROBAN_RPC_URL: 'https://soroban.stellar.org' }), ['SOROBAN_RPC_URL points at soroban.stellar.org, not Testnet or loopback']);
  }
});

test('outside sim mode a Mainnet contract address is refused in the browser setting too, and Testnet passes', () => {
  for (const mode of [undefined, 'testnet', 'docker']) {
    const env = { ...testnet, VITE_SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org', ...(mode ? { RIG_MODE: mode } : {}) };
    assert.deepEqual(networkProblems(env), []);
    assert.deepEqual(networkProblems({ ...env, VITE_SOROBAN_RPC_URL: 'https://soroban.stellar.org' }), ['VITE_SOROBAN_RPC_URL points at soroban.stellar.org, not Testnet or loopback']);
  }
});

test('sim mode refuses every spelling a program would still follow off this machine', () => {
  for (const url of ['https:/api.example.org', 'https:api.example.org', 'https:\\\\api.example.org', 'WSS://API.EXAMPLE.ORG', 'redis://api.example.org:6379']) {
    assert.match(networkProblems({ ...sim, RESEND_BASE_URL: url })[0] ?? 'passes', /^RESEND_BASE_URL points at api\.example\.org, /i, url);
  }
  assert.match(networkProblems({ ...sim, RESEND_BASE_URL: 'https://[bad' })[0] ?? 'passes', /^RESEND_BASE_URL is not a valid URL/);
  assert.deepEqual(networkProblems({ ...testnet, HORIZON_URL: 'horizon.stellar.org:443' }), ['HORIZON_URL is not a valid URL']);
  // Database addresses have their own rule, which also knows a container's name.
  assert.deepEqual(networkProblems({ ...sim, DATABASE_URL: 'postgresql://u:p@db:5432/x', REDIS_URL: 'redis://127.0.0.1:6379' }), []);
});

// ---------------------------------------------------------------- the keepsake's base address: one exact value, in a simulated copy whose settings say the keepsake is on

/** The settings of a simulated copy with the keepsake on, as far as these rules look at them. */
const keepsake = { ...sim, PASS_NFT: '1' };
/** In a list of hosts: the line that refuses a user part, after those of the addresses. */
const USER = Symbol('a user part');
/** The setting is refused, and the line of each address in it names that address's host, in this order. */
const refused = (problems, name, hosts, why) => assert.deepEqual(
  problems.map((problem) => problem.split(',')[0]),
  hosts.map((host) => (host === USER ? `${name} has a user part before an "@" in a web address` : `${name} points at ${host}`)),
  why,
);

test('sim mode lets the keepsake\'s base address stand when the settings say the keepsake is on, and refuses the same address when they do not', () => {
  assert.deepEqual(networkProblems({ ...keepsake, PASS_NFT_BASE_URI: KEEPSAKE_BASE_URI }), []);
  // Off is everything but the exact 1: absent, 0, empty, another spelling, and the pilot's other names without its switch.
  for (const off of [{}, { PASS_NFT: undefined }, { PASS_NFT: '0' }, { PASS_NFT: '' }, { PASS_NFT: 'true' }, { PASS_NFT: '1 ' }, { VITE_PASS_NFT: 'true', PASS_NFT_LEDGER: 'simulated' }]) {
    refused(networkProblems({ ...sim, ...off, PASS_NFT_BASE_URI: KEEPSAKE_BASE_URI }), 'PASS_NFT_BASE_URI', ['novapass.invalid'], JSON.stringify(off));
  }
});

test('with the keepsake on, every other value of its base address is refused as in any other setting', () => {
  for (const [address, ...hosts] of [
    // Another host, also under .invalid.
    ['https://example.org/after-hours/', 'example.org'],
    ['https://horizon-testnet.stellar.org/after-hours/', 'horizon-testnet.stellar.org'],
    ['https://192.168.1.20/after-hours/', '192.168.1.20'],
    ['https://elsewhere.invalid/after-hours/', 'elsewhere.invalid'],
    ['https://x.novapass.invalid/after-hours/', 'x.novapass.invalid'],
    ['https://novapass.invalid.example.org/after-hours/', 'novapass.invalid.example.org'],
    ['https://novapass.invalid./after-hours/', 'novapass.invalid.'],
    // A user name or a port, and the host's name where only a user name stands. The user part is refused for itself as well.
    ['https://user:pw@novapass.invalid/after-hours/', 'novapass.invalid', USER],
    ['https://novapass.invalid@example.org/after-hours/', 'example.org', USER],
    ['https://novapass.invalid:443@example.org/after-hours/', 'example.org', USER],
    // A backslash ends the host as a slash does, so this "@" is in the path.
    ['https://example.org\\@novapass.invalid/after-hours/', 'example.org'],
    ['https://novapass.invalid:8443/after-hours/', 'novapass.invalid'],
    ['https://novapass.invalid:443/after-hours/', 'novapass.invalid'],
    // The same address in another form.
    ['https://novapass.invalid/after-hours', 'novapass.invalid'],
    ['https://novapass.invalid/', 'novapass.invalid'],
    ['https://novapass.invalid/elsewhere/', 'novapass.invalid'],
    ['https://novapass.invalid/after-hours/7', 'novapass.invalid'],
    ['https://novapass.invalid/after-hours/?x=1', 'novapass.invalid'],
    ['https://novapass.invalid/after-hours/#x', 'novapass.invalid'],
    ['https://NovaPass.INVALID/after-hours/', 'novapass.invalid'],
    ['HTTPS://NOVAPASS.INVALID/AFTER-HOURS/', 'novapass.invalid'],
    ['http://novapass.invalid/after-hours/', 'novapass.invalid'],
    ['https:novapass.invalid/after-hours/', 'novapass.invalid'],
    [' https://novapass.invalid/after-hours/', 'novapass.invalid'],
    ['https://novapass.invalid/after-hours/ ', 'novapass.invalid'],
    ['https://novapass.invalid/after-hours/\n', 'novapass.invalid'],
  ]) refused(networkProblems({ ...keepsake, PASS_NFT_BASE_URI: address }), 'PASS_NFT_BASE_URI', hosts, JSON.stringify(address));
});

test('nothing rides on the keepsake\'s base address after a comma or a space, or on a comma inside a user name', () => {
  for (const [address, ...hosts] of [
    ['https://novapass.invalid/after-hours/,https://example.org/', 'novapass.invalid', 'example.org'],
    ['https://example.org/,https://novapass.invalid/after-hours/', 'example.org', 'novapass.invalid'],
    ['https://novapass.invalid/after-hours/ https://example.org/', 'novapass.invalid', 'example.org'],
    ['https://novapass.invalid/after-hours/,', 'novapass.invalid'],
    ['https://novapass.invalid/after-hours/,https://novapass.invalid/after-hours/', 'novapass.invalid', 'novapass.invalid'],
    // The rule about hosts reads up to a comma, a program may read on: the user name of an address can look like an address of its own.
    ['https://a,https://example.org@novapass.invalid/after-hours/', 'a', 'novapass.invalid', USER],
    ['https://example.org,x@novapass.invalid/after-hours/', 'example.org', USER],
    // This one leads to example.org. That rule sees only the name before the comma, and refuses it for that; the other sees the user part.
    ['https://novapass.invalid,x@example.org/after-hours/', 'novapass.invalid', USER],
  ]) refused(networkProblems({ ...keepsake, PASS_NFT_BASE_URI: address }), 'PASS_NFT_BASE_URI', hosts, address);
});

test('the keepsake\'s base address is refused in every other setting, also beside the one it belongs to', () => {
  // The pilot's own settings and names that only look alike included.
  for (const name of [...NETWORK_NAMES, 'APP_BASE_URL', 'RESEND_BASE_URL', 'PASS_NFT_SIM_URL', 'PASS_NFT_RPC_URL', 'VITE_PASS_NFT_BASE_URI', 'PASS_NFT_BASE_URI_2', 'pass_nft_base_uri']) {
    refused(networkProblems({ ...keepsake, PASS_NFT_BASE_URI: KEEPSAKE_BASE_URI, [name]: KEEPSAKE_BASE_URI }), name, ['novapass.invalid']);
  }
});

test('outside sim mode nothing was narrowed, keepsake on or not: a Stellar endpoint with the keepsake\'s base address is refused there too', () => {
  for (const mode of [undefined, 'testnet', 'docker']) {
    for (const PASS_NFT of [undefined, '1']) {
      const env = { ...testnet, ...(mode ? { RIG_MODE: mode } : {}), ...(PASS_NFT ? { PASS_NFT } : {}) };
      for (const name of NETWORK_NAMES) {
        assert.deepEqual(networkProblems({ ...env, [name]: KEEPSAKE_BASE_URI }), [`${name} points at novapass.invalid, not Testnet or loopback`]);
      }
      // PASS_NFT_BASE_URI itself is looked at in sim mode only, now as before, whatever host it names.
      for (const address of [KEEPSAKE_BASE_URI, 'https://example.org/']) assert.deepEqual(networkProblems({ ...env, PASS_NFT_BASE_URI: address }), []);
    }
  }
});

test('outside sim mode the keepsake\'s server may be given the relay on this computer and no other address, Testnet\'s own included', () => {
  for (const mode of [undefined, 'testnet', 'docker']) {
    const env = { ...testnet, ...(mode ? { RIG_MODE: mode } : {}) };
    // The rig's relay, and the listener of the pilot's sandbox on a port of the system's choice.
    for (const address of ['http://127.0.0.1:24090', 'http://127.0.0.1:41234', undefined, '']) assert.deepEqual(networkProblems({ ...env, PASS_NFT_RPC_URL: address }), [], String(address));
    for (const address of [
      'https://soroban-testnet.stellar.org', 'https://soroban.stellar.org', 'http://192.168.1.20:24090', 'http://localhost:24090', 'https://127.0.0.1:24090',
      'http://127.0.0.1', 'http://127.0.0.1:24090/', 'http://127.0.0.1:24090@example.org', 'http://127.0.0.1:24090,https://example.org', ' http://127.0.0.1:24090',
    ]) {
      // The text names the setting and quotes nothing of its value.
      assert.deepEqual(networkProblems({ ...env, PASS_NFT_RPC_URL: address }), ['PASS_NFT_RPC_URL is not the keepsake relay on this computer'], `${mode} ${address}`);
    }
  }
});

// ---------------------------------------------------------------- a user part in a web address: what a URL reader takes for a name can look like this machine

/** The whole line, which never quotes the setting's value. */
const userPart = (name) => `${name} has a user part before an "@" in a web address, which a copy in sim mode does not accept`;
/** Addresses that lead to this host although nothing in front of the "@" names a host outside this machine. */
const disguised = (host) => [
  `https://127.0.0.1,x@${host}/`, `https://127.0.0.1 x@${host}/`, `https:,x@${host}/`,
  `http://localhost,x@${host}/`, `wss://127.0.0.1,x@${host}/`, `ws:,x@${host}/`, `https:\\\\127.0.0.1,x@${host}\\`, `HTTPS://127.0.0.1,X@${host.toUpperCase()}/`,
];

test('sim mode refuses a web address with a user part in every setting, whatever stands before the "@", with the keepsake on or not', () => {
  for (const address of disguised('example.org')) {
    // The control: this is where a program would go.
    assert.equal(new URL(address).hostname, 'example.org', address);
    for (const name of ['RESEND_BASE_URL', 'SOME_NEW_URL', 'PASS_NFT_SIM_URL', 'PASS_NFT_RPC_URL', 'PASS_NFT_BASE_URI']) {
      for (const env of [sim, keepsake]) assert.deepEqual(networkProblems({ ...env, [name]: address }), [userPart(name)], `${name} ${address}`);
    }
  }
  // Also when it leads to this machine, and when it is one of several addresses.
  assert.deepEqual(networkProblems({ ...sim, RESEND_BASE_URL: 'http://user:pw@127.0.0.1:24025' }), [userPart('RESEND_BASE_URL')]);
  assert.deepEqual(networkProblems({ ...sim, REFLECTOR_FALLBACK_URLS: 'http://127.0.0.1:1,https:,x@example.org/' }), [userPart('REFLECTOR_FALLBACK_URLS')]);
});

test('sim mode refuses a user part in each of the five Stellar endpoints, also in front of the Testnet host that endpoint has', () => {
  const hosts = {
    HORIZON_URL: 'horizon-testnet.stellar.org', VITE_HORIZON_URL: 'horizon-testnet.stellar.org', VITE_FRIENDBOT_URL: 'friendbot.stellar.org',
    SOROBAN_RPC_URL: 'soroban-testnet.stellar.org', VITE_SOROBAN_RPC_URL: 'soroban-testnet.stellar.org',
  };
  assert.deepEqual(Object.keys(hosts), NETWORK_NAMES);
  for (const [name, host] of Object.entries(hosts)) {
    for (const address of disguised(host)) {
      assert.deepEqual(networkProblems({ ...sim, [name]: address }), [userPart(name)], `${name} ${address}`);
      // In Testnet mode that host is the right one, and the rule about it is the one it was.
      assert.deepEqual(networkProblems({ ...testnet, RIG_MODE: 'testnet', [name]: address }), [], `${name} ${address}`);
    }
  }
});

test('an "@" that is not in front of a web address\'s host is no user part: mail, a path, a query, another scheme, a database', () => {
  for (const value of ['NovaGift Studio <studio@novagift.test>', 'mailto:studio@novagift.test', 'http://127.0.0.1:24080/@vite/client', 'http://127.0.0.1:24080/?to=studio@novagift.test', 'http://127.0.0.1:24080#a@b', 'redis://u:p@127.0.0.1:6379']) {
    assert.deepEqual(networkProblems({ ...sim, SOME_SETTING: value }), [], value);
  }
  // The database addresses have their own rule, whatever they hold.
  for (const name of ['DATABASE_URL', 'DIRECT_URL']) {
    for (const value of ['postgresql://u:p@127.0.0.1:25432/novagift_sim', 'postgresql://u:https:x@127.0.0.1:25432/novagift_sim']) {
      assert.deepEqual([networkProblems({ ...sim, [name]: value }), databaseProblems({ [name]: value })], [[], []], `${name} ${value}`);
    }
  }
});

/** What the settings file of a simulated copy says when the shell that starts it holds this PASS_NFT (absent where undefined): written and read back as text. */
function savedSettings(PASS_NFT, offset) {
  const before = process.env.PASS_NFT;
  const put = (value) => {
    if (value === undefined) delete process.env.PASS_NFT;
    else process.env.PASS_NFT = value;
  };
  put(PASS_NFT);
  try {
    return dotenv.parse(serializeEnv('sim', composeEnv('sim', offset)));
  } finally {
    put(before);
  }
}

test('the address that stands is the very one envfile.mjs writes, and the settings of a start with the keepsake need no other exception', () => {
  for (const offset of [0, 4089]) {
    const on = savedSettings('1', offset);
    assert.deepEqual([on.RIG_MODE, on.PASS_NFT, on.PASS_NFT_BASE_URI], ['sim', '1', KEEPSAKE_BASE_URI]);
    assert.deepEqual(networkProblems(on), []);
    // The same file with the switch turned off by hand: that one setting is refused, and nothing else is.
    refused(networkProblems({ ...on, PASS_NFT: '0' }), 'PASS_NFT_BASE_URI', ['novapass.invalid']);
    // A start without the keepsake writes neither the switch nor the address, and passes.
    const off = savedSettings(undefined, offset);
    assert.deepEqual([off.PASS_NFT, off.PASS_NFT_BASE_URI], [undefined, undefined]);
    assert.deepEqual(networkProblems(off), []);
  }
});
