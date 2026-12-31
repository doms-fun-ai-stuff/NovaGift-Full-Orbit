/**
 * One admitted pilot guest in memory, for tests of the code between the routes
 * and the database. A test file uses it in place of the NFT code's own pool:
 *
 *   vi.mock('../db.js', async () => ({ nftDb: (await import('./pilot-fixture.js')).nftDb }));
 *
 * Reads answer whole rows, whatever was selected. Every write is noted in
 * `rows.writes`, and one that is not expected here fails. What PostgreSQL itself
 * does (locks, unique rules, two writers at once) is proven by
 * scripts/pass-nft/journey.mjs, not here.
 */
import './server-env.js';
import { Keypair } from '@stellar/stellar-sdk';
import { vi } from 'vitest';
import { binding, hashSecret } from '../../credentials.js';
import { TESTNET_PASSPHRASE } from '../config.js';
import type { NftRow } from '../view.js';

/** The guest's wallet, and another one the same guest could choose in a second tab. */
export const wallet = Keypair.random();
export const otherWallet = Keypair.random();
export const issuer = Keypair.random();

export const EDITION = '2f1c0f3e-8a52-4a43-9a43-6f0d7c1e5b11';
/** The guest's own live session, and the cookie of a device that remembers it. */
export const SESSION = 's'.repeat(43);
const DEVICE = 'd'.repeat(43);
export const COOKIE = `ng.pass.device=${DEVICE}`;
export const ISSUED_HASH = 'ab'.repeat(32);
export const EVENT_NAME = 'After Hours';

export const EVENT = 'event-1';
export const GUEST = 'guest-1';
const ADMISSION = 'admission-1';
/** The wallet that created the event. */
export const ORGANIZER = 'organizer-wallet';
const AT = new Date('2026-12-27T20:00:00.000Z');

const settings = {
  TICKET_EVENTS: '1',
  PASS_NFT: '1',
  PASS_NFT_LEDGER: 'simulated',
  PASS_NFT_SIM_URL: 'http://127.0.0.1:9',
  PASS_NFT_COLLECTION: 'after-hours-pilot',
  PASS_NFT_ISSUER: issuer.publicKey(),
  PASS_NFT_BASE_URI: 'https://novapass.invalid/after-hours/',
  PASS_NFT_CHALLENGE_SECRET: Keypair.random().secret(),
  // The real picture is rendered on the machine that runs the pilot, so routes.test.ts stands in for its check.
  PASS_NFT_ARTWORK_SHA256: 'a'.repeat(64),
};
export const COLLECTION = settings.PASS_NFT_COLLECTION;

type Deployment = NftRow['deployment'];

/** The deployment the settings name. */
export const deployment = (change: Partial<Deployment> = {}): Deployment => ({
  id: 'deployment-1',
  ledger: 'simulated',
  networkPassphrase: TESTNET_PASSPHRASE,
  collection: COLLECTION,
  issuer: issuer.publicKey(),
  baseUri: settings.PASS_NFT_BASE_URI,
  state: 'ACTIVE',
  stateAt: AT,
  createdAt: AT,
  ...change,
});

/** A request for edition 7 in the guest's wallet, saved unless changed. */
export const mintRow = (change: Partial<NftRow> = {}): NftRow => ({
  id: 'mint-1',
  admissionId: ADMISSION,
  realm: 'simulation',
  ledger: 'simulated',
  deploymentId: 'deployment-1',
  issuerScope: 'cd'.repeat(32),
  eventId: EVENT,
  tokenNumber: 7n,
  destination: wallet.publicKey(),
  consentVersion: 'v2',
  consentAt: AT,
  status: 'SAVED',
  version: 4,
  attempts: 1,
  // Hash, bytes and latest valid time: all three or none, as the database demands.
  txXdr: 'unsigned-bytes',
  txHash: ISSUED_HASH,
  txMaxTime: AT,
  lastSentAt: AT,
  issuedTxHash: ISSUED_HASH,
  issuedLedger: 400,
  issuedAt: AT,
  observedLedger: 401,
  savedAt: AT,
  failure: null,
  leaseUntil: null,
  leaseToken: null,
  createdAt: AT,
  updatedAt: AT,
  deployment: deployment(),
  ...change,
});

/** The same request before its transaction was reserved. */
export const pendingRow = (change: Partial<NftRow> = {}): NftRow =>
  mintRow({
    status: 'REQUESTED',
    attempts: 0,
    txXdr: null,
    txHash: null,
    txMaxTime: null,
    lastSentAt: null,
    issuedTxHash: null,
    issuedLedger: null,
    issuedAt: null,
    observedLedger: null,
    savedAt: null,
    ...change,
  });

