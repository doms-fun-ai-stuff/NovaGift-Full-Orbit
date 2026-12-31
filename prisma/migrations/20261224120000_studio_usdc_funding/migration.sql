-- Funding a Studio event from USDC (local simulation only), on the deposit reservation.
-- Every transaction released to sign, a conversion or a deposit, is a row of "EventDepositAttempt": its two
-- partial unique indexes (one PREPARED row per project and per wallet) are the rule across both routes and
-- are not changed here. "StudioConversion" keeps only the terms of a quote and the result of its conversion.

-- CreateEnum
CREATE TYPE "EventDepositAttemptKind" AS ENUM ('DEPOSIT', 'CONVERSION');

-- CreateEnum
CREATE TYPE "StudioConversionState" AS ENUM ('QUOTED', 'PREPARED', 'CONVERTED', 'FAILED', 'EXPIRED', 'COMPLETE', 'CLOSED');

-- CreateTable
CREATE TABLE "StudioConversion" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "ownerWallet" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "requestAliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "acknowledgeConversionId" TEXT,
    "revision" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "state" "StudioConversionState" NOT NULL DEFAULT 'QUOTED',
    "destAtomic" BIGINT NOT NULL,
    "estimatedSourceAtomic" BIGINT NOT NULL,
    "sendMaxAtomic" BIGINT NOT NULL,
    "toleranceBps" INTEGER NOT NULL,
    "networkFeeAtomic" BIGINT NOT NULL,
    "depositFeeAtomic" BIGINT NOT NULL,
    "lookSequence" BIGINT NOT NULL,
    "lookLedger" INTEGER NOT NULL,
    "quotedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "actualSourceAtomic" BIGINT,
    "feeChargedAtomic" BIGINT,
    "ledger" INTEGER,
    "failureCode" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StudioConversion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StudioConversion_amounts" CHECK (
      "destAtomic" > 0 AND "estimatedSourceAtomic" > 0 AND "sendMaxAtomic" >= "estimatedSourceAtomic"
      AND "toleranceBps" BETWEEN 0 AND 10000 AND "networkFeeAtomic" > 0 AND "depositFeeAtomic" > 0
      AND "lookSequence" >= 0 AND "lookLedger" >= 0
      AND "expiresAt" > "quotedAt" AND "actualSourceAtomic" BETWEEN 1 AND "sendMaxAtomic"
    )
);

-- CreateTable
CREATE TABLE "StudioQuoteReply" (
    "ownerWallet" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "errorCode" TEXT,
    "answer" JSONB NOT NULL,

    CONSTRAINT "StudioQuoteReply_pkey" PRIMARY KEY ("ownerWallet", "requestHash")
);

-- AlterTable
ALTER TABLE "EventDepositAttempt"
  ADD COLUMN "kind" "EventDepositAttemptKind" NOT NULL DEFAULT 'DEPOSIT',
  ADD COLUMN "conversionId" TEXT;

-- A conversion row always names its conversion and is always on the USDC route; a deposit may name the
-- conversion it funds from (route USDC then) or none.
ALTER TABLE "EventDepositAttempt" ADD CONSTRAINT "EventDepositAttempt_kind" CHECK (
  "route" IN ('XLM', 'USDC') AND ("kind" = 'DEPOSIT' OR ("conversionId" IS NOT NULL AND "route" = 'USDC'))
);

-- CreateIndex
CREATE INDEX "StudioConversion_eventId_state_createdAt_idx" ON "StudioConversion"("eventId", "state", "createdAt");

-- CreateIndex
CREATE INDEX "StudioConversion_ownerWallet_state_idx" ON "StudioConversion"("ownerWallet", "state");

-- CreateIndex
CREATE UNIQUE INDEX "StudioConversion_ownerWallet_requestHash_key" ON "StudioConversion"("ownerWallet", "requestHash");

