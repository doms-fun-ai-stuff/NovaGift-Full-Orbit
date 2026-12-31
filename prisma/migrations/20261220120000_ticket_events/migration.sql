-- Ticket only events: events, guests, one-time guest links, guest sessions and history. No money columns.
-- CreateEnum
CREATE TYPE "TicketEventStatus" AS ENUM ('OPEN', 'CANCELLED', 'CLOSED');

-- CreateEnum
CREATE TYPE "TicketGuestStatus" AS ENUM ('INVITED', 'CONFIRMED', 'DECLINED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TicketDelivery" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "TicketInvitePurpose" AS ENUM ('INVITE', 'RESEND', 'REISSUE', 'RECOVERY');

-- CreateTable
CREATE TABLE "TicketEvent" (
    "id" TEXT NOT NULL,
    "ownerWallet" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "venue" TEXT NOT NULL,
    "timeZone" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "rsvpUntil" TIMESTAMP(3) NOT NULL,
    "capacity" INTEGER NOT NULL,
    "identityCheck" BOOLEAN NOT NULL DEFAULT false,
    "status" "TicketEventStatus" NOT NULL DEFAULT 'OPEN',
    "cancelReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TicketEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketGuest" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "status" "TicketGuestStatus" NOT NULL DEFAULT 'INVITED',
    "delivery" "TicketDelivery" NOT NULL DEFAULT 'PENDING',
    "checkedInAt" TIMESTAMP(3),
    "entrySalt" TEXT,
    "entryCodeHash" TEXT,
    "respondedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TicketGuest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketInvite" (
    "id" TEXT NOT NULL,
    "guestId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "purpose" "TicketInvitePurpose" NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketSession" (
    "id" TEXT NOT NULL,
    "guestId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketAudit" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "guestId" TEXT,
    "action" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TicketEvent_ownerWallet_createdAt_idx" ON "TicketEvent"("ownerWallet", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TicketEvent_ownerWallet_requestId_key" ON "TicketEvent"("ownerWallet", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "TicketGuest_entryCodeHash_key" ON "TicketGuest"("entryCodeHash");

-- CreateIndex
CREATE INDEX "TicketGuest_eventId_status_idx" ON "TicketGuest"("eventId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TicketGuest_eventId_email_key" ON "TicketGuest"("eventId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "TicketInvite_tokenHash_key" ON "TicketInvite"("tokenHash");

-- CreateIndex
CREATE INDEX "TicketInvite_guestId_purpose_createdAt_idx" ON "TicketInvite"("guestId", "purpose", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TicketSession_tokenHash_key" ON "TicketSession"("tokenHash");

-- CreateIndex
CREATE INDEX "TicketSession_guestId_idx" ON "TicketSession"("guestId");

-- CreateIndex
CREATE INDEX "TicketAudit_eventId_createdAt_idx" ON "TicketAudit"("eventId", "createdAt");

-- AddForeignKey
ALTER TABLE "TicketGuest" ADD CONSTRAINT "TicketGuest_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "TicketEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketInvite" ADD CONSTRAINT "TicketInvite_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "TicketGuest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketSession" ADD CONSTRAINT "TicketSession_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "TicketGuest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketAudit" ADD CONSTRAINT "TicketAudit_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "TicketEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

