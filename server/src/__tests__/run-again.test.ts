// "Run it again" (feature 09), the request itself: POST /api/qr/projects/:id/run-again.
// What the draft starts from is stored in one column of its own row, Project.startsFrom.
// The database is a stand-in that knows two tables only, Project and ProjectCreateKey, and
// throws when anything else is touched: a hold, a ticket, a pass, a deposit, the outgoing
// queue or a notification cannot be written without failing every test here. The real
// tables are checked in run-again.db.test.ts.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import express from 'express';

const OWNER = 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG';
const STRANGER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const LOOK = { version: 1, assetVersion: 2, wrap: 'card', skin: 'signature', reveal: 'unfold', celebration: 'confetti' };
const START = { presentation: LOOK, note: 'Thank you for helping at launch night.', senderName: 'The volunteers desk', suggestedAmount: '3', suggestedCount: 2, wordsLeftBehind: null };

type Row = Record<string, unknown>;
const store = vi.hoisted(() => ({
  projects: new Map<string, Row>(),
  keys: new Map<string, { slot: string; fingerprint: string; projectId: string; createdAt: Date }>(),
  created: 0,
  reads: [] as Array<{ model: string; args: Row }>,
  writes: [] as Array<{ model: string; method: string; args: Row }>,
  who: { wallet: 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG', role: undefined as string | undefined },
  failNextRead: false,
  refusedReads: 0,
}));

vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: { auth?: unknown }, _res: unknown, next: () => void) => {
    req.auth = { ...store.who };
    next();
  },
}));

const unique = () => Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
/** Any table or method the stand-in does not list is a failure, not an empty answer. */
const only = <T extends object>(name: string, known: T): T =>
  new Proxy(known, {
    get(target, key) {
      if (key in target || typeof key === 'symbol' || key === 'then') return (target as Row)[key as string];
      throw new Error('the request touched ' + name + '.' + String(key));
    },
  });
vi.mock('../db/client.js', () => ({
  prisma: only('prisma', {
    project: only('project', {
      // The original, and a draft to be emptied, are asked for by id and owner together: another wallet's row is never loaded.
      findFirst: async (args: { where: { id: string; ownerWallet: string }; select?: Row }) => {
        store.reads.push({ model: 'project', args });
        if (store.failNextRead) {
          store.failNextRead = false;
          throw new Error('connection refused for secret-database-address');
        }
        const row = store.projects.get(args.where.id);
        const mine = !!row && typeof args.where.ownerWallet === 'string' && row.ownerWallet === args.where.ownerWallet;
        if (row && !mine) store.refusedReads += 1;
        return mine ? { qrEvent: null, recipients: [], ...row } : null;
      },
      findUnique: async (args: { where: { id: string }; select?: Row }) => {
        store.reads.push({ model: 'project', args });
        if (store.failNextRead) {
          store.failNextRead = false;
          throw new Error('connection refused for secret-database-address');
        }
        return store.projects.get(args.where.id) ?? null;
      },
      // One statement writes the project and its key row, or neither (the nested create).
      create: async (args: { data: Row & { createKey: { create: { slot: string; fingerprint: string } } } }) => {
        const { createKey, ...fields } = args.data;
        await Promise.resolve(); // let a request made at the same time interleave
        if (store.keys.has(createKey.create.slot)) throw unique();
        store.writes.push({ model: 'project', method: 'create', args });
        const project = { id: 'draft-' + ++store.created, startsFrom: null, ...fields, issueAt: null };
        store.projects.set(project.id, project);
        store.keys.set(createKey.create.slot, { ...createKey.create, projectId: project.id, createdAt: new Date() });
        return project;
      },
      // The one change the route may make to a row that exists: emptying the stored start of the caller's own draft.
      updateMany: async (args: { where: { id: string; ownerWallet: string; status: string; qrEvent?: null }; data: Row }) => {
        store.writes.push({ model: 'project', method: 'updateMany', args });
        const row = store.projects.get(args.where.id);
        if (!row || row.ownerWallet !== args.where.ownerWallet || row.status !== args.where.status) return { count: 0 };
        if ('qrEvent' in args.where && row.qrEvent) return { count: 0 };
        // The database's own "no value" is a marker object of the client; anything else is the JSON to store.
        const value = args.data.startsFrom as Row | null;
        row.startsFrom = value && typeof value === 'object' && 'presentation' in value ? value : null;
        return { count: 1 };
      },
    }),
    projectCreateKey: only('projectCreateKey', {
      findUnique: async (args: { where: { slot: string } }) => {
        store.reads.push({ model: 'projectCreateKey', args });
        return store.keys.get(args.where.slot) ?? null;
      },
    }),
  }),
}));

