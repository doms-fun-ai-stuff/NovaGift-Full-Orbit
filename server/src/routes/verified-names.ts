import { identityLimit, notChecked } from '../lib/identity-retry.js';
import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { prisma } from '../db/client.js';
import { checkSigner } from '../lib/identity-signer.js';
import { namesRefused } from '../lib/signer-policy.js';
import { Name, normalizeName, isReservedName, publicName } from '../lib/verified-names.js';
import { verifiedNamesEnabled } from '../lib/verified-names-enabled.js';
import { nameLookupLimit } from '../middlewares/nameLookupLimit.js';
import { privateResponse } from '../middlewares/privateResponse.js';
import { requireAuth } from '../middlewares/requireAuth.js';

const router = Router();
const byName = z.object({ name: Name }).strict();
const visibility = z.object({ discoverable: z.boolean() }).strict();
const select = { name: true, discoverable: true } as const;

router.use((_req, res, next) => verifiedNamesEnabled() ? next() : res.sendStatus(404));
router.use(privateResponse, requireAuth);

type Owner = { wallet: string; network: string };
function handle(fn: (req: Request, res: Response, owner: Owner) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    try {
      await fn(req, res, { wallet: req.auth!.wallet, network: res.locals.session.network });
    } catch (error) {
      if (error instanceof z.ZodError) return res.status(400).json({ error: 'validation_failed' });
      if ((error as { code?: string })?.code === 'P2002') return res.status(409).json({ error: 'name_unavailable' });
      notChecked(res);
    }
  };
}

async function mine(owner: Owner) {
  const profile = await prisma.verifiedName.findFirst({ where: owner, select });
  return { ...owner, profile: profile && { name: profile.name, discoverable: profile.discoverable } };
}

router.get('/me', handle(async (_req, res, owner) => res.json(await mine(owner))));

const reservationLimit = rateLimit({
  windowMs: 3_600_000,
  limit: 5,
  keyGenerator: (_req, res) => res.locals.session.sub,
  legacyHeaders: false,
  handler: identityLimit,
  standardHeaders: 'draft-7',
  message: { error: 'reservation_limit' },
});

router.post('/me', reservationLimit, handle(async (req, res, owner) => {
  const { name } = byName.parse(req.body);
  const normalized = normalizeName(name);
  if (isReservedName(normalized)) return res.status(400).json({ error: 'reserved_name' });

  // A session can outlive an account or a signer change. Require both observations.
  const { accountStatus } = res.locals.session;
  if (accountStatus === 'unsupported signers') return res.status(403).json(namesRefused(accountStatus));
  if (accountStatus !== 'active') return res.status(403).json({ error: 'active_session_required' });
  if ((await mine(owner)).profile) return res.status(409).json({ error: 'name_unavailable' });
  const status = await checkSigner(owner.wallet);
  if (status === 'not checked') return notChecked(res);
  if (status === 'unsupported signers' || status === 'own key cannot pay') return res.status(403).json(namesRefused(status));
  if (status !== 'active') return res.status(403).json({ error: 'active_session_required' });

  // One insert, with both races decided by PostgreSQL. Visibility starts off.
  await prisma.verifiedName.create({ data: { ...owner, name, normalized } });
  res.status(201).json({ ...owner, profile: { name, discoverable: false } });
}));

router.put('/visibility', handle(async (req, res, owner) => {
  const data = visibility.parse(req.body);
  // Hiding a name is always the holder's right. Showing one needs the right to a name.
  const refused = data.discoverable && namesRefused(res.locals.session.accountStatus);
  if (refused) return res.status(403).json(refused);
  const result = await prisma.verifiedName.updateMany({ where: owner, data });
  if (!result.count) return res.status(404).json({ error: 'no_name' });
  res.json(await mine(owner));
}));

router.post('/lookup', nameLookupLimit, handle(async (req, res, { network }) => {
  const { name } = byName.parse(req.body);
  const refused = namesRefused(res.locals.session.accountStatus);
  if (refused) return res.status(403).json(refused);
  const match = await publicName(network, name);
  if (!match) return res.status(404).json({ error: 'no_match' });
  res.json(match);
}));

export default router;
