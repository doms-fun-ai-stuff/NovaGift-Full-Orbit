import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { DEFAULT_SKIN, currentDesigns, families, familySkins, presentationSchema, readPresentation } from '../shared/presentation.js';
import { isFreeSkin as isFree } from '../config/skins.js';
import { forgetAura } from '../lib/aura.js';
import { skinAccess } from '../services/skinAccess.js';
import { mintSession } from '../lib/jwt.js';
import envelopes from '../routes/envelope.js';
import claim from '../routes/claim.js';

const data = vi.hoisted(() => ({
  envelope: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  jti: { create: vi.fn(), updateMany: vi.fn() },
  user: { findUnique: vi.fn() },
  emailInvite: { create: vi.fn() },
  // Aura Points: the count of the sender's gifts delivered on Stellar
  $queryRaw: vi.fn(),
}));
/** The sender has delivered `n` gifts from their Studio projects (n x 10 Aura Points). */
const delivered = (n: number) => {
  forgetAura();
  data.$queryRaw.mockResolvedValue([{ delivered: BigInt(n) }]);
};
vi.mock('../db/client.js', () => ({ prisma: { ...data, $transaction: (fn: any) => fn(data) } }));
vi.mock('../middlewares/rate.js', () => ({ createLimiter: pass, openLimiter: pass }));
function pass(_req: unknown, _res: unknown, next: () => void) {
  next();
}
vi.mock('../config.js', () => ({
  config: { novaGiftContractId: 'test-only', enableFeeSponsorship: false },
}));
vi.mock('../config/env.js', () => ({
  env: { ESCROW_CONTRACT_ID: 'test', FUNDING_SECRET_KEY: 'stub' },
}));
vi.mock('../lib/oracle.js', () => ({}));
vi.mock('../lib/assets.js', () => ({
  getAssetContract: () => 'test',
  getAssetDecimals: () => 7,
  formatAssetAmount: String,
}));
vi.mock('../lib/stellar.js', () => ({
  newId: () => 'a'.repeat(64),
  sha256Hex: () => 'test-hash',
  buildCreateXDR: () => 'prepared',
  fundingHash: () => 'b'.repeat(64),
}));
vi.mock('../lib/escrow.js', () => ({
  buildEscrowClaimTx: () => ({ toXDR: () => 'unsigned' }),
  submitEscrowRefund: () => ({ status: 'SUCCESS', txHash: 'f'.repeat(64) }),
}));
vi.mock('../lib/verifyTx.js', () => ({
  verifyClaimTransaction: vi.fn(async () => ({ success: false })),
}));
vi.mock('../lib/accounts.js', () => ({}));
vi.mock('../../lib/soroban.js', () => ({}));
vi.mock('../../lib/jwt.js', () => ({ default: {} }));

const app = express().use(express.json()).use('/api/envelope', envelopes).use('/api', claim);
const sender = 'G' + 'A'.repeat(55);
const design = {
  version: 1,
  assetVersion: 1,
  skin: 'vaporwave',
  inside: 'iceglass',
  reveal: 'unfold',
  celebration: 'starlight',
};
const input = { sender, amount: '10', expiresInMinutes: 60, presentation: design };
const create = () => request(app).post('/api/envelope/create');
const id = 'a'.repeat(64);
const row = {
  id,
  status: 'FUNDED',
  asset: 'XLM',
  amount: '10',
  expiryTs: Math.floor(Date.now() / 1000) + 3600,
  hash: 'test-hash',
};

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = 'isolated-session-fixture';
  process.env.LINK_SIGNING_KEY = 'isolated-invite-fixture';
  data.user.findUnique.mockResolvedValue(null);
  data.envelope.findMany.mockResolvedValue([]);
  data.envelope.findUnique.mockResolvedValue(row);
  delivered(0);
});

describe('the look of a gift or ticket with no saved design', () => {
  it('is always a free skin, whatever is missing or unreadable (Docker review minor 7)', () => {
    expect(isFree(DEFAULT_SKIN)).toBe(true);
    const unsaved = [
      null,
      undefined,
      {},
      { presentation: null },
      { presentation: { version: 2 } },
      { presentation: 'holoBlue' },
      { skinId: 'not-a-skin' },
      { presentation: { version: 1, assetVersion: 55, skin: 'obsidian', reveal: 'instant', celebration: 'none' } },
      'garbage',
    ];
    for (const metadata of unsaved) {
      const look = readPresentation(metadata);
      expect(isFree(look.skin)).toBe(true);
      expect(look.inside === undefined || isFree(look.inside)).toBe(true);
    }
  });
});

