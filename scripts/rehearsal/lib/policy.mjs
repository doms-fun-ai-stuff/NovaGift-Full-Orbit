// What the transaction runner will sign. checkTransaction() looks at the
// transaction decoded from the exact envelope about to be signed (never at the
// request that produced it) and throws a Refused error naming the first rule it
// breaks. Every rule is here and nowhere else.
import { FeeBumpTransaction, Networks } from '@stellar/stellar-sdk';
import { TESTNET_PASSPHRASE } from '../../rig/lib/config.mjs';
import { toStroops, xlm } from '../../rig/lib/horizon.mjs';
import { isLoopbackHost } from '../../rig/lib/safety.mjs';

export const STANDALONE_PASSPHRASE = 'Standalone Network ; February 2017';
export const TESTNET_HORIZON_HOST = 'horizon-testnet.stellar.org';

/** Testnet mode: Testnet only. Sim mode: whatever the local simulator was started with (the rig uses Testnet's). */
export const ALLOWED_PASSPHRASES = Object.freeze({
  testnet: Object.freeze([TESTNET_PASSPHRASE]),
  sim: Object.freeze([TESTNET_PASSPHRASE, STANDALONE_PASSPHRASE]),
});

/** The only amounts the runner moves: 1 XLM (round trip, smallest gift), 2 XLM (a new account that can pay its own fees), 3 XLM (a Volunteer Night gift). */
export const ALLOWED_AMOUNTS = Object.freeze([xlm(1), xlm(2), xlm(3)]);
export const MAX_FEE_STROOPS = 10_000n;
export const MAX_RUN_TOTAL_STROOPS = xlm(40);
/** A signed transaction must expire soon, so a lost one is provably dead within minutes. */
export const MAX_VALIDITY_SECONDS = 300;

/** The distribution account's sequence belongs to the payout worker; webAuth has no account. */
export const NEVER_SIGN_FOR = Object.freeze(['distribution', 'webAuth']);
/** webAuth has no account; guest B must stay without one until NovaGift's payout creates it. */
export const NEVER_PAY_TO = Object.freeze(['webAuth', 'guestB']);

export class Refused extends Error {
  constructor(code, message) {
    super(`refused (${code}): ${message}`);
    this.code = code;
  }
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
};

/** The mode, passphrase and Horizon must agree: sim talks to loopback, Testnet to Testnet's Horizon. */
export function checkNetwork({ mode, networkPassphrase, horizonUrl }) {
  if (networkPassphrase === Networks.PUBLIC) throw new Refused('network', 'that is the public network passphrase');
  const allowed = ALLOWED_PASSPHRASES[mode];
  if (!allowed) throw new Refused('network', `unknown mode ${mode}`);
  if (!allowed.includes(networkPassphrase)) throw new Refused('network', `the passphrase is not allowed in ${mode} mode`);
  const host = hostOf(horizonUrl);
  if (mode === 'sim' && !isLoopbackHost(host)) throw new Refused('network', `sim mode needs a loopback Horizon, not ${host}`);
  if (mode === 'testnet' && host !== TESTNET_HORIZON_HOST) throw new Refused('network', `testnet mode needs ${TESTNET_HORIZON_HOST}, not ${host}`);
}

/** The amount an operation moves, in stroops. */
function operationAmount(op) {
  return toStroops(op.type === 'payment' ? op.amount : op.startingBalance);
}

/**
 * ctx: { mode, networkPassphrase, horizonUrl, roleOf: (publicKey) => role | undefined,
 *        committedStroops: bigint, nowSeconds: number }
 * Returns { source, destination, sourceRole, destinationRole, operation, amountStroops, feeStroops }.
 */
export function checkTransaction(tx, ctx) {
  checkNetwork(ctx);
  if (tx.networkPassphrase !== ctx.networkPassphrase) throw new Refused('network', 'the envelope was decoded under another passphrase');
  if (tx instanceof FeeBumpTransaction) throw new Refused('fee-bump', 'fee-bump transactions are not signed');
  if (tx.operations.length !== 1) throw new Refused('operation-count', `exactly one operation is allowed, not ${tx.operations.length}`);
  const [op] = tx.operations;
  if (op.type !== 'payment' && op.type !== 'createAccount') throw new Refused('operation-type', `${op.type} is not a payment or an account creation`);
  if (op.source && op.source !== tx.source) throw new Refused('operation-source', 'the operation has its own source account');
  if (op.type === 'payment' && !op.asset.isNative()) throw new Refused('asset', 'only native XLM payments are signed');

  const sourceRole = ctx.roleOf(tx.source);
  if (!sourceRole) throw new Refused('source', `source ${tx.source} is not in this run's wallet set`);
  if (NEVER_SIGN_FOR.includes(sourceRole)) throw new Refused('source-role', `the runner never signs for ${sourceRole}`);
  const destinationRole = ctx.roleOf(op.destination);
  if (!destinationRole) throw new Refused('destination', `destination ${op.destination} is not in this run's wallet set`);
  if (NEVER_PAY_TO.includes(destinationRole)) throw new Refused('destination-role', `the runner never pays ${destinationRole}`);
  if (op.destination === tx.source) throw new Refused('destination', 'source and destination are the same account');

  const amountStroops = operationAmount(op);
  if (!ALLOWED_AMOUNTS.includes(amountStroops)) throw new Refused('amount', `${amountStroops} stroops is not one of the allowed amounts`);
  const feeStroops = BigInt(tx.fee);
  if (feeStroops > MAX_FEE_STROOPS) throw new Refused('fee', `fee ${feeStroops} is above ${MAX_FEE_STROOPS} stroops`);

  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  if (!maxTime) throw new Refused('time-bounds', 'the transaction never expires');
  if (maxTime - ctx.nowSeconds > MAX_VALIDITY_SECONDS) throw new Refused('time-bounds', `it stays valid more than ${MAX_VALIDITY_SECONDS}s`);
  if (tx.memo && !['none', 'text'].includes(tx.memo.type)) throw new Refused('memo', `memo type ${tx.memo.type} is not allowed`);

  const total = BigInt(ctx.committedStroops ?? 0n) + amountStroops;
  if (total > MAX_RUN_TOTAL_STROOPS) throw new Refused('over-commitment', `the run would commit ${total} stroops, above ${MAX_RUN_TOTAL_STROOPS}`);

  return {
    source: tx.source,
    destination: op.destination,
    sourceRole,
    destinationRole,
    operation: op.type === 'payment' ? 'payment' : 'create_account',
    amountStroops,
    feeStroops,
    sequence: tx.sequence,
    maxTime,
  };
}
