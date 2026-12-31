/**
 * One ticket, two save requests at the same moment, one keepsake. The real route on the disposable PostgreSQL of
 * scripts/rehearsal/db-suites.mjs. The stand-in ledger of the rig takes the place of Stellar and counts what was issued.
 * The other suites use the same database: this one changes no row of theirs and takes out its own, also after a failure.
 */
import './setup';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { hashSecret, newToken } from '../lib/tickets/credentials.js';
import type { SimLedger } from '../lib/tickets/nft/ledger-sim.js';
import { waitForBlocked } from './helpers/db-race.js';

vi.mock('../config/env.js', () => ({ env: { APP_BASE_URL: 'http://localhost' } }));

const collection = 'save-once-test';
const issuer = Keypair.random().publicKey();
const baseUri = 'https://keepsake.invalid/save-once/';
const app = express().use(express.json());
let folder: string;
let prisma: PrismaClient;
let ledger: { url: string; ledger: { state: { tokens: Record<string, Record<string, { owner: string }>> } }; close(): Promise<void> };
let submit: MockInstance<SimLedger['submit']>;
let rowsBefore: Record<string, number>;
const madeEvents: string[] = [];

/** How many rows every table of the database holds. */
async function rowCounts() {
  const tables = await prisma.$queryRaw<{ name: string }[]>`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`;
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    const [{ rows }] = await prisma.$queryRawUnsafe<{ rows: number }[]>(`SELECT count(*)::int AS rows FROM "${name}"`);
    counts[name] = rows;
  }
  return counts;
}

/** Takes out what one test made, by the ids of its own event and admission, children first. Its pilot is gone by then. */
async function takeOut(eventId: string) {
  const ids = (rows: { id: string }[]) => ({ in: rows.map(({ id }) => id) });
  const admissionId = ids(await prisma.ticketAdmission.findMany({ where: { eventId } }));
  const mintId = ids(await prisma.ticketNftMint.findMany({ where: { admissionId } }));
  await prisma.ticketNftAttempt.deleteMany({ where: { mintId } });
  await prisma.ticketNftMint.deleteMany({ where: { id: mintId } });
  await prisma.ticketNftChallenge.deleteMany({ where: { admissionId } });
  await prisma.ticketNftLog.deleteMany({ where: { OR: [{ admissionId }, { mintId }] } });
  await prisma.ticketEvent.delete({ where: { id: eventId } }); // its guest, device, scan, admission, keepsake and session go with it
}

/** An admitted guest with the ordinary keepsake, for whom Save as NFT is switched on, on a private page that is open. */
async function admittedGuest() {
  const ownerWallet = Keypair.random().publicKey();
  const [at, later] = [new Date(), new Date(Date.now() + 3_600_000)];
  const { id: eventId } = await prisma.ticketEvent.create({
    data: {
      ownerWallet, requestId: randomUUID(), fingerprint: randomUUID(), name: 'After Hours', venue: 'A made-up venue', timeZone: 'America/Toronto',
      startsAt: at, endsAt: later, rsvpUntil: at, capacity: 2, passArtwork: 0,
    },
  });
  madeEvents.push(eventId);
  const { id: guestId, edition } = await prisma.ticketGuest.create({
    data: { eventId, name: 'Maya', email: 'maya@example.invalid', status: 'CONFIRMED', checkedInAt: at },
  });
  const { id: deviceId } = await prisma.ticketDevice.create({
    data: { eventId, gate: 'Main', operator: 'A made-up name', createdBy: ownerWallet, setupExpiresAt: later, expiresAt: later },
  });
  const { id: attemptRowId } = await prisma.ticketAttempt.create({
    data: { eventId, deviceId, attemptId: randomUUID(), guestId, method: 'QR', outcome: 'ADMITTED' },
  });
  const { id: admissionId } = await prisma.ticketAdmission.create({
    data: {
      eventId, guestId, deviceId, attemptRowId, gate: 'Main', operator: 'A made-up name', method: 'QR', checkedInAt: at,
      keepsake: { create: {} },
    },
  });
  const session = newToken();
  await prisma.ticketSession.create({ data: { guestId, tokenHash: hashSecret(session), expiresAt: later } });
  await prisma.ticketNftPilot.create({ data: { eventId, guestId, enabledBy: ownerWallet } });

  const call = (body: object) => request(app).post('/api/tickets/guest/wallet/nft').send({ session, edition, ...body });
  /** The server's text, signed by this wallet, as the body of a save request. */
  const proofOf = async (wallet: Keypair) => {
    const destination = wallet.publicKey();
    const { body } = await call({ action: 'challenge', destination }).expect(200);
    const signed = TransactionBuilder.fromXDR(body.challenge.xdr, body.challenge.networkPassphrase);
    signed.sign(wallet);
    return { action: 'request', destination, consent: 'v2', signedXdr: signed.toXDR() };
  };
  return { admissionId, call, proofOf };
}
type Guest = Awaited<ReturnType<typeof admittedGuest>>;

