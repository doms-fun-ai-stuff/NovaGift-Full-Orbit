-- When Studio first handed a ticket out as a file (PNG, CSV or copied link). Additive: existing tickets stay NULL.
-- AlterTable
ALTER TABLE "QrCode" ADD COLUMN "exportedAt" TIMESTAMP(3);
