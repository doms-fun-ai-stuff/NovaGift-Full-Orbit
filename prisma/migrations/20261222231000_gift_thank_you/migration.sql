-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'THANK_YOU';

-- CreateTable
CREATE TABLE "GiftThankYou" (
    "claimPassId" TEXT NOT NULL,
    "notificationId" TEXT NOT NULL,
    "text" VARCHAR(240) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GiftThankYou_pkey" PRIMARY KEY ("claimPassId")
);

-- CreateIndex
CREATE UNIQUE INDEX "GiftThankYou_notificationId_key" ON "GiftThankYou"("notificationId");

-- AddForeignKey
ALTER TABLE "GiftThankYou" ADD CONSTRAINT "GiftThankYou_claimPassId_fkey" FOREIGN KEY ("claimPassId") REFERENCES "ClaimPass"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GiftThankYou" ADD CONSTRAINT "GiftThankYou_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "Notification"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

