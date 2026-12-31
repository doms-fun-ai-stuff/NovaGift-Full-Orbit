import jwt from "jsonwebtoken";

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('FATAL: JWT_SECRET environment variable is required.');
  return secret;
}

export interface ClaimTokenPayload {
  envelopeId: string;
  email: string;
}

export function signClaimToken(payload: ClaimTokenPayload): string {
  return jwt.sign(payload, getJwtSecret(), {
    expiresIn: "7d"
  } as jwt.SignOptions);
}

export function verifyClaimToken(token: string): ClaimTokenPayload {
  const decoded = jwt.verify(token, getJwtSecret()) as ClaimTokenPayload;
  return decoded;
}

export default {
  signClaimToken,
  verifyClaimToken
};