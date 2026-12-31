import type { Request, Response, NextFunction } from "express";
import { verifySession } from "../lib/jwt.js";

// Parse ADMIN_WALLETS from environment (CSV format)
const ADMIN_WALLETS = (process.env.ADMIN_WALLETS || '')
  .split(',')
  .map(w => w.trim())
  .filter(Boolean);

// Type augmentation moved to server/src/types/express.d.ts (Bundle 4)

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const h = req.headers.authorization || "";
  const m = /^Bearer (.+)$/.exec(h);
  if (!m) return res.status(401).json({ error: "missing_token" });
  try {
    const session = verifySession(m[1]);
    res.locals.session = session;
    const { sub } = session;
    const walletAddress = sub;
    const isAdmin = ADMIN_WALLETS.includes(walletAddress);

    // Set req.wallet for backward compatibility
    (req as any).wallet = { publicKey: walletAddress };

    // Set req.auth (do NOT overwrite req.user if it exists)
    (req as any).auth = {
      wallet: walletAddress,
      role: isAdmin ? 'admin' : undefined,
    };

    next();
  } catch {
    return res.status(401).json({ error: "invalid_token" });
  }
}