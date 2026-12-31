import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { logger } from '../../../log.js';
import { TESTNET_PASSPHRASE, ledgerKind, nftConfig, workConfig, type NftConfigOn } from '../config.js';

const challenge = Keypair.random();
const issuer = Keypair.random();
const other = Keypair.random();
const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 7));

type Env = Record<string, string | undefined>;

const common: Env = {
  PASS_NFT: '1',
  PASS_NFT_ISSUER: issuer.publicKey(),
  PASS_NFT_BASE_URI: 'https://novapass.invalid/after-hours/',
  PASS_NFT_CHALLENGE_SECRET: challenge.secret(),
  PASS_NFT_ARTWORK_SHA256: 'a'.repeat(64),
  APP_BASE_URL: 'http://127.0.0.1:33023',
};
const simulated: Env = {
  ...common,
  PASS_NFT_LEDGER: 'simulated',
  PASS_NFT_SIM_URL: 'http://127.0.0.1:31940/',
  PASS_NFT_COLLECTION: 'after-hours-pilot',
};
const local: Env = {
  ...common,
  PASS_NFT_LEDGER: 'local',
  PASS_NFT_RPC_URL: 'http://127.0.0.1:8000/rpc',
  PASS_NFT_NETWORK_PASSPHRASE: 'Standalone Network ; February 2017',
  PASS_NFT_COLLECTION: CONTRACT,
  PASS_NFT_ISSUER_SECRET: issuer.secret(),
};
const testnet: Env = {
  ...local,
  PASS_NFT_LEDGER: 'testnet',
  PASS_NFT_RPC_URL: 'https://rpc.example.test',
  PASS_NFT_NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
  PASS_NFT_TESTNET_APPROVAL: 'approval-reference',
};

const read = (env: Env) => nftConfig(env as NodeJS.ProcessEnv);

function on(env: Env): NftConfigOn {
  const config = read(env);
  if (!config.on) throw new Error(`expected the feature to be on, got ${config.reason}`);
  return config;
}

const MISCONFIGURED = { on: false, reason: 'misconfigured' };

