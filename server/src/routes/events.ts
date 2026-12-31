import { Router, type Request, type Response } from 'express';
import { logger } from '../lib/log.js';
import { z } from 'zod';

const router = Router();

/**
 * Telemetry/Analytics Events Endpoint
 * Accepts client-side events for logging and analytics
 */

const short = z.string().max(200).optional();
const eventSchema = z.object({
  type: z.string().min(1).max(100),
  envelopeId: short,
  walletAddress: short,
  walletType: short,
  metadata: z.record(z.string(), z.any()).refine((data) => JSON.stringify(data).length <= 2048, 'too long').optional(),
});

router.post('/events', async (req: Request, res: Response) => {
  try {
    const event = eventSchema.parse(req.body);

    // Log the event (can be extended to send to analytics service)
    logger.info(
      {
        type: event.type,
        envelopeId: event.envelopeId,
        walletAddress: event.walletAddress ? `${event.walletAddress.slice(0, 8)}...` : undefined,
        walletType: event.walletType,
        metadata: event.metadata,
        timestamp: new Date().toISOString(),
        ip: req.ip,
        userAgent: req.get('user-agent'),
      },
      'Client telemetry event'
    );

    res.json({ ok: true });
  } catch (error) {
    logger.error({ error }, 'Failed to process telemetry event');

    // Don't fail the request - telemetry should be non-blocking
    res.json({ ok: false, error: 'Invalid event data' });
  }
});

export default router;
