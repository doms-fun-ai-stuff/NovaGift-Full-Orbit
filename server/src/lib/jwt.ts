import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
const { sign, verify } = jwt;

function getSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('FATAL: JWT_SECRET environment variable is required.');
  }
  return secret;
}

const EXPIRES = process.env.JWT_EXPIRES_IN ?? '900s';

export function sessionNetwork(): string {
  const network = process.env.NETWORK_PASSPHRASE;
  if (!network?.trim()) throw new Error('Missing session network');
  return network;
}

/** What sign-in found out about the wallet while usernames are on. A new status needs a decision in signer-policy.ts. */
const accountStatuses = ['active', 'pending activation', 'not checked', 'unsupported signers'] as const;
export type AccountStatus = (typeof accountStatuses)[number];

export function mintSession(sub: string, accountStatus?: AccountStatus) {
  return sign({ sub, network: sessionNetwork(), jti: randomUUID(), accountStatus }, getSecret(), {
    expiresIn: EXPIRES as jwt.SignOptions['expiresIn'],
  });
}

export function verifySession(token: string) {
  const payload = verify(token, getSecret(), { algorithms: ['HS256'] });
  if (typeof payload === 'string' || typeof payload.sub !== 'string' || !payload.sub.trim()
      || payload.network !== sessionNetwork()) {
    throw new Error('Invalid session');
  }
  // A status not known here reads as none, which gives no right to a name.
  const accountStatus = accountStatuses.find(known => known === payload.accountStatus);
  return { sub: payload.sub, network: payload.network as string, jti: payload.jti, accountStatus };
}
