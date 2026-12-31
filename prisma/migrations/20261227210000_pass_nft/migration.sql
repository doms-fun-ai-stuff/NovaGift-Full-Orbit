-- Save as NFT (NG-PASS-001, private pilot): new tables, and one foreign key from "TicketNftMint" to the existing
-- "TicketAdmission". For that key PostgreSQL adds its own system triggers to "TicketAdmission"; the table gets no
-- column and is not rewritten. No new table references "TicketEvent" or "TicketGuest", so nothing here can wait on
-- the door's event lock. The one trigger written here is on the new table "TicketNftAttempt" and locks only that.
--
-- RUN IT WHILE THE DOOR IS IDLE. Adding that key locks "TicketAdmission" against new check-ins for a moment. It is
-- the last statement of this file, so that the lock is held as short as possible, and it waits 3 seconds for the lock
-- at most: check-ins that queue behind it wait no longer than that. If it gives up, the migration has failed:
--   npx prisma migrate resolve --rolled-back 20261227210000_pass_nft
-- then deploy again at a quieter moment. PostgreSQL runs this file as one transaction (Prisma sends it as one
-- batch), so a failed run leaves none of these tables behind.

-- CreateEnum
CREATE TYPE "TicketNftStatus" AS ENUM ('REQUESTED', 'SUBMITTED', 'SAVED', 'MOVED', 'FAILED', 'BLOCKED', 'SUSPENDED');

