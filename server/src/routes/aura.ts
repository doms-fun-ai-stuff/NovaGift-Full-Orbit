/**
 * GET /api/aura: the signed-in wallet's Aura Points, gifts delivered and the
 * lock state of every skin. The server is the only authority on what is
 * unlocked; the browser shows what this returns.
 */
import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../middlewares/requireAuth.js';
import { loadAura } from '../lib/aura.js';
import { INTERNAL_ERROR } from '../lib/api-errors.js';

const router = Router();

router.get('/', requireAuth, async (req: Request, res: Response) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    res.json(await loadAura(req.auth!.wallet));
  } catch (error) {
    console.error('Aura read error:', error instanceof Error ? error.message : String(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

export default router;
