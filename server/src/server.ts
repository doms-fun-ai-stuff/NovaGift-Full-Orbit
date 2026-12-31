// Load .env before the network guard reads HORIZON_URL, and install the guard
// before any module can construct a Stellar server.
import 'dotenv/config';
import './lib/stellar-net.js';
import express from 'express';
import cors from 'cors';
import { prismaPromise } from './db/client.js';
import { config, validateConfig } from './config.js';
import { env } from './config/env.js';
import { payoutNetwork } from './lib/funding.js';
import { httpLogger, logger } from './lib/log.js';
import { errorMiddleware } from './middleware/error.js';
import authRoutes from './routes/auth.js';
import walletRoutes from './routes/wallet.js';
import healthRoutes from './routes/health.js';
import notificationRoutes from './routes/notifications.js';
import { privateResponse } from './middlewares/privateResponse.js';
import thanksRoutes from './routes/thanks.js';
import boundGiftRoutes from './routes/bound-gift.js';
// import passkeyRoutes from './routes/passkey.js';  // Disabled - passkey feature not mounted
import contactsRoutes from './routes/contacts.js';
import verifiedNamesRoutes from './routes/verified-names.js';
import recipientsRoutes from './routes/recipients.js';
import auraRoutes from './routes/aura.js';
import standardRoutes from './routes/standard.js';
import runAgainRoutes from './routes/run-again.js';
import depositAttemptRoutes from './routes/deposit-attempts.js';
import studioConversionRoutes from './routes/studio-conversions.js';
import qrRoutes from './routes/qr.js';
import outboxRoutes from './routes/outbox.js';
import metricsRoutes, { metricsMiddleware } from './routes/metrics.js';
import activityRoutes from './routes/activity/export.js';
import receivedGiftsRoutes from './routes/activity/received.js';
import pricesRoutes from './routes/prices.js';
import eventsRoutes from './routes/events.js';
import ticketRoutes from './routes/tickets.js';
import { venueOrApiLimiter } from './middlewares/venue.js';
import { ticketTraffic } from './middlewares/ticketTraffic.js';

// Import minimal seed for dev environment
import { ensureSeed } from './seeds/minimal.js';

// Validate configuration — enforce for all non-test environments
try {
  validateConfig();
} catch (error) {
  logger.error({ error }, 'Configuration error');
  if (process.env.NODE_ENV !== 'test') {
    process.exit(1);
  }
}

const app = express();

// Which proxies may report the client's address (TRUST_PROXY, off by default).
// Express reads X-Forwarded-For once, here, into req.ip, and every rate limiter
// keys on req.ip, so a header forged by an untrusted peer changes nothing.
app.set('trust proxy', env.TRUST_PROXY);

/** Origin of a configured URL, or null when it is unset or not a URL. */
function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * The Vite default port plus wherever APP_BASE_URL says the web app runs
 * (the local rig serves it on another port).
 */
function developmentOrigins(): string[] {
  const origins = ['http://localhost:5173', 'http://127.0.0.1:5173', originOf(process.env.APP_BASE_URL)];
  return [...new Set(origins.filter((origin): origin is string => origin !== null))];
}

// CORS Configuration
const getCorsOptions = (): cors.CorsOptions => {
  const isDevelopment = config.nodeEnv === 'development';

  if (isDevelopment) {
    return {
      origin: developmentOrigins(),
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    };
  }

  // Production: use CORS_ALLOWED_ORIGINS from environment (CSV format)
  const allowedOrigins = process.env.CORS_ALLOWED_ORIGINS
    ? process.env.CORS_ALLOWED_ORIGINS.split(',').map((origin) => origin.trim())
    : ['https://novagift.app']; // Default production origin

  return {
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps, Postman)
      if (!origin) return callback(null, true);

      if (allowedOrigins.indexOf(origin) !== -1) {
        callback(null, true);
      } else {
        logger.warn(`CORS blocked request from origin: ${origin}`);
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  };
};

// Middleware
// Cover early refusals from the JSON parser and the shared rate limiter too.
app.use(['/api/qr/passes', '/api/thanks', '/api/bound-gifts'], privateResponse);
const apiCors = getCorsOptions();
// A separately hosted Studio needs the ticket header and the actual cooldown.
// Keep the existing origin policy, including its production allowlist.
const guestCors = cors({
  ...apiCors,
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Ticket-Proof'],
  exposedHeaders: ['Retry-After'],
});
const ordinaryCors = cors(apiCors);
app.use((req, res, next) => {
  const guest = /^\/api\/qr\/(?:claim|payout-options|passes\/(?:issue|[0-9a-f]{64}(?:\/redeem)?)|(?!(?:events|projects|settings)\/?$)[\w-]{6,10})\/?$/i.test(req.path);
  return (guest ? guestCors : ordinaryCors)(req, res, next);
});
// The largest list a project may send (MAX_RECIPIENTS, with wallets and usernames) is over the default 100 KB.
app.use('/api/qr/projects/:id/standard/send', express.json({ limit: '512kb' }));
// Leave existing body limits intact. A 200-row roster with long Unicode
// names can exceed 100 KB even when every individual field is valid.
if (process.env.TICKET_EVENTS === '1') {
  app.post('/api/tickets/events/:id/invite', express.json({ limit: '256kb' }));
}
app.use(express.json());
app.use(httpLogger); // request logging
app.use(metricsMiddleware); // Prometheus metrics collection
// The ticket lanes exist only where ticket events are switched on, in front of the venue and general API limits.
// Without the switch those limits are used directly and no ticket middleware is made.
app.use(process.env.TICKET_EVENTS === '1' ? ticketTraffic(venueOrApiLimiter) : venueOrApiLimiter);

