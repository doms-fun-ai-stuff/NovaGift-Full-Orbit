import { z } from 'zod';
// @ts-expect-error - Type import from generated client
import type { PrismaClient } from '@prisma/client/default';
// Runtime imports from centralized ESM interop
import { Asset, EnvelopeStatus } from './prisma-exports.js';
import { prisma } from './client.js';

const CreateEnvelopeSchema = z.object({
  id: z.string().max(64),
  status: z.nativeEnum(EnvelopeStatus),
  asset: z.nativeEnum(Asset),
  amount: z.union([z.string(), z.number()]),
  decimals: z.number().int(),
  sender: z.string(),
  hash: z.string(),
  expiryTs: z.number().int(),
  message: z.string().optional().nullable(),
  attachNft: z.boolean().optional().default(false),
  metadata: z.any().optional().nullable(),
});

const MarkFundedSchema = z.object({
  id: z.string(),
  fundedTxId: z.string(),
});

const MarkOpenedSchema = z.object({
  id: z.string(),
  openedTxId: z.string(),
  amountDelivered: z.union([z.string(), z.number()]).optional(),
  assetDelivered: z.nativeEnum(Asset).optional(),
});

const MarkCanceledSchema = z.object({
  id: z.string(),
  canceledTxId: z.string(),
  cancelReason: z.string().optional().nullable(),
});

const ListActivitySchema = z.object({
  wallet: z.string(),
  options: z
    .object({
      cursor: z.string().optional(),
      limit: z.number().int().positive().max(100).default(20),
    })
    .optional(),
});

export async function createEnvelope(
  input: z.infer<typeof CreateEnvelopeSchema>,
  client?: PrismaClient | any
) {
  const validated = CreateEnvelopeSchema.parse(input);
  const db = client ?? prisma;

  return db.envelope.create({
    data: {
      id: validated.id,
      status: validated.status,
      asset: validated.asset,
      amount: validated.amount.toString(),
      decimals: validated.decimals,
      sender: validated.sender,
      hash: validated.hash,
      expiryTs: validated.expiryTs,
      message: validated.message,
      attachNft: validated.attachNft || false,
      metadata: validated.metadata,
    } as any, // Type assertion to work around Prisma type generation issue
  });
}

export async function markFunded(
  id: string,
  fundedTxId: string,
  client?: PrismaClient | any
) {
  const validated = MarkFundedSchema.parse({ id, fundedTxId });
  const db = client ?? prisma;

  return db.envelope.update({
    where: { id: validated.id, status: EnvelopeStatus.CREATED },
    data: {
      status: EnvelopeStatus.FUNDED,
      fundedTxId: validated.fundedTxId,
      fundedAt: new Date(),
    },
  });
}

export async function markOpened(
  id: string,
  openedTxId: string,
  amountDelivered?: string | number,
  assetDelivered?: typeof Asset[keyof typeof Asset],
  recipient?: string,
  client?: PrismaClient | any
) {
  const validated = MarkOpenedSchema.parse({
    id,
    openedTxId,
    amountDelivered,
    assetDelivered,
  });
  const db = client ?? prisma;

  return db.envelope.update({
    where: { id: validated.id, status: EnvelopeStatus.FUNDED },
    data: {
      status: EnvelopeStatus.OPENED,
      openedTxId: validated.openedTxId,
      openedAt: new Date(),
      recipient,
      claimedBy: recipient, // Set claimedBy to the recipient
      claimedAt: recipient ? new Date() : undefined, // Set claimedAt when recipient is supplied
      amountDelivered: validated.amountDelivered
        ? validated.amountDelivered.toString()
        : undefined,
      assetDelivered: validated.assetDelivered,
    } as any, // Type assertion to work around Prisma type generation issue
  });
}

export async function markCanceled(
  id: string,
  canceledTxId: string,
  cancelReason?: string,
  client?: PrismaClient | any
) {
  const validated = MarkCanceledSchema.parse({ id, canceledTxId, cancelReason });
  const db = client ?? prisma;

  return db.envelope.update({
    where: { id: validated.id },
    data: {
      status: EnvelopeStatus.CANCELED,
      canceledTxId: validated.canceledTxId,
      canceledAt: new Date(),
      cancelReason: validated.cancelReason || 'Manual cancellation',
    } as any, // Type assertion to work around Prisma type generation issue
  });
}

export async function getEnvelope(id: string, client?: PrismaClient | any) {
  const db = client ?? prisma;
  return db.envelope.findUnique({
    where: { id },
  });
}

export async function listActivity(
  wallet: string,
  options?: { cursor?: string; limit?: number },
  client?: PrismaClient | any
) {
  const validated = ListActivitySchema.parse({ wallet, options });
  const limit = validated.options?.limit ?? 20;
  const db = client ?? prisma;

  const where: any = {
    OR: [{ sender: validated.wallet }, { recipient: validated.wallet }],
  };

  const queryOptions: any = {
    where,
    orderBy: { createdAt: 'desc' },
    take: limit + 1,
  };

  if (validated.options?.cursor) {
    queryOptions.cursor = { id: validated.options.cursor };
    queryOptions.skip = 1;
  }

  const items = await db.envelope.findMany(queryOptions);

  let nextCursor: string | undefined = undefined;
  if (items.length > limit) {
    const nextItem = items.pop();
    nextCursor = nextItem?.id;
  }

  return {
    items,
    nextCursor,
  };
}
