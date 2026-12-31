import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import { Account, Keypair, Memo, Operation, StrKey, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import { TicketRefused, type Db } from '../../core.js';
import {
  CHALLENGE_EXPIRED,
  CHALLENGE_SECONDS,
  LINE_NAMES,
  PURPOSE,
  checkStoredChallenge,
  databaseChallenges,
  issueChallenge,
  readChallenge,
  type ChallengeBinding,
  type ChallengeStore,
  type StoredChallenge,
} from '../challenge.js';
import { TESTNET_PASSPHRASE, type NftConfigOn } from '../config.js';

const server = Keypair.random();
const issuer = Keypair.random();
const wallet = Keypair.random();
const stranger = Keypair.random();

const config: NftConfigOn = {
  on: true,
  canSign: true,
  ledger: 'simulated',
  realm: 'simulation',
  simUrl: 'http://127.0.0.1:31940',
  networkPassphrase: TESTNET_PASSPHRASE,
  collection: 'after-hours-pilot',
  maxFeeStroops: 50_000_000,
  maxAttempts: 3,
  issuer: issuer.publicKey(),
  baseUri: 'https://novapass.invalid/after-hours/',
  challengeSecret: server.secret(),
  originHost: '127.0.0.1:33023',
  artworkSha256: 'a'.repeat(64),
};

const eligible = { ok: true as const, admissionId: 'admission-1', deployment: { id: 'deployment-1' } };
const mine: ChallengeBinding = {
  admissionId: 'admission-1',
  sessionId: 'session-1',
  deploymentId: 'deployment-1',
  destination: wallet.publicKey(),
};

/** A store in memory, with the same rules as the database one. */
function memoryStore() {
  let rows: Array<StoredChallenge & { txHash: string }> = [];
  /** The wallet of the one request, by admission and kind of ledger. */
  const requests = new Map<string, string>();
  const store: ChallengeStore = {
    requestedWallet: async (admissionId, realm) => requests.get(`${admissionId}|${realm}`) ?? null,
    dropOlder: async (admissionId, at) => {
      rows = rows.filter((row) => row.admissionId !== admissionId || (row.usedAt !== null && row.expiresAt >= at));
    },
    add: async (challenge) => {
      rows.push({ ...challenge, id: `challenge-${rows.length + 1}`, usedAt: null });
    },
    find: async (txHash) => rows.find((row) => row.txHash === txHash) ?? null,
    consume: async (challengeId) => {
      const at = new Date();
      const row = rows.find((candidate) => candidate.id === challengeId && candidate.usedAt === null);
      if (!row) return 'used';
      if (row.expiresAt < at) return 'expired';
      row.usedAt = at;
      return 'ok';
    },
  };
  return { store, requests, rows: () => rows };
}

type Where = { id?: string; txHash?: string; usedAt?: null; expiresAt?: { gt?: Date; gte?: Date } };

/**
 * The one table databaseChallenges uses for a stored challenge, inside one
 * transaction. An update applies every condition it is given, as SQL would. Like
 * PostgreSQL, the first statement that needs the row's lock waits for it, an
 * update without a lock too: `whileWaiting` is what happens during that wait.
 */
function challengeTable(stored: Array<StoredChallenge & { txHash: string }>, whileWaiting: () => void = () => {}) {
  let locked = false;
  const lock = () => {
    if (locked) return;
    locked = true;
    whileWaiting();
  };
  const matches = (row: StoredChallenge & { txHash: string }, { id, txHash, usedAt, expiresAt }: Where) =>
    (id === undefined || row.id === id) &&
    (txHash === undefined || row.txHash === txHash) &&
    (usedAt === undefined || row.usedAt === usedAt) &&
    (!expiresAt?.gt || row.expiresAt > expiresAt.gt) &&
    (!expiresAt?.gte || row.expiresAt >= expiresAt.gte);
  return {
    $queryRaw: async (statement: TemplateStringsArray, id: string) => {
      expect(statement.join('?')).toBe('SELECT "id" FROM "TicketNftChallenge" WHERE "id" = ? FOR UPDATE');
      lock();
      return stored.filter((row) => row.id === id).map((row) => ({ id: row.id }));
    },
    ticketNftChallenge: {
      findUnique: async ({ where }: { where: Where }) => stored.find((row) => matches(row, where)) ?? null,
      updateMany: async ({ where, data }: { where: Where; data: Partial<StoredChallenge> }) => {
        lock();
        const found = stored.filter((row) => matches(row, where));
        for (const row of found) Object.assign(row, data);
        return { count: found.length };
      },
    },
  } as unknown as Db;
}

/** The refusal's code, or 'accepted' when nothing was refused. */
async function refusal(run: () => unknown): Promise<string> {
  try {
    await run();
    return 'accepted';
  } catch (error) {
    if (error instanceof TicketRefused) return error.code;
    throw error;
  }
}

function sign(xdr: string, ...keys: Keypair[]): string {
  const tx = TransactionBuilder.fromXDR(xdr, TESTNET_PASSPHRASE);
  tx.sign(...keys);
  return tx.toXDR();
}

const issue = (store: ChallengeStore, destination = wallet.publicKey(), at?: Date) =>
  issueChallenge(store, config, eligible, 'session-1', destination, at);

/** A challenge-shaped transaction with one thing changed, signed as if it were genuine. */
function forge(change: { sequence?: string; origin?: string; purpose?: string; seconds?: number; memo?: Memo; extra?: boolean }): string {
  const minTime = Math.floor(Date.now() / 1000);
  const builder = new TransactionBuilder(new Account(server.publicKey(), change.sequence ?? '-1'), {
    fee: '100',
    networkPassphrase: TESTNET_PASSPHRASE,
    timebounds: { minTime, maxTime: minTime + (change.seconds ?? CHALLENGE_SECONDS) },
    ...(change.memo ? { memo: change.memo } : {}),
  });
  const line = (source: string, name: string, value: string) => builder.addOperation(Operation.manageData({ source, name, value }));
  line(wallet.publicKey(), LINE_NAMES.wallet, crypto.randomBytes(48).toString('base64'));
  line(server.publicKey(), LINE_NAMES.origin, change.origin ?? config.originHost);
  line(server.publicKey(), LINE_NAMES.purpose, change.purpose ?? PURPOSE);
  if (change.extra) line(server.publicKey(), 'extra', 'line');
  const tx = builder.build();
  tx.sign(server, wallet);
  return tx.toXDR();
}

describe('wallet challenge', () => {
  it('is accepted once signed by the wallet it was made for', async () => {
    const { store, rows } = memoryStore();
    const challenge = await issue(store);
    const signed = sign(challenge.xdr, wallet);

    const proof = readChallenge(config, signed);
    expect(proof.destination).toBe(wallet.publicKey());
    const { challengeId } = await checkStoredChallenge(store, proof.txHash, mine);
    expect(await store.consume(challengeId)).toBe('ok');
    expect(await store.consume(challengeId)).toBe('used');

    expect(challenge.networkPassphrase).toBe(TESTNET_PASSPHRASE);
    expect(rows()[0].expiresAt.toISOString()).toBe(challenge.expiresAt);
    // Only the hash is stored, never the transaction.
    expect(JSON.stringify(rows())).not.toContain(challenge.xdr.slice(0, 60));
  });

  it('is a transaction no ledger can accept, with exactly the three lines', async () => {
    const at = new Date('2026-12-27T12:00:00.500Z');
    const { xdr } = await issue(memoryStore().store, wallet.publicKey(), at);
    const tx = TransactionBuilder.fromXDR(xdr, TESTNET_PASSPHRASE) as Transaction;
    const minTime = Math.floor(at.getTime() / 1000);
    expect(tx.source).toBe(server.publicKey());
    expect(tx.sequence).toBe('0');
    expect(tx.memo.type).toBe('none');
    expect(tx.timeBounds).toEqual({ minTime: String(minTime), maxTime: String(minTime + 300) });
    expect(tx.signatures).toHaveLength(1);
    expect(tx.operations.map((op) => (op.type === 'manageData' ? [op.source, op.name] : op.type))).toEqual([
      [wallet.publicKey(), 'NovaPass keepsake'],
      [server.publicKey(), 'novapass_origin'],
      [server.publicKey(), 'novapass_purpose'],
    ]);
  });

  it('is only made for an ordinary wallet address that is not one of the server keys', async () => {
    const contract = StrKey.encodeContract(Buffer.alloc(32, 7));
    const muxed = StrKey.encodeMed25519PublicKey(Buffer.concat([wallet.rawPublicKey(), Buffer.alloc(8, 1)]));
    for (const destination of ['', 'GABC', contract, muxed, server.publicKey(), issuer.publicKey()]) {
      expect(await refusal(() => issue(memoryStore().store, destination))).toBe('validation_failed');
    }
  });

  it('is not made when the keepsake already has a request, or when nothing may be signed', async () => {
    const requested = memoryStore();
    requested.requests.set('admission-1|simulation', wallet.publicKey());
    expect(await refusal(() => issue(requested.store))).toBe('nft_unavailable');
    expect(requested.rows()).toHaveLength(0);

    const fresh = memoryStore();
    const noKey = { ...config, canSign: false, challengeSecret: undefined };
    expect(await refusal(() => issueChallenge(fresh.store, noKey, eligible, 'session-1', wallet.publicKey()))).toBe('nft_unavailable');
    expect(fresh.rows()).toHaveLength(0);
    // The same store does take one when nothing is in the way.
    await issue(fresh.store);
    expect(fresh.rows()).toHaveLength(1);
  });

  it('is refused as a conflict when the one request is for another wallet', async () => {
    const { store, requests, rows } = memoryStore();
    requests.set('admission-1|simulation', stranger.publicKey());
    expect(await refusal(() => issue(store))).toBe('destination_conflict');
    expect(rows()).toHaveLength(0);
    // A request on the other kind of ledger is not in the way.
    requests.clear();
    requests.set('admission-1|real', stranger.publicKey());
    expect(await refusal(() => issue(store))).toBe('accepted');
  });

  it('replaces older unused challenges of the same admission', async () => {
    const { store, rows } = memoryStore();
    const first = sign((await issue(store)).xdr, wallet);
    await issue(store);
    expect(rows()).toHaveLength(1);
    const { txHash } = readChallenge(config, first);
    expect(await refusal(() => checkStoredChallenge(store, txHash, mine))).toBe('challenge_invalid');
  });

  it('refuses a missing or wrong wallet signature', async () => {
    const { xdr } = await issue(memoryStore().store);
    expect(await refusal(() => readChallenge(config, xdr))).toBe('wrong_signer');
    expect(await refusal(() => readChallenge(config, sign(xdr, stranger)))).toBe('wrong_signer');
    expect(await refusal(() => readChallenge(config, sign(xdr, server)))).toBe('wrong_signer');
  });

  it('refuses an extra signature', async () => {
    const { xdr } = await issue(memoryStore().store);
    expect(await refusal(() => readChallenge(config, sign(xdr, wallet, stranger)))).toBe('challenge_invalid');
  });

  it('refuses any changed content, even when both keys signed it', async () => {
    expect(await refusal(() => readChallenge(config, forge({})))).toBe('accepted');
    const changes: Array<Parameters<typeof forge>[0]> = [
      { purpose: 'Send everything.' },
      { origin: 'elsewhere.example' },
      { sequence: '41' },
      { seconds: 3_000 },
      { memo: Memo.text('hello') },
      { extra: true },
    ];
    for (const change of changes) expect(await refusal(() => readChallenge(config, forge(change)))).toBe('challenge_invalid');
  });

  it('refuses a transaction the challenge key did not sign, another network, a fee bump and plain noise', async () => {
    const { xdr } = await issue(memoryStore().store);
    const unsigned = TransactionBuilder.fromXDR(xdr, TESTNET_PASSPHRASE) as Transaction;
    unsigned.signatures.length = 0;
    unsigned.sign(wallet, stranger);
    const signed = sign(xdr, wallet);
    const inner = TransactionBuilder.fromXDR(signed, TESTNET_PASSPHRASE) as Transaction;
    const bump = TransactionBuilder.buildFeeBumpTransaction(wallet, '200', inner, TESTNET_PASSPHRASE);
    bump.sign(wallet);

    expect(await refusal(() => readChallenge(config, unsigned.toXDR()))).toBe('challenge_invalid');
    expect(await refusal(() => readChallenge({ ...config, networkPassphrase: 'Another network' }, signed))).toBe('challenge_invalid');
    expect(await refusal(() => readChallenge(config, bump.toXDR()))).toBe('challenge_invalid');
    for (const noise of ['', 'not xdr', 'A'.repeat(10_000)]) {
      expect(await refusal(() => readChallenge(config, noise))).toBe('challenge_invalid');
    }
  });

  it('refuses a genuine-looking challenge that was never stored', async () => {
    const { txHash } = readChallenge(config, forge({}));
    expect(await refusal(() => checkStoredChallenge(memoryStore().store, txHash, mine))).toBe('challenge_invalid');
  });

  it("refuses another admission's, session's, deployment's or destination's challenge", async () => {
    const { store } = memoryStore();
    const { txHash } = readChallenge(config, sign((await issue(store)).xdr, wallet));
    for (const change of [
      { admissionId: 'admission-2' },
      { sessionId: 'session-2' },
      { deploymentId: 'deployment-2' },
      { destination: stranger.publicKey() },
    ]) {
      expect(await refusal(() => checkStoredChallenge(store, txHash, { ...mine, ...change }))).toBe('challenge_invalid');
    }
    expect(await refusal(() => checkStoredChallenge(store, txHash, mine))).toBe('accepted');
  });

  it('refuses a used and an expired one, but still reads whose it was', async () => {
    const { store, rows } = memoryStore();
    const issuedAt = new Date();
    const signed = sign((await issue(store, wallet.publicKey(), issuedAt)).xdr, wallet);
    const { txHash } = readChallenge(config, signed);

    const later = new Date(issuedAt.getTime() + (CHALLENGE_SECONDS + 1) * 1000);
    expect(await refusal(() => checkStoredChallenge(store, txHash, mine, later))).toBe('challenge_expired');
    await store.consume(rows()[0].id);
    expect(await refusal(() => checkStoredChallenge(store, txHash, mine))).toBe('challenge_used');
    // The first step says nothing about either, so that a repeated request can be answered with the request.
    expect(readChallenge(config, signed).destination).toBe(wallet.publicKey());
  });
});

describe('using a stored challenge up', () => {
  const issuedAt = new Date('2026-12-27T20:00:00.000Z');
  const expiresAt = new Date(issuedAt.getTime() + CHALLENGE_SECONDS * 1000);
  const row = () => ({ ...mine, id: 'challenge-1', txHash: 'ab'.repeat(32), expiresAt, usedAt: null as Date | null });
  const at = (seconds: number) => vi.setSystemTime(new Date(issuedAt.getTime() + seconds * 1000));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is refused as expired when its time ran out between the check and the write, and stays unused', async () => {
    const stored = row();
    const store = databaseChallenges(challengeTable([stored]));
    at(CHALLENGE_SECONDS - 1);
    const { challengeId } = await checkStoredChallenge(store, stored.txHash, mine);
    // The account check, the ledger reads and the wait for the lock take three seconds.
    at(CHALLENGE_SECONDS + 2);
    expect(await store.consume(challengeId)).toBe('expired');
    expect(stored.usedAt).toBeNull();
    expect(CHALLENGE_EXPIRED()).toMatchObject({ status: 401, code: 'challenge_expired' });
  });

  it('is refused as expired when its time runs out while someone else holds the lock on it, and stays unused', async () => {
    const stored = row();
    at(CHALLENGE_SECONDS - 1);
    // Still good when the lock is asked for, two seconds too late when it is granted.
    const store = databaseChallenges(challengeTable([stored], () => at(CHALLENGE_SECONDS + 2)));
    expect(await store.consume(stored.id)).toBe('expired');
    expect(stored.usedAt).toBeNull();
  });

  it('is noted as used at the time the lock was granted, not when it was asked for', async () => {
    const stored = row();
    at(10);
    const store = databaseChallenges(challengeTable([stored], () => at(14)));
    expect(await store.consume(stored.id)).toBe('ok');
    expect(stored.usedAt).toEqual(new Date(issuedAt.getTime() + 14_000));
  });

  it('is refused as used when whoever held the lock used it up', async () => {
    const stored = row();
    at(10);
    const theirs = new Date(issuedAt.getTime() + 11_000);
    const store = databaseChallenges(challengeTable([stored], () => void (stored.usedAt = theirs)));
    expect(await store.consume(stored.id)).toBe('used');
    expect(stored.usedAt).toEqual(theirs);
  });

  it('works once within its time, up to its last second', async () => {
    const stored = row();
    const store = databaseChallenges(challengeTable([stored]));
    at(CHALLENGE_SECONDS);
    expect(await store.consume(stored.id)).toBe('ok');
    expect(stored.usedAt).toEqual(expiresAt);
    expect(await store.consume(stored.id)).toBe('used');
    // Used is used, also after its time.
    at(CHALLENGE_SECONDS + 60);
    expect(await store.consume(stored.id)).toBe('used');
    expect(stored.usedAt).toEqual(expiresAt);
  });

  it('is spent when a newer challenge has replaced it', async () => {
    at(1);
    expect(await databaseChallenges(challengeTable([])).consume('challenge-1')).toBe('used');
  });
});

