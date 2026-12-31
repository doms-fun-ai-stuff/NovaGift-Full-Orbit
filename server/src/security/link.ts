import jwt from 'jsonwebtoken';
import crypto from 'crypto';

function getLinkSigningKey(): string {
  const key = process.env.LINK_SIGNING_KEY;
  if (!key) {
    throw new Error('FATAL: LINK_SIGNING_KEY environment variable is required.');
  }
  return key;
}

const APP_BASE_URL = process.env.APP_BASE_URL || 'http://localhost:5173';

export interface OpenLinkPayload {
  envId: string;
  jti: string;
  iat: number;
  exp: number;
}

/**
 * Create a signed open link for an envelope
 */
export function makeOpenLink(envId: string, jti = crypto.randomBytes(16).toString('hex')): {
  url: string;
  jti: string;
  expiresAt: number;
} {
  const expiresIn = 30 * 60; // 30 minutes in seconds

  const token = jwt.sign({ envId }, getLinkSigningKey(), {
    expiresIn,
    jwtid: jti,
  });

  const url = `${APP_BASE_URL}/open/${envId}?t=${token}`;
  const expiresAt = Date.now() + expiresIn * 1000;

  return { url, jti, expiresAt };
}

/**
 * Verify and decode an open token
 */
export function verifyOpenToken(token: string): OpenLinkPayload {
  try {
    const decoded = jwt.verify(token, getLinkSigningKey()) as any;
    return {
      envId: decoded.envId,
      jti: decoded.jti || decoded.jwtid,
      iat: decoded.iat,
      exp: decoded.exp,
    };
  } catch {
    throw new Error('Invalid or expired token');
  }
}

/**
 * Generate a secure preimage
 */
export function generatePreimage(): string {
  return crypto.randomBytes(32).toString('hex');
}