// Routes. Older ones that no page calls (gift envelopes, profiles, webhooks, flags and others) are not mounted:
// their addresses answer like any unknown one. __tests__/open-routes.test.ts holds the list of what is open.
app.use('/auth', authRoutes);
app.use('/api/wallet', walletRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/thanks', thanksRoutes);
app.use('/api/bound-gifts', boundGiftRoutes); // Gifts bound to one recipient wallet: the link, collect, reply, the sender's record
app.use('/api/activity/received', receivedGiftsRoutes); // The gifts paid to the signed-in wallet
app.use('/api/activity', activityRoutes); // The activity feed
// app.use('/api/passkey', passkeyRoutes);  // Disabled - passkey feature not mounted
app.use('/api/contacts', contactsRoutes);
app.use('/api/names', verifiedNamesRoutes);
app.use('/api/recipients', recipientsRoutes);
app.use('/api/aura', auraRoutes); // Aura Points and skin unlocks
app.use('/api/qr', standardRoutes); // STANDARD projects: prepare and send emailed gifts
app.use('/api/qr', runAgainRoutes); // Run it again: a new draft from a project that ran before
app.use('/api/qr', depositAttemptRoutes); // Deposit reservation: a project's payment is reserved before it is released to sign
app.use('/api/qr', studioConversionRoutes); // Funding from USDC (local simulation; experimentally the public Testnet behind its own switch): quote, prepare and confirm of the conversion
app.use('/api/qr', qrRoutes);
app.use('/api/outbox', outboxRoutes);
app.use('/api/prices', pricesRoutes);
app.use('/api', eventsRoutes); // Telemetry/analytics events
// Save as NFT (private pilot): loaded and mounted only when switched on, directly before the ticket routes.
// Whatever is wrong with it, the server and the door still come up.
if (process.env.TICKET_EVENTS === '1' && process.env.PASS_NFT === '1') {
  try {
    app.use('/api/tickets', (await import('./routes/ticketNft.js')).default);
  } catch (error) {
    const failure = String((error as { code?: unknown } | null)?.code ?? 'load_failed');
    logger.error({ code: 'nft_routes_not_loaded', failure }, 'save as NFT is not mounted');
  }
}
// Ticket only events (no money): mounted only when switched on for review.
if (process.env.TICKET_EVENTS === '1') {
  app.use('/api/tickets', ticketRoutes);
}

// Health check
app.use('/api/health', healthRoutes);

// Metrics endpoint (Prometheus format)
app.use('/', metricsRoutes);

// Error handler (must be last)
app.use(errorMiddleware);

// Boot self-check for Prisma client
// (prisma is now imported from ./db/client.js)

async function bootSelfCheck() {
  try {
    const prisma = await prismaPromise;
    if (!prisma) throw new Error('Prisma client not initialized');
    await prisma.$queryRaw`SELECT 1`;
    await prisma.envelope.count();
    logger.info('[boot] Prisma OK: Database connected, Envelope model accessible');
    if (process.env.NODE_ENV !== 'production') {
      await ensureSeed();
    }
  } catch (error) {
    console.error('[boot] Error details:', error);
    logger.error({ error: String(error), stack: (error as any)?.stack }, '[boot] Prisma schema/client mismatch');
    logger.error('[boot] Try: rm -rf node_modules/.prisma && npx prisma generate');
    process.exit(1);
  }
}

// Start server
if (process.env.NODE_ENV !== 'test') {
  // Run boot self-check before starting server
  bootSelfCheck().then(() => {
    // RIG_LOOPBACK_ONLY=1 in a private local simulation forces loopback. Otherwise LISTEN_HOST decides (every interface when unset).
    const host = process.env.RIG_MODE === 'sim' && process.env.RIG_LOOPBACK_ONLY === '1' ? '127.0.0.1' : env.LISTEN_HOST;
    const server = app.listen({ port: config.port, host }, () => {
      logger.info(`NovaGift server running on port ${config.port}`);
      logger.info(`Environment: ${config.nodeEnv}`);
      logger.info(`Network: ${config.nodeEnv === 'production' ? 'mainnet' : payoutNetwork()}`);
      logger.info(`Fee sponsorship: ${config.enableFeeSponsorship ? 'enabled' : 'disabled'}`);
      logger.info(`Reflector: ${config.enableReflector ? 'enabled' : 'disabled'}`);
      // With PASS_NFT_RECONCILE=1 alone it only reads what became of requests already made, and no NFT route is mounted.
      const nftSweep = process.env.PASS_NFT === '1' || process.env.PASS_NFT_RECONCILE === '1';
      if (process.env.TICKET_EVENTS === '1' && nftSweep) {
        import('./lib/tickets/nft/sweep.js')
          .then(({ startNftSweep }) => startNftSweep())
          .catch(() => logger.error('save as NFT sweep not started'));
      }
    });

    // Graceful shutdown (SIGINT too, so Ctrl+C in a rig terminal frees the port)
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => {
        logger.info(`${signal} received, shutting down gracefully`);
        server.close(() => {
          logger.info('Server closed');
          process.exit(0);
        });
      });
    }
  });
}

export default app;
