-- Ticket only door (Phase 2): staff devices, entry attempts, admissions and supervised disputes. Additive only; no money columns.
-- CreateEnum
CREATE TYPE "TicketEntryMethod" AS ENUM ('QR', 'MANUAL');

-- CreateEnum
CREATE TYPE "TicketDecision" AS ENUM ('ADMITTED', 'DUPLICATE', 'CONFIRM_IDENTITY', 'INVALID', 'CLOSED', 'FULL', 'NO_ENTRY');

-- CreateEnum
CREATE TYPE "TicketResolution" AS ENUM ('HOLD', 'HONOR', 'DENY');

-- AlterTable
ALTER TABLE "TicketEvent" ADD COLUMN "closedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "TicketDevice" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "gate" TEXT NOT NULL,
    "operator" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "setupHash" TEXT,
    "setupExpiresAt" TIMESTAMP(3) NOT NULL,
    "sessionHash" TEXT,
    "pairedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "lookupWindowAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lookupCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TicketDevice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketAttempt" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "requestKey" TEXT,
    "method" "TicketEntryMethod",
    "guestId" TEXT,
    "outcome" "TicketDecision" NOT NULL,
    "reason" TEXT,
    "challengeHash" TEXT,
    "challengeVersion" TEXT,
    "challengeExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TicketAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketAdmission" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "guestId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "attemptRowId" TEXT NOT NULL,
    "gate" TEXT NOT NULL,
    "operator" TEXT NOT NULL,
    "method" "TicketEntryMethod" NOT NULL,
    "identityConfirmed" BOOLEAN NOT NULL DEFAULT false,
    "checkedInAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketAdmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketDispute" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "admissionId" TEXT NOT NULL,
    "state" "TicketResolution" NOT NULL,
    "reason" TEXT NOT NULL,
    "decidedBy" TEXT NOT NULL,
    "decidedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TicketDispute_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TicketDevice_setupHash_key" ON "TicketDevice"("setupHash");

-- CreateIndex
CREATE UNIQUE INDEX "TicketDevice_sessionHash_key" ON "TicketDevice"("sessionHash");

-- CreateIndex
CREATE INDEX "TicketDevice_eventId_createdAt_idx" ON "TicketDevice"("eventId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TicketAttempt_challengeHash_key" ON "TicketAttempt"("challengeHash");

-- CreateIndex
CREATE INDEX "TicketAttempt_deviceId_outcome_createdAt_idx" ON "TicketAttempt"("deviceId", "outcome", "createdAt");

-- CreateIndex
CREATE INDEX "TicketAttempt_eventId_createdAt_idx" ON "TicketAttempt"("eventId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TicketAttempt_deviceId_attemptId_key" ON "TicketAttempt"("deviceId", "attemptId");

-- CreateIndex
CREATE UNIQUE INDEX "TicketAdmission_guestId_key" ON "TicketAdmission"("guestId");

-- CreateIndex
CREATE UNIQUE INDEX "TicketAdmission_attemptRowId_key" ON "TicketAdmission"("attemptRowId");

-- CreateIndex
CREATE INDEX "TicketAdmission_eventId_checkedInAt_idx" ON "TicketAdmission"("eventId", "checkedInAt");

-- CreateIndex
CREATE UNIQUE INDEX "TicketDispute_admissionId_key" ON "TicketDispute"("admissionId");

-- CreateIndex
CREATE INDEX "TicketDispute_eventId_idx" ON "TicketDispute"("eventId");

-- AddForeignKey
ALTER TABLE "TicketDevice" ADD CONSTRAINT "TicketDevice_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "TicketEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketAttempt" ADD CONSTRAINT "TicketAttempt_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "TicketEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketAttempt" ADD CONSTRAINT "TicketAttempt_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "TicketDevice"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketAttempt" ADD CONSTRAINT "TicketAttempt_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "TicketGuest"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketAdmission" ADD CONSTRAINT "TicketAdmission_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "TicketEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketAdmission" ADD CONSTRAINT "TicketAdmission_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "TicketGuest"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketAdmission" ADD CONSTRAINT "TicketAdmission_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "TicketDevice"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketAdmission" ADD CONSTRAINT "TicketAdmission_attemptRowId_fkey" FOREIGN KEY ("attemptRowId") REFERENCES "TicketAttempt"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketDispute" ADD CONSTRAINT "TicketDispute_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "TicketEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketDispute" ADD CONSTRAINT "TicketDispute_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "TicketAdmission"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
