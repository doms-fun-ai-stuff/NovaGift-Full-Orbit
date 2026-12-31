// "Run it again", check I-5, on the funding simulator the funding tests use (helpers/funding-sim.ts):
// the real project and deposit routes, real verification, Prisma rows and Horizon answers in memory.
// The simulator holds one project with its ledger row and memo: here it is the original campaign.
// The draft made from it is kept beside it, in the two tables the new request writes.
import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { app, db, fixture, owner } from './helpers/funding-sim.js';
import runAgain from '../routes/run-again.js';

type Row = Record<string, unknown>;
type Lookup = (args?: { where?: { id?: string; projectId?: string; slot?: string } }) => Promise<Row | null>;

/** The simulator's original campaign, plus the drafts and key rows the new request stores. */
function withDrafts() {
  const f = fixture();
  const drafts = new Map<string, Row>();
  const keys = new Map<string, Row>();
  const tables = db as { project: Row & { findUnique: Lookup }; qrEvent: Row & { findUnique: Lookup }; projectCreateKey?: Row };
  const originalProject = tables.project.findUnique;
  const originalEvent = tables.qrEvent.findUnique;
  tables.project.findUnique = async (args) => {
    const id = args?.where?.id;
    if (id && drafts.has(id)) return { ...drafts.get(id), qrEvent: null };
    if (id && id !== f.project.id) return null;
    // The simulator's project has no recipient table; the original here was sent to nobody by name.
    return { ...(await originalProject()), recipients: [] };
  };
  // The new request asks for the original by id and owner together.
  tables.project.findFirst = async (args: { where: { id: string; ownerWallet: string } }) => {
    const row = await tables.project.findUnique({ where: { id: args.where.id } });
    return row && row.ownerWallet === args.where.ownerWallet ? row : null;
  };
  // A draft has no ledger row until its event is created or its funding prepared.
  tables.qrEvent.findUnique = async (args) => (args?.where?.projectId && drafts.has(args.where.projectId) ? null : originalEvent());
  tables.project.create = async ({ data }: { data: Row & { createKey: { create: { slot: string } } } }) => {
    const { createKey, ...columns } = data;
    const draft = { id: 'cdraft' + String(drafts.size + 1).padStart(19, '0'), ...columns, createdAt: new Date() };
    drafts.set(draft.id, draft);
    keys.set(createKey.create.slot, { ...createKey.create, projectId: draft.id, createdAt: new Date() });
    return draft;
  };
  tables.projectCreateKey = { findUnique: async ({ where }: { where: { slot: string } }) => keys.get(where.slot) ?? null };
  const again = express().use(express.json()).use('/api/qr', runAgain);
  const press = (id: string, key: string) => request(again).post('/api/qr/projects/' + id + '/run-again').set('Idempotency-Key', key).send({ name: 'Second round' });
  return { f, drafts, press };
}

describe('Run it again and the money of the original (funding simulator)', () => {
  it('I-5 a deposit carrying the memo of the original, paid after the draft exists, changes the funding of the original and leaves the draft at zero', async () => {
    const { f, drafts, press } = withDrafts();
    const made = await press(f.project.id, 'again-sim-0001');
    expect(made.status).toBe(200);
    const draft = made.body.project as { id: string; status: string; ownerWallet: string };
    expect([draft.id === f.project.id, draft.status, draft.ownerWallet === owner]).toEqual([false, 'DRAFT', true]);
    // Making the draft touched neither the ledger nor the original: no request went out, nothing was recorded or queued.
    expect([f.fetcher.mock.calls.length, f.deposits.length, f.jobs.length, f.event.fundedAtomic]).toEqual([0, 0, 0, 0n]);
    // What was stored for the draft has no memo, no amount due and no funding of any kind.
    expect(JSON.stringify(drafts.get(draft.id))).not.toContain(f.event.depositMemo);
    expect(Object.keys(drafts.get(draft.id)!).sort()).toEqual(['assetCode', 'budget', 'createdAt', 'id', 'kind', 'name', 'ownerWallet', 'status']);

    // The host now pays 5 XLM with the memo of the original.
    const hash = f.pay();
    const draftRoute = '/api/qr/projects/' + draft.id;
    // Offered to the draft, by its hash and by a look at the ledger: refused, nothing recorded anywhere.
    const offered = await request(app).post(draftRoute + '/deposits').send({ txHash: hash });
    expect([offered.status, offered.body.error]).toEqual([400, 'not_qr_event']);
    const looked = await request(app).post(draftRoute + '/deposits/scan').send({});
    expect([looked.status, looked.body.error]).toEqual([400, 'not_qr_event']);
    const draftFunding = await request(app).get(draftRoute + '/funding');
    expect([draftFunding.status, draftFunding.body.error, draftFunding.body.funding]).toEqual([400, 'not_qr_event', undefined]);
    expect([f.deposits.length, f.event.fundedAtomic]).toEqual([0, 0n]);

    // Offered to the original: credited there, once.
    const credited = await f.post('deposits', { txHash: hash }).expect(200);
    expect([credited.body.alreadyRecorded, credited.body.funding.fundedAtomic, credited.body.funding.isFullyFunded]).toEqual([false, '50000000', true]);
    expect((await f.funding()).fundedAtomic).toBe('50000000');
    expect(f.deposits.map((d) => [d.eventId, d.amountAtomic, d.txHash === hash])).toEqual([[f.event.id, 50_000_000n, true]]);

    // The draft is still where it was: no ledger row, nothing funded, nothing it could spend or send.
    expect((await request(app).get(draftRoute + '/funding')).body.error).toBe('not_qr_event');
    const activate = await request(app).post(draftRoute + '/activate').send({});
    expect([activate.status, activate.body.error]).toEqual([400, 'not_qr_event']);
    expect(f.jobs).toHaveLength(0);
  });

  it('I-5 a second draft and a second payment change nothing for the first draft', async () => {
    const { f, press } = withDrafts();
    const first = (await press(f.project.id, 'again-sim-0002')).body.project.id as string;
    const second = (await press(f.project.id, 'again-sim-0003')).body.project.id as string;
    expect(first).not.toBe(second);
    f.pay();
    f.pay();
    const scan = await f.post('deposits/scan').expect(200);
    expect([scan.body.found, scan.body.recorded, scan.body.funding.fundedAtomic]).toEqual([2, 2, '100000000']);
    for (const id of [first, second]) {
      expect((await request(app).get('/api/qr/projects/' + id + '/funding')).body.error).toBe('not_qr_event');
    }
    expect(f.deposits.every((d) => d.eventId === f.event.id)).toBe(true);
  });
});