/** A freshly started API process: its own module state, the shared tables. */
async function apiProcess() {
  vi.resetModules();
  const { default: runAgain } = await import('../routes/run-again.js');
  return express().use(express.json()).use('/api/qr', runAgain);
}

/** What the database returns for the columns the route selects: a Standard campaign sent to two people. */
function original(over: Row = {}): Row {
  return {
    kind: 'STANDARD', assetCode: 'XLM', ownerWallet: OWNER,
    qrEvent: { eventType: 'DIRECT', poolSize: 1, amountAtomic: 60_000_000n, metadata: { presentation: LOOK, note: 'Thank you for helping at launch night.', senderName: 'The volunteers desk', timeZone: 'America/Toronto' } },
    recipients: [
      { name: 'Maya (test persona)', email: 'maya@inbox.test', wallet: null, amount: '3' },
      { name: 'Lee (test persona)', email: 'lee@inbox.test', wallet: null, amount: '3' },
    ],
    ...over,
  };
}

const press = (app: express.Express, id: string, key: string | null, body: object = { name: 'Launch night, second round' }) => {
  const call = request(app).post('/api/qr/projects/' + id + '/run-again').set('Authorization', 'Bearer owner-token');
  return (key === null ? call : call.set('Idempotency-Key', key)).send(body);
};
const blank = (app: express.Express, id: string) => request(app).delete('/api/qr/projects/' + id + '/run-again').set('Authorization', 'Bearer owner-token');
const words = (app: express.Express, id: string, body: object) =>
  request(app).patch('/api/qr/projects/' + id + '/run-again').set('Authorization', 'Bearer owner-token').send(body);
const NOT_FOUND = { error: 'project_not_found', message: 'Project not found' };

beforeEach(() => {
  store.projects.clear();
  store.keys.clear();
  store.created = 0;
  store.reads.length = 0;
  store.writes.length = 0;
  store.who.wallet = OWNER;
  store.who.role = undefined;
  store.failNextRead = false;
  store.refusedReads = 0;
  store.projects.set('original-1', original());
});
afterAll(() => vi.resetModules());

