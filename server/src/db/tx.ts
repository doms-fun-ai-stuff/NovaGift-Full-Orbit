// @ts-expect-error - Type import from generated client
import type { Prisma } from '@prisma/client/default';
import { prisma } from './client.js';

export async function withTx<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction((tx: Prisma.TransactionClient) => fn(tx));
}
