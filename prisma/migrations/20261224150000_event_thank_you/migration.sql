-- A guest's private thank-you to the host of an event: one for each paid ticket (its primary key), one payment and one
-- alert each. Additive. One new table; no existing table, column, row or type changes.
-- "payoutId" is the "Outbox" row that paid the ticket. It has no foreign key on purpose: old "Outbox" rows are
-- archived and deleted after a while (server/src/jobs/archive-outbox.ts), and a reply must neither stop that nor go
-- with it.
CREATE TABLE "EventThankYou" (
    "qrCodeId" TEXT NOT NULL,
    "payoutId" TEXT NOT NULL,
    "notificationId" TEXT NOT NULL,
    "text" VARCHAR(240) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventThankYou_pkey" PRIMARY KEY ("qrCodeId")
);

CREATE UNIQUE INDEX "EventThankYou_payoutId_key" ON "EventThankYou"("payoutId");
CREATE UNIQUE INDEX "EventThankYou_notificationId_key" ON "EventThankYou"("notificationId");

ALTER TABLE "EventThankYou" ADD CONSTRAINT "EventThankYou_qrCodeId_fkey" FOREIGN KEY ("qrCodeId") REFERENCES "QrCode"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventThankYou" ADD CONSTRAINT "EventThankYou_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "Notification"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
