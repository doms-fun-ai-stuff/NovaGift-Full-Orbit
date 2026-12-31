/**
 * @deprecated Use server/src/middlewares/requireAuth.ts instead.
 * This middleware expects {id, email, role} claims that are not minted by SEP-10 auth.
 * Kept for backward compatibility - will be removed in future.
 */

import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

// Extend Express Request type
declare module 'express-serve-static-core' {
  interface Request {
    user?: {
      id: string;
      email: string;
      wallet?: string;
    };
  }
}

export const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = req.headers.authorization?.replace('Bearer ', '');

    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const decoded = jwt.verify(token, env.JWT_SECRET) as {
      id: string;
      email: string;
      wallet?: string;
    };

    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
};
