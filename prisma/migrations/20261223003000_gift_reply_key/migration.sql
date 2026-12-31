-- Historical redemptions have no key. The plaintext exists only in the successful response.
ALTER TABLE "ClaimPass" ADD COLUMN "replyKeyHash" TEXT;
CREATE UNIQUE INDEX "ClaimPass_replyKeyHash_key" ON "ClaimPass"("replyKeyHash");
