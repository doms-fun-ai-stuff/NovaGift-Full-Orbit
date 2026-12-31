// What the run that only reads decides about the requests it found, and what it writes down of them. Nothing here reads
// a database, a file or a network: testnet-reconcile.mjs gives the rows as it read them and writes what this answers.
// It is a file of its own so that its rules can be tried without a database (reconcile-report.test.mjs).
//
// WHAT COUNTS AS AN END that nobody has to look at again:
//   SAVED or MOVED   and the transaction it records as the issuing one is its one attempt that succeeded, with the
//                    ledger it was in. (The server records SAVED only after it has read the transaction's success,
//                    the token's address text and its owner: decide.ts.) The server keeps that transaction as the
//                    request's current one after an ordinary success (mint.ts, the action `record`), so a saved
//                    request may still hold it: exactly that one, and no other.
//   FAILED           and every one of its attempts is closed, none succeeded, and it holds no transaction.
//   REQUESTED        only with no attempt at all: nothing was ever reserved for it, so nothing of it can land.
// Anything else is not: a request still open, one back at REQUESTED after an attempt, a token that landed while the
// request is not saved (FAILED with a succeeded attempt is that), and BLOCKED or SUSPENDED, which a person looks at.

/** An attempt whose end is not recorded (OPEN_OUTCOMES in server/src/lib/tickets/nft/decide.ts). */
export const OPEN_OUTCOMES = Object.freeze(['reserved', 'sent', 'rejected_at_submission']);

/** What is still wrong with one request, or null when it has come to an end that nobody has to look at again. */
export function openIn({ status, issuedTxHash, issuedLedger, issuedAt, savedAt, txHash, tries }) {
  const open = tries.filter(({ outcome }) => OPEN_OUTCOMES.includes(outcome));
  if (open.length > 0) return `${open.length} of its transactions ${open.length === 1 ? 'has' : 'have'} no recorded end`;
  const succeeded = tries.filter(({ outcome }) => outcome === 'succeeded');
  if (status === 'SAVED' || status === 'MOVED') {
    if (issuedTxHash === null || succeeded.length !== 1 || succeeded[0].txHash !== issuedTxHash) return 'the transaction that it records as the issuing one is not its one transaction that succeeded';
    // After an ordinary success the request still names the issuing transaction as its current one. Another one is not at an end.
    if (txHash !== null && txHash !== issuedTxHash) return 'it holds another transaction than the issuing one as its current one';
    if (!Number.isSafeInteger(issuedLedger) || issuedAt === null || savedAt === null) return 'it does not record the ledger and the times of its issue';
    return null;
  }
  // Whatever else the request says of itself: a transaction of its own succeeded, or it records an issue.
  if (succeeded.length > 0 || issuedAt !== null || issuedTxHash !== null) return `a token landed, and the request is ${status}, not saved`;
  if (txHash !== null) return 'it still holds a transaction as its current one';
  if (status === 'FAILED') return null;
  // Nothing was ever reserved for it, so nothing of it can land or be found: there is nothing to look up. It is said.
  if (status === 'REQUESTED' && tries.length === 0) return null;
  if (status === 'BLOCKED' || status === 'SUSPENDED') return `it is ${status}: a person looks at it`;
  return `it is ${status}: not at an end`;
}

/**
 * A token's number as a plain number. The database gives it as a BigInt, which JSON cannot hold; the contract counts
 * tokens from 1 in 32 bits. Anything else is no token number, and nothing is written of it.
 */
export function numberOf(tokenNumber) {
  const value = typeof tokenNumber === 'bigint' || typeof tokenNumber === 'number' ? Number(tokenNumber) : NaN;
  if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) throw new Error('A token number is not a whole number from 1 that a token can have');
  return value;
}

/** The attempt whose transaction is `expected`, with its request, or undefined. */
export function namedIn(rows, expected) {
  return rows.flatMap((row) => row.tries.map((attempt) => ({ row, attempt }))).find(({ attempt }) => attempt.txHash === expected);
}

/**
 * Everything that is wrong, one sentence each: every request that is not at an end, and, when the run was given a
 * transaction to find (`expected` is its hash and not the word none), that it is not among the attempts or has no
 * recorded end. An empty list is the run's PASS.
 */
export function wrongIn(rows, expected) {
  const wrong = rows.map((row) => [row, openIn(row)]).filter(([, why]) => why !== null).map(([{ tokenNumber }, why]) => `number ${tokenNumber}: ${why}`);
  if (expected !== 'none') {
    const named = namedIn(rows, expected);
    if (named === undefined) wrong.push(`the transaction ${expected} that this run was to find is not among the attempts in this database`);
    else if (OPEN_OUTCOMES.includes(named.attempt.outcome)) wrong.push(`the transaction ${expected} has no recorded end`);
  }
  return wrong;
}

/**
 * What the run writes down, as JSON can hold it: its verdict, what was wrong, and each request with its attempts.
 * Numbers, hashes, status and outcome words, all of them public on the ledger or saying nothing of a person.
 */
export function reportOf({ rows, expected, seconds, at = new Date() }) {
  const wrong = wrongIn(rows, expected);
  return {
    at: at.toISOString(),
    ledger: 'Stellar Testnet, as the relay outside reached it',
    expected,
    verdict: wrong.length === 0 ? 'PASS' : 'FAIL',
    wrong,
    seconds,
    requests: rows.map(({ tokenNumber, status, failure, issuedTxHash, issuedLedger, txHash, attempts, tries }) => ({
      tokenNumber: numberOf(tokenNumber),
      status,
      failure: failure ?? null,
      issuedTxHash,
      issuedLedger,
      currentTxHash: txHash,
      attempts,
      tries: tries.map(({ number, outcome, txHash: hash }) => ({ number, outcome, txHash: hash })),
    })),
  };
}