/** Sends both save requests and lets go of the lock that makes a request only when both are seen waiting for it. */
async function atTheSameMoment({ call }: Guest, proofs: object[]) {
  const { id } = await prisma.ticketNftDeployment.findFirstOrThrow({ where: { collection } });
  const { PrismaClient } = await import('@prisma/client');
  const blocker = new PrismaClient();
  let answers: Promise<request.Response>[] = [];
  try {
    await blocker.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pass-nft:${id}`}))`;
      answers = proofs.map((proof) => call(proof).timeout({ deadline: 20_000 }).then((answer) => answer));
      await waitForBlocked(tx, proofs.length);
    }, { timeout: 10_000 });
  } finally {
    await blocker.$disconnect();
    await Promise.allSettled(answers);
  }
  return Promise.all(answers);
}

/** Who owns what on the ledger, by edition number. */
const issued = () => Object.entries(ledger.ledger.state.tokens[collection]).map(([number, { owner }]) => [number, owner]);

/** The one request of this ticket, once the server's own sweep has seen it saved, and that it alone was signed and issued. */
async function oneKeepsake({ admissionId }: Guest, before: number) {
  const { sweepOnce } = await import('../lib/tickets/nft/sweep.js');
  const saved = async () => {
    await sweepOnce();
    const rows = await prisma.ticketNftMint.findMany({ where: { admissionId }, include: { tries: true } });
    expect(rows.map(({ status }) => status)).toEqual(['SAVED']);
    return rows;
  };
  await vi.waitFor(saved, { timeout: 20_000, interval: 250 });
  const mints = await saved(); // one round more makes no second one, and hands the ledger nothing new
  expect(issued()).toHaveLength(before + 1);
  expect([...new Set(submit.mock.calls.map(([, txHash]) => txHash))]).toEqual([mints[0].issuedTxHash]);
  expect(mints[0].tries).toHaveLength(1);
  expect(await prisma.ticketNftChallenge.count({ where: { admissionId, usedAt: { not: null } } })).toBe(1);
  expect(await prisma.ticketNftLog.count({ where: { admissionId, code: 'REQUESTED' } })).toBe(1);
  expect(issued().at(-1)).toEqual([String(mints[0].tokenNumber), mints[0].destination]);
  return mints[0];
}

