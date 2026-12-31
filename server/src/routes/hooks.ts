import { Router, type NextFunction, type Request, type Response } from 'express';
import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { createHMACVerificationMiddleware } from '../middleware/hmac-verify.js';

/**
 * POST /hooks/reflector: notifications from a Reflector subscription.
 *
 * The sender signs each request the same way as the escrow webhook: the header
 * x-webhook-signature carries "t=<unix seconds>,v1=<hex HMAC-SHA256 of
 * '<t>.<JSON body>'>" made with REFLECTOR_WEBHOOK_SECRET, and requests older
 * than 5 minutes are refused. Without a secret the hook is off. Only a signed
 * request is stored, and nothing it sends is ever emailed.
 */
const router = Router();
const MAX_PAYLOAD_BYTES = 16 * 1024;

let verifier: { secret: string; check: ReturnType<typeof createHMACVerificationMiddleware> } | null = null;

function requireSignature(req: Request, res: Response, next: NextFunction) {
  const secret = env.REFLECTOR_WEBHOOK_SECRET;
  if (!secret) {
    return res.status(503).json({
      ok: false,
      error: 'webhook_disabled',
      message: 'This webhook is turned off because no REFLECTOR_WEBHOOK_SECRET is configured.',
    });
  }
  if (verifier?.secret !== secret) {
    verifier = { secret, check: createHMACVerificationMiddleware({ secret, header: 'x-webhook-signature', tolerance: 300 }) };
  }
  return verifier.check(req, res, next);
}

router.post('/reflector', requireSignature, async (req: Request, res: Response) => {
  const body: unknown = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ ok: false, error: 'invalid_payload', message: 'The body must be a JSON object.' });
  }
  if (Buffer.byteLength(JSON.stringify(body)) > MAX_PAYLOAD_BYTES) {
    return res.status(413).json({ ok: false, error: 'payload_too_large', message: 'The body must be at most 16 KB.' });
  }
  try {
    await prisma.eventLog.create({ data: { type: 'reflector_hook', payload: body as object } });
    res.json({ ok: true });
  } catch (error) {
    console.error('[hooks] could not store a Reflector event:', error instanceof Error ? error.message : String(error));
    res.status(500).json({ ok: false, error: 'internal_error', message: 'The event could not be stored.' });
  }
});

export default router;