describe('Gift presentation v1', () => {
  it('issues the 22 current designs, unlocks gated ones with Aura Points, and still opens the 20 of edition 2', async () => {
    expect(families).toEqual(['wax', 'heirloom', 'present', 'card']);
    for (const wrap of families) {
      expect(new Set(familySkins[wrap]).size).toBe(5);
      for (const { skin, assetVersion } of currentDesigns.filter((each) => each.wrap === wrap)) {
        const presentation = { ...design, assetVersion, wrap, skin };
        expect(readPresentation({ presentation })).toEqual(presentation);
        if (!isFree(skin)) {
          await create()
            .send({ ...input, presentation })
            .expect(401);
          delivered(100); // 1000 Aura Points unlock every skin
        }
        const response = await create()
          .auth(mintSession(sender), { type: 'bearer' })
          .send({ ...input, presentation })
          .expect(201);
        expect(response.body.data.presentation).toEqual(presentation);
        const { metadata } = data.envelope.create.mock.lastCall![0].data;
        data.envelope.findUnique.mockResolvedValue({ ...row, metadata });
        const read = await request(app)
          .get('/api/claim/' + id)
          .expect(200);
        expect(read.body.data.presentation).toEqual(presentation);
      }
      // An envelope of edition 2 is no longer issued and still opens as it was sent.
      for (const skin of familySkins[wrap]) {
        const presentation = { ...design, assetVersion: 2, wrap, skin };
        data.envelope.findUnique.mockResolvedValue({ ...row, metadata: { presentation } });
        const read = await request(app)
          .get('/api/claim/' + id)
          .expect(200);
        expect(read.body.data.presentation).toEqual(presentation);
      }
    }
  });
  it('rejects unsupported pairs and a locked card lining before writing', async () => {
    for (const extra of [
      { wrap: 'card' },
      { wrap: 'heirloom' },
      { assetVersion: 2 },
      { assetVersion: 2, wrap: 'card', skin: 'silver' },
      { assetVersion: 2, wrap: 'wax', skin: 'heirloom' },
      { assetVersion: 2, wrap: 'present', skin: 'signature' },
    ]) {
      await create()
        .send({ ...input, presentation: { ...design, ...extra } })
        .expect(400);
    }
    await create()
      .send({
        ...input,
        presentation: { ...design, assetVersion: 3, wrap: 'card', inside: 'obsidian' },
      })
      .expect(401);
    expect(data.envelope.create).not.toHaveBeenCalled();
  });

  it('round trips the standalone keepsake and still enforces the inside grant', async () => {
    const presentation = { ...design, skin: 'heirloom' };
    await create()
      .send({ ...input, presentation: { ...presentation, inside: 'obsidian' } })
      .expect(401);
    await create()
      .send({ ...input, presentation: { ...presentation, charm: 'heart' } })
      .expect(400);
    expect(data.envelope.create).not.toHaveBeenCalled();
    await create()
      .send({ ...input, presentation })
      .expect(201);
    const { metadata } = data.envelope.create.mock.calls[0][0].data;
    expect(readPresentation(metadata)).toEqual(presentation);
    data.envelope.findUnique.mockResolvedValue({ ...row, metadata });
    const result = await request(app)
      .get('/api/claim/' + id)
      .expect(200);
    expect(result.body.data.presentation).toEqual(presentation);
  });

  it('saves Signature and rejects charms, conflicting wrapping and locked interiors', async () => {
    const presentation = { ...design, skin: 'signature', wrap: 'wax' };
    await create()
      .send({ ...input, presentation: { ...presentation, charm: 'star' } })
      .expect(400);
    await create()
      .send({ ...input, presentation: { ...presentation, skin: 'heirloom' } })
      .expect(400);
    await create()
      .send({ ...input, presentation: { ...presentation, inside: 'obsidian' } })
      .expect(401);
    expect(data.envelope.create).not.toHaveBeenCalled();
    await create()
      .send({ ...input, presentation })
      .expect(201);
    const { metadata } = data.envelope.create.mock.calls[0][0].data;
    expect(readPresentation(metadata)).toEqual(presentation);
  });

  it.each(['envelope', 'wax', 'present'])(
    'round trips the %s wrapping without changing old gifts',
    async (wrap) => {
      const presentation = { ...design, wrap };
      await create()
        .send({ ...input, presentation })
        .expect(201);
      const { metadata } = data.envelope.create.mock.calls[0][0].data;
      expect(readPresentation(metadata)).toEqual(presentation);
      expect(readPresentation({ presentation: design })).toEqual(design);
      expect(readPresentation({ presentation: { ...presentation, wrap: 'unavailable' } })).toEqual(
        readPresentation(null)
      );
    }
  );
  it('rejects unknown wrapping and a locked skin on a present before persistence', async () => {
    await create()
      .send({ ...input, presentation: { ...design, wrap: 'other' } })
      .expect(400);
    await create()
      .send({ ...input, presentation: { ...design, wrap: 'present', skin: 'obsidian' } })
      .expect(401);
    expect(data.envelope.create).not.toHaveBeenCalled();
  });

  it('round trips through create and the public read, preserving private metadata only in storage', async () => {
    const result = await create()
      .send({ ...input, recipientEmail: 'fixture@example.test' })
      .expect(201);
    const { metadata } = data.envelope.create.mock.calls[0][0].data;
    expect(metadata).toMatchObject({
      presentation: design,
      recipientEmail: 'fixture@example.test',
    });
    expect(result.body.data.presentation).toEqual(design);
    data.envelope.findUnique.mockResolvedValue({ ...row, metadata });
    const read = await request(app)
      .get('/api/claim/' + id)
      .expect(200);
    expect(read.body.data).toMatchObject({
      presentation: design,
      amount: '10',
      assetCode: 'XLM',
      claimMode: 'preimage',
    });
    expect(JSON.stringify(read.body)).not.toContain('fixture@example.test');
    expect(data.jti.updateMany).not.toHaveBeenCalled();
    expect(data.envelope.update).not.toHaveBeenCalled();
  });
  it.each([
    { version: 0 },
    { assetVersion: 9 },
    { url: 'external' },
    { skin: 'wrapper.cosmic-gold' },
    { inside: '__proto__' },
    { celebration: 'fire' },
    { reveal: 'submit' },
  ])('rejects %j before writes', async (extra) => {
    const presentation = { ...design, ...extra };
    expect(presentationSchema.safeParse(presentation).success).toBe(false);
    await create()
      .send({ ...input, presentation })
      .expect(400);
    expect(data.envelope.create).not.toHaveBeenCalled();
  });
  it('uses stable, quiet legacy artwork independently of current unlocks', async () => {
    expect(readPresentation(null)).toMatchObject({
      skin: DEFAULT_SKIN,
      celebration: 'none',
      reveal: 'instant',
    });
    expect(readPresentation({ skinId: 'coral' }).skin).toBe('coral');
    expect(readPresentation({ presentation: { ...design, assetVersion: 55 } })).toEqual(
      readPresentation(null)
    );
    data.envelope.findUnique.mockResolvedValue({ ...row, assetCode: 'USDC', metadata: null });
    const read = await request(app).get('/api/claim/ck12345678901234567890123').expect(200);
    expect(read.body.data.assetCode).toBe('USDC');
  });
  it('rejects spoofed rewards, wrong wallets, and locked inner skins before any write', async () => {
    const locked = {
      ...input,
      presentation: { ...design, inside: 'obsidian' },
      unlocked: ['obsidian'],
      sendCount: 1000,
    };
    await create().send(locked).expect(401);
    const wrongWallet = await create().auth(mintSession('someone-else'), { type: 'bearer' }).send(locked).expect(403);
    expect(wrongWallet.body.error.details).toEqual({ skinId: 'obsidian', minAuraPoints: 1000, auraPoints: 0 });
    const refused = await create().auth(mintSession(sender), { type: 'bearer' }).send(locked).expect(403);
    expect(refused.body).toEqual({
      ok: false,
      error: {
        code: 'SKIN_LOCKED',
        message: 'This wallet has not unlocked this finish.',
        details: { skinId: 'obsidian', minAuraPoints: 1000, auraPoints: 0 },
      },
    });
    // A stored per-user grant no longer unlocks anything: only Aura Points do.
    data.user.findUnique.mockResolvedValue({ skins: [{ skinId: 'obsidian' }] });
    await create().auth(mintSession(sender), { type: 'bearer' }).send(locked).expect(403);
    expect(data.envelope.create).not.toHaveBeenCalled();
    delivered(100);
    await create().auth(mintSession(sender), { type: 'bearer' }).send(locked).expect(201);
  });
  it('unlocks by delivered gifts only: funded legacy envelopes count for nothing', async () => {
    const hash = 'b'.repeat(64);
    data.envelope.findMany.mockResolvedValue(
      Array.from({ length: 10 }, () => ({
        fundedTxId: hash,
        asset: 'XLM',
        amount: '2000000000',
        metadata: { amountUnit: 'stroops', fundingHash: hash },
      }))
    );
    const none = await skinAccess(sender);
    expect(none).toMatchObject({ auraPoints: 0, giftsDelivered: 0 });
    expect(none.unlocked.every((skin) => isFree(skin))).toBe(true);

    delivered(25); // 250 Aura Points
    const some = await skinAccess(sender);
    expect(some.unlocked).toContain('solarFlare');
    expect(some.unlocked).not.toContain('lumenBeam');
    expect(some.nextUnlock).toEqual({ skinId: 'lumenBeam', minAuraPoints: 500, pointsToGo: 250 });
    await create()
      .auth(mintSession(sender), { type: 'bearer' })
      .send({ ...input, presentation: { ...design, skin: 'obsidian', inside: 'auroraUnique' } })
      .expect(403);
    delivered(100);
    await create()
      .auth(mintSession(sender), { type: 'bearer' })
      .send({ ...input, presentation: { ...design, skin: 'obsidian', inside: 'auroraUnique' } })
      .expect(201);
  });
  it('GET /api/envelope/skins answers the Aura view with the unlocked ids', async () => {
    delivered(1);
    const response = await request(app)
      .get('/api/envelope/skins')
      .auth(mintSession(sender), { type: 'bearer' })
      .expect(200);
    expect(response.body.data).toMatchObject({ wallet: sender, auraPoints: 10, giftsDelivered: 1, pointsPerGift: 10 });
    expect(response.body.data.unlocked).toContain('holoBlue');
    expect(response.body.data.unlocked).not.toContain('cameo');
  });
  it.each([
    ['OPENED', 'pending-submission', false, false],
    ['OPENED', 'a'.repeat(64), true, false],
    ['CANCELED', 'mock-cancel-tx', false, false],
    ['CANCELED', 'a'.repeat(64), false, true],
    ['CREATED', null, false, false],
  ])(
    'returns only status and presentation for %s with %s',
    async (status, hash, paid, refunded) => {
      data.envelope.findUnique.mockResolvedValue({
        ...row,
        status,
        message: 'private',
        cancelReason: 'Manual refund triggered',
        canceledTxId: hash,
        openedTxId: hash,
      });
      const read = await request(app)
        .get('/api/claim/' + id)
        .expect(200);
      expect(read.body.data).toMatchObject({ status, paymentVerified: paid, refunded });
      expect(read.body.data).not.toHaveProperty('senderMessage');
    }
  );
  it('does not consume a link or change eligibility on build or unverified confirmation', async () => {
    const { body } = await create().send(input).expect(201);
    const token = new URL(body.data.openUrl).searchParams.get('t');
    const args = { id, token, preimage: body.data.preimage, recipient: sender };
    const build = await request(app).post('/api/envelope/open').send(args).expect(200);
    expect(build.body.data).toMatchObject({ status: 'FUNDED', unsignedXDR: 'unsigned' });
    await request(app)
      .post('/api/envelope/open')
      .send({ ...args, txId: 'c'.repeat(64) })
      .expect(409);
    expect(data.envelope.update).not.toHaveBeenCalled();
    expect(data.jti.updateMany).not.toHaveBeenCalled();
  });
  it('rejects expired builds and preserves refund handling', async () => {
    data.envelope.findUnique.mockResolvedValue({ ...row, expiryTs: 1, contractId: 'test' });
    const build = await request(app)
      .post('/api/claim/' + id + '/build')
      .send({ recipient: sender })
      .expect(400);
    expect(build.body.error.code).toBe('ENVELOPE_EXPIRED');
    const refund = await request(app)
      .post('/api/envelope/' + id + '/refund')
      .send({})
      .expect(200);
    expect(refund.body.data.status).toBe('CANCELED');
    expect(data.envelope.update).toHaveBeenCalledTimes(1);
  });
});
