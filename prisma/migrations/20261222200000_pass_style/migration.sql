ALTER TABLE "TicketGuest" ADD COLUMN "passArtOverride" INTEGER CHECK ("passArtOverride" BETWEEN 0 AND 3);
CREATE TABLE "TicketWalletPreference" (
  "holder" TEXT NOT NULL PRIMARY KEY,
  "leather" INTEGER NOT NULL CHECK ("leather" BETWEEN 0 AND 2)
);
