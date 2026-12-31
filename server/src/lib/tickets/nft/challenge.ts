/**
 * Proof that the guest controls the wallet the keepsake would go to.
 *
 * The server hands out a Stellar transaction that no ledger can accept
 * (sequence number 0) with three "manage data" lines, signed by a key used for
 * nothing else. The wallet adds its own signature. Only the transaction's hash
 * is stored, with the admission, session, deployment and destination it was
 * made for, and it works once within five minutes.
 *
 * It cannot pass for a sign-in: sep10.ts accepts only its own key's signature,
 * this file accepts only the challenge key's, and config.ts refuses to sign
 * when the two keys are equal. There is no fallback key: without the setting
 * nothing can be signed or checked.
 *
 * Checking has two halves on purpose. readChallenge looks only at the signed
 * bytes; checkStoredChallenge then looks at the stored record. Between them the
 * caller answers a request that already exists, so that a lost reply is never
 * met with "already used". What was found then is not what decides: account
 * checks, ledger reads and lock waits follow, so consume() locks the stored
 * record, takes the time once it holds that lock, and only then asks for "unused"
 * and "not expired" again, in the write that uses the challenge up.
 *
 * Time bounds and expiry use real time, never the business clock.
 */
import crypto from 'node:crypto';
import { Account, FeeBumpTransaction, Keypair, Operation, StrKey, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import { TicketRefused, type Db } from '../core.js';
import type { NftConfigOn } from './config.js';

export const CHALLENGE_SECONDS = 300;
export const LINE_NAMES = { wallet: 'NovaPass keepsake', origin: 'novapass_origin', purpose: 'novapass_purpose' } as const;
export const PURPOSE = 'Prove wallet control for a NovaPass keepsake NFT. No payment.';
/** 48 random bytes in base64. */
const NONCE = /^[A-Za-z0-9+/]{64}$/;
/** A challenge is under 1 KB; anything much longer is not one. */
const MAX_XDR_CHARS = 8_192;

const CHALLENGE_INVALID = () =>
  new TicketRefused(401, 'challenge_invalid', 'This wallet confirmation does not belong to this keepsake. Please start again.');
export const CHALLENGE_EXPIRED = () =>
  new TicketRefused(401, 'challenge_expired', 'The wallet confirmation took too long. Please start again.');
export const CHALLENGE_USED = () =>
  new TicketRefused(401, 'challenge_used', 'This wallet confirmation was already used. Please start again.');
/** The one request of this keepsake is for another wallet. The answer names that wallet shortened, and nothing else of the request. */
export const DESTINATION_CONFLICT = () =>
  new TicketRefused(409, 'destination_conflict', 'This keepsake already has a request for another wallet. It cannot be changed.');
const WRONG_SIGNER = () =>
  new TicketRefused(401, 'wrong_signer', 'The confirmation was not signed by the wallet you chose. Please choose your wallet again.');
const BAD_DESTINATION = () =>
  new TicketRefused(400, 'validation_failed', 'Choose an ordinary Stellar wallet. Its address starts with G.');

/** What one challenge is bound to. */
export interface ChallengeBinding {
  admissionId: string;
  /** The TicketSession's id, not its token. */
  sessionId: string;
  deploymentId: string;
  destination: string;
}

export interface StoredChallenge extends ChallengeBinding {
  id: string;
  expiresAt: Date;
  usedAt: Date | null;
}

/** Where challenges are kept. Passed in, so the protocol can be tested without a database. */
export interface ChallengeStore {
  /** The wallet of this admission's one request on this kind of ledger, or null when there is no request. */
  requestedWallet(admissionId: string, realm: NftConfigOn['realm']): Promise<string | null>;
  /** Removes this admission's challenges that were never used or have expired. */
  dropOlder(admissionId: string, at: Date): Promise<void>;
  add(challenge: ChallengeBinding & { txHash: string; expiresAt: Date }): Promise<void>;
  find(txHash: string): Promise<StoredChallenge | null>;
  /**
   * Uses it up, only while it is unused and not expired at a time taken after
   * its record is locked. Anything but 'ok' changed nothing. The database store
   * needs a transaction's client for this: without one the lock ends at once.
   */
  consume(challengeId: string): Promise<'ok' | 'used' | 'expired'>;
}

/** The store of the running server; give it a transaction's client to join that transaction. */
export function databaseChallenges(db: Db): ChallengeStore {
  return {
    async requestedWallet(admissionId, realm) {
      const row = await db.ticketNftMint.findUnique({
        where: { admissionId_realm: { admissionId, realm } },
        select: { destination: true },
      });
      return row?.destination ?? null;
    },
    async dropOlder(admissionId, at) {
      await db.ticketNftChallenge.deleteMany({ where: { admissionId, OR: [{ usedAt: null }, { expiresAt: { lt: at } }] } });
    },
    async add(challenge) {
      await db.ticketNftChallenge.create({ data: challenge });
    },
    find(txHash) {
      return db.ticketNftChallenge.findUnique({ where: { txHash } });
    },
    async consume(challengeId) {
      // Whoever holds this row is waited for here. The write below then waits for nobody.
      await db.$queryRaw`SELECT "id" FROM "TicketNftChallenge" WHERE "id" = ${challengeId} FOR UPDATE`;
      // Taken after that wait, never before it: the challenge can run out while the lock is awaited.
      const at = new Date();
      const { count } = await db.ticketNftChallenge.updateMany({
        where: { id: challengeId, usedAt: null, expiresAt: { gte: at } },
        data: { usedAt: at },
      });
      if (count === 1) return 'ok';
      const left = await db.ticketNftChallenge.findUnique({ where: { id: challengeId }, select: { usedAt: true } });
      // Still unused: only its time can have refused it. Gone: a newer challenge replaced it, so it is spent.
      return left && left.usedAt === null ? 'expired' : 'used';
    },
  };
}

function challengeKey(config: NftConfigOn): Keypair {
  if (!config.canSign || !config.challengeSecret) {
    throw new TicketRefused(409, 'nft_unavailable', 'Save as NFT is not available right now.');
  }
  return Keypair.fromSecret(config.challengeSecret);
}

/** An ordinary account key: not a contract, not a multiplexed address, and not one of the server's own two keys. */
const isGuestWallet = (address: string, key: Keypair, config: NftConfigOn): boolean =>
  StrKey.isValidEd25519PublicKey(address) && address !== key.publicKey() && address !== config.issuer;

export interface IssuedChallenge {
  xdr: string;
  networkPassphrase: string;
  expiresAt: string;
}

/**
 * A new challenge for one destination. The caller holds the guest's live
 * session (its id) and a positive eligibility answer, passed in as `eligible`.
 */
export async function issueChallenge(
  store: ChallengeStore,
  config: NftConfigOn,
  eligible: { ok: true; admissionId: string; deployment: { id: string } },
  sessionId: string,
  destination: string,
  at: Date = new Date()
): Promise<IssuedChallenge> {
  const key = challengeKey(config);
  if (!isGuestWallet(destination, key, config)) throw BAD_DESTINATION();
  const { admissionId, deployment } = eligible;
  const requested = await store.requestedWallet(admissionId, config.realm);
  if (requested !== null) {
    if (requested !== destination) throw DESTINATION_CONFLICT();
    throw new TicketRefused(409, 'nft_unavailable', 'This keepsake already has a request.');
  }

  const minTime = Math.floor(at.getTime() / 1000);
  const maxTime = minTime + CHALLENGE_SECONDS;
  const source = key.publicKey();
  // The builder adds one to the account's sequence number: -1 gives a transaction with sequence 0.
  const tx = new TransactionBuilder(new Account(source, '-1'), {
    fee: '100',
    networkPassphrase: config.networkPassphrase,
    timebounds: { minTime, maxTime },
  })
    .addOperation(
      Operation.manageData({ source: destination, name: LINE_NAMES.wallet, value: crypto.randomBytes(48).toString('base64') })
    )
    .addOperation(Operation.manageData({ source, name: LINE_NAMES.origin, value: config.originHost }))
    .addOperation(Operation.manageData({ source, name: LINE_NAMES.purpose, value: PURPOSE }))
    .build();
  tx.sign(key);

  const expiresAt = new Date(maxTime * 1000);
  await store.dropOlder(admissionId, at);
  await store.add({
    admissionId,
    sessionId,
    deploymentId: deployment.id,
    destination,
    txHash: tx.hash().toString('hex'),
    expiresAt,
  });
  return { xdr: tx.toXDR(), networkPassphrase: config.networkPassphrase, expiresAt: expiresAt.toISOString() };
}

function parse(signedXdr: string, networkPassphrase: string): Transaction {
  let tx: Transaction | FeeBumpTransaction;
  try {
    if (signedXdr.length > MAX_XDR_CHARS) throw CHALLENGE_INVALID();
    tx = TransactionBuilder.fromXDR(signedXdr, networkPassphrase);
  } catch {
    throw CHALLENGE_INVALID();
  }
  if (tx instanceof FeeBumpTransaction) throw CHALLENGE_INVALID();
  return tx;
}

/** A "manage data" line as { source, name, value }, or null for anything else. */
function dataLine(operation: Operation | undefined): { source?: string; name: string; value: string } | null {
  if (!operation || operation.type !== 'manageData' || !operation.value) return null;
  return { source: operation.source, name: operation.name, value: operation.value.toString('latin1') };
}

function signedBy(publicKey: string, hash: Buffer, signature: Buffer): boolean {
  try {
    return Keypair.fromPublicKey(publicKey).verify(hash, signature);
  } catch {
    // A malformed signature is not a signature.
    return false;
  }
}

/**
 * Step one: everything the signed bytes alone can show. Says nothing about
 * whether the challenge was stored, used or has expired.
 */
export function readChallenge(config: NftConfigOn, signedXdr: string): { destination: string; txHash: string } {
  const key = challengeKey(config);
  const server = key.publicKey();
  const tx = parse(signedXdr, config.networkPassphrase);

  const bounds = tx.timeBounds;
  const bounded = bounds !== undefined && Number(bounds.maxTime) - Number(bounds.minTime) === CHALLENGE_SECONDS;
  if (tx.source !== server || tx.sequence !== '0' || tx.memo.type !== 'none' || !bounded || tx.operations.length !== 3) {
    throw CHALLENGE_INVALID();
  }
  const [wallet, origin, purpose] = tx.operations.map(dataLine);
  if (
    !wallet?.source ||
    wallet.name !== LINE_NAMES.wallet ||
    !NONCE.test(wallet.value) ||
    !isGuestWallet(wallet.source, key, config) ||
    origin?.source !== server ||
    origin.name !== LINE_NAMES.origin ||
    origin.value !== config.originHost ||
    purpose?.source !== server ||
    purpose.name !== LINE_NAMES.purpose ||
    purpose.value !== PURPOSE
  ) {
    throw CHALLENGE_INVALID();
  }

  // Exactly two signatures: the challenge key's and the destination's own.
  const hash = tx.hash();
  const signatures = tx.signatures.map((entry) => entry.signature());
  const ours = signatures.findIndex((signature) => signedBy(server, hash, signature));
  if (ours === -1 || signatures.length > 2) throw CHALLENGE_INVALID();
  const theirs = signatures.find((_, index) => index !== ours);
  if (!theirs || !signedBy(wallet.source, hash, theirs)) throw WRONG_SIGNER();
  return { destination: wallet.source, txHash: hash.toString('hex') };
}

/** Step two: it is a stored challenge of exactly this admission, session, deployment and destination, unexpired and unused. */
export async function checkStoredChallenge(
  store: ChallengeStore,
  txHash: string,
  expected: ChallengeBinding,
  at: Date = new Date()
): Promise<{ challengeId: string }> {
  const stored = await store.find(txHash);
  if (
    !stored ||
    stored.admissionId !== expected.admissionId ||
    stored.sessionId !== expected.sessionId ||
    stored.deploymentId !== expected.deploymentId ||
    stored.destination !== expected.destination
  ) {
    throw CHALLENGE_INVALID();
  }
  if (stored.usedAt) throw CHALLENGE_USED();
  if (at.getTime() > stored.expiresAt.getTime()) throw CHALLENGE_EXPIRED();
  return { challengeId: stored.id };
}