describe('separation from sign-in', () => {
  const signIn = Keypair.random();
  let sep10: typeof import('../../../sep10.js');

  beforeAll(async () => {
    // sep10.ts reads its settings once, when it is imported.
    vi.stubEnv('WEB_AUTH_SERVER_SECRET', signIn.secret());
    vi.stubEnv('WEB_AUTH_HOME_DOMAIN', 'localhost');
    vi.stubEnv('WEB_AUTH_DOMAIN', 'localhost');
    vi.stubEnv('NETWORK_PASSPHRASE', TESTNET_PASSPHRASE);
    sep10 = await import('../../../sep10.js');
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it('a signed sign-in challenge proves nothing here', async () => {
    const { xdr } = sep10.issueChallenge({ account: wallet.publicKey(), nonce: 'a-nonce' });
    const signed = sign(xdr, wallet);
    expect(sep10.verifySignedChallenge(signed)).toEqual({ sub: wallet.publicKey() });
    expect(await refusal(() => readChallenge(config, signed))).toBe('challenge_invalid');
  });

  it('a signed keepsake challenge signs nobody in', async () => {
    const signed = sign((await issue(memoryStore().store)).xdr, wallet);
    expect(readChallenge(config, signed).destination).toBe(wallet.publicKey());
    expect(() => sep10.verifySignedChallenge(signed)).toThrow('server_sig_missing');
  });
});