-- CreateTable
CREATE TABLE "TicketNftDeployment" (
    "id" TEXT NOT NULL,
    "ledger" TEXT NOT NULL,
    "networkPassphrase" TEXT NOT NULL,
    "collection" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "baseUri" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'ACTIVE',
    "stateAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketNftDeployment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketNftPilot" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "eventId" TEXT NOT NULL,
    "guestId" TEXT NOT NULL,
    "enabledBy" TEXT NOT NULL,
    "enabledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketNftPilot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketNftMint" (
    "id" TEXT NOT NULL,
    "admissionId" TEXT NOT NULL,
    "realm" TEXT NOT NULL,
    "ledger" TEXT NOT NULL,
    "deploymentId" TEXT NOT NULL,
    "issuerScope" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "tokenNumber" BIGINT NOT NULL,
    "destination" TEXT NOT NULL,
    "consentVersion" TEXT NOT NULL,
    "consentAt" TIMESTAMP(3) NOT NULL,
    "status" "TicketNftStatus" NOT NULL DEFAULT 'REQUESTED',
    "version" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "txXdr" TEXT,
    "txHash" TEXT,
    "txMaxTime" TIMESTAMP(3),
    "lastSentAt" TIMESTAMP(3),
    "issuedTxHash" TEXT,
    "issuedLedger" INTEGER,
    "issuedAt" TIMESTAMP(3),
    "observedLedger" INTEGER,
    "savedAt" TIMESTAMP(3),
    "failure" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "leaseToken" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TicketNftMint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketNftAttempt" (
    "id" TEXT NOT NULL,
    "mintId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "unsignedXdr" TEXT NOT NULL,
    "txHash" TEXT NOT NULL,
    "txMaxTime" TIMESTAMP(3) NOT NULL,
    "outcome" TEXT NOT NULL DEFAULT 'reserved',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TicketNftAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketNftChallenge" (
    "id" TEXT NOT NULL,
    "admissionId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "deploymentId" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "txHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketNftChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketNftLog" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "code" TEXT NOT NULL,
    "mintId" TEXT,
    "admissionId" TEXT,
    "deploymentId" TEXT,
    "detail" JSONB,

    CONSTRAINT "TicketNftLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TicketNftDeployment_ledger_networkPassphrase_collection_key" ON "TicketNftDeployment"("ledger", "networkPassphrase", "collection");

-- CreateIndex
CREATE INDEX "TicketNftMint_deploymentId_status_createdAt_idx" ON "TicketNftMint"("deploymentId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TicketNftMint_admissionId_realm_key" ON "TicketNftMint"("admissionId", "realm");

-- CreateIndex
CREATE UNIQUE INDEX "TicketNftMint_deploymentId_tokenNumber_key" ON "TicketNftMint"("deploymentId", "tokenNumber");

-- CreateIndex
CREATE UNIQUE INDEX "TicketNftAttempt_txHash_key" ON "TicketNftAttempt"("txHash");

-- CreateIndex
CREATE UNIQUE INDEX "TicketNftAttempt_mintId_number_key" ON "TicketNftAttempt"("mintId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "TicketNftChallenge_txHash_key" ON "TicketNftChallenge"("txHash");

-- CreateIndex
CREATE INDEX "TicketNftChallenge_admissionId_createdAt_idx" ON "TicketNftChallenge"("admissionId", "createdAt");

-- CreateIndex
CREATE INDEX "TicketNftLog_at_idx" ON "TicketNftLog"("at");

-- AddForeignKey
ALTER TABLE "TicketNftMint" ADD CONSTRAINT "TicketNftMint_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "TicketNftDeployment"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "TicketNftAttempt" ADD CONSTRAINT "TicketNftAttempt_mintId_fkey" FOREIGN KEY ("mintId") REFERENCES "TicketNftMint"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Written by hand: the rules below cannot be expressed in schema.prisma.

-- The pilot is one event and one guest at a time.
ALTER TABLE "TicketNftPilot" ADD CONSTRAINT "TicketNftPilot_id_check" CHECK ("id" = 1);

ALTER TABLE "TicketNftDeployment" ADD CONSTRAINT "TicketNftDeployment_ledger_check" CHECK ("ledger" IN ('simulated', 'local', 'testnet'));

ALTER TABLE "TicketNftMint"
    ADD CONSTRAINT "TicketNftMint_ledger_check" CHECK ("ledger" IN ('simulated', 'local', 'testnet')),
    ADD CONSTRAINT "TicketNftMint_realm_check" CHECK ("realm" IN ('simulation', 'real')),
    ADD CONSTRAINT "TicketNftMint_ledger_realm_check" CHECK (("ledger" = 'simulated') = ("realm" = 'simulation')),
    ADD CONSTRAINT "TicketNftMint_tokenNumber_check" CHECK ("tokenNumber" BETWEEN 1 AND 4294967295),
    ADD CONSTRAINT "TicketNftMint_attempts_check" CHECK ("attempts" BETWEEN 0 AND 3);

-- A reserved transaction is there whole or not at all. With its bytes or its latest valid time missing it could never
-- be proven dead, and the request would keep the issuer's turn for ever.
ALTER TABLE "TicketNftMint" ADD CONSTRAINT "TicketNftMint_tx_whole_check"
    CHECK (("txHash" IS NULL) = ("txXdr" IS NULL) AND ("txHash" IS NULL) = ("txMaxTime" IS NULL));

-- One mint at a time per issuer account: at most one request holds a transaction that may still land. The status is
-- left out on purpose. A request that was suspended or blocked keeps the issuer's turn until its transaction is
-- conclusively resolved.
CREATE UNIQUE INDEX "TicketNftMint_one_live_tx" ON "TicketNftMint" ("issuerScope")
  WHERE "txHash" IS NOT NULL AND "issuedAt" IS NULL;

-- What an attempt says about its transaction is written once, before any signature exists, and everything decided later
-- rests on it. So no update may change it. The outcome ("outcome", with "updatedAt") stays writable.
CREATE FUNCTION "TicketNftAttempt_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'TicketNftAttempt_immutable: only the outcome of an attempt can be changed';
END;
$$;

CREATE TRIGGER "TicketNftAttempt_immutable" BEFORE UPDATE ON "TicketNftAttempt"
    FOR EACH ROW
    WHEN (
        OLD."id" IS DISTINCT FROM NEW."id"
        OR OLD."mintId" IS DISTINCT FROM NEW."mintId"
        OR OLD."number" IS DISTINCT FROM NEW."number"
        OR OLD."txHash" IS DISTINCT FROM NEW."txHash"
        OR OLD."unsignedXdr" IS DISTINCT FROM NEW."unsignedXdr"
        OR OLD."txMaxTime" IS DISTINCT FROM NEW."txMaxTime"
        OR OLD."createdAt" IS DISTINCT FROM NEW."createdAt"
    )
    EXECUTE FUNCTION "TicketNftAttempt_immutable"();

-- The only statement that touches an existing table. Last, and with a limit on its wait: see the top of this file.
SET lock_timeout = '3s';

-- AddForeignKey
ALTER TABLE "TicketNftMint" ADD CONSTRAINT "TicketNftMint_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "TicketAdmission"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- The limit was for this file only; the same connection may run other migrations after it.
RESET lock_timeout;
