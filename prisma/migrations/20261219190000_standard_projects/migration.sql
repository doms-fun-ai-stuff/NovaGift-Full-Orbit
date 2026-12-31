-- Standard projects on the verified-deposit ledger, host refunds of unspent funds, and contacts private to their owner.
-- AlterEnum
ALTER TYPE "QrEventType" ADD VALUE 'DIRECT';

-- DropIndex
DROP INDEX "Contact_email_key";

-- DropIndex
DROP INDEX "Contact_wallet_key";

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "ownerWallet" TEXT;

-- AlterTable
ALTER TABLE "QrEvent" ADD COLUMN     "refundedAtomic" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Recipient" ADD COLUMN     "claimPassId" TEXT;

-- CreateIndex
CREATE INDEX "Contact_ownerWallet_idx" ON "Contact"("ownerWallet");

-- CreateIndex
CREATE UNIQUE INDEX "Contact_ownerWallet_email_key" ON "Contact"("ownerWallet", "email");

-- CreateIndex
CREATE UNIQUE INDEX "Contact_ownerWallet_wallet_key" ON "Contact"("ownerWallet", "wallet");

-- CreateIndex
CREATE UNIQUE INDEX "Recipient_claimPassId_key" ON "Recipient"("claimPassId");

-- AddForeignKey
ALTER TABLE "Recipient" ADD CONSTRAINT "Recipient_claimPassId_fkey" FOREIGN KEY ("claimPassId") REFERENCES "ClaimPass"("id") ON DELETE SET NULL ON UPDATE CASCADE;
