-- Full Orbit: per-event funding ledger, verified deposits and ticket-bound Save My Spot passes.
-- AlterEnum
ALTER TYPE "QrCodeStatus" ADD VALUE 'RESERVED';

-- AlterTable
ALTER TABLE "ClaimPass" ADD COLUMN     "qrCodeId" TEXT;

-- AlterTable
ALTER TABLE "QrEvent" ADD COLUMN     "depositMemo" TEXT,
ADD COLUMN     "fundedAtomic" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "paidAtomic" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "EventDeposit" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "txHash" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "amountAtomic" BIGINT NOT NULL,
    "ledger" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventDeposit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EventDeposit_txHash_key" ON "EventDeposit"("txHash");

-- CreateIndex
CREATE INDEX "EventDeposit_eventId_idx" ON "EventDeposit"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimPass_qrCodeId_key" ON "ClaimPass"("qrCodeId");

-- CreateIndex
CREATE UNIQUE INDEX "QrEvent_depositMemo_key" ON "QrEvent"("depositMemo");

-- AddForeignKey
ALTER TABLE "EventDeposit" ADD CONSTRAINT "EventDeposit_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "QrEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimPass" ADD CONSTRAINT "ClaimPass_qrCodeId_fkey" FOREIGN KEY ("qrCodeId") REFERENCES "QrCode"("id") ON DELETE SET NULL ON UPDATE CASCADE;
