import type { PrismaClient as PrismaClientType } from '@prisma/client';

let prismaInstance: Promise<PrismaClientType> | undefined;

async function createPrisma(): Promise<PrismaClientType> {
  const mod = await import('@prisma/client');
  const PrismaClient = (mod as any).PrismaClient || (mod as any).default?.PrismaClient;
  if (!PrismaClient) throw new Error('Failed to load PrismaClient from @prisma/client');
  return new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
  });
}

/**
 * The one database client of this process.
 *
 * What is kept is the promise of the client, from the first call on, and not only the finished client. A call that
 * comes while the first still waits for the import therefore gets the same client. Before, the finished client was
 * kept: the two calls below both found none, and each made its own. The start-up check in server.ts then opened a
 * connection on the first, which nothing else ever used, beside the pool of the second: one connection more than
 * the limit in the database address, for as long as the process ran.
 *
 * If the client cannot be made, the promise stays refused and this module does not load, as before: the last line
 * below waits for it.
 */
export function getPrisma(): Promise<PrismaClientType> {
  prismaInstance ??= createPrisma();
  return prismaInstance;
}

export const prismaPromise = getPrisma();

// Export prisma as the initialized instance (for backward compatibility)
// Top-level await ensures prisma is never undefined
export const prisma: PrismaClientType = await getPrisma();