const nothing = {
  /** The pilot row names this guest. */
  pilot: true,
  /** What became of the guest's invitation. */
  guestStatus: 'CONFIRMED' as 'INVITED' | 'CONFIRMED' | 'DECLINED' | 'CANCELLED',
  dispute: null as 'HOLD' | 'HONOR' | 'DENY' | null,
  /** The one request of the admission. */
  mint: null as NftRow | null,
  /** Runs when a challenge is stored: what another tab did in the meantime. */
  whenChallenged: null as (() => void) | null,
  writes: [] as string[],
};
export const rows = { ...nothing };

/** The settings of the pilot, an admitted guest and no request. Call it before each test. */
export function startPilot(): void {
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  Object.assign(rows, nothing, { writes: [] });
}

const event = {
  id: EVENT,
  ownerWallet: ORGANIZER,
  name: EVENT_NAME,
  status: 'OPEN',
  endsAt: new Date('2099-01-01T00:00:00.000Z'),
  passArtwork: 0,
};
const guest = {
  id: GUEST,
  eventId: EVENT,
  email: 'maya@inbox.test',
  edition: EDITION,
  get status() {
    return rows.guestStatus;
  },
  checkedInAt: AT,
  passArtOverride: null,
  event,
};
const session = { id: 'session-1', guestId: GUEST, revokedAt: null, expiresAt: new Date('2099-01-01T00:00:00.000Z'), guest };

type Args = { where: any; data?: any; select?: any };

const unexpected = (name: string) => async () => {
  rows.writes.push(name);
  throw new Error(`unexpected write: ${name}`);
};

const ofRealm = (realm: string | undefined) => (rows.mint && (realm === undefined || rows.mint.realm === realm) ? rows.mint : null);

export const prisma: Record<string, any> = {
  $transaction: async (run: (tx: unknown) => unknown) => run(prisma),
  ticketSession: {
    findUnique: async ({ where }: Args) => (where.id === session.id || where.tokenHash === hashSecret(SESSION) ? session : null),
    findMany: async ({ where }: Args) => (where.walletHash === binding(DEVICE) ? [session] : []),
  },
  ticketGuest: { findUnique: async ({ where }: Args) => (where.id === GUEST ? guest : null) },
  ticketEvent: { findUnique: async ({ where }: Args) => (where.id === EVENT ? event : null) },
  ticketAdmission: {
    findUnique: async ({ where, select }: Args) => {
      if (where.guestId !== GUEST && where.id !== ADMISSION) return null;
      const mint = ofRealm(select?.nftMints?.where?.realm);
      return {
        id: ADMISSION,
        eventId: EVENT,
        guestId: GUEST,
        keepsake: { version: 1 },
        dispute: rows.dispute && { state: rows.dispute },
        nftMints: mint ? [mint] : [],
      };
    },
  },
  ticketDispute: { findUnique: async () => rows.dispute && { state: rows.dispute } },
  ticketNftPilot: {
    findUnique: async () => (rows.pilot ? { id: 1, eventId: EVENT, guestId: GUEST, enabledBy: ORGANIZER, enabledAt: AT } : null),
    create: async ({ data }: Args) => {
      rows.writes.push('pilot on');
      rows.pilot = true;
      return data;
    },
    deleteMany: async ({ where }: Args) => {
      const count = rows.pilot && where.eventId === EVENT ? 1 : 0;
      rows.writes.push('pilot off');
      rows.pilot = rows.pilot && count === 0;
      return { count };
    },
  },
  ticketNftDeployment: {
    findUnique: async () => deployment(),
    create: unexpected('deployment'),
    updateMany: unexpected('deployment'),
  },
  ticketNftMint: {
    findUnique: async ({ where }: Args) => ofRealm(where.admissionId_realm?.realm),
    /** Only as the metadata route asks: number, status and every named field of the deployment have to match. */
    findFirst: async ({ where }: Args) => {
      const row = rows.mint;
      const matches =
        row !== null &&
        row.tokenNumber === where.tokenNumber &&
        where.status.in.includes(row.status) &&
        Object.entries(where.deployment).every(([field, value]) => row.deployment[field as keyof Deployment] === value);
      return matches ? row : null;
    },
    create: unexpected('mint'),
    updateMany: unexpected('mint'),
  },
  ticketNftAttempt: { create: unexpected('attempt'), updateMany: unexpected('attempt') },
  ticketNftChallenge: {
    findUnique: async () => null,
    deleteMany: async () => {
      rows.writes.push('challenge');
      return { count: 0 };
    },
    create: async ({ data }: Args) => {
      rows.writes.push('challenge');
      rows.whenChallenged?.();
      return data;
    },
    updateMany: unexpected('challenge'),
  },
  ticketNftLog: {
    createMany: async ({ data }: Args) => {
      const [{ code }] = data as Array<{ code: string }>;
      if (!code.startsWith('PILOT_')) return unexpected('log')();
      rows.writes.push(code);
      return { count: 1 };
    },
  },
};

/** In place of nftDb() of ../db.js. */
export const nftDb = () => prisma;