-- CreateIndex
CREATE INDEX "StudioQuoteReply_eventId_errorCode_idx" ON "StudioQuoteReply"("eventId", "errorCode");

-- CreateIndex
CREATE INDEX "EventDepositAttempt_conversionId_idx" ON "EventDepositAttempt"("conversionId");

-- One live quote per project and per wallet. (A prepared conversion is a PREPARED "EventDepositAttempt"
-- row, so the reservation's own two indexes keep it apart from every other released transaction.)
CREATE UNIQUE INDEX "StudioConversion_quoted_event" ON "StudioConversion" ("eventId") WHERE "state" = 'QUOTED';
CREATE UNIQUE INDEX "StudioConversion_quoted_wallet" ON "StudioConversion" ("ownerWallet") WHERE "state" = 'QUOTED';

-- One conversion transaction per conversion.
CREATE UNIQUE INDEX "EventDepositAttempt_conversion_tx" ON "EventDepositAttempt" ("conversionId") WHERE "kind" = 'CONVERSION';

-- AddForeignKey
ALTER TABLE "StudioConversion" ADD CONSTRAINT "StudioConversion_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "QrEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudioQuoteReply" ADD CONSTRAINT "StudioQuoteReply_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "QrEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventDepositAttempt" ADD CONSTRAINT "EventDepositAttempt_conversionId_fkey" FOREIGN KEY ("conversionId") REFERENCES "StudioConversion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Two windows can share one quote under different request keys. The unique index covers the first key;
-- this trigger keeps the aliases apart too, including an alias used later as the first key of another quote.
CREATE FUNCTION "studio_conversion_keys"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW."ownerWallet", 0));
  IF EXISTS (
    SELECT 1 FROM "StudioConversion" AS a
    WHERE a."ownerWallet" = NEW."ownerWallet" AND a."id" <> NEW."id"
      AND (a."requestHash" = ANY(NEW."requestAliases")
           OR a."requestAliases" && array_append(NEW."requestAliases", NEW."requestHash"))
  ) THEN
    RAISE unique_violation USING
      CONSTRAINT = 'StudioConversion_ownerWallet_requestHash_key',
      MESSAGE = 'Conversion request key already used by this wallet';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "StudioConversion_unique_keys"
  BEFORE INSERT OR UPDATE OF "ownerWallet", "requestHash", "requestAliases" ON "StudioConversion"
  FOR EACH ROW EXECUTE FUNCTION "studio_conversion_keys"();

-- Settlement in the recording transaction, as before (see 20261224110000_event_deposit_attempt), with two
-- changes. It settles rows of kind DEPOSIT only: a conversion never credits, and a deposit never settles a
-- conversion. And when the deposit it verified funds from a conversion ("conversionId"), that conversion
-- becomes COMPLETE if it is CONVERTED and is this event's and this payer's own. The trigger must still never make the deposit insert fail: it raises
-- nothing, an update that matches no row is a normal outcome, and an error inside it is discarded so the
-- deposit is still recorded.
CREATE OR REPLACE FUNCTION "EventDeposit_settle_attempt"() RETURNS trigger AS $$
DECLARE
  funded_from TEXT;
BEGIN
  BEGIN
    UPDATE "EventDepositAttempt"
       SET "state" = 'VERIFIED', "resolvedAt" = (now() AT TIME ZONE 'UTC'), "ledger" = NEW."ledger"
     WHERE "txHash" = NEW."txHash" AND "eventId" = NEW."eventId" AND "state" IN ('PREPARED', 'EXPIRED')
       AND "kind" = 'DEPOSIT'
    RETURNING "conversionId" INTO funded_from;
    IF funded_from IS NOT NULL THEN
      UPDATE "StudioConversion"
         SET "state" = 'COMPLETE', "resolvedAt" = (now() AT TIME ZONE 'UTC')
       WHERE "id" = funded_from AND "state" = 'CONVERTED'
         AND "eventId" = NEW."eventId" AND "ownerWallet" = NEW."source";
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
