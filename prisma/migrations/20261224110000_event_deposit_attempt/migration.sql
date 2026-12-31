-- Deposit reservation: a project's deposit is reserved here before its transaction is released to sign.
-- One PREPARED attempt per project and per wallet at a time; an attempt is settled by ledger evidence only.
-- CreateEnum
CREATE TYPE "EventDepositAttemptState" AS ENUM ('PREPARED', 'VERIFIED', 'FAILED', 'EXPIRED');

-- CreateTable
CREATE TABLE "EventDepositAttempt" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "ownerWallet" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "route" TEXT NOT NULL DEFAULT 'XLM',
    "keyHash" TEXT NOT NULL,
    "txHash" TEXT NOT NULL,
    "unsignedXdr" TEXT NOT NULL,
    "sequence" BIGINT NOT NULL,
    "amountAtomic" BIGINT NOT NULL,
    "feeAtomic" BIGINT NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "state" "EventDepositAttemptState" NOT NULL DEFAULT 'PREPARED',
    "resultCode" TEXT,
    "feeChargedAtomic" BIGINT,
    "ledger" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "EventDepositAttempt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EventDepositAttempt_positive" CHECK ("amountAtomic" > 0 AND "feeAtomic" > 0 AND "sequence" > 0)
);

-- CreateTable
CREATE TABLE "EventDepositCursor" (
    "eventId" TEXT NOT NULL,
    "ownerWallet" TEXT NOT NULL,
    "cursor" TEXT NOT NULL,
    "backfillCursor" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventDepositCursor_pkey" PRIMARY KEY ("eventId")
);

-- CreateIndex
CREATE UNIQUE INDEX "EventDepositAttempt_txHash_key" ON "EventDepositAttempt"("txHash");

-- CreateIndex
CREATE INDEX "EventDepositAttempt_eventId_state_idx" ON "EventDepositAttempt"("eventId", "state");

-- CreateIndex
CREATE INDEX "EventDepositAttempt_ownerWallet_state_idx" ON "EventDepositAttempt"("ownerWallet", "state");

-- One released transaction per project, and one per wallet, at a time. Two requests that both
-- insert a PREPARED row for the same project or wallet cannot both commit.
CREATE UNIQUE INDEX "EventDepositAttempt_pending_event" ON "EventDepositAttempt" ("eventId") WHERE "state" = 'PREPARED';
CREATE UNIQUE INDEX "EventDepositAttempt_pending_wallet" ON "EventDepositAttempt" ("ownerWallet") WHERE "state" = 'PREPARED';

-- AddForeignKey
ALTER TABLE "EventDepositAttempt" ADD CONSTRAINT "EventDepositAttempt_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "QrEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventDepositCursor" ADD CONSTRAINT "EventDepositCursor_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "QrEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Settlement in the recording transaction: a deposit recorded for an event marks that event's
-- attempt with the same hash VERIFIED, whichever path recorded it (the deposit route, the scan, the
-- reconciliation). It matches a PREPARED attempt, and an EXPIRED one too: a payment that is seen after
-- its attempt was called over must not leave an EXPIRED row beside its own deposit. VERIFIED and FAILED
-- attempts are left as they are. The trigger must never make the deposit insert fail: it raises nothing,
-- an update that matches no row is a normal outcome, and an error inside it is discarded so the
-- deposit is still recorded (the attempt then stays PREPARED and the next prepare settles it from
-- the ledger). "resolvedAt" is UTC, as every timestamp the application writes.
CREATE FUNCTION "EventDeposit_settle_attempt"() RETURNS trigger AS $$
BEGIN
  BEGIN
    UPDATE "EventDepositAttempt"
       SET "state" = 'VERIFIED', "resolvedAt" = (now() AT TIME ZONE 'UTC'), "ledger" = NEW."ledger"
     WHERE "txHash" = NEW."txHash" AND "eventId" = NEW."eventId" AND "state" IN ('PREPARED', 'EXPIRED');
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "EventDeposit_settles_attempt" AFTER INSERT ON "EventDeposit"
FOR EACH ROW EXECUTE FUNCTION "EventDeposit_settle_attempt"();
