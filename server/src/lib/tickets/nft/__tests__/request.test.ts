/**
 * The real requestMint() up to the proof's last check. The proof itself is
 * tested in challenge.test.ts; here only the answer of its consumption varies.
 */
import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TESTNET_PASSPHRASE } from '../config.js';
import type { GuestWithEvent } from '../guest-auth.js';
import { requestMint } from '../mint.js';
import { GUEST, ISSUER, duringNextLock, ledger, setUp, tables, tearDown } from './worker-fixture.js';

const proof = vi.hoisted(() => ({ consumed: 'ok' as 'ok' | 'used' | 'expired', asked: [] as unknown[][] }));

vi.mock('../db.js', async () => ({ nftDb: (await import('./worker-fixture.js')).nftDb }));
vi.mock('../../../../config/env.js', () => ({ env: {} }));
vi.mock('../ledger-sim.js', async () => ({ SimLedger: (await import('./worker-fixture.js')).ScriptedLedger }));
/** The picture is checked in artwork.test.ts; here it is the recorded one. */
vi.mock('../artwork.js', async (original) => ({
  ...(await original<typeof import('../artwork.js')>()),
  artworkVerified: async () => true,
}));
vi.mock('../challenge.js', async (importOriginal) => {
  const fixture = await import('./worker-fixture.js');
  return {
    ...(await importOriginal<typeof import('../challenge.js')>()),
    readChallenge: () => ({ destination: fixture.GUEST, txHash: 'proof' }),
    checkStoredChallenge: async () => ({ challengeId: 'challenge-1' }),
    databaseChallenges: () => ({
      async consume(...input: unknown[]) {
        proof.asked.push(input);
        return proof.consumed;
      },
    }),
  };
});

beforeEach(() => {
  setUp();
  proof.consumed = 'ok';
  proof.asked = [];
});
afterEach(tearDown);

const ask = () =>
  requestMint({
    guest: { id: 'guest-1', eventId: 'event-1' } as GuestWithEvent,
    sessionId: 'session-1',
    consent: 'v2',
    signedXdr: 'signed',
  });

describe('making a request', () => {
  it.each([
    ['used', 'challenge_used'],
    ['expired', 'challenge_expired'],
  ] as const)('makes nothing when the proof turns out to be %s inside the creating transaction', async (consumed, code) => {
    proof.consumed = consumed;
    await expect(ask()).rejects.toMatchObject({ status: 401, code });
    expect(tables.mints).toEqual([]);
    expect(tables.logs).toEqual([]);
    expect(ledger.prepareMint).not.toHaveBeenCalled();
  });

  it('makes one request and moves it forward when the proof is still good', async () => {
    await ask();
    // Only the id: the store takes the time itself, at the moment of the write.
    expect(proof.asked).toEqual([['challenge-1']]);
    expect(tables.mints).toHaveLength(1);
    expect(tables.mints[0]).toMatchObject({ status: 'SUBMITTED', destination: GUEST, tokenNumber: 1n, consentVersion: 'v2' });
    expect(ledger.submit).toHaveBeenCalledTimes(1);

    // The same request again answers with the one that exists, and asks for no second proof.
    await ask();
    expect(tables.mints).toHaveLength(1);
    expect(proof.asked).toHaveLength(1);
  });

  it("takes the issuer's turn for its own kind of ledger: a simulated request never holds the turn of a real one", async () => {
    await ask();
    const scope = (ledgerKind: string) =>
      crypto.createHash('sha256').update(`${ledgerKind}|${TESTNET_PASSPHRASE}|${ISSUER}`).digest('hex');
    // The stand-in uses the Testnet passphrase, so only the kind tells the two apart.
    expect(tables.mints[0].issuerScope).toBe(scope('simulated'));
    expect(tables.mints[0].issuerScope).not.toBe(scope('testnet'));
  });
});

describe('a number the contract has already issued', () => {
  const issued = { issued: true, ledger: 500 };

  it('retires the deployment and makes no request', async () => {
    ledger.isIssued.mockResolvedValue(issued);
    await expect(ask()).rejects.toMatchObject({ reason: 'out_of_step' });
    expect(tables.deployments[0].state).toBe('OUT_OF_STEP');
    expect(tables.mints).toEqual([]);
    expect(proof.asked).toEqual([]);
  });

  it('retires nothing when the settings have moved on by the time it may write', async () => {
    ledger.isIssued.mockImplementation(async () => {
      duringNextLock(() => void vi.stubEnv('PASS_NFT_COLLECTION', 'another-contract'));
      return issued;
    });
    await expect(ask()).rejects.toMatchObject({ reason: 'out_of_step' });
    expect(tables.deployments[0].state).toBe('ACTIVE');
    expect(tables.mints).toEqual([]);
    expect(tables.logs).toEqual([]);
  });
});
