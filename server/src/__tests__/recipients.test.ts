import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';

vi.hoisted(() => {
  process.env.JWT_SECRET = 'recipients-test-secret';
  process.env.ADMIN_WALLETS = 'G_ADMIN';
});

vi.mock('../db/client.js', async () => {
  const { createMemoryDb } = await import('./helpers/memory-db.js');
  return { prisma: createMemoryDb() };
});

import { prisma } from '../db/client.js';
import { mintSession } from '../lib/jwt.js';
import recipientsRoutes from '../routes/recipients.js';
import type { MemoryDb } from './helpers/memory-db.js';

const db = prisma as unknown as MemoryDb;
const app = express().use(express.json()).use('/api/recipients', recipientsRoutes);
const OWNER = Keypair.random().publicKey();
const OTHER = Keypair.random().publicKey();
const as = (wallet: string) => ({ Authorization: 'Bearer ' + mintSession(wallet) });

let projectId: string;
let recipientId: string;

beforeEach(() => {
  db.reset();
  projectId = db.project.seed({ name: 'Thank-you gifts', ownerWallet: OWNER }).id;
  recipientId = db.recipient.seed({ projectId, name: 'Ada', email: 'ada@example.test', amount: '3', assetCode: 'XLM' }).id;
});

const add = (body: object, wallet = OWNER) => request(app).post('/api/recipients').set(as(wallet)).send({ projectId, ...body });
const bulk = (recipients: object[], wallet = OWNER) =>
  request(app).post('/api/recipients/bulk').set(as(wallet)).send({ projectId, recipients });
const patch = (body: object, wallet = OWNER, id = recipientId) => request(app).patch('/api/recipients/' + id).set(as(wallet)).send(body);

