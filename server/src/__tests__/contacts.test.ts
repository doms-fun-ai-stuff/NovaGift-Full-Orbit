import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';

vi.hoisted(() => {
  process.env.JWT_SECRET = 'contacts-test-secret';
  process.env.ADMIN_WALLETS = 'G_ADMIN';
});

// Legacy contact tests run with either setting and never leave the process.
vi.mock('../lib/funding.js', () => ({ horizonGet: async () => null }));

vi.mock('../db/client.js', async () => {
  const { createMemoryDb } = await import('./helpers/memory-db.js');
  return { prisma: createMemoryDb() };
});

import { prisma } from '../db/client.js';
import { mintSession } from '../lib/jwt.js';
import contactsRoutes from '../routes/contacts.js';
import type { MemoryDb } from './helpers/memory-db.js';

const db = prisma as unknown as MemoryDb;
const app = express().use(express.json()).use('/api/contacts', contactsRoutes);
const OWNER = Keypair.random().publicKey();
const OTHER = Keypair.random().publicKey();
const FRIEND = Keypair.random().publicKey();
const as = (wallet: string) => ({ Authorization: 'Bearer ' + mintSession(wallet) });
const list = async (wallet: string, query = '') => (await request(app).get('/api/contacts' + query).set(as(wallet))).body;

let ownersContact: string;

beforeEach(() => {
  db.reset();
  ownersContact = db.contact.seed({ displayName: 'Ada', email: 'ada@example.test', ownerWallet: OWNER }).id;
});

