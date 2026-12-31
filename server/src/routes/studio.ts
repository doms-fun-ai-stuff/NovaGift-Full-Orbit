import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma.js';

const router = Router();

/**
 * Get user studio profile
 * GET /api/studio/me?wallet=G...
 */
router.get('/me', async (req: Request, res: Response) => {
  const wallet = String(req.query.wallet || '');
  if (!wallet) {
    return res.status(400).json({ error: 'wallet required' });
  }

  try {
    const profile = await prisma.profile.findUnique({
      where: { wallet },
    });

    const result = profile || { wallet, km: 0, usdEarned: 0 };
    res.json(result);
  } catch (error) {
    console.error('Error fetching studio profile:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
