import { randomUUID } from 'node:crypto';
import { Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../db/client.js', async () => {
  const { createMemoryDb } = await import('./helpers/memory-db.js');
  return { prisma: createMemoryDb() };
});
const clock = vi.hoisted(() => ({ time: 0 }));
vi.mock('../lib/identity-ledger.js', async (load) => {
  const ledger = await load<typeof import('../lib/identity-ledger.js')>();
  return { ...ledger, readIdentityAccount: ledger.makeAccountReader(() => clock.time) };
});

import { prisma } from '../db/client.js';
import { mintSession } from '../lib/jwt.js';
import contacts from '../routes/contacts.js';
import type { MemoryDb } from './helpers/memory-db.js';

const db = prisma as unknown as MemoryDb;
const app = express().use(express.json()).use('/api/contacts', contacts);
const network = Networks.TESTNET;
let ownerWallet: string;
const wallet = Keypair.random().publicKey();
const other = Keypair.random().publicKey();
const displayName = 'Fixture';
const name = 'Demo_2';
const own = (key: string, weight = 1) => ({ key, weight, type: 'ed25519_public_key' });
const active = (id: string, signers = [own(id)]) =>
  Response.json({ account_id: id, signers, thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 } });
const fetchAccount = vi.fn();
const auth = () => ({ Authorization: 'Bearer ' + mintSession(ownerWallet, 'active') });
const create = (fields: object, headers = auth()) => request(app).post('/api/contacts').set(headers).send({ displayName, ...fields });
const edit = (id: string, fields: object) => request(app).put('/api/contacts/' + id).set(auth()).send({ displayName, ...fields });
const list = async () => (await request(app).get('/api/contacts').set(auth())).body.items;
const check = (id: string, headers = auth()) => {
  clock.time += 1000;
  return request(app).post('/api/contacts/' + id + '/check').set(headers);
};
const remove = (id: string) => request(app).delete('/api/contacts?id=' + id).set(auth());
const publish = () => db.verifiedName.seed({ network, name, normalized: 'demo_2', wallet, discoverable: true });

