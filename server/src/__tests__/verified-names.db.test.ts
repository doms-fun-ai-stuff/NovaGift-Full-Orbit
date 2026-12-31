import './setup';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mintSession } from '../lib/jwt.js';
import { raceBehindLock } from './helpers/db-race.js';

vi.mock('../lib/identity-signer.js', () => ({ checkSigner: async () => 'active' }));
vi.mock('../lib/funding.js', () => ({ horizonGet: vi.fn() }));

const network = Networks.TESTNET;
const wallet = () => Keypair.random().publicKey();
const owner = wallet();
const app = express().use(express.json());
let db: PrismaClient;

describe.skipIf(process.env.RUN_DB_TESTS !== 'true')('verified names on PostgreSQL', () => {
  // Replay the real history in a private schema so the migration sees a pre-existing book.
  // Both the routes and direct writes below use that same migrated schema.
  const schema = 'identity_' + randomBytes(8).toString('hex');
  beforeAll(async () => {
    vi.stubEnv('JWT_SECRET', randomUUID());
    vi.stubEnv('NETWORK_PASSPHRASE', network);
    vi.stubEnv('VERIFIED_NAMES', 'true');
    const url = new URL(process.env.DATABASE_URL!);
    url.searchParams.set('schema', schema);
    vi.stubEnv('DATABASE_URL', url.href);
    vi.stubEnv('DIRECT_URL', url.href);
    const root = join(__dirname, '../../..');
    const migrations = join(root, 'prisma/migrations');
    const target = '20261224130000_verified_names';
    const sql = (id: string) => readFileSync(join(migrations, id, 'migration.sql'), 'utf8');
    const earlier = readdirSync(migrations).filter(id => /^\d/.test(id) && id < target).sort().map(sql);
    const input = [
      'BEGIN;',
      `CREATE SCHEMA IF NOT EXISTS "${schema}"; SET LOCAL search_path TO "${schema}";`,
      ...earlier,
      `INSERT INTO "Contact" ("id", "ownerWallet", "displayName", "email", "updatedAt")
       VALUES ('clegacy000000000000000000', '${owner}', 'Fixture', 'book@example.invalid', CURRENT_TIMESTAMP);`,
      sql(target),
      sql('20261224131000_verified_names_reserved'),
      'COMMIT;',
    ].join('\n');
    const cli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const result = spawnSync(process.execPath, [cli, 'db', 'execute', '--stdin', '--schema', 'prisma/schema.prisma'], {
      cwd: root, input, stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, CHECKPOINT_DISABLE: '1' },
    });
    if (result.status !== 0) throw new Error('Migration over a populated Contact table failed');
    db = (await import('../db/client.js')).prisma;
    app.use('/api/names', (await import('../routes/verified-names.js')).default);
    app.use('/api/contacts', (await import('../routes/contacts.js')).default);
  }, 30_000);

  afterAll(async () => {
    try {
      if (db) await db.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await db?.$disconnect();
      vi.unstubAllEnvs();
    }
  });

  const reserve = (who: string, name: string) => request(app).post('/api/names/me')
    .auth(mintSession(who, 'active'), { type: 'bearer' }).send({ name });
  const insert = (who: string, name: string, normalized: string, net: string = network) =>
    db.verifiedName.create({ data: { network: net, wallet: who, name, normalized } });

  it('A-7 migrates a saved contact without hiding it from its owner or sharing it', async () => {
    const list = async (who: string) => (await request(app).get('/api/contacts')
      .auth(mintSession(who, 'active'), { type: 'bearer' })).body.items;
    expect(await list(owner)).toMatchObject([{ displayName: 'Fixture', network, label: 'email only' }]);
    expect(await list(wallet())).toEqual([]);
  });

  it('clears two contacts in succession without colliding on a blank wallet', async () => {
    const ownerWallet = wallet();
    const contacts = await Promise.all(['Ari', 'Lee'].map(displayName => db.contact.create({
      data: { ownerWallet, displayName, network, email: displayName.toLowerCase() + '@example.test', wallet: wallet() },
    })));
    for (const { id, email, displayName } of contacts) {
      const result = await request(app).put('/api/contacts/' + id).auth(mintSession(ownerWallet, 'active'), { type: 'bearer' })
        .send({ displayName, email, wallet: '' });
      expect(result.status).toBe(200);
    }
    expect(await db.contact.count({ where: { ownerWallet, network, wallet: null } })).toBe(2);
  });

  it('A-8 clears the lookup link on a direct wallet change but keeps it for a display edit', async () => {
    const id = 'c' + randomBytes(12).toString('hex');
    await db.$executeRaw`INSERT INTO "Contact" ("id","ownerWallet","displayName","wallet","sourceName","updatedAt")
      VALUES (${id}, ${owner}, 'Fixture', ${wallet()}, 'DemoLink', CURRENT_TIMESTAMP)`;
    const source = async () => (await db.contact.findUniqueOrThrow({ where: { id } })).sourceName;
    await db.$executeRaw`UPDATE "Contact" SET "displayName"='Edited' WHERE "id"=${id}`;
    expect(await source()).toBe('DemoLink');
    await db.$executeRaw`UPDATE "Contact" SET "wallet"=${wallet()} WHERE "id"=${id}`;
    expect(await source()).toBeNull();
  });

  it('A-3 overlaps two reservations behind a table lock and keeps exactly one normalized name', async () => {
    const results = await raceBehindLock('VerifiedName', () => [
      reserve(wallet(), 'Fl0w_1'), reserve(wallet(), 'FLOW_i'),
    ]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    expect(await db.verifiedName.count({ where: { network, normalized: 'flow_l' } })).toBe(1);
  });

  it('A-1 and A-2 reject case collisions and a second name for one wallet, scoped by network', async () => {
    const who = wallet();
    await insert(who, 'Demo', 'demo');
    await expect(insert(wallet(), 'DEMO', 'demo')).rejects.toMatchObject({ code: 'P2002' });
    await expect(insert(who, 'Other', 'other')).rejects.toMatchObject({ code: 'P2002' });
    await insert(who, 'Demo', 'demo', 'local simulation');
    expect(await db.verifiedName.count({ where: { wallet: who } })).toBe(2);
  });

  it('A-3 checks spelling, normalized form and reserved words on direct SQL writes', async () => {
    for (const [name, normalized] of [['Ab_10', 'ab_10'], ['a', 'a'], ['a-b', 'a-b'], ['adM1n', 'admln']]) {
      await expect(db.$executeRaw`INSERT INTO "VerifiedName" ("network","wallet","name","normalized")
        VALUES (${network}, ${wallet()}, ${name}, ${normalized})`).rejects.toMatchObject({ meta: { code: '23514' } });
    }
  });

  it('S2 enforces the stricter reserved words directly, without banning short substrings', async () => {
    for (const [name, normalized] of [
      ['Nova_Gift', 'nova_glft'], ['NovaGift_Official', 'novaglft_offlclal'],
      ['NovaGiftSupport', 'novaglftsupport'], ['admin_', 'admln_'], ['_support', '_support'],
    ]) {
      await expect(db.$executeRaw`INSERT INTO "VerifiedName" ("network","wallet","name","normalized")
        VALUES (${network}, ${wallet()}, ${name}, ${normalized})`).rejects.toMatchObject({ meta: { code: '23514' } });
    }
    for (const name of ['teamwork', 'helper']) {
      expect(await db.$executeRaw`INSERT INTO "VerifiedName" ("network","wallet","name","normalized")
        VALUES (${network}, ${wallet()}, ${name}, ${name})`).toBe(1);
    }
  });

  it('S2 agrees with TypeScript for generated ASCII names, digit substitutions and separators', async () => {
    const { normalizeName, isReservedName } = await import('../lib/verified-names.js');
    const cases = new Set<string>();
    for (const word of ['NovaGift', 'NovaGiftStudio', 'Admin', 'Support', 'Official', 'Help', 'Security', 'Team', 'Orbit']) {
      for (const base of [word, word.toLowerCase().replace(/o/g, '0').replace(/[il]/g, '1')]) {
        for (let i = 0; i <= base.length; i++) {
          const spaced = base.slice(0, i) + '__' + base.slice(i);
          cases.add(spaced);
          cases.add('x' + spaced + 'y');
        }
      }
    }
    for (const name of cases) {
      // Isolate each spelling from collisions so only the CHECKs decide.
      const write = db.$executeRaw`INSERT INTO "VerifiedName" ("network","wallet","name","normalized")
        VALUES (${randomUUID()}, ${wallet()}, ${name}, ${normalizeName(name)})`;
      if (isReservedName(normalizeName(name))) await expect(write, name).rejects.toMatchObject({ meta: { code: '23514' } });
      else await expect(write, name).resolves.toBe(1);
    }
  }, 20_000);

  it('A-6 searches the public spelling with only ASCII case folded and literal underscores', async () => {
    const who = wallet();
    await insert(who, 'Z_Oi1', 'z_oll');
    const ask = (name: string) => request(app).post('/api/names/lookup')
      .auth(mintSession(owner, 'active'), { type: 'bearer' }).send({ name });
    const hidden = await ask('z_oi1');
    expect(hidden.status).toBe(404);
    expect(hidden.text).toBe((await ask('missing')).text);
    await db.verifiedName.updateMany({ where: { wallet: who }, data: { discoverable: true } });
    expect((await ask('z_oI1')).body).toEqual({ name: 'Z_Oi1', network, wallet: who });
    for (const other of ['z_0i1', 'z_ol1', 'z_oil', 'zxoi1']) {
      expect((await ask(other)).text).toBe(hidden.text);
    }
  });

  it('U3 prevents direct rename, transfer, network change and release but permits opting in', async () => {
    const who = wallet();
    await insert(who, 'Test', 'test');
    const denied = { meta: { code: '23514' } };
    await expect(db.$executeRaw`UPDATE "VerifiedName" SET "name"='TEST' WHERE "wallet"=${who}`).rejects.toMatchObject(denied);
    await expect(db.$executeRaw`UPDATE "VerifiedName" SET "wallet"=${wallet()} WHERE "wallet"=${who}`).rejects.toMatchObject(denied);
    await expect(db.$executeRaw`UPDATE "VerifiedName" SET "network"='local simulation' WHERE "wallet"=${who}`).rejects.toMatchObject(denied);
    await expect(db.$executeRaw`DELETE FROM "VerifiedName" WHERE "wallet"=${who}`).rejects.toMatchObject(denied);
    expect(await db.$executeRaw`UPDATE "VerifiedName" SET "discoverable"=true WHERE "wallet"=${who}`).toBe(1);
  });
});
