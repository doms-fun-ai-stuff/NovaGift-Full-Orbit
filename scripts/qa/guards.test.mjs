import test from 'node:test';
import assert from 'node:assert/strict';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { guard, localUrl, configure, onlyScenario, wallets, dockerEnv } from './fixture.mjs';
import { checkIntent, checkTrustline, stroops } from './network.mjs';

test('explicit Testnet flag, simulation by default', () => {
  assert.equal(guard([], {}), false);
  assert.equal(guard(['--testnet'], {}), true);
  assert.throws(() => guard(['--mainnet'], {}));
  assert.throws(() => guard(['--testnet'], { NODE_ENV: 'production' }));
  assert.throws(() => guard(['--testnet'], { NETWORK_PASSPHRASE: Networks.PUBLIC }));
  assert.throws(() => guard(['--testnet'], { HORIZON_URL: 'https://horizon.stellar.org' }));
});

test('--only usdc runs the USDC scenario alone, in either mode', () => {
  assert.equal(guard(['--only', 'usdc'], {}), false);
  assert.equal(guard(['--testnet', '--only', 'usdc'], {}), true);
  assert.equal(onlyScenario(['--testnet', '--only', 'usdc']), 'usdc');
  assert.equal(onlyScenario(['--testnet']), null);
  assert.throws(() => onlyScenario(['--only', 'everything']));
  assert.throws(() => guard(['--only', 'usdc', '--mainnet'], {}));
});

test('--only reservation runs the reservation scenario alone, on the simulated ledger only', () => {
  assert.equal(guard(['--only', 'reservation'], {}), false);
  assert.equal(onlyScenario(['--only', 'reservation']), 'reservation');
  assert.throws(() => onlyScenario(['--testnet', '--only', 'reservation']), /simulated ledger only/);
  assert.throws(() => onlyScenario(['--only', 'reservation', '--testnet']), /simulated ledger only/);
  assert.throws(() => onlyScenario(['--only']));
});

test('reject remote, shared, or connection-option overrides', () => {
  assert.equal(localUrl('postgresql://localhost:5432/novagift_qa').hostname, 'localhost');
  for (const url of [
    'postgres://localhost/postgres',
    'postgres://remote.invalid/novagift_qa',
    'postgres://127.0.0.1/novagift_qa?schema=public',
    'postgres://localhost/novagift_qa?host=remote.invalid',
    'postgres://localhost@remote.invalid/novagift_qa',
    'https://localhost/novagift_qa',
  ])
    assert.throws(() => localUrl(url));
});

test('exact stroops, including the smallest unit', () => {
  assert.equal(stroops('0.0000001'), 1n);
  assert.equal(stroops('3.0000000'), 30000000n);
  for (const value of ['-1', '2e4', '0.12345678', '3x']) assert.throws(() => stroops(value));
});

test('transaction guard rejects wrong amount, destination, network and extra operations', () => {
  const from = Keypair.random().publicKey(),
    to = Keypair.random().publicKey();
  const build = (networkPassphrase, extra = false) => {
    const op = Operation.payment({ destination: to, amount: '3', asset: Asset.native() });
    const b = new TransactionBuilder(new Account(from, '10'), { fee: '100', networkPassphrase }).addOperation(
      op,
    );
    if (extra) b.addOperation(op);
    return b.setTimeout(180).build();
  };
  const tx = build(Networks.TESTNET);
  checkIntent(tx, from, to, '3', 'payment');
  assert.throws(() => checkIntent(tx, from, to, '4', 'payment'));
  assert.throws(() => checkIntent(tx, from, from, '3', 'payment'));
  assert.throws(() => checkIntent(build(Networks.PUBLIC), from, to, '3', 'payment'));
  assert.throws(() => checkIntent(build(Networks.TESTNET, true), from, to, '3', 'payment'));
});

test('production Claim Pass helper does not report success without a mail provider', async () => {
  const { pool, auth } = wallets();
  configure(pool, auth, false);
  Object.assign(process.env, { NODE_ENV: 'production', DATABASE_URL: 'unused', RESEND_API_KEY: '' });
  const { sendEmail } = await import('../../server/src/lib/email.ts');
  await assert.rejects(
    sendEmail({ to: 'pass@example.invalid', subject: 'QA', html: '<p>QA</p>' }),
    /not configured/,
  );
});

test('the trustline check takes the recipient\'s own change-trust for the pinned USDC and nothing else', () => {
  const recipient = Keypair.random();
  const issuer = Keypair.random().publicKey();
  const before = process.env.USDC_ISSUER;
  process.env.USDC_ISSUER = issuer;
  try {
    const build = ({ line = new Asset('USDC', issuer), fee = '100', signer = recipient, extra = false, network = Networks.TESTNET } = {}) => {
      const b = new TransactionBuilder(new Account(recipient.publicKey(), '10'), { fee, networkPassphrase: network }).addOperation(
        Operation.changeTrust({ asset: line }),
      );
      if (extra) b.addOperation(Operation.payment({ destination: issuer, amount: '1', asset: Asset.native() }));
      const tx = b.setTimeout(60).build();
      tx.sign(signer);
      return TransactionBuilder.fromXDR(tx.toXDR(), network);
    };
    checkTrustline(build(), recipient.publicKey());
    assert.throws(() => checkTrustline(build({ line: new Asset('USDC', Keypair.random().publicKey()) }), recipient.publicKey())); // another issuer
    assert.throws(() => checkTrustline(build({ line: new Asset('USDX', issuer) }), recipient.publicKey())); // another asset
    assert.throws(() => checkTrustline(build({ fee: '101' }), recipient.publicKey())); // another fee
    assert.throws(() => checkTrustline(build({ extra: true }), recipient.publicKey())); // a second operation
    assert.throws(() => checkTrustline(build({ signer: Keypair.random() }), recipient.publicKey())); // someone else's signature
    assert.throws(() => checkTrustline(build({ network: Networks.PUBLIC }), recipient.publicKey())); // another network
    assert.throws(() => checkTrustline(build(), Keypair.random().publicKey())); // another account
  } finally {
    if (before === undefined) delete process.env.USDC_ISSUER;
    else process.env.USDC_ISSUER = before;
  }
});

test('a docker client is given where to find the engine and never a secret', () => {
  const from = { PATH: '/usr/bin', HOME: '/home/qa', DOCKER_HOST: 'unix:///var/run/docker.sock', DISTRIBUTION_SECRET: 'S-not-passed', WEB_AUTH_SERVER_SECRET: 'S-not-passed', JWT_SECRET: 'x', DATABASE_URL: 'postgresql://x' };
  assert.deepEqual(dockerEnv({}, from), { PATH: '/usr/bin', HOME: '/home/qa', DOCKER_HOST: 'unix:///var/run/docker.sock' });
  assert.deepEqual(dockerEnv({ POSTGRES_PASSWORD: 'p' }, { PATH: '/bin' }), { PATH: '/bin', POSTGRES_PASSWORD: 'p' });
});
