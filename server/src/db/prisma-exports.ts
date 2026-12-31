// Centralized Prisma exports for ESM/CJS compatibility
// Loads enums directly from @prisma/client

const prismaModule = await import('@prisma/client');

// Extract Prisma namespace
const Prisma = (prismaModule as any).Prisma || (prismaModule as any).default?.Prisma;
if (!Prisma) throw new Error('Failed to load Prisma');

// Extract enums directly from the module (not from Prisma.$Enums which doesn't exist)
const Asset = (prismaModule as any).Asset || (prismaModule as any).default?.Asset;
const EnvelopeStatus = (prismaModule as any).EnvelopeStatus || (prismaModule as any).default?.EnvelopeStatus;
const NotificationType = (prismaModule as any).NotificationType || (prismaModule as any).default?.NotificationType;
const WalletType = (prismaModule as any).WalletType || (prismaModule as any).default?.WalletType;

if (!Asset || !EnvelopeStatus || !NotificationType || !WalletType) {
  throw new Error('Failed to load Prisma enums from @prisma/client');
}

export { Asset, EnvelopeStatus, NotificationType, WalletType };

export const PrismaJsonNull = (Prisma as any).JsonNull;
export const PrismaDecimal = (Prisma as any).Decimal;

export { Prisma };
export default { Asset, EnvelopeStatus, NotificationType, WalletType };
