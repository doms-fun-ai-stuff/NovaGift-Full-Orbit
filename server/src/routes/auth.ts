import { identityLimit } from '../lib/identity-retry.js';
import { Router, Request, Response } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { randomBytes } from "crypto";
import { z } from "zod";
import { StrKey, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { getServerAccountId, issueChallenge, verifySignedChallenge } from "../lib/sep10.js";
import { verifiedNamesEnabled } from "../lib/verified-names-enabled.js";
import { checkSigner } from "../lib/identity-signer.js";
import { mintSession } from "../lib/jwt.js";
import { prisma } from "../db/client.js";

/**
 * SEP-10 wallet sign-in: the server issues a challenge transaction, the wallet
 * signs it, and a valid signed challenge buys a session token.
 *
 * Every failure a user can cause answers 4xx with { error, message }: error is
 * a stable code for programs, message a sentence a person can read. Only a
 * fault on the server answers 500.
 */

const r = Router();
const CHALLENGE_SECONDS = 300;
// Clocks on phones drift; a challenge is accepted this long before its start and after its end.
const CLOCK_GRACE_SECONDS = 60;

class SignInError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const fail = (res: Response, status: number, error: string, message: string) => res.status(status).json({ error, message });
const SERVER_ACCOUNT_MESSAGE = "This is NovaGift's own sign-in account, not a wallet. Sign in with your own wallet.";

const ChallengeBody = z.object({ account: z.string().trim() });
const VerifyBody = z.object({ signedXDR: z.string().trim().min(1) });

r.post("/sep10/challenge", (req: Request, res: Response) => {
  const parsed = ChallengeBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, "bad_request", "Send the wallet's public key as account.");
  const { account } = parsed.data;
  if (!StrKey.isValidEd25519PublicKey(account)) {
    return fail(res, 400, "invalid_account", "account must be a Stellar public key: 56 characters starting with G.");
  }
  // The server signs every challenge, so a challenge naming its own account would need no wallet at all.
  if (account === getServerAccountId()) return fail(res, 400, "server_account", SERVER_ACCOUNT_MESSAGE);
  try {
    res.json(issueChallenge({ account, nonce: randomBytes(16).toString("hex"), timeoutSec: CHALLENGE_SECONDS }));
  } catch (error) {
    console.error("Challenge error:", error instanceof Error ? error.message : String(error));
    fail(res, 500, "challenge_failed", "The server could not create a sign-in challenge. Try again shortly.");
  }
});

// Valid signed challenges consumed before the ledger read (including refusals), kept until they expire: each one signs in once.
// The UsedChallenge table is the record every API process shares and a restart keeps; this map
// only answers a repeat to the same process without a database round trip.
const usedChallenges = new Map<string, number>();

const challengeUsed = () =>
  new SignInError(401, "challenge_used", "This sign-in request was already used. Start signing in again.");

/**
 * Records the challenge as used in the database. False when a request to any API process,
 * before or after a restart, used it first (the hash is the primary key).
 */
async function markUsed(hash: string, expiresAt: number, nowSeconds: number): Promise<boolean> {
  // A row whose challenge is past every window can never match a valid request again.
  await prisma.usedChallenge.deleteMany({ where: { expiresAt: { lt: new Date(nowSeconds * 1000) } } });
  try {
    await prisma.usedChallenge.create({ data: { hash, expiresAt: new Date((expiresAt + CLOCK_GRACE_SECONDS) * 1000) } });
    return true;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "P2002") return false;
    throw error;
  }
}

function forgetExpired(nowSeconds: number): void {
  for (const [hash, expiresAt] of usedChallenges) {
    if (expiresAt + CLOCK_GRACE_SECONDS < nowSeconds) usedChallenges.delete(hash);
  }
}

/** Decodes the signed challenge; anything that is not a plain transaction for this network is malformed. */
function decode(signedXDR: string): Transaction {
  let tx: unknown;
  try {
    tx = TransactionBuilder.fromXDR(signedXDR, process.env.NETWORK_PASSPHRASE ?? "");
  } catch {
    throw new SignInError(400, "malformed_challenge", "The signed challenge could not be read. Start signing in again.");
  }
  if (!(tx instanceof Transaction)) {
    throw new SignInError(400, "malformed_challenge", "The signed challenge is not a sign-in challenge. Start signing in again.");
  }
  return tx;
}