describe.skipIf(process.env.RUN_DB_TESTS !== 'true')('saving one ticket twice at the same moment, on PostgreSQL', () => {
  beforeAll(async () => {
    ({ prisma } = await import('../db/client.js'));
    if (await prisma.ticketNftPilot.count()) throw new Error('Save as NFT is already switched on in this database, by another test. Nothing is changed.');
    if (await prisma.ticketNftMint.count({ where: { deployment: { ledger: 'simulated' } } })) throw new Error('Another suite has simulated NFT requests. Nothing is changed.');
    rowsBefore = await rowCounts();
    folder = mkdtempSync(join(tmpdir(), 'ng-save-once-'));
    const { startSimLedger } = await import('../../../scripts/pass-nft/sim-ledger.mjs');
    ledger = await startSimLedger({ stateFile: join(folder, 'ledger.json'), pilot: { collection, issuer, baseUri } });
    const { sha256 } = JSON.parse(readFileSync(new URL('../../../scripts/pass-nft/artwork-record.json', import.meta.url), 'utf8'));
    for (const [name, value] of Object.entries({
      JWT_SECRET: randomBytes(32).toString('hex'), APP_BASE_URL: 'http://localhost', PASS_NFT: '1', PASS_NFT_LEDGER: 'simulated',
      PASS_NFT_SIM_URL: ledger.url, PASS_NFT_COLLECTION: collection, PASS_NFT_ISSUER: issuer, PASS_NFT_BASE_URI: baseUri,
      PASS_NFT_CHALLENGE_SECRET: Keypair.random().secret(), PASS_NFT_ARTWORK_SHA256: sha256,
    })) vi.stubEnv(name, value);
    app.use('/api/tickets', (await import('../routes/ticketNft.js')).default);
  });
  beforeEach(async () => {
    submit = vi.spyOn((await import('../lib/tickets/nft/ledger-sim.js')).SimLedger.prototype, 'submit');
  });
  afterEach(async () => {
    submit.mockRestore();
    await prisma.ticketNftPilot.deleteMany({ where: { eventId: { in: madeEvents } } }); // there is room for one
  });
  afterAll(async () => {
    try {
      if (!rowsBefore) return;
      // Not after each test: a database without a keepsake that the ledger has is out of step, and the app then issues nothing.
      for (const eventId of madeEvents) await takeOut(eventId);
      const mine = await prisma.ticketNftDeployment.findMany({ where: { issuer } });
      const deploymentId = { in: mine.map(({ id }) => id) };
      await prisma.ticketNftLog.deleteMany({ where: { deploymentId } });
      await prisma.ticketNftDeployment.deleteMany({ where: { id: deploymentId } });
      expect(await rowCounts()).toEqual(rowsBefore);
    } finally {
      if (process.env.PASS_NFT === '1') await (await import('../lib/tickets/nft/db.js')).nftDb().$disconnect();
      vi.unstubAllEnvs();
      await prisma?.$disconnect();
      await ledger?.close();
      if (folder) rmSync(folder, { recursive: true, force: true });
    }
  });

  it('a double click: both are answered with the one keepsake', async () => {
    const guest = await admittedGuest();
    const wallet = Keypair.random();
    const proof = await guest.proofOf(wallet);
    const before = issued().length;
    const answers = await atTheSameMoment(guest, [proof, proof]);
    const { tokenNumber, destination } = await oneKeepsake(guest, before);
    expect(destination).toBe(wallet.publicKey());
    for (const { status, body } of answers) expect([status, body.nft?.editionNumber]).toEqual([200, Number(tokenNumber)]);
  }, 40_000);

  it('two tabs with two wallets: one wallet gets it, the other is told so', async () => {
    const guest = await admittedGuest();
    const wallets = [Keypair.random(), Keypair.random()];
    const first = await guest.proofOf(wallets[0]);
    const stored = await prisma.ticketNftChallenge.findFirstOrThrow({ where: { admissionId: guest.admissionId } });
    const second = await guest.proofOf(wallets[1]);
    // The second proof took the place of the first. Two that are asked for at one moment are both still good.
    await prisma.ticketNftChallenge.create({ data: stored });
    const before = issued().length;
    const answers = await atTheSameMoment(guest, [first, second]);
    const { destination } = await oneKeepsake(guest, before);
    const won = wallets.findIndex((wallet) => wallet.publicKey() === destination);
    expect(answers[won].status).toBe(200);
    expect([answers[1 - won].status, answers[1 - won].body.error]).toEqual([409, 'destination_conflict']);
  }, 40_000);
});
