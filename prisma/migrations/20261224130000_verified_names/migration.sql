-- The server and its simulator have only ever accepted the Testnet passphrase.
-- A constant default also covers imports made by an older server during rollout.
ALTER TABLE "Contact"
  ADD COLUMN "network" TEXT NOT NULL DEFAULT 'Test SDF Network ; September 2015',
  ADD COLUMN "sourceName" TEXT;

CREATE TABLE "VerifiedName" (
  "network" TEXT NOT NULL,
  "wallet" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "normalized" TEXT NOT NULL,
  "discoverable" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "VerifiedName_pkey" PRIMARY KEY ("network", "wallet"),
  CONSTRAINT "VerifiedName_spelling" CHECK ("name" COLLATE "C" ~ '^[A-Za-z0-9_]{2,24}$'),
  CONSTRAINT "VerifiedName_normalized" CHECK (
    "normalized" = translate(lower("name" COLLATE "C"), '01i', 'oll')
  ),
  -- Normalized spellings of the words in lib/verified-names.ts.
  CONSTRAINT "VerifiedName_reserved" CHECK (
    "normalized" NOT IN ('novaglft', 'novaglftstudlo', 'admln', 'support', 'offlclal', 'help', 'securlty', 'team')
  )
);
CREATE UNIQUE INDEX "VerifiedName_network_normalized_key" ON "VerifiedName" ("network", "normalized");
-- Search the public part of this index directly. Private matches and misses use the same query.
CREATE INDEX "VerifiedName_network_discoverable_name_idx" ON "VerifiedName" ("network", "discoverable", "name");

CREATE FUNCTION "VerifiedName_fixed"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW."network" IS DISTINCT FROM OLD."network"
     OR NEW."wallet" IS DISTINCT FROM OLD."wallet"
     OR NEW."name" IS DISTINCT FROM OLD."name"
     OR NEW."normalized" IS DISTINCT FROM OLD."normalized" THEN
    RAISE EXCEPTION 'A reserved name cannot be changed or released' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "VerifiedName_fixed"
  BEFORE UPDATE OR DELETE ON "VerifiedName"
  FOR EACH ROW EXECUTE FUNCTION "VerifiedName_fixed"();

-- Also sever the link for edits by an older server while the feature is rolled back.
CREATE FUNCTION "Contact_clear_source"() RETURNS trigger AS $$
BEGIN
  NEW."sourceName" := NULL;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Contact_clear_source"
  BEFORE UPDATE OF "wallet" ON "Contact"
  FOR EACH ROW WHEN (NEW."wallet" IS DISTINCT FROM OLD."wallet")
  EXECUTE FUNCTION "Contact_clear_source"();