/** Why sep10.ts refused, in words. */
function signatureFailure(error: unknown): SignInError {
  const code = error instanceof Error ? error.message : "";
  switch (code) {
    case "client_sig_missing":
      return new SignInError(401, "wrong_signer", "The challenge was not signed by the wallet that asked to sign in. Sign with that wallet.");
    case "server_sig_missing":
      return new SignInError(401, "not_issued_here", "This challenge was not issued by this server, or it was changed after it was issued.");
    case "server_account":
      return new SignInError(400, "server_account", SERVER_ACCOUNT_MESSAGE);
    case "challenge_has_memo":
    case "bad_challenge":
    case "bad_client":
      return new SignInError(400, "malformed_challenge", "The signed challenge is not a valid sign-in challenge. Start signing in again.");
    default:
      return new SignInError(400, "malformed_challenge", "The signed challenge could not be checked. Start signing in again.");
  }
}

function checkWindow(tx: Transaction, nowSeconds: number): number {
  const minTime = Number(tx.timeBounds?.minTime ?? 0);
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  if (!maxTime) throw new SignInError(400, "malformed_challenge", "The signed challenge has no expiry. Start signing in again.");
  if (nowSeconds > maxTime + CLOCK_GRACE_SECONDS) {
    throw new SignInError(401, "challenge_expired", "This sign-in request expired. Start signing in again.");
  }
  if (nowSeconds + CLOCK_GRACE_SECONDS < minTime) {
    throw new SignInError(401, "challenge_not_yet_valid", "This sign-in request is not valid yet. Check your device's clock and try again.");
  }
  return maxTime;
}

// Limit verified signatures by wallet, so neighbours behind a shared gateway
// can still sign in. The reader separately limits starts by source IP.
const verifyLimit = rateLimit({
  windowMs: 60_000,
  limit: 10,
  skip: () => !verifiedNamesEnabled(),
  keyGenerator: (_req, res) => res.locals.challenge.sub,
  legacyHeaders: false,
  handler: identityLimit,
  standardHeaders: 'draft-7',
  message: { error: 'verify_limit', message: 'Too many sign-in attempts for this wallet. Try again in a minute.' },
});

r.post("/sep10/verify", (req, res, next) => {
  const parsed = VerifyBody.safeParse(req.body);
  if (!parsed.success) return fail(res, 400, "bad_request", "Send the signed challenge as signedXDR.");
  const nowSeconds = Math.floor(Date.now() / 1000);
  let sub: string;
  let hash: string;
  let expiresAt: number;
  try {
    const tx = decode(parsed.data.signedXDR);
    try {
      ({ sub } = verifySignedChallenge(parsed.data.signedXDR));
    } catch (error) {
      throw signatureFailure(error);
    }
    expiresAt = checkWindow(tx, nowSeconds);
    hash = tx.hash().toString("hex");
    forgetExpired(nowSeconds);
    if (usedChallenges.has(hash)) throw challengeUsed();
  } catch (error) {
    if (error instanceof SignInError) return fail(res, error.status, error.code, error.message);
    console.error("Verify error:", error instanceof Error ? error.message : String(error));
    return fail(res, 500, "verification_failed", "The server could not check the sign-in. Try again shortly.");
  }
  res.locals.challenge = { sub, hash, expiresAt, nowSeconds };
  next();
}, verifyLimit, async (req, res) => {
  const { sub, hash, expiresAt, nowSeconds } = res.locals.challenge;
  try {
    if (!(await markUsed(hash, expiresAt, nowSeconds))) {
      const used = challengeUsed();
      return fail(res, used.status, used.code, used.message);
    }
    usedChallenges.set(hash, expiresAt);
    const accountStatus = verifiedNamesEnabled() ? await checkSigner(sub, { signIn: req.ip ? ipKeyGenerator(req.ip) : 'unknown' }) : undefined;
    if (accountStatus === 'own key cannot pay') {
      return fail(res, 403, "unsupported_signers", "This wallet cannot sign in, because its own key alone cannot approve a payment from it.");
    }
    const token = mintSession(sub, accountStatus);
    res.json({ token, sub, server: getServerAccountId(), accountStatus });
  } catch (error) {
    console.error("Verify error:", error instanceof Error ? error.message : String(error));
    fail(res, 500, "verification_failed", "The server could not start a session. Try again shortly.");
  }
});

export default r;
