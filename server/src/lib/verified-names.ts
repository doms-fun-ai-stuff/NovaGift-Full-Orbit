import { z } from 'zod';
import { prisma } from '../db/client.js';

export const Name = z.string().regex(/^[A-Za-z0-9_]{2,24}$/);

// Fold look-alikes only for uniqueness and the reserved list.
export function normalizeName(name: string): string {
  return name.toLowerCase().replace(/0/g, 'o').replace(/[1i]/g, 'l');
}

const product = normalizeName('NovaGift');
const reservedNames = new Set([
  'admin', 'support', 'official', 'help', 'security', 'team',
].map(normalizeName));

export function isReservedName(normalized: string) {
  const compact = normalized.replace(/_/g, '');
  return compact.includes(product) || reservedNames.has(compact);
}

/** Search only public rows. C collation gives ASCII case regardless of the
 * database locale. Equality keeps underscores literal, unlike a LIKE pattern. */
export async function publicName(network: string, name: string) {
  const [match] = await prisma.$queryRaw<{ name: string; wallet: string; network: string }[]>`
    SELECT "name", "wallet", "network" FROM "VerifiedName"
    WHERE "network" = ${network} AND "discoverable" = true
      AND lower("name" COLLATE "C") = ${name.toLowerCase()}
    LIMIT 1`;
  return match ?? null;
}
