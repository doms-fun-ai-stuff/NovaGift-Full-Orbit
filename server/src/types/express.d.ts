/**
 * Bundle 4: Express Request type augmentation for authentication
 * Extends Express Request with auth and wallet properties
 */

declare global {
  namespace Express {
    interface Request {
      profile?: import('@prisma/client').Profile;
      auth?: {
        wallet: string;
        role?: 'admin';
      };
      wallet?: {
        publicKey: string;
      };
      user?: {
        id: string;
      };
    }
  }
}

export {};
