-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('ENVELOPE_RECEIVED', 'ENVELOPE_OPENED', 'ENVELOPE_EXPIRED', 'SYSTEM');

-- CreateEnum
CREATE TYPE "EnvelopeStatus" AS ENUM ('PENDING', 'CREATED', 'FUNDED', 'OPENED', 'CANCELED', 'CLAIMED');

-- CreateEnum
CREATE TYPE "Asset" AS ENUM ('USDC', 'XLM');

-- CreateEnum
CREATE TYPE "ProjectKind" AS ENUM ('STANDARD', 'QR_EVENT');

-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('DRAFT', 'FUNDED', 'ACTIVE', 'ENDED');

-- CreateEnum
CREATE TYPE "QrEventType" AS ENUM ('POOL', 'ASSIGNED', 'CHECKIN', 'POOL_ENVELOPE_CREATED');

-- CreateEnum
CREATE TYPE "QrCodeStatus" AS ENUM ('ACTIVE', 'USED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ClaimPassStatus" AS ENUM ('ISSUED', 'REDEEMED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "RedemptionMode" AS ENUM ('AFTER_EVENT', 'DURING_EVENT_AND_AFTER');

-- CreateEnum
CREATE TYPE "WalletType" AS ENUM ('HOT', 'HARDWARE', 'CONTRACT');

-- CreateEnum
CREATE TYPE "EmailInviteStatus" AS ENUM ('PENDING', 'SENT', 'CLAIMED', 'FAILED');

-- CreateEnum
CREATE TYPE "RecipientStatus" AS ENUM ('DRAFT', 'ISSUED', 'OPENED', 'EXPIRED', 'CANCELED');

-- CreateEnum
CREATE TYPE "RecipientChannel" AS ENUM ('EMAIL', 'QR', 'LINK');

-- CreateTable
CREATE TABLE "Envelope" (
    "id" TEXT NOT NULL,
    "status" "EnvelopeStatus" NOT NULL,
    "asset" "Asset" NOT NULL DEFAULT 'XLM',
    "decimals" INTEGER NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "sender" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "expiryTs" INTEGER NOT NULL,
    "message" TEXT,
    "fundedTxId" TEXT,
    "openedTxId" TEXT,
    "canceledTxId" TEXT,
    "recipient" TEXT,
    "assetDelivered" "Asset",
    "amountDelivered" DECIMAL(65,30),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "canceledAt" TIMESTAMP(3),
    "fundedAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3),
    "contractId" TEXT,
    "assetCode" TEXT,
    "assetIssuer" TEXT,
    "claimedAt" TIMESTAMP(3),
    "emailInviteId" TEXT,
    "projectId" TEXT,
    "claimedBy" TEXT,
    "cancelReason" TEXT,
    "attachNft" BOOLEAN NOT NULL DEFAULT false,
    "metadata" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Envelope_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailInvite" (
    "id" TEXT NOT NULL,
    "envelopeId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "inviteJwt" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "status" "EmailInviteStatus" NOT NULL DEFAULT 'PENDING',

    CONSTRAINT "EmailInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Jti" (
    "jti" TEXT NOT NULL,
    "envelopeId" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Jti_pkey" PRIMARY KEY ("jti")
);

-- CreateTable
CREATE TABLE "Profile" (
    "wallet" TEXT NOT NULL,
    "km" INTEGER NOT NULL DEFAULT 0,
    "usdEarned" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "language" TEXT NOT NULL DEFAULT 'en',
    "consentGiven" BOOLEAN NOT NULL DEFAULT false,
    "consentTimestamp" TIMESTAMP(3),
    "dataRetentionUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Profile_pkey" PRIMARY KEY ("wallet")
);

-- CreateTable
CREATE TABLE "events" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SwapReceipt" (
    "id" TEXT NOT NULL,
    "envelopeId" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "price" DECIMAL(65,30) NOT NULL,
    "txId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SwapReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "credits" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserSkin" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "skinId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserSkin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Wallet" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "type" "WalletType" NOT NULL DEFAULT 'HOT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Wallet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Contact" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "displayName" TEXT NOT NULL,
    "email" TEXT,
    "wallet" TEXT,
    "tags" JSONB DEFAULT '[]',
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "Contact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL,
    "kind" "ProjectKind" NOT NULL DEFAULT 'STANDARD',
    "name" TEXT NOT NULL,
    "assetCode" TEXT NOT NULL,
    "budget" DECIMAL(65,30) NOT NULL,
    "status" "ProjectStatus" NOT NULL DEFAULT 'DRAFT',
    "issueAt" TIMESTAMP(3),
    "ownerWallet" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Recipient" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "contactId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "wallet" TEXT,
    "amount" DECIMAL(65,30) NOT NULL,
    "assetCode" TEXT NOT NULL,
    "status" "RecipientStatus" NOT NULL DEFAULT 'DRAFT',
    "channel" "RecipientChannel" NOT NULL DEFAULT 'EMAIL',
    "envelopeId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Recipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QrEvent" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "eventType" "QrEventType" NOT NULL,
    "poolSize" INTEGER NOT NULL,
    "amountAtomic" BIGINT NOT NULL,
    "generated" INTEGER NOT NULL DEFAULT 0,
    "redeemed" INTEGER NOT NULL DEFAULT 0,
    "spentAtomic" BIGINT NOT NULL DEFAULT 0,
    "metadata" JSONB,
    "graceMinutes" INTEGER,
    "redemptionEndsAt" TIMESTAMP(3),
    "redemptionMode" "RedemptionMode" NOT NULL DEFAULT 'AFTER_EVENT',
    "startDateLocal" TEXT,
    "startTimeLocal" TEXT,
    "endDateLocal" TEXT,
    "endTimeLocal" TEXT,
    "timeZone" TEXT,
    "remindersEnabled" BOOLEAN NOT NULL DEFAULT true,
    "reminderOpenSentAt" TIMESTAMP(3),
    "reminderLastDaySentAt" TIMESTAMP(3),

    CONSTRAINT "QrEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QrCode" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "status" "QrCodeStatus" NOT NULL DEFAULT 'ACTIVE',
    "assignedContact" TEXT,
    "claimedAt" TIMESTAMP(3),
    "claimTxHash" TEXT,
    "expiresAt" TIMESTAMP(3),
    "metadata" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QrCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClaimPass" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "status" "ClaimPassStatus" NOT NULL DEFAULT 'ISSUED',
    "reservedAmount" DECIMAL(65,30) NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "redeemedAt" TIMESTAMP(3),
    "claimTxHash" TEXT,
    "walletAddress" TEXT,

    CONSTRAINT "ClaimPass_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClaimPassToken" (
    "id" TEXT NOT NULL,
    "claimPassId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClaimPassToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Outbox" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lockedBy" TEXT,
    "lockedAt" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "dedupeKey" TEXT,
    "lastError" TEXT,
    "txXdr" TEXT,
    "txHash" TEXT,
    "submittedAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),

    CONSTRAINT "Outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeatureFlag" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "rollout" INTEGER NOT NULL DEFAULT 0,
    "metadata" JSONB,
    "conditions" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FeatureFlag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeatureFlagLog" (
    "id" TEXT NOT NULL,
    "flagKey" TEXT NOT NULL,
    "userId" TEXT,
    "evaluated" BOOLEAN NOT NULL,
    "reason" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeatureFlagLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "walletAddress" TEXT NOT NULL,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "readAt" TIMESTAMP(3),
    "envelopeId" TEXT,
    "amountUsd" DECIMAL(65,30),
    "asset" TEXT,
    "actionUrl" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Envelope_contractId_key" ON "Envelope"("contractId");

-- CreateIndex
CREATE INDEX "Envelope_status_idx" ON "Envelope"("status");

-- CreateIndex
CREATE INDEX "Envelope_sender_idx" ON "Envelope"("sender");

-- CreateIndex
CREATE UNIQUE INDEX "EmailInvite_envelopeId_key" ON "EmailInvite"("envelopeId");

-- CreateIndex
CREATE INDEX "Jti_envelopeId_idx" ON "Jti"("envelopeId");

-- CreateIndex
CREATE INDEX "events_type_idx" ON "events"("type");

-- CreateIndex
CREATE INDEX "SwapReceipt_envelopeId_idx" ON "SwapReceipt"("envelopeId");

-- CreateIndex
CREATE UNIQUE INDEX "User_publicKey_key" ON "User"("publicKey");

-- CreateIndex
CREATE UNIQUE INDEX "UserSkin_userId_skinId_key" ON "UserSkin"("userId", "skinId");

-- CreateIndex
CREATE UNIQUE INDEX "Wallet_publicKey_key" ON "Wallet"("publicKey");

-- CreateIndex
CREATE UNIQUE INDEX "Contact_email_key" ON "Contact"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Contact_wallet_key" ON "Contact"("wallet");

-- CreateIndex
CREATE INDEX "Contact_displayName_idx" ON "Contact"("displayName");

-- CreateIndex
CREATE INDEX "Contact_wallet_idx" ON "Contact"("wallet");

-- CreateIndex
CREATE INDEX "Project_status_idx" ON "Project"("status");

-- CreateIndex
CREATE INDEX "Project_ownerWallet_idx" ON "Project"("ownerWallet");

-- CreateIndex
CREATE INDEX "Recipient_projectId_status_idx" ON "Recipient"("projectId", "status");

-- CreateIndex
CREATE INDEX "Recipient_contactId_idx" ON "Recipient"("contactId");

-- CreateIndex
CREATE UNIQUE INDEX "QrEvent_projectId_key" ON "QrEvent"("projectId");

-- CreateIndex
CREATE INDEX "QrEvent_startAt_endAt_idx" ON "QrEvent"("startAt", "endAt");

-- CreateIndex
CREATE UNIQUE INDEX "QrCode_code_key" ON "QrCode"("code");

-- CreateIndex
CREATE INDEX "QrCode_eventId_status_idx" ON "QrCode"("eventId", "status");

-- CreateIndex
CREATE INDEX "QrCode_assignedContact_idx" ON "QrCode"("assignedContact");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimPass_tokenHash_key" ON "ClaimPass"("tokenHash");

-- CreateIndex
CREATE INDEX "ClaimPass_projectId_status_idx" ON "ClaimPass"("projectId", "status");

-- CreateIndex
CREATE INDEX "ClaimPass_expiresAt_idx" ON "ClaimPass"("expiresAt");

-- CreateIndex
CREATE INDEX "ClaimPass_tokenHash_idx" ON "ClaimPass"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimPass_projectId_email_key" ON "ClaimPass"("projectId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimPassToken_tokenHash_key" ON "ClaimPassToken"("tokenHash");

-- CreateIndex
CREATE INDEX "ClaimPassToken_tokenHash_idx" ON "ClaimPassToken"("tokenHash");

-- CreateIndex
CREATE INDEX "ClaimPassToken_claimPassId_idx" ON "ClaimPassToken"("claimPassId");

-- CreateIndex
CREATE UNIQUE INDEX "Outbox_dedupeKey_key" ON "Outbox"("dedupeKey");

-- CreateIndex
CREATE INDEX "Outbox_type_runAfter_idx" ON "Outbox"("type", "runAfter");

-- CreateIndex
CREATE INDEX "Outbox_txHash_idx" ON "Outbox"("txHash");

-- CreateIndex
CREATE UNIQUE INDEX "FeatureFlag_key_key" ON "FeatureFlag"("key");

-- CreateIndex
CREATE INDEX "FeatureFlag_key_enabled_idx" ON "FeatureFlag"("key", "enabled");

-- CreateIndex
CREATE INDEX "FeatureFlagLog_flagKey_createdAt_idx" ON "FeatureFlagLog"("flagKey", "createdAt");

-- CreateIndex
CREATE INDEX "FeatureFlagLog_userId_createdAt_idx" ON "FeatureFlagLog"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_walletAddress_read_idx" ON "Notification"("walletAddress", "read");

-- CreateIndex
CREATE INDEX "Notification_walletAddress_createdAt_idx" ON "Notification"("walletAddress", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_envelopeId_idx" ON "Notification"("envelopeId");

-- AddForeignKey
ALTER TABLE "UserSkin" ADD CONSTRAINT "UserSkin_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Recipient" ADD CONSTRAINT "Recipient_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QrEvent" ADD CONSTRAINT "QrEvent_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QrCode" ADD CONSTRAINT "QrCode_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "QrEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimPass" ADD CONSTRAINT "ClaimPass_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimPassToken" ADD CONSTRAINT "ClaimPassToken_claimPassId_fkey" FOREIGN KEY ("claimPassId") REFERENCES "ClaimPass"("id") ON DELETE CASCADE ON UPDATE CASCADE;