beforeEach(() => {
  vi.stubEnv('JWT_SECRET', randomUUID());
  vi.stubEnv('VERIFIED_NAMES', 'true');
  vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:24080');
  clock.time += 3_600_000;
  db.reset();
  ownerWallet = Keypair.random().publicKey();
  fetchAccount.mockReset().mockImplementation(async (url: string) => active(url.split('/').pop()!));
  vi.stubGlobal('fetch', fetchAccount);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('A-5 and A-7 distinguish email only, pending activation, active and not checked, ignoring supplied labels', async () => {
  const email = await create({ email: 'fixture@example.invalid' });
  expect(email.body.label).toBe('email only');
  expect(fetchAccount).not.toHaveBeenCalled();
  fetchAccount.mockResolvedValueOnce(new Response(null, { status: 404 }));
  const pending = await create({ wallet, label: 'verified', sourceName: name });
  expect(pending.body).toMatchObject({ label: 'not checked', ageSeconds: null });
  expect(fetchAccount).not.toHaveBeenCalled();
  expect((await check(pending.body.id)).body).toMatchObject({ label: 'pending activation', ageSeconds: 0 });
  const second = await create({ wallet: other });
  expect((await check(second.body.id)).body.label).toBe('active');
  fetchAccount.mockRejectedValueOnce(new Error('offline'));
  expect((await check(second.body.id)).body.label).toBe('not checked');
  expect((await list()).find((row: { wallet: string }) => row.wallet === other).label).toBe('not checked');
});

it('A-7 verifies only a saved public match, rechecks visibility and fails closed on an outage', async () => {
  publish();
  expect((await create({ wallet: other, name })).status).toBe(409);
  const saved = await create({ wallet, name });
  expect(saved.body).toMatchObject({ wallet, label: 'not checked', network, ageSeconds: null });
  expect(saved.body.name).toBeUndefined();
  expect((await check(saved.body.id)).body).toMatchObject({ name, wallet, label: 'verified', network, ageSeconds: 0 });
  clock.time += 59_999;
  expect((await list())[0]).toMatchObject({ label: 'verified', ageSeconds: 59 });
  expect(fetchAccount).toHaveBeenCalledTimes(1);
  fetchAccount.mockRejectedValueOnce(new Error('offline'));
  expect((await check(saved.body.id)).body.label).toBe('not checked');
  expect((await list())[0].label).toBe('not checked');
  expect((await check(saved.body.id)).body.label).toBe('verified');
  db.verifiedName.rows()[0].discoverable = false;
  const hidden = (await list())[0];
  expect(hidden.label).toBe('active');
  expect(hidden.name).toBeUndefined();
  expect(hidden.sourceName).toBeUndefined();
  expect((await create({ wallet: other, name })).body).toEqual((await create({ wallet: other, name: 'Absent' })).body);
});

it('says that the username a contact was saved with now belongs to another wallet, and gives neither name nor wallet (3.14)', async () => {
  publish();
  const saved = await create({ wallet, name });
  await create({ wallet: other });
  const row = async () => (await list()).find((c: { id: string }) => c.id === saved.body.id);
  expect(await row()).not.toHaveProperty('nameMoved');
  db.verifiedName.rows()[0].wallet = other;
  expect(await row()).toMatchObject({ wallet, nameMoved: true });
  expect(await row()).not.toHaveProperty('name');
  expect((await list()).filter((c: { nameMoved?: true }) => c.nameMoved)).toHaveLength(1);
  // Hidden again, the name says nothing about anyone.
  db.verifiedName.rows()[0].discoverable = false;
  expect(await row()).not.toHaveProperty('nameMoved');
  // An address the host then chose without the username is no longer tied to it.
  db.verifiedName.rows()[0].discoverable = true;
  await edit(saved.body.id, { wallet: ownerWallet });
  expect(await row()).not.toHaveProperty('nameMoved');
});

it('A-8 keeps verification across metadata edits but never restores it just by changing an address back', async () => {
  publish();
  const { id } = (await create({ wallet, name })).body;
  expect((await check(id)).body.label).toBe('verified');
  expect((await edit(id, { wallet, tags: ['demo'] })).body.label).toBe('verified');
  expect((await edit(id, { wallet: other })).body.label).toBe('not checked');
  expect((await check(id)).body.label).toBe('active');
  expect((await edit(id, { wallet })).body.label).toBe('active');
  expect((await edit(id, { email: 'fixture@example.invalid', wallet: '' })).body.label).toBe('email only');
});

it('A-9 observes only account GETs, no transaction builds or submissions during create, edit, import and delete', async () => {
  const build = vi.spyOn(TransactionBuilder.prototype, 'build');
  const saved = await create({ wallet });
  expect(saved.status).toBe(201);
  await check(saved.body.id);
  expect((await edit(saved.body.id, { wallet: other })).status).toBe(200);
  await check(saved.body.id);
  expect((await remove(saved.body.id)).body.deleted).toBe(1);
  await request(app).post('/api/contacts/import').set(auth()).send({ csv: 'name,wallet\nSample,' + wallet });
  expect(build).not.toHaveBeenCalled();
  expect(fetchAccount.mock.calls.map(([url, options]) => [new URL(url).pathname, options?.method ?? 'GET']))
    .toEqual([['/accounts/' + wallet, 'GET'], ['/accounts/' + other, 'GET']]);
});

it('U8 scopes list, search, edit, delete and CSV duplicate checks to the session network', async () => {
  const remote = db.contact.seed({ ownerWallet, displayName, network: 'local simulation', wallet });
  expect(await list()).toEqual([]);
  expect((await request(app).get('/api/contacts?q=Fixture').set(auth())).body.total).toBe(0);
  expect((await edit(remote.id, { wallet: other })).status).toBe(404);
  expect((await remove(remote.id)).body.deleted).toBe(0);
  const imported = await request(app).post('/api/contacts/import').set(auth()).send({ csv: 'name,wallet\nSample,' + other });
  expect(imported.body.created).toBe(1);
  expect(await list()).toMatchObject([{ wallet: other, network, label: 'not checked' }]);
  expect((await check(remote.id)).status).toBe(404);
  expect(fetchAccount).not.toHaveBeenCalled();
  const forged = await create({ network: 'local simulation', ownerWallet: other, email: 'fixture@example.invalid' });
  expect(forged.body).toMatchObject({ network, ownerWallet });
});

it('U7 charges contact lookups to the same session limit, even on misses', async () => {
  const headers = auth();
  for (let i = 0; i < 30; i++) expect((await create({ wallet, name }, headers)).status).toBe(409);
  expect((await create({ wallet, name }, headers)).status).toBe(429);
  expect((await create({ wallet, name }, auth())).status).toBe(429);
});

it('A-12 restores the old contact response shape and never checks the ledger when off', async () => {
  vi.stubEnv('VERIFIED_NAMES', 'false');
  const result = await create({ wallet, name });
  expect(result.status).toBe(201);
  const [row] = await list();
  expect((await check(row.id)).status).toBe(404);
  for (const item of [result.body, row, (await edit(row.id, { wallet: other })).body]) {
    for (const field of ['network', 'sourceName', 'name', 'label', 'ageSeconds']) expect(item).not.toHaveProperty(field);
  }
  expect(fetchAccount).not.toHaveBeenCalled();
});

it('refreshes only a visible saved wallet and expires its label after 15 minutes', async () => {
  const { id } = (await create({ wallet })).body;
  expect((await check(id, { Authorization: 'Bearer ' + mintSession(other) })).status).toBe(404);
  expect((await request(app).post('/api/contacts/' + id + '/check')).status).toBe(401);
  expect(fetchAccount).not.toHaveBeenCalled();
  expect((await check(id)).body.label).toBe('active');
  clock.time += 900_000;
  expect((await list())[0]).toMatchObject({ label: 'not checked', ageSeconds: null });
  expect(fetchAccount).toHaveBeenCalledTimes(1);
});

it('U8 keeps checks separate even if the same row is visible under another viewer or network', async () => {
  const { id } = (await create({ wallet })).body;
  expect((await check(id)).body.label).toBe('active');
  const row = db.contact.rows()[0];
  const original = ownerWallet;
  row.ownerWallet = ownerWallet = other;
  expect.soft((await list())[0]).toMatchObject({ label: 'not checked', ageSeconds: null });
  row.ownerWallet = ownerWallet = original;
  row.network = 'local simulation';
  vi.stubEnv('NETWORK_PASSPHRASE', row.network);
  expect.soft((await list())[0]).toMatchObject({ label: 'not checked', ageSeconds: null });
  fetchAccount.mockResolvedValueOnce(new Response(null, { status: 404 }));
  expect((await check(id)).body.label).toBe('pending activation');
  row.network = network;
  vi.stubEnv('NETWORK_PASSPHRASE', network);
  expect((await list())[0]).toMatchObject({ label: 'active', ageSeconds: 1 });
  expect(fetchAccount).toHaveBeenCalledTimes(2);
});

it('answers a slow check from its own read even when a second viewer finishes first', async () => {
  const { id } = (await create({ wallet })).body;
  const second = { Authorization: 'Bearer ' + mintSession(other, 'active') };
  const another = await create({ wallet }, second);
  fetchAccount.mockImplementationOnce(async () => {
    expect((await check(another.body.id, second)).body).toMatchObject({ label: 'active', ageSeconds: 0 });
    return new Response(null, { status: 404 });
  });
  expect((await check(id)).body).toMatchObject({ label: 'pending activation', ageSeconds: 1 });
  expect((await list())[0]).toMatchObject({ label: 'pending activation', ageSeconds: 1 });
  const page = await request(app).get('/api/contacts').set(second);
  expect(page.body.items[0]).toMatchObject({ label: 'active', ageSeconds: 0 });
  expect(fetchAccount).toHaveBeenCalledTimes(2);
});

it('never serves a previous success as the answer to a check without a start', async () => {
  const { id } = (await create({ wallet })).body;
  expect((await check(id)).body.label).toBe('active');
  const again = await request(app).post('/api/contacts/' + id + '/check').set(auth());
  expect(again.body).toMatchObject({ label: 'not checked', ageSeconds: null });
  expect(fetchAccount).toHaveBeenCalledTimes(1);
});

it('does not show an unchecked session its own wallet as verified', async () => {
  db.verifiedName.seed({ network, name, normalized: 'demo_2', wallet: ownerWallet, discoverable: true });
  const { id } = (await create({ wallet: ownerWallet, name })).body;
  await check(id);
  const headers = { Authorization: 'Bearer ' + mintSession(ownerWallet, 'not checked') };
  const result = await request(app).get('/api/contacts').set(headers);
  expect(result.body.items[0]).toMatchObject({ wallet: ownerWallet, label: 'active', ageSeconds: 0 });
  expect(result.body.items[0].label).not.toBe('verified');
  expect(result.body.items[0].name).toBeUndefined();
});

it.each([
  ['another signer', [own(wallet), own(other)]],
  ['its own key retired', [own(wallet, 0), own(other)]],
])('A-4 a name no longer counts as verified once its wallet has %s', async (_change, signers) => {
  publish();
  const { id } = (await create({ wallet, name })).body;
  expect((await check(id)).body).toMatchObject({ label: 'verified', name });
  fetchAccount.mockImplementation(async () => active(wallet, signers));
  const checked = (await check(id)).body;
  expect(checked).toMatchObject({ wallet, label: 'active' });
  expect(checked).not.toHaveProperty('name');
  expect((await list())[0]).toMatchObject({ label: 'active' });
  fetchAccount.mockImplementation(async () => active(wallet));
  expect((await check(id)).body).toMatchObject({ label: 'verified', name });
});

it('A-4 an account answer without its signers verifies no name', async () => {
  publish();
  const { id } = (await create({ wallet, name })).body;
  fetchAccount.mockImplementation(async () => Response.json({ account_id: wallet }));
  expect((await check(id)).body.label).toBe('active');
});

it.each([
  ['unsupported signers', 'sole_signer_required'], ['not checked', 'checked_session_required'], [undefined, 'checked_session_required'],
] as const)('A-4 a session with the status "%s" saves contacts by address and none by name, and its own wallet is not verified', async (status, error) => {
  publish();
  const headers = { Authorization: 'Bearer ' + mintSession(ownerWallet, status) };
  for (const wanted of [name, 'Absent']) {
    const refused = await create({ wallet, name: wanted }, headers);
    expect([refused.status, refused.body.error]).toEqual([403, error]);
  }
  expect(db.contact.rows()).toHaveLength(0);
  expect((await create({ wallet }, headers)).status).toBe(201);
  db.verifiedName.seed({ network, name: 'Self_1', normalized: 'self_l', wallet: ownerWallet, discoverable: true });
  const { id } = (await create({ wallet: ownerWallet, name: 'Self_1' })).body;
  expect((await check(id, headers)).body).toMatchObject({ wallet: ownerWallet, label: 'active' });
});

it('does not attach a check to a contact whose address changed while the ledger answered', async () => {
  const { id } = (await create({ wallet })).body;
  fetchAccount.mockImplementationOnce(async () => {
    db.contact.rows()[0].wallet = other;
    return active(wallet);
  });
  expect((await check(id)).status).toBe(409);
  expect((await list())[0]).toMatchObject({ wallet: other, label: 'not checked' });
});

it('counts check requests even without starts and restores the wallet allowance after one hour', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const { id } = (await create({ wallet })).body;
    const press = () => request(app).post('/api/contacts/' + id + '/check').set(auth());
    for (let i = 0; i < 10; i++) expect((await press()).status).toBe(200);
    expect(fetchAccount).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3_599_999);
    clock.time += 3_599_999;
    const limited = await press();
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('1');
    expect(limited.body.retryAfterSeconds).toBe(1);
    expect(fetchAccount).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    clock.time++;
    expect((await press()).body.label).toBe('active');
    expect(fetchAccount).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it('gives Retry-After on an unavailable contact name check', async () => {
  vi.spyOn(db, '$queryRaw').mockRejectedValueOnce(new Error('offline'));
  const result = await create({ wallet, name });
  expect(result.status).toBe(503);
  expect(Number(result.headers['retry-after'])).toBeGreaterThan(0);
  expect(result.body.retryAfterSeconds).toBe(Number(result.headers['retry-after']));
});

it('leaves a start for a sixteenth viewer after fifteen wallets at one address try ten checks each', async () => {
  const gateway = express().set('trust proxy', 'loopback').use(express.json()).use('/api/contacts', contacts);
  async function checksFrom(source: string, count: number) {
    ownerWallet = Keypair.random().publicKey();
    const { id } = (await create({ wallet })).body;
    const headers = { Authorization: 'Bearer ' + mintSession(ownerWallet, 'not checked') };
    let label;
    for (let i = 0; i < count; i++) {
      clock.time += 1000;
      const answer = await request(gateway).post('/api/contacts/' + id + '/check')
        .set(headers).set('X-Forwarded-For', source);
      expect(answer.status).toBe(200);
      label = answer.body.label;
    }
    return label;
  }
  for (let i = 0; i < 15; i++) await checksFrom('192.0.2.1', 10);
  expect(await checksFrom('192.0.2.2', 1)).toBe('active');
  expect(fetchAccount).toHaveBeenCalledTimes(61);
});

it('answers two tabs checking the same row from their own attempts and remembers the later start', async () => {
  const { id } = (await create({ wallet })).body;
  fetchAccount.mockImplementationOnce(async () => {
    expect((await check(id)).body).toMatchObject({ label: 'active', ageSeconds: 0 });
    return new Response(null, { status: 404 });
  });
  expect((await check(id)).body).toMatchObject({ label: 'pending activation', ageSeconds: 1 });
  expect((await list())[0]).toMatchObject({ label: 'active', ageSeconds: 0 });
  expect(fetchAccount).toHaveBeenCalledTimes(2);
});

it('charges a refused check against the viewer’s allowance without taking a ledger start', async () => {
  const { id } = (await create({ wallet })).body;
  for (let i = 0; i < 10; i++) expect((await check('bad')).status).toBe(400);
  expect((await check(id)).status).toBe(429);
  expect(fetchAccount).not.toHaveBeenCalled();
});

it.each(['false', 'true'])('clears two wallet fields to null in succession with verified names %s', async setting => {
  vi.stubEnv('VERIFIED_NAMES', setting);
  const emails = ['ari@example.test', 'lee@example.test'];
  const first = await create({ email: emails[0], wallet });
  const second = await create({ email: emails[1], wallet: other });
  const answers = [
    await edit(first.body.id, { email: emails[0], wallet: '' }),
    await edit(second.body.id, { email: emails[1], wallet: ' ' }),
  ];
  expect(answers.map(answer => answer.status)).toEqual([200, 200]);
  expect(answers.map(answer => answer.body.wallet)).toEqual([null, null]);
  expect(db.contact.rows().map(row => row.wallet)).toEqual([null, null]);
  expect((await create({ email: 'sam@example.test', wallet: '' })).body.wallet).toBeNull();
});