describe('contacts API', () => {
  it('refuses every route without a session', async () => {
    const calls = [
      request(app).get('/api/contacts'),
      request(app).post('/api/contacts').send({ displayName: 'Bo', email: 'bo@example.test' }),
      request(app).put('/api/contacts/' + ownersContact).send({ displayName: 'Bo', email: 'bo@example.test' }),
      request(app).delete('/api/contacts?id=' + ownersContact),
      request(app).post('/api/contacts/import').send({ csv: 'displayName,email\nBo,bo@example.test' }),
    ];
    for (const res of await Promise.all(calls)) expect(res.status).toBe(401);
    expect(db.contact.rows()).toHaveLength(1);
  });

  it('stamps the signed-in wallet as owner, whatever the body says', async () => {
    const res = await request(app).post('/api/contacts').set(as(OWNER)).send({ displayName: 'Bo', email: 'Bo@Example.test', wallet: FRIEND, ownerWallet: OTHER });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ ownerWallet: OWNER, email: 'bo@example.test', wallet: FRIEND });
  });

  it('shows each wallet only its own contacts', async () => {
    db.contact.seed({ displayName: 'Zed', email: 'zed@example.test', ownerWallet: OTHER });
    expect((await list(OWNER)).items.map((c: { displayName: string }) => c.displayName)).toEqual(['Ada']);
    expect((await list(OTHER)).items.map((c: { displayName: string }) => c.displayName)).toEqual(['Zed']);
    expect((await list(OTHER, '?q=ada')).total).toBe(0);
  });

  it('answers the size of the whole book beside a search that finds nothing, and of no other book', async () => {
    db.contact.seed({ displayName: 'Bo', email: 'bo@example.test', tags: ['VIP', 'Team'], ownerWallet: OWNER });
    db.contact.seed({ displayName: 'Zed', email: 'zed@example.test', tags: ['VIP'], ownerWallet: OTHER });
    const book = { total: 2, vip: 1, team: 1 };
    expect(await list(OWNER, '?q=nobody')).toMatchObject({ items: [], total: 0, book });
    expect(await list(OWNER, '?tag=VIP')).toMatchObject({ total: 1, book });
    expect(await list(OWNER)).toMatchObject({ total: 2, book });
    expect(await list(FRIEND)).toMatchObject({ total: 0, book: { total: 0, vip: 0, team: 0 } });
  });

  it('keeps contacts without an owner to administrators', async () => {
    db.contact.seed({ displayName: 'Legacy', email: 'legacy@example.test', ownerWallet: null });
    expect((await list(OWNER)).items.map((c: { displayName: string }) => c.displayName)).toEqual(['Ada']);
    expect((await list('G_ADMIN')).items.map((c: { displayName: string }) => c.displayName)).toEqual(['Legacy']);
  });

  it("cannot change or delete another wallet's contact", async () => {
    const put = await request(app).put('/api/contacts/' + ownersContact).set(as(OTHER)).send({ displayName: 'Mallory', email: 'm@example.test' });
    expect(put.status).toBe(404);
    const del = await request(app).delete('/api/contacts?id=' + ownersContact).set(as(OTHER));
    expect(del.body).toEqual({ deleted: 0 });
    expect(db.contact.rows()[0]).toMatchObject({ displayName: 'Ada', email: 'ada@example.test' });
  });

  it('lets the owner change and delete their contact', async () => {
    const put = await request(app).put('/api/contacts/' + ownersContact).set(as(OWNER)).send({ displayName: 'Ada L.', email: 'ada@example.test' });
    expect(put.body).toMatchObject({ displayName: 'Ada L.', ownerWallet: OWNER });
    expect((await request(app).delete('/api/contacts?id=' + ownersContact).set(as(OWNER))).body).toEqual({ deleted: 1 });
  });

  it('refuses a duplicate address in one book but allows it in another', async () => {
    const again = await request(app).post('/api/contacts').set(as(OWNER)).send({ displayName: 'Ada again', email: 'ADA@example.test' });
    expect(again.status).toBe(409);
    expect(again.body).toEqual({ error: 'duplicate_contact' });
    expect((await request(app).post('/api/contacts').set(as(OTHER)).send({ displayName: 'Ada', email: 'ada@example.test' })).status).toBe(201);
  });

  it('accepts the page size the recipient picker asks for, up to 1000', async () => {
    expect((await request(app).get('/api/contacts?pageSize=1000').set(as(OWNER))).body.pageSize).toBe(1000);
    expect((await request(app).get('/api/contacts?pageSize=1001').set(as(OWNER))).status).toBe(400);
  });

  it('refuses a contact without any address or with an invalid wallet', async () => {
    expect((await request(app).post('/api/contacts').set(as(OWNER)).send({ displayName: 'Nobody' })).body).toEqual({ error: 'email_or_wallet_required' });
    expect((await request(app).post('/api/contacts').set(as(OWNER)).send({ displayName: 'Bad', wallet: 'G' + 'A'.repeat(55) })).status).toBe(400);
  });

  it('imports into the signed-in book and skips rows already there', async () => {
    const csv = 'displayName,email,wallet,tags\nAda,ada@example.test,,\nBo,bo@example.test,,team|vip\nCy,,' + FRIEND + ',';
    const res = await request(app).post('/api/contacts/import').set(as(OWNER)).send({ csv });
    expect(res.body).toEqual({
      created: 2,
      duplicates: 1,
      invalid: 0,
      total: 3,
      rows: [
        { row: 2, status: 'duplicate', name: 'Ada', reason: 'Already in your contacts (same email).' },
        { row: 3, status: 'created', name: 'Bo' },
        { row: 4, status: 'created', name: 'Cy' },
      ],
    });
    expect(db.contact.rows().find((c) => c.displayName === 'Bo')?.tags).toEqual(['team', 'vip']);
    expect(db.contact.rows().every((c) => c.ownerWallet === OWNER)).toBe(true);
    expect((await list(OTHER)).total).toBe(0);
  });

  it('imports the valid rows of a mixed file and says why each other row was not imported', async () => {
    const csv = [
      'email,name,wallet',
      'dee@example.test,"Dee, Jr.",',
      'not-an-email,Eve,',
      'fay@example.test,,',
      ',Gus,',
      '',
      ',Hal,G' + 'A'.repeat(55),
      'DEE@example.test,Dee again,',
      ',Ivy,' + FRIEND,
    ].join('\r\n');
    const res = await request(app).post('/api/contacts/import').set(as(OWNER)).send({ csv });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      created: 2,
      duplicates: 1,
      invalid: 4,
      total: 7,
      rows: [
        { row: 2, status: 'created', name: 'Dee, Jr.' },
        { row: 3, status: 'invalid', name: 'Eve', reason: 'Email is not a valid email address.' },
        { row: 4, status: 'invalid', reason: 'Name is missing.' },
        { row: 5, status: 'invalid', name: 'Gus', reason: 'Needs an email or a wallet.' },
        { row: 7, status: 'invalid', name: 'Hal', reason: 'Wallet is not a valid Stellar public key (56 characters starting with G).' },
        { row: 8, status: 'duplicate', name: 'Dee again', reason: 'Same email as row 2.' },
        { row: 9, status: 'created', name: 'Ivy' },
      ],
    });
    expect((await list(OWNER)).items.map((c: { displayName: string }) => c.displayName).sort()).toEqual(['Ada', 'Dee, Jr.', 'Ivy']);
  });

  it('keeps several tags several, whether | or ; stands between them (3.14)', async () => {
    await request(app).post('/api/contacts/import').set(as(OWNER)).send({ csv: 'name,email,tags\nBo,bo@example.test,Team;Friends\nCy,cy@example.test,VIP | Team; ' });
    const tags = (name: string) => db.contact.rows().find((c) => c.displayName === name)?.tags;
    expect(tags('Bo')).toEqual(['Team', 'Friends']);
    expect(tags('Cy')).toEqual(['VIP', 'Team']);
  });

  it('reads a file without a header as displayName,email,wallet,tags', async () => {
    const res = await request(app).post('/api/contacts/import').set(as(OWNER)).send({ csv: 'Jo,jo@example.test,,friends' });
    expect(res.body).toMatchObject({ created: 1, rows: [{ row: 1, status: 'created', name: 'Jo' }] });
  });

  it('answers 400 with a readable message for a file with no rows, too many rows or no csv', async () => {
    const send = (body: object) => request(app).post('/api/contacts/import').set(as(OWNER)).send(body);
    const empty = await send({ csv: 'displayName,email\n\n' });
    expect(empty.status).toBe(400);
    expect(empty.body).toEqual({ error: 'no_rows', message: 'The file has no contact rows.' });
    const rows = Array.from({ length: 1001 }, (_, i) => 'P' + i + ',p' + i + '@example.test').join('\n');
    const tooMany = await send({ csv: 'name,email\n' + rows });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body).toEqual({ error: 'too_many_rows', message: 'Import at most 1000 contacts at a time; this file has 1001.' });
    const missing = await send({});
    expect(missing.status).toBe(400);
    expect(missing.body).toEqual({ error: 'validation_failed', message: "Send the file's text as csv." });
    expect(db.contact.rows()).toHaveLength(1);
  });
});
