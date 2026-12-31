import pino from 'pino';

export const logger = pino({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
  redact: {
    paths: ['req.headers.authorization','req.headers["idempotency-key"]','req.headers["x-api-key"]','req.headers["x-ticket-proof"]','req.headers.link','req.headers.referer','req.headers.cookie','res.headers["set-cookie"]','req.query','req.url','body.xdr','body.signedXDR','body.preimage','body.token'],
    censor: '[REDACTED]',
  },
});

import pinoHttpModule from 'pino-http';
const pinoHttp = pinoHttpModule.default || pinoHttpModule;
export const httpLogger = pinoHttp({ logger });