describe('recipients API', () => {
  it('refuses every route without a session', async () => {
    const calls = [
      request(app).get('/api/recipients/' + projectId),
      request(app).post('/api/recipients').send({ projectId, name: 'B', amount: '3' }),
      request(app).post('/api/recipients/bulk').send({ projectId, recipients: [{ name: 'B', amount: '3' }] }),
      request(app).patch('/api/recipients/' + recipientId).send({ name: 'B' }),
      request(app).delete('/api/recipients/' + recipientId),
    ];
    for (const res of await Promise.all(calls)) expect(res.status).toBe(401);
  });

  it('lets the owner list, add, bulk add, change and delete', async () => {
    expect((await request(app).get('/api/recipients/' + projectId).set(as(OWNER))).body.recipients).toHaveLength(1);
    const added = await add({ name: 'Bo', email: 'BO@Example.test', amount: '1', wallet: OTHER });
    expect(added.status).toBe(200);
    expect(added.body.recipient).toMatchObject({ email: 'bo@example.test', status: 'DRAFT', assetCode: 'XLM', wallet: OTHER });
    const created = await bulk([
      { name: 'Cy', email: 'cy@example.test', amount: '2.5' },
      { name: 'Di', email: '', wallet: '', amount: '1.0000001' },
    ]);
    expect(created.status).toBe(200);
    expect(created.body.created).toBe(2);
    expect((await patch({ amount: '4', name: 'Ada L.' })).body.recipient).toMatchObject({ amount: '4', name: 'Ada L.' });
    expect((await request(app).delete('/api/recipients/' + recipientId).set(as(OWNER))).status).toBe(200);
    expect(db.recipient.rows()).toHaveLength(3);
  });

  it("gives another wallet 403 on every route for the owner's project, and changes nothing", async () => {
    const calls = [
      request(app).get('/api/recipients/' + projectId).set(as(OTHER)),
      add({ name: 'Eve', amount: '3' }, OTHER),
      bulk([{ name: 'Eve', amount: '3' }], OTHER),
      patch({ name: 'Eve' }, OTHER),
      request(app).delete('/api/recipients/' + recipientId).set(as(OTHER)),
    ];
    for (const res of await Promise.all(calls)) {
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: 'forbidden' });
    }
    expect(db.recipient.rows()).toHaveLength(1);
    expect(db.recipient.rows()[0].name).toBe('Ada');
  });

  it("notes a contact only when it is the project owner's, whoever asks, and leaves any other id out without a word", async () => {
    const contact = (id: string, ownerWallet: string) => db.contact.seed({ id: id.padEnd(25, '0'), ownerWallet, displayName: 'Guest' }).id;
    const [own, foreign, admins, unknown] = [contact('cown', OWNER), contact('cforeign', OTHER), contact('cadmin', 'G_ADMIN'), 'cnobody000000000000000001'];
    let n = 0;
    const person = (contactId: string) => ({ name: 'Bo', email: `bo${(n += 1)}@example.test`, amount: '3', contactId });
    for (const who of [OWNER, 'G_ADMIN']) for (const id of [foreign, admins, unknown]) {
      const added = await add(person(id), who);
      expect([added.status, added.body.recipient.contactId]).toEqual([200, null]);
      // One contact that was deleted a moment ago does not stop the others.
      const list = await bulk([person(own), person(id), person(own)], who);
      expect(list.body.recipients.map((r: { contactId: string | null }) => r.contactId)).toEqual([own, null, own]);
      expect((await patch({ contactId: id, name: 'Ada L.' }, who)).body.recipient).toMatchObject({ contactId: null, name: 'Ada L.' });
    }
    expect((await add(person(own), 'G_ADMIN')).body.recipient.contactId).toBe(own);
    expect((await patch({ contactId: own })).body.recipient.contactId).toBe(own);
    expect((await patch({ contactId: foreign })).body.recipient.contactId).toBe(own);
    // The host deletes the contact: whoever was added from it keeps the note.
    await db.contact.delete({ where: { id: own } });
    const written = vi.spyOn(db.recipient, 'update');
    expect((await patch({ contactId: own, name: 'Ada M.' })).body.recipient).toMatchObject({ contactId: own, name: 'Ada M.' });
    // Not written once more: another edit at the same time may have changed it.
    expect(written.mock.calls.map(([{ data }]) => data)).toEqual([{ name: 'Ada M.' }]);
    written.mockRestore();
  });

  it('keeps a project without an owner to administrators', async () => {
    const orphan = db.project.seed({ name: 'Legacy', ownerWallet: null }).id;
    expect((await request(app).get('/api/recipients/' + orphan).set(as(OWNER))).status).toBe(403);
    expect((await request(app).get('/api/recipients/' + orphan).set(as('G_ADMIN'))).status).toBe(200);
  });

  it('refuses client-supplied status, claimPassId and envelopeId', async () => {
    for (const extra of [{ status: 'OPENED' }, { claimPassId: 'cabc123456789' }, { envelopeId: 'env' }]) {
      expect((await add({ name: 'Bo', amount: '3', ...extra })).status).toBe(400);
      expect((await bulk([{ name: 'Bo', amount: '3', ...extra }])).status).toBe(400);
      expect((await patch(extra)).status).toBe(400);
    }
    expect(db.recipient.rows()).toHaveLength(1);
    expect(db.recipient.rows()[0]).toMatchObject({ status: 'DRAFT', claimPassId: null, envelopeId: null });
  });

  it('keeps the list editable while funded but unsent (prepare then re-syncs the ledger)', async () => {
    db.ledgers.set(projectId, { fundedAtomic: 30_000_000n });
    expect((await add({ name: 'Bo', email: 'bo@example.test', amount: '3' })).status).toBe(200);
    expect((await bulk([{ name: 'Cy', email: 'cy@example.test', amount: '3' }])).status).toBe(200);
    expect((await patch({ amount: '9' })).body.recipient).toMatchObject({ amount: '9' });
    expect((await request(app).delete('/api/recipients/' + recipientId).set(as(OWNER))).status).toBe(200);
    expect(db.recipient.rows().map((r) => r.name).sort()).toEqual(['Bo', 'Cy']);
  });

  it('locks the list once a gift was sent, with funds on the ledger', async () => {
    db.ledgers.set(projectId, { fundedAtomic: 30_000_000n });
    db.recipient.seed({ projectId, name: 'Sent', email: 'sent@example.test', amount: '3', assetCode: 'XLM', status: 'ISSUED', claimPassId: 'cpass' });
    const calls = [
      add({ name: 'Bo', amount: '3' }),
      bulk([{ name: 'Bo', amount: '3' }]),
      patch({ amount: '9' }),
      request(app).delete('/api/recipients/' + recipientId).set(as(OWNER)),
    ];
    for (const res of await Promise.all(calls)) expect(res.body).toEqual({ error: 'recipients_locked' });
    expect(db.recipient.rows()).toHaveLength(2);
    expect(db.recipient.rows()[0].amount).toBe('3');
  });

  it('locks the list once a gift was sent, even before any deposit', async () => {
    db.ledgers.set(projectId, { fundedAtomic: 0n });
    db.recipient.seed({ projectId, name: 'Sent', email: 'sent@example.test', amount: '3', assetCode: 'XLM', status: 'ISSUED', claimPassId: 'cpass' });
    expect((await add({ name: 'Bo', amount: '3' })).status).toBe(409);
    expect((await patch({ amount: '9' })).status).toBe(409);
  });

  it('refuses an invalid wallet, email or amount', async () => {
    const badChecksum = 'G' + 'A'.repeat(55);
    for (const body of [
      { name: 'Bo', amount: '3', wallet: badChecksum },
      { name: 'Bo', amount: '3', wallet: 'GABC' },
      { name: 'Bo', amount: '3', email: 'not-an-email' },
      { name: 'Bo', amount: '3.12345678' },
      { name: 'Bo', amount: '-3' },
      { name: 'Bo', amount: 'three' },
    ]) {
      const res = await add(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error).toBe('validation_failed');
    }
    for (const amount of ['0.9999999', '0']) {
      expect((await add({ name: 'Bo', amount })).body).toMatchObject({ error: 'amount_below_minimum', message: 'Each gift must be at least 1 XLM' });
    }
    expect((await patch({ amount: '0.5' })).body.error).toBe('amount_below_minimum');
    expect((await patch({ wallet: badChecksum })).status).toBe(400);
    expect(db.recipient.rows()).toHaveLength(1);
  });

  it('refuses a duplicate email within a project, ignoring case', async () => {
    expect((await add({ name: 'Ada 2', email: 'ADA@example.test', amount: '3' })).body).toEqual({ error: 'duplicate_email', email: 'ada@example.test' });
    expect((await bulk([{ name: 'X', email: 'x@example.test', amount: '3' }, { name: 'Y', email: 'X@example.test', amount: '3' }])).status).toBe(409);
    const other = db.recipient.seed({ projectId, name: 'Bo', email: 'bo@example.test', amount: '3', assetCode: 'XLM' }).id;
    expect((await patch({ email: 'ada@example.test' }, OWNER, other)).status).toBe(409);
    expect((await patch({ email: 'ada@example.test' })).status).toBe(200);
    // The same address on a different project is fine.
    const second = db.project.seed({ name: 'Other gifts', ownerWallet: OWNER }).id;
    expect((await request(app).post('/api/recipients').set(as(OWNER)).send({ projectId: second, name: 'Ada', email: 'ada@example.test', amount: '3' })).status).toBe(200);
  });

  it('answers 404 for an unknown project or recipient', async () => {
    expect((await request(app).get('/api/recipients/cmissingproject000').set(as(OWNER))).body.error).toBe('project_not_found');
    expect((await patch({ name: 'X' }, OWNER, 'cmissingrecipient0')).body.error).toBe('recipient_not_found');
    expect((await request(app).delete('/api/recipients/cmissingrecipient0').set(as(OWNER))).status).toBe(404);
  });
});
