-- Keep ownership after confirmation too. A delayed worker may still be signing the old sequence.
CREATE UNIQUE INDEX "Outbox_payout_txHash_key" ON "Outbox" ("txHash")
WHERE "type" = 'QR_PAYOUT' AND "txHash" IS NOT NULL;
