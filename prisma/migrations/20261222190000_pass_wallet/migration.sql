ALTER TABLE "TicketEvent" ADD COLUMN "passArtwork" INTEGER CHECK ("passArtwork" BETWEEN 0 AND 3),
    ADD COLUMN "entrance" TEXT, ADD COLUMN "accessLabel" TEXT, ADD COLUMN "passPerk" TEXT;
ALTER TABLE "TicketGuest" ADD COLUMN "edition" UUID NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX "TicketGuest_edition_key" ON "TicketGuest"("edition");
ALTER TABLE "TicketSession" ADD COLUMN "walletHash" TEXT;
CREATE INDEX "TicketSession_walletHash_idx" ON "TicketSession"("walletHash");

-- Admission is the only source of a keepsake, including for existing attendees.
CREATE TABLE "TicketKeepsake" (
    "admissionId" TEXT NOT NULL PRIMARY KEY REFERENCES "TicketAdmission"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "version" INTEGER NOT NULL DEFAULT 1
);
INSERT INTO "TicketKeepsake" ("admissionId") SELECT "id" FROM "TicketAdmission";
