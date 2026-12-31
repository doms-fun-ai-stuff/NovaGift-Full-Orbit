import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma.js';

const router = Router();

/**
 * Award KM points to a user
 * POST /api/km/award
 */
router.post('/award', async (req: Request, res: Response) => {
  const { wallet, deltaKm = 0, deltaUsd = 0 } = req.body || {};
  if (!wallet) {
    return res.status(400).json({ error: 'wallet required' });
  }

  try {
    await prisma.$transaction(async (tx) => {
      await tx.profile.upsert({
        where: { wallet },
        update: {
          km: { increment: Number(deltaKm) },
          usdEarned: { increment: Number(deltaUsd) },
        },
        create: {
          wallet,
          km: Number(deltaKm),
          usdEarned: Number(deltaUsd),
        },
      });
      await tx.eventLog.create({
        data: {
          type: 'km_award',
          payload: { wallet, deltaKm: Number(deltaKm), deltaUsd: Number(deltaUsd) },
        },
      });
    });
    res.json({ ok: true });
  } catch (error) {
    console.error('Error awarding KM:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