describe('POST /api/qr/projects/:id/run-again', () => {
  it('I-1 makes a new draft of the same kind and asset for the caller, under the name typed now, and stores what it starts from in its own row', async () => {
    const res = await press(await apiProcess(), 'original-1', 'again-key-0001');
    expect(res.status).toBe(200);
    expect(res.headers['idempotent-replayed']).toBeUndefined();
    // The answer is the stored draft and nothing beside it: what it starts from is one of its columns.
    expect(Object.keys(res.body)).toEqual(['project']);
    expect(res.body.project).toEqual({
      id: 'draft-1', name: 'Launch night, second round', kind: 'STANDARD', assetCode: 'XLM', budget: '6', status: 'DRAFT', ownerWallet: OWNER, issueAt: null,
      startsFrom: START,
    });
    expect(store.projects.get('draft-1')?.startsFrom).toEqual(START);
  });

  it('I-2 asks the database for ten named columns of the original and no others, only if it is the caller\'s, and writes one row: six values and the start with its six keys', async () => {
    await press(await apiProcess(), 'original-1', 'again-key-0002');
    const [read] = store.reads.filter((r) => r.model === 'project');
    expect(read.args).toEqual({
      where: { id: 'original-1', ownerWallet: OWNER },
      select: {
        kind: true, assetCode: true,
        qrEvent: { select: { eventType: true, poolSize: true, amountAtomic: true, metadata: true } },
        recipients: { select: { name: true, email: true, wallet: true, amount: true } },
      },
    });
    expect(store.writes).toHaveLength(1);
    const { createKey, ...columns } = store.writes[0].args.data as Row & { createKey: { create: { slot: string; fingerprint: string } } };
    expect(columns).toEqual({ name: 'Launch night, second round', kind: 'STANDARD', assetCode: 'XLM', budget: '6', status: 'DRAFT', ownerWallet: OWNER, startsFrom: START });
    expect(Object.keys(columns.startsFrom as object).sort()).toEqual(['note', 'presentation', 'senderName', 'suggestedAmount', 'suggestedCount', 'wordsLeftBehind']);
    // The key row says who pressed and with which key; what was asked for is kept as a digest, so it names neither project.
    expect(createKey.create.slot).toBe(OWNER + ':again-key-0002');
    expect(createKey.create.fingerprint).toBe(createHash('sha256').update(JSON.stringify(['run-again', 'original-1', 'Launch night, second round'])).digest('hex'));
    // Nothing of the original's identity, people or time zone is written; the message and the look are, in the start only.
    expect(JSON.stringify(store.writes)).not.toMatch(/original-1|maya|\blee\b|inbox\.test|Toronto/i);
    expect(JSON.stringify({ ...columns, startsFrom: null })).not.toMatch(/launch night\.|volunteers desk|signature/i);
  });

  it('I-2 I-3 the route and its rule name no table or helper of money, mail, tickets, passes or people beyond the two reads above', () => {
    const code = ['../routes/run-again.ts', '../lib/run-again.ts']
      .map((file) => readFileSync(new URL(file, import.meta.url), 'utf8'))
      .join('\n')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    for (const word of [
      'outbox', 'sendEmail', 'claimPass', 'qrCode', 'eventDeposit', 'notification', 'giftThankYou', 'contact', 'envelope',
      'holdCapacity', 'depositMemo', 'generateDepositMemo', 'recordDeposit', 'horizon', 'fetch(',
      '$executeRaw', '$queryRaw', '$transaction', '.upsert(', '.createMany(',
      'qrEvent.create', 'recipient.create', 'tokenHash', 'replyKey', 'boundLocator', 'txHash', 'startAt', 'endAt', 'issueAt',
    ]) {
      expect(code.toLowerCase().includes(word.toLowerCase()), 'the code names ' + word).toBe(false);
    }
    // The one "update" is the digest of what was asked for.
    expect(code.match(/\.update\(/g)).toHaveLength(1);
    // No row is deleted: the one "delete" is the name of the request that empties a stored start.
    expect(code.match(/\.delete\(/g)).toHaveLength(1);
    expect(code).toContain("router.delete('/projects/:id/run-again'");
    // The one write to a row that exists empties the stored start of the caller's own draft, and can do nothing else.
    expect(code.match(/\.updateMany\(/g)).toHaveLength(2);
    expect(code.replace(/\s+/g, ' ')).toContain("prisma.project.updateMany({ where: { id: req.params.id, ownerWallet: wallet, status: 'DRAFT' }, data: { startsFrom: Prisma.DbNull }, });");
    expect(code).toContain("createHash('sha256').update(");
    // No key is ever freed here, whatever its age: the row goes with its project (review 5, B2).
    expect(code).not.toContain('.deleteMany(');
    expect(code.match(/prisma\.\w+\.\w+\(/g)?.sort()).toEqual([
      'prisma.project.create(', 'prisma.project.findFirst(', 'prisma.project.findFirst(', 'prisma.project.findFirst(', 'prisma.project.findUnique(',
      'prisma.project.updateMany(', 'prisma.project.updateMany(', 'prisma.projectCreateKey.findUnique(',
    ]);
    // Every read by id names the caller's wallet beside it.
    expect(code.match(/prisma\.project\.findFirst\(\{\s*where: \{ id: req\.params\.id, ownerWallet: wallet \}/g)).toHaveLength(3);
    // The second write to an existing row stores the host's own words in the start, and can set nothing but that column either.
    expect(code.replace(/\s+/g, ' ')).toContain("prisma.project.updateMany({ where: { id: req.params.id, ownerWallet: wallet, status: 'DRAFT', qrEvent: null }, data: { startsFrom: next ?? Prisma.DbNull }, });");
    // What is stored as the start goes through its schema on the way in, in the one statement that writes it.
    expect(code).toContain('startsFromSchema.safeParse(');
  });

  it('I-2 I-3 the stored start is named by nothing else on the server: no route, job or library that moves money, mail or tickets reads it', () => {
    const root = new URL('../', import.meta.url);
    const naming: string[] = [];
    const walk = (dir: URL) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const at = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir);
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__') walk(at);
        } else if (/\.(ts|mjs|js)$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name) && readFileSync(at, 'utf8').includes('startsFrom')) {
          naming.push(at.pathname.slice(root.pathname.length));
        }
      }
    };
    walk(root);
    expect(naming.sort()).toEqual(['lib/run-again.ts', 'routes/run-again.ts']);
  });

  it.each([
    ['a start of its own', { startsFrom: { ...START, note: 'Write to maya@inbox.test' } }],
    ['an email', { email: 'maya@inbox.test' }],
    ['a wallet', { wallet: STRANGER }],
    ['a deposit memo', { depositMemo: 'NG-ABCDEFGHJK' }],
    ['a link', { claimUrl: 'https://novagift.test/claim-pass/abc123' }],
    ['a date', { startAt: '2026-12-24T18:30:00.000Z' }],
    ['a message', { note: 'Thank you Maya' }],
    ['a look', { presentation: LOOK }],
    ['an amount and a count', { suggestedAmount: '500', suggestedCount: 500 }],
  ])('I-2 through the request: a body that offers %s is refused, and nothing is written', async (_what, extra) => {
    const res = await press(await apiProcess(), 'original-1', 'again-key-0020', { name: 'Named', ...extra });
    expect([res.status, res.body.error]).toEqual([400, 'validation_failed']);
    expect([store.writes.length, store.keys.size, store.projects.size]).toEqual([0, 0, 1]);
  });

  it.each([
    ['an email address', 'Questions go to desk@novagift.test please.', 'desk@novagift.test'],
    ['a wallet address', 'Send it back to ' + STRANGER + ' if unused.', STRANGER],
    ['a deposit memo', 'Funded with memo NG-ABCDEFGHJK last time.', 'NG-ABCDEFGHJK'],
    ['a link', 'Collect it at https://novagift.test/claim-pass/abc123 today.', 'claim-pass'],
    ['a date', 'See you again on 2026-12-24.', '2026-12-24'],
    ['the name of a recipient', 'Thank you Maya and everyone.', 'Maya'],
  ])('I-2 through the rule: an original whose message holds %s gives a draft whose stored start has no message', async (_what, note, detail) => {
    store.projects.set('original-1', original({
      qrEvent: { eventType: 'DIRECT', poolSize: 1, amountAtomic: 60_000_000n, metadata: { presentation: LOOK, note, senderName: 'The volunteers desk' } },
    }));
    const res = await press(await apiProcess(), 'original-1', 'again-key-0021');
    expect(res.status).toBe(200);
    expect(res.body.project.startsFrom).toEqual({ ...START, note: null, wordsLeftBehind: detail === 'Maya' ? 'names_recipient' : 'private_detail' });
    expect(JSON.stringify(store.writes) + res.text).not.toContain(detail);
  });

  it('a stored value the start cannot hold is the server\'s matter, not the host\'s mistake: the draft is made, with no start (review N6)', async () => {
    // A message longer than the start allows: no route writes one today, but the row could hold it.
    store.projects.set('original-1', original({
      qrEvent: { eventType: 'DIRECT', poolSize: 1, amountAtomic: 60_000_000n, metadata: { presentation: LOOK, note: 'word '.repeat(101).trim(), senderName: 'The volunteers desk' } },
    }));
    const res = await press(await apiProcess(), 'original-1', 'again-key-0030');
    expect([res.status, res.body.error]).toEqual([200, undefined]);
    expect([res.body.project.startsFrom, res.body.project.budget, res.body.project.status]).toEqual([null, '6', 'DRAFT']);
    expect('startsFrom' in (store.writes[0].args.data as Row)).toBe(false);
  });

  it('a project that was set up but holds nothing to start from makes a draft with no stored start', async () => {
    // A Standard ledger whose recipients were all removed again, with no look and no words.
    store.projects.set('emptied', original({ recipients: [], qrEvent: { eventType: 'DIRECT', poolSize: 1, amountAtomic: 0n, metadata: null } }));
    const res = await press(await apiProcess(), 'emptied', 'again-key-0022');
    expect([res.status, res.body.project.startsFrom, res.body.project.budget]).toEqual([200, null, '0']);
    expect('startsFrom' in (store.writes[0].args.data as Row)).toBe(false);
  });

  it.each([
    ['a QR draft whose event was never set up (as Run it again itself makes one)', { kind: 'QR_EVENT', qrEvent: null, recipients: [] }],
    ['a Standard draft with nobody on its list', { qrEvent: null, recipients: [] }],
    ['a Standard draft with a list whose funding was never prepared', { qrEvent: null }],
  ])('only a project that was set up can be run again: %s is refused in words, and nothing is written', async (_what, over) => {
    store.projects.set('not-yet', original(over));
    const res = await press(await apiProcess(), 'not-yet', 'again-key-0050');
    expect([res.status, res.body]).toEqual([409, {
      error: 'nothing_to_run_again',
      message: 'This project has not been set up yet, so there is nothing to run again. Set up its event or prepare its funding first.',
    }]);
    expect([store.writes.length, store.keys.size]).toEqual([0, 0]);
    // The same key is free afterwards: once the project is set up, the same press works.
    store.projects.set('not-yet', original());
    expect((await press(await apiProcess(), 'not-yet', 'again-key-0050')).status).toBe(200);
  });

  it('a project that was set up can be run again whatever happened next: only prepared, funded, sent or live, ended', async () => {
    const api = await apiProcess();
    for (const [index, status] of ['DRAFT', 'FUNDED', 'ACTIVE', 'ENDED'].entries()) {
      store.projects.set('original-1', original({ status }));
      const res = await press(api, 'original-1', 'again-key-006' + index);
      expect([status, res.status, res.body.project.status]).toEqual([status, 200, 'DRAFT']);
    }
  });

  it('another wallet learns nothing from the refusal: a project that is not set up and is not theirs is the same 404', async () => {
    store.projects.set('not-yet', original({ qrEvent: null, recipients: [] }));
    store.who.wallet = STRANGER;
    const res = await press(await apiProcess(), 'not-yet', 'again-key-0051');
    expect([res.status, res.body]).toEqual([404, NOT_FOUND]);
  });

  it('the host can start from a blank draft instead: the stored start of their own draft is emptied, and nothing else is changed', async () => {
    const api = await apiProcess();
    const draftId = (await press(api, 'original-1', 'again-key-0023')).body.project.id as string;
    const before = { ...store.projects.get(draftId) };
    const cleared = await blank(api, draftId);
    expect([cleared.status, cleared.body]).toEqual([200, { cleared: true }]);
    expect(store.projects.get(draftId)).toEqual({ ...before, startsFrom: null });
    const [write] = store.writes.filter((w) => w.method === 'updateMany');
    expect(write.args.where).toEqual({ id: draftId, ownerWallet: OWNER, status: 'DRAFT' });
    expect(Object.keys(write.args.data as Row)).toEqual(['startsFrom']);
    // Asking again changes nothing and is not an error.
    expect((await blank(api, draftId)).status).toBe(200);
  });

  it('I-6 only the owner can empty it, and only while the project is a draft: anyone else gets the 404 of a project that does not exist', async () => {
    const api = await apiProcess();
    const draftId = (await press(api, 'original-1', 'again-key-0024')).body.project.id as string;
    store.who.wallet = STRANGER;
    const theirs = await blank(api, draftId);
    const missing = await blank(api, 'no-such-project');
    expect([theirs.status, theirs.body, missing.text]).toEqual([404, NOT_FOUND, theirs.text]);
    store.who.role = 'admin';
    expect((await blank(api, draftId)).status).toBe(404);
    expect(store.projects.get(draftId)?.startsFrom).toEqual(START);
    store.who.wallet = OWNER;
    store.who.role = undefined;
    store.projects.get(draftId)!.status = 'ACTIVE';
    const late = await blank(api, draftId);
    expect([late.status, late.body.error]).toEqual([409, 'not_a_draft']);
    expect(store.projects.get(draftId)?.startsFrom).toEqual(START);
  });

  it('I-6 a project of another wallet answers exactly as one that does not exist, and nothing is made', async () => {
    const api = await apiProcess();
    store.who.wallet = STRANGER;
    const theirs = await press(api, 'original-1', 'again-key-0003');
    const missing = await press(api, 'no-such-project', 'again-key-0004');
    expect([theirs.status, theirs.body]).toEqual([404, NOT_FOUND]);
    expect([missing.status, missing.text, missing.headers['content-type']]).toEqual([theirs.status, theirs.text, theirs.headers['content-type']]);
    expect([store.writes.length, store.keys.size, store.projects.size]).toEqual([0, 0, 1]);
    // Review N1: the other wallet's project, its event and its recipients were never loaded. The database was asked
    // for a project with this id that belongs to the caller, and answered none.
    const asked = store.reads.filter((r) => r.model === 'project').map((r) => (r.args.where as Row).ownerWallet);
    expect(asked).toEqual([STRANGER, STRANGER]);
    expect(store.refusedReads).toBe(1);
  });

  it('I-6 an administrator who is not the owner, and anyone on a project with no owner, get the same 404', async () => {
    const api = await apiProcess();
    store.who.wallet = STRANGER;
    store.who.role = 'admin';
    expect((await press(api, 'original-1', 'again-key-0005')).body).toEqual(NOT_FOUND);
    store.projects.set('ownerless', original({ ownerWallet: null }));
    expect((await press(api, 'ownerless', 'again-key-0006')).body).toEqual(NOT_FOUND);
    store.who.wallet = OWNER;
    expect((await press(api, 'ownerless', 'again-key-0007')).status).toBe(404);
    expect(store.writes).toHaveLength(0);
  });

  it('I-6 a double press makes one draft: the same key twice together, and once more afterwards, answer with the same project', async () => {
    const api = await apiProcess();
    const [a, b] = await Promise.all([press(api, 'original-1', 'again-key-0008'), press(api, 'original-1', 'again-key-0008')]);
    const c = await press(api, 'original-1', 'again-key-0008');
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(new Set([a.body.project.id, b.body.project.id, c.body.project.id]).size).toBe(1);
    expect([a, b].filter((r) => r.headers['idempotent-replayed'] === 'true')).toHaveLength(1);
    expect(c.headers['idempotent-replayed']).toBe('true');
    expect(c.body.project).toEqual(a.body.project);
    expect([store.writes.length, store.keys.size]).toEqual([1, 1]);
  });

  it('I-6 a retry that reaches another API process, or one restarted since, returns the first draft', async () => {
    const first = await press(await apiProcess(), 'original-1', 'again-key-0009');
    const second = await press(await apiProcess(), 'original-1', 'again-key-0009');
    expect(second.body.project.id).toBe(first.body.project.id);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(store.writes).toHaveLength(1);
  });

  it('I-6 a deliberate second press, with its own key, makes a second draft', async () => {
    const api = await apiProcess();
    const first = await press(api, 'original-1', 'again-key-0010');
    const second = await press(api, 'original-1', 'again-key-0011');
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body.project.id).not.toBe(first.body.project.id);
    expect(second.headers['idempotent-replayed']).toBeUndefined();
    expect(store.writes).toHaveLength(2);
  });

  it('refuses a key already used for another name or another project, with the project route\'s own code and message', async () => {
    const api = await apiProcess();
    store.projects.set('original-2', original());
    await press(api, 'original-1', 'again-key-0012');
    const reused = { error: 'idempotency_key_reused', message: 'This Idempotency-Key was already used to create a different project' };
    const renamed = await press(api, 'original-1', 'again-key-0012', { name: 'Another name' });
    const other = await press(api, 'original-2', 'again-key-0012');
    expect([renamed.status, renamed.body, other.status, other.body]).toEqual([409, reused, 409, reused]);
    expect(store.writes).toHaveLength(1);
  });

  it('returns the first draft however old its key is, and creates afresh only once that draft was deleted', async () => {
    const api = await apiProcess();
    const a = await press(api, 'original-1', 'again-key-0013');
    store.keys.get(OWNER + ':again-key-0013')!.createdAt = new Date(Date.now() - 49 * 60 * 60 * 1000);
    const b = await press(api, 'original-1', 'again-key-0013');
    expect([b.status, b.headers['idempotent-replayed'], b.body.project.id]).toEqual([200, 'true', a.body.project.id]);
    expect(store.writes).toHaveLength(1);
    // The draft is deleted; its key row goes with it (ON DELETE CASCADE).
    store.projects.delete(a.body.project.id);
    store.keys.delete(OWNER + ':again-key-0013');
    const c = await press(api, 'original-1', 'again-key-0013');
    expect([c.status, c.headers['idempotent-replayed']]).toEqual([200, undefined]);
    expect(c.body.project.id).not.toBe(a.body.project.id);
  });

  it('a key that made a gift, two days old, is refused as a key used for something else, and its row stays (review 5, B2)', async () => {
    const slot = OWNER + ':gift-key-0001';
    const row = { slot, fingerprint: 'what the gift form asked for', projectId: 'gift-1', createdAt: new Date(Date.now() - 49 * 60 * 60 * 1000) };
    store.projects.set('gift-1', original());
    store.keys.set(slot, { ...row });
    const res = await press(await apiProcess(), 'original-1', 'gift-key-0001');
    expect([res.status, res.body.error]).toEqual([409, 'idempotency_key_reused']);
    expect(store.keys.get(slot)).toEqual(row);
    expect(store.writes).toHaveLength(0);
  });

  it('accepts the key in the body as the project route does, and requires one: no key, no draft', async () => {
    const api = await apiProcess();
    const inBody = await press(api, 'original-1', null, { name: 'Launch night, second round', idempotencyKey: 'again-key-0014' });
    expect([inBody.status, store.keys.has(OWNER + ':again-key-0014')]).toEqual([200, true]);
    const none = await press(api, 'original-1', null);
    expect([none.status, none.body.error]).toEqual([400, 'idempotency_key_required']);
    const malformed = await press(api, 'original-1', 'short');
    expect([malformed.status, malformed.body]).toEqual([400, {
      error: 'invalid_idempotency_key',
      message: 'Idempotency-Key must be 8 to 128 letters, digits, dots, dashes, colons or underscores',
    }]);
    expect(store.writes).toHaveLength(1);
  });

  it('requires a name of 1 to 100 characters, trims it, and refuses any other field (a budget, an owner, a status)', async () => {
    const api = await apiProcess();
    for (const body of [{}, { name: '' }, { name: '   ' }, { name: 'x'.repeat(101) }, { name: 7 }]) {
      const res = await press(api, 'original-1', 'again-key-0015', body);
      expect([res.status, res.body.error]).toEqual([400, 'validation_failed']);
    }
    for (const extra of [{ budget: '500' }, { ownerWallet: STRANGER }, { status: 'ACTIVE' }, { kind: 'QR_EVENT' }, { recipients: [] }]) {
      const res = await press(api, 'original-1', 'again-key-0016', { name: 'Named', ...extra });
      expect([res.status, res.body.error]).toEqual([400, 'validation_failed']);
    }
    expect(store.writes).toHaveLength(0);
    const trimmed = await press(api, 'original-1', 'again-key-0017', { name: '  Launch night, second round  ' });
    expect(trimmed.body.project.name).toBe('Launch night, second round');
  });

  it('a QR event becomes a QR draft with no event: budget is gift amount times gift count, and its stored words stay behind', async () => {
    store.projects.set('event-1', original({
      kind: 'QR_EVENT', recipients: [],
      qrEvent: { eventType: 'POOL', poolSize: 3, amountAtomic: 30_000_000n, metadata: { presentation: LOOK, note: 'left behind', senderName: 'left behind too' } },
    }));
    const res = await press(await apiProcess(), 'event-1', 'again-key-0018', { name: 'Volunteer Night, spring' });
    expect(res.body.project).toMatchObject({ kind: 'QR_EVENT', budget: '9', status: 'DRAFT', name: 'Volunteer Night, spring' });
    expect(res.body.project.startsFrom).toEqual({ presentation: LOOK, note: null, senderName: null, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: null });
    expect(res.text).not.toContain('left behind');
  });

  it('answers a database failure with the general error and says nothing of its cause', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    store.failNextRead = true;
    const res = await press(await apiProcess(), 'original-1', 'again-key-0019');
    expect([res.status, res.body]).toEqual([500, { error: 'internal_server_error', message: 'Something went wrong on our side. Please try again.' }]);
    expect(JSON.stringify(quiet.mock.calls)).not.toContain('maya');
    quiet.mockRestore();
    expect(store.writes).toHaveLength(0);
  });

  describe('PATCH: the host decides about the words of their draft (review S2)', () => {
    const roster = [{ name: 'Noor (test persona)', email: 'noor@inbox.test', wallet: null }, { name: 'Sam (test persona)', email: 'sam@inbox.test', wallet: STRANGER }];
    const draft = async (api: express.Express, key: string) => (await press(api, 'original-1', key)).body.project.id as string;

    it('an edited message and signature are stored in the start, in those two keys only, and the start no longer says anything was left behind', async () => {
      const api = await apiProcess();
      store.projects.set('original-1', original({
        qrEvent: { eventType: 'DIRECT', poolSize: 1, amountAtomic: 60_000_000n, metadata: { presentation: LOOK, note: 'Thank you Maya and everyone.', senderName: 'The volunteers desk' } },
      }));
      const id = await draft(api, 'again-key-0040');
      expect(store.projects.get(id)?.startsFrom).toEqual({ ...START, note: null, wordsLeftBehind: 'names_recipient' });
      const before = { ...store.projects.get(id) };
      const res = await words(api, id, { note: '  Thank you all, see you soon.  ', senderName: 'The spring desk' });
      const edited = { ...START, note: 'Thank you all, see you soon.', senderName: 'The spring desk', wordsLeftBehind: null };
      expect([res.status, res.body]).toEqual([200, { startsFrom: edited }]);
      expect(store.projects.get(id)).toEqual({ ...before, startsFrom: edited });
      const [write] = store.writes.filter((w) => w.method === 'updateMany');
      expect(write.args.where).toEqual({ id, ownerWallet: OWNER, status: 'DRAFT', qrEvent: null });
      expect(Object.keys(write.args.data as Row)).toEqual(['startsFrom']);
    });

    it('the words can be dropped alone: the design and the suggestions stay', async () => {
      const api = await apiProcess();
      const id = await draft(api, 'again-key-0041');
      const res = await words(api, id, { note: null, senderName: '' });
      expect([res.status, res.body]).toEqual([200, { startsFrom: { ...START, note: null, senderName: null } }]);
      expect(store.projects.get(id)?.startsFrom).toEqual({ ...START, note: null, senderName: null });
    });

    it.each([
      ['a digit', { note: 'See you at 6.', senderName: null }, 'private_detail'],
      ['an email address', { note: 'Write to desk@novagift.test.', senderName: null }, 'private_detail'],
      ['a link', { note: 'More on novagift.app soon.', senderName: null }, 'private_detail'],
      ['a payment reference', { note: 'Paid under NG-ABCDEFGHJK.', senderName: null }, 'private_detail'],
      ['a wallet address as the signature', { note: null, senderName: OWNER }, 'private_detail'],
      ['the name of someone on the draft\'s list', { note: 'Thank you Noor and everyone.', senderName: null }, 'names_recipient'],
      ['a signature that names someone on the list', { note: null, senderName: 'From Sam' }, 'names_recipient'],
      ['the address of someone on the list', { note: 'Ask ' + 'noor' + ' for details', senderName: null }, 'names_recipient'],
    ])('an edited message cannot hold what a carried one cannot: %s is refused and nothing is stored', async (_what, body, reason) => {
      const api = await apiProcess();
      const id = await draft(api, 'again-key-0042');
      store.projects.get(id)!.recipients = roster;
      const res = await words(api, id, body);
      expect([res.status, res.body.error, res.body.reason]).toEqual([400, 'words_not_reusable', reason]);
      expect(typeof res.body.message).toBe('string');
      expect(store.projects.get(id)?.startsFrom).toEqual(START);
      expect(store.writes.filter((w) => w.method === 'updateMany')).toHaveLength(0);
    });

    it('a message over 500 characters or a signature over 60 is refused in words, and nothing is stored', async () => {
      const api = await apiProcess();
      const id = await draft(api, 'again-key-0043');
      for (const body of [{ note: 'word '.repeat(101).trim(), senderName: null }, { note: null, senderName: 'The very long desk '.repeat(4).trim() }]) {
        const res = await words(api, id, body);
        expect([res.status, res.body.error, res.body.reason]).toEqual([400, 'words_not_reusable', 'too_long']);
      }
      expect(store.projects.get(id)?.startsFrom).toEqual(START);
    });

    it('the request takes the two words and nothing else: a look, an amount, a count, a reason or any other field is refused', async () => {
      const api = await apiProcess();
      const id = await draft(api, 'again-key-0044');
      for (const body of [
        { note: 'Thank you.', senderName: null, presentation: LOOK }, { note: 'Thank you.', senderName: null, suggestedAmount: '500' },
        { note: 'Thank you.', senderName: null, suggestedCount: 500 }, { note: 'Thank you.', senderName: null, wordsLeftBehind: 'names_recipient' },
        { note: 'Thank you.', senderName: null, email: 'maya@inbox.test' }, { note: 'Thank you.' }, { senderName: 'The desk' }, { note: 7, senderName: null }, {},
      ]) {
        const res = await words(api, id, body);
        expect([res.status, res.body.error], JSON.stringify(body)).toEqual([400, 'validation_failed']);
      }
      expect(store.projects.get(id)?.startsFrom).toEqual(START);
    });

    it('I-6 only the owner, only on a draft with nothing set up, and only when it has a start', async () => {
      const api = await apiProcess();
      const id = await draft(api, 'again-key-0045');
      const body = { note: 'Thank you all.', senderName: null };
      store.who.wallet = STRANGER;
      const theirs = await words(api, id, body);
      const missing = await words(api, 'no-such-project', body);
      expect([theirs.status, theirs.body, missing.text]).toEqual([404, NOT_FOUND, theirs.text]);
      store.who.role = 'admin';
      expect((await words(api, id, body)).status).toBe(404);
      store.who.wallet = OWNER;
      store.who.role = undefined;
      // Its event or its funding ledger exists: the start is a record now.
      store.projects.get(id)!.qrEvent = { id: 'evt-1' };
      const setUp = await words(api, id, body);
      expect([setUp.status, setUp.body.error]).toEqual([409, 'not_a_draft']);
      store.projects.get(id)!.qrEvent = null;
      store.projects.get(id)!.status = 'ACTIVE';
      expect((await words(api, id, body)).body.error).toBe('not_a_draft');
      store.projects.get(id)!.status = 'DRAFT';
      store.projects.get(id)!.startsFrom = null;
      const plain = await words(api, id, body);
      expect([plain.status, plain.body.error]).toEqual([409, 'no_start']);
      expect(store.writes.filter((w) => w.method === 'updateMany')).toHaveLength(0);
      expect(store.projects.get('original-1')).toEqual(original());
    });

    it('when the words are dropped from a start that holds nothing else, no start is left', async () => {
      const api = await apiProcess();
      const id = await draft(api, 'again-key-0046');
      store.projects.get(id)!.startsFrom = { presentation: null, note: 'Thank you all.', senderName: null, suggestedAmount: null, suggestedCount: null, wordsLeftBehind: null };
      const res = await words(api, id, { note: null, senderName: null });
      expect([res.status, res.body]).toEqual([200, { startsFrom: null }]);
      expect(store.projects.get(id)?.startsFrom).toBeNull();
    });
  });
});