describe('save as NFT settings', () => {
  beforeEach(() => {
    // The warnings these cases expect stay out of the test output.
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is off unless PASS_NFT is exactly 1, whatever else is set', () => {
    for (const value of [undefined, '', '0', 'true']) {
      expect(read({ ...simulated, PASS_NFT: value })).toEqual({ on: false, reason: 'off' });
    }
  });

  it('reads the stand-in ledger settings', () => {
    const config = on(simulated);
    expect(config).toMatchObject({
      canSign: true,
      ledger: 'simulated',
      realm: 'simulation',
      simUrl: 'http://127.0.0.1:31940',
      networkPassphrase: TESTNET_PASSPHRASE,
      collection: 'after-hours-pilot',
      issuer: issuer.publicKey(),
      originHost: '127.0.0.1:33023',
    });
    expect(config.rpcUrl).toBeUndefined();
    expect(config.issuerSecret).toBeUndefined();
  });

  it('refuses a stand-in that is not plain http on loopback, or has no usable name', () => {
    for (const url of [undefined, 'not a url', 'https://127.0.0.1:31940', 'http://ledger.example.test:31940', 'http://10.0.0.5:31940']) {
      expect(read({ ...simulated, PASS_NFT_SIM_URL: url })).toEqual(MISCONFIGURED);
    }
    for (const name of [undefined, 'ab', 'After-Hours', 'a'.repeat(41), CONTRACT]) {
      expect(read({ ...simulated, PASS_NFT_COLLECTION: name })).toEqual(MISCONFIGURED);
    }
  });

  it('reads the token of the stand-in when there is one, for the simulated ledger only, and never logs it', async () => {
    const tokenText = 'ab'.repeat(32);
    expect('simToken' in on(simulated)).toBe(false);
    for (const value of ['', '  ']) expect('simToken' in on({ ...simulated, PASS_NFT_SIM_TOKEN: value })).toBe(false);
    expect(on({ ...simulated, PASS_NFT_SIM_TOKEN: ` ${tokenText} ` }).simToken).toBe(tokenText);
    for (const env of [local, testnet]) expect('simToken' in on({ ...env, PASS_NFT_SIM_TOKEN: tokenText })).toBe(false);
    const { config, codes } = await problemsOf({ ...simulated, PASS_NFT_SIM_TOKEN: tokenText, PASS_NFT_COLLECTION: 'ab' });
    expect(config).toEqual(MISCONFIGURED);
    expect(codes).toEqual([{ code: 'collection' }]);
  });

  it('refuses a ledger kind that is not exactly one of the three words', () => {
    for (const env of [simulated, local, testnet]) {
      const kind = String(env.PASS_NFT_LEDGER);
      expect(on(env).ledger).toBe(kind);
      expect(ledgerKind(kind)).toBe(kind);
      // A list or an object turns into the word when it is used as a key or put into a text.
      const alike = [` ${kind}`, `${kind} `, kind.toUpperCase(), [kind], Object(kind), { toString: () => kind }];
      for (const value of [...alike, undefined, null, 1, '', 'mainnet', '__proto__', 'constructor']) {
        expect(ledgerKind(value)).toBeNull();
        expect(read({ ...env, PASS_NFT_LEDGER: value as string | undefined })).toEqual(MISCONFIGURED);
      }
    }
  });

  it('reads a local network, which must be loopback and not call itself Testnet', () => {
    expect(on(local)).toMatchObject({ canSign: true, ledger: 'local', realm: 'real', issuerSecret: issuer.secret() });
    for (const change of [
      { PASS_NFT_RPC_URL: 'https://rpc.example.test' },
      { PASS_NFT_RPC_URL: undefined },
      { PASS_NFT_NETWORK_PASSPHRASE: TESTNET_PASSPHRASE },
      { PASS_NFT_NETWORK_PASSPHRASE: undefined },
      { PASS_NFT_NETWORK_PASSPHRASE: 'Public Global Stellar Network ; September 2015' },
      { PASS_NFT_COLLECTION: 'after-hours-pilot' },
    ]) {
      expect(read({ ...local, ...change })).toEqual(MISCONFIGURED);
    }
  });

  it('refuses Testnet without an approval reference, with another passphrase, or over clear-text http', () => {
    // The driver checks the approval once more, so it is handed on; other ledgers never carry one.
    expect(on(testnet)).toMatchObject({ canSign: true, ledger: 'testnet', realm: 'real', testnetApproval: 'approval-reference' });
    expect(on({ ...local, PASS_NFT_TESTNET_APPROVAL: 'approval-reference' }).testnetApproval).toBeUndefined();
    for (const change of [
      { PASS_NFT_TESTNET_APPROVAL: undefined },
      { PASS_NFT_TESTNET_APPROVAL: '  ' },
      { PASS_NFT_NETWORK_PASSPHRASE: 'Standalone Network ; February 2017' },
      { PASS_NFT_RPC_URL: 'http://rpc.example.test' },
    ]) {
      expect(read({ ...testnet, ...change })).toEqual(MISCONFIGURED);
    }
  });

  it('accepts only a base URI the contract would accept', () => {
    // The rule of the constructor in contracts/novapass-keepsake/src/lib.rs, at both ends of every limit.
    for (const uri of [
      'https://a/',
      'https://a.example/',
      'https://a.example:1/',
      'https://a.example:65535/',
      'https://a.example:00080/',
      'https://a.example:8443/one/two/',
      'https://a.example/!"$>@~/',
      `https://a.example/${'x'.repeat(181)}/`,
    ]) {
      expect(on({ ...simulated, PASS_NFT_BASE_URI: uri }).baseUri).toBe(uri);
    }
    for (const uri of [
      undefined,
      'http://a.example/',
      'https://a.example',
      'https://a.example/one',
      'https:///',
      'https:///one/',
      'https://a b.example/',
      'https://user@a.example/',
      'https://-a.example/',
      'https://a.example:/',
      'https://a.example:0/',
      'https://a.example:65536/',
      'https://a.example:99999/',
      'https://a.example:000080/',
      'https://a.example:80:90/',
      'https://a.example/one?number=/',
      'https://a.example/one#/',
      'https://a.example/\u00e9/',
      `https://a.example/${'x'.repeat(182)}/`,
    ]) {
      expect(read({ ...simulated, PASS_NFT_BASE_URI: uri })).toEqual(MISCONFIGURED);
    }
  });

  it('reads the highest fee a mint may carry: 5 XLM unless set, a whole number up to 100 XLM', () => {
    expect(on(simulated).maxFeeStroops).toBe(50_000_000);
    for (const [value, stroops] of [
      ['1', 1],
      ['1000000000', 1_000_000_000],
    ] as const) {
      expect(on({ ...local, PASS_NFT_MAX_FEE_STROOPS: value }).maxFeeStroops).toBe(stroops);
    }
    for (const value of ['0', '-1', '1.5', '1e6', '5 XLM', '1000000001', '99999999999']) {
      expect(read({ ...local, PASS_NFT_MAX_FEE_STROOPS: value })).toEqual(MISCONFIGURED);
    }
  });

  it('reads what the round may still spend: no bound when unset or empty, else a whole number up to 100 XLM', async () => {
    for (const env of [simulated, local, testnet]) {
      for (const value of [undefined, '']) {
        expect('roundLeftStroops' in on({ ...env, PASS_NFT_ROUND_LEFT_STROOPS: value })).toBe(false);
      }
      for (const [value, stroops] of [
        ['1', 1],
        ['7654321', 7_654_321],
        ['1000000000', 1_000_000_000],
      ] as const) {
        expect(on({ ...env, PASS_NFT_ROUND_LEFT_STROOPS: value }).roundLeftStroops).toBe(stroops);
      }
      // Blanks alone are no empty setting: they must not take the bound away.
      for (const value of ['0', '-1', '1.5', '1e6', '5 XLM', 'nothing', ' ', '1000000001', '99999999999']) {
        expect(read({ ...env, PASS_NFT_ROUND_LEFT_STROOPS: value })).toEqual(MISCONFIGURED);
      }
    }
  });

  it.each(['0', '7654.321', '-7654321', 'about 7654321', '7654321000'])(
    'refuses %s as what the round may still spend by a code of its own, without repeating it',
    async (value) => {
      const { config, codes, written } = await problemsOf({ ...local, PASS_NFT_ROUND_LEFT_STROOPS: value });
      expect(config).toEqual(MISCONFIGURED);
      expect(codes).toEqual([{ code: 'round_left' }]);
      expect(written).not.toContain(value);
    }
  );

  it('reads how many transactions a request may reserve: 3 unless set, and exactly 1, 2 or 3', async () => {
    expect(on(simulated).maxAttempts).toBe(3);
    // An empty setting is one that is not there, as with the highest fee.
    expect(on({ ...simulated, PASS_NFT_MAX_ATTEMPTS: '' }).maxAttempts).toBe(3);
    for (const env of [simulated, local, testnet]) {
      for (const bound of [1, 2, 3]) expect(on({ ...env, PASS_NFT_MAX_ATTEMPTS: String(bound) }).maxAttempts).toBe(bound);
      for (const value of ['0', '4', '1.0', ' 1', '1 ', '1\n', '01', '+1', '-1', '11', '1e0', 'one', ' ']) {
        expect(read({ ...env, PASS_NFT_MAX_ATTEMPTS: value })).toEqual(MISCONFIGURED);
      }
    }
    const { config, codes } = await problemsOf({ ...simulated, PASS_NFT_MAX_ATTEMPTS: '4' });
    expect(config).toEqual(MISCONFIGURED);
    expect(codes).toEqual([{ code: 'max_attempts' }]);
  });

  it('needs an issuer address, a recorded picture hash and the address of the app', () => {
    for (const change of [
      { PASS_NFT_ISSUER: undefined },
      { PASS_NFT_ISSUER: CONTRACT },
      { PASS_NFT_ARTWORK_SHA256: undefined },
      { PASS_NFT_ARTWORK_SHA256: 'A'.repeat(64) },
      { APP_BASE_URL: undefined },
    ]) {
      expect(read({ ...simulated, ...change })).toEqual(MISCONFIGURED);
    }
  });

  /** Reads the settings with a fresh copy of config.ts, which logs each problem once per process. */
  async function problemsOf(env: Env): Promise<{ config: unknown; codes: unknown[]; written: string }> {
    vi.resetModules();
    const fresh = await import('../config.js');
    const log = await import('../../../log.js');
    const warn = vi.spyOn(log.logger, 'warn').mockImplementation(() => undefined);
    const config = fresh.nftConfig(env as NodeJS.ProcessEnv);
    return { config, codes: warn.mock.calls.map(([fields]) => fields), written: JSON.stringify(warn.mock.calls) };
  }

  it('refuses a setting that names the picture file, even the right one or an empty one', async () => {
    for (const file of ['public/pass-nft/after-hours-midnight-vinyl.png', 'package.json', '']) {
      const { config, codes } = await problemsOf({ ...simulated, PASS_NFT_ARTWORK_FILE: file });
      expect(config).toEqual(MISCONFIGURED);
      expect(codes).toEqual([{ code: 'artwork_file_setting' }]);
    }
  });

  it("refuses the stand-in's issuer on a real network: anyone can make its key", async () => {
    const phrase = 'NovaPass pilot stand-in issuer. Not a real account.';
    const standIn = Keypair.fromRawEd25519Seed(crypto.createHash('sha256').update(phrase).digest());
    const change: Env = { PASS_NFT_ISSUER: standIn.publicKey(), PASS_NFT_ISSUER_SECRET: standIn.secret() };
    for (const env of [local, testnet]) {
      const { config, codes } = await problemsOf({ ...env, ...change });
      expect(config).toEqual(MISCONFIGURED);
      expect(codes).toEqual([{ code: 'stand_in_issuer' }]);
      // Reading outcomes for it is refused as well.
      expect(workConfig({ ...env, ...change, PASS_NFT: '0', PASS_NFT_RECONCILE: '1' } as NodeJS.ProcessEnv)).toEqual(MISCONFIGURED);
    }
    expect(on({ ...simulated, PASS_NFT_ISSUER: standIn.publicKey() })).toMatchObject({ canSign: true, issuer: standIn.publicKey() });
  });

  it('keeps reading outcomes but signs nothing when a key is missing, unusable or shared', () => {
    const cases: Array<[Env, Env]> = [
      [simulated, { PASS_NFT_CHALLENGE_SECRET: undefined }],
      [simulated, { PASS_NFT_CHALLENGE_SECRET: 'unused' }],
      [simulated, { PASS_NFT_CHALLENGE_SECRET: issuer.secret() }],
      [simulated, { WEB_AUTH_SERVER_SECRET: challenge.secret() }],
      [simulated, { DISTRIBUTION_SECRET: challenge.secret() }],
      [simulated, { FUNDING_SECRET_KEY: challenge.secret() }],
      [simulated, { SPONSOR_SECRET: challenge.secret() }],
      [simulated, { FEE_SPONSOR_SECRET: challenge.secret() }],
      [simulated, { SPONSOR_SECRET: issuer.secret() }],
      [simulated, { FEE_SPONSOR_SECRET: issuer.secret() }],
      [simulated, { DISTRIBUTION_SECRET: issuer.secret() }],
      [simulated, { FUNDING_SECRET_KEY: issuer.secret() }],
      [simulated, { WEB_AUTH_SERVER_SECRET: issuer.secret() }],
      [local, { PASS_NFT_ISSUER_SECRET: undefined }],
      [local, { PASS_NFT_ISSUER_SECRET: 'unused' }],
      [local, { PASS_NFT_ISSUER_SECRET: other.secret() }],
    ];
    for (const [base, change] of cases) {
      const config = on({ ...base, ...change });
      expect(config.canSign).toBe(false);
      expect(config.challengeSecret).toBeUndefined();
      expect(config.issuerSecret).toBeUndefined();
    }
  });

  it('ignores placeholder values and separate keys of the rest of the app', () => {
    expect(on({ ...local, DISTRIBUTION_SECRET: 'unused', FUNDING_SECRET_KEY: '', WEB_AUTH_SERVER_SECRET: other.secret() }).canSign).toBe(true);
  });

  it('never looks at the general network settings', () => {
    const general = { SOROBAN_RPC_URL: 'https://elsewhere.example', HORIZON_URL: 'https://elsewhere.example', NETWORK_PASSPHRASE: 'x' };
    expect(read({ ...local, ...general })).toEqual(read(local));
  });

  describe('what the worker runs with', () => {
    const work = (env: Env) => workConfig(env as NodeJS.ProcessEnv);
    const reconcile: Env = { ...local, PASS_NFT: '0', PASS_NFT_RECONCILE: '1' };

    it('is the feature itself while that is on, whatever the reconcile setting says', () => {
      for (const env of [simulated, local, testnet, { ...local, PASS_NFT_CHALLENGE_SECRET: undefined }]) {
        for (const setting of [undefined, '0', '1']) {
          expect(work({ ...env, PASS_NFT_RECONCILE: setting })).toEqual(read(env));
        }
      }
    });

    it('is off when both are off, and a broken configuration stays broken', () => {
      for (const setting of [undefined, '', '0', 'true']) {
        expect(work({ ...reconcile, PASS_NFT_RECONCILE: setting })).toEqual({ on: false, reason: 'off' });
      }
      expect(work({ ...reconcile, PASS_NFT_COLLECTION: 'wrong' })).toEqual(MISCONFIGURED);
      expect(work({ ...reconcile, PASS_NFT: '1', PASS_NFT_COLLECTION: 'wrong' })).toEqual(MISCONFIGURED);
      expect(work({ ...testnet, PASS_NFT: '0', PASS_NFT_RECONCILE: '1', PASS_NFT_TESTNET_APPROVAL: undefined })).toEqual(MISCONFIGURED);
    });

    it('in reconcile mode has the same settings, but never a key and never the right to sign', () => {
      expect(work(reconcile)).toEqual({ ...on(local), canSign: false, challengeSecret: undefined, issuerSecret: undefined });
      expect(JSON.stringify(work(reconcile))).not.toContain(challenge.secret());
      expect(JSON.stringify(work(reconcile))).not.toContain(issuer.secret());
      // The feature itself stays off: no route, no new request.
      expect(read(reconcile)).toEqual({ on: false, reason: 'off' });
    });

    it('in reconcile mode carries the bound on transactions, and refuses the same values', () => {
      expect(work(reconcile)).toMatchObject({ on: true, canSign: false, maxAttempts: 3 });
      for (const bound of [1, 2, 3]) {
        expect(work({ ...reconcile, PASS_NFT_MAX_ATTEMPTS: String(bound) })).toMatchObject({ canSign: false, maxAttempts: bound });
      }
      for (const value of ['0', '4', ' 1']) {
        expect(work({ ...reconcile, PASS_NFT_MAX_ATTEMPTS: value })).toEqual(MISCONFIGURED);
      }
    });

    it('in reconcile mode needs no key and reports none as missing', async () => {
      // A fresh copy: each problem is logged once per process, and other cases have logged these already.
      vi.resetModules();
      const fresh = await import('../config.js');
      const log = await import('../../../log.js');
      const warn = vi.spyOn(log.logger, 'warn').mockImplementation(() => undefined);
      const keyless = { ...local, PASS_NFT_CHALLENGE_SECRET: undefined, PASS_NFT_ISSUER_SECRET: undefined };
      const env = { ...keyless, PASS_NFT: '0', PASS_NFT_RECONCILE: '1' } as NodeJS.ProcessEnv;
      expect(fresh.workConfig(env)).toEqual(work(reconcile));
      expect(warn).not.toHaveBeenCalled();
      // The same keys missing while the feature is on are reported.
      fresh.workConfig({ ...env, PASS_NFT: '1' });
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });

  it('logs each problem once, by code and without any value', async () => {
    vi.resetModules();
    const fresh = await import('../config.js');
    const log = await import('../../../log.js');
    const warn = vi.spyOn(log.logger, 'warn').mockImplementation(() => undefined);
    const env = { ...local, WEB_AUTH_SERVER_SECRET: challenge.secret() } as NodeJS.ProcessEnv;
    fresh.nftConfig(env);
    fresh.nftConfig(env);
    fresh.nftConfig({ ...env, PASS_NFT_COLLECTION: 'wrong' });
    expect(warn.mock.calls.map(([fields]) => fields)).toEqual([{ code: 'challenge_key_shared' }, { code: 'collection' }]);
    const written = JSON.stringify(warn.mock.calls);
    for (const value of Object.values(env)) if (value && value.length > 20) expect(written).not.toContain(value);
  });
});
