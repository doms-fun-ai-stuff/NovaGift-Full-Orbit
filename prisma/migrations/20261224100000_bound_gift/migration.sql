-- Bound gifts (feature 04): a gift tied, when it is sent, to one recipient wallet on one network.
-- Additive. Three optional columns on "ClaimPass", and its email made optional. Nothing is dropped or rewritten:
-- both statements change the catalogue only, and every existing pass keeps NULL in the three new columns.
ALTER TABLE "ClaimPass" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "ClaimPass" ADD COLUMN "boundWallet" TEXT;
ALTER TABLE "ClaimPass" ADD COLUMN "boundNetwork" TEXT;
ALTER TABLE "ClaimPass" ADD COLUMN "boundLocator" TEXT;
CREATE UNIQUE INDEX "ClaimPass_boundLocator_key" ON "ClaimPass"("boundLocator");

-- A gift is bound or ordinary, never half of each: the three columns are set together or not at all.
-- And only a bound gift may have no email, so every other pass keeps the guarantee NOT NULL gave it.
-- Existing rows satisfy both (all three NULL, email set). Neither is in schema.prisma, like Outbox_payout_txHash_key.
ALTER TABLE "ClaimPass" ADD CONSTRAINT "ClaimPass_bound_all_or_none" CHECK (
  ("boundWallet" IS NULL) = ("boundNetwork" IS NULL) AND ("boundWallet" IS NULL) = ("boundLocator" IS NULL)
);
ALTER TABLE "ClaimPass" ADD CONSTRAINT "ClaimPass_email_unless_bound" CHECK ("email" IS NOT NULL OR "boundWallet" IS NOT NULL);

-- The type is fixed when the gift is stored: what it is bound to never changes, and an ordinary pass never becomes
-- bound. The trigger fires only for an UPDATE that names one of the three columns, which no statement of the
-- existing code does.
CREATE FUNCTION "ClaimPass_bound_is_fixed"() RETURNS trigger AS $$
BEGIN
  IF NEW."boundWallet" IS DISTINCT FROM OLD."boundWallet"
     OR NEW."boundNetwork" IS DISTINCT FROM OLD."boundNetwork"
     OR NEW."boundLocator" IS DISTINCT FROM OLD."boundLocator" THEN
    RAISE EXCEPTION 'A gift''s bound wallet, network and locator cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "ClaimPass_bound_is_fixed"
  BEFORE UPDATE OF "boundWallet", "boundNetwork", "boundLocator" ON "ClaimPass"
  FOR EACH ROW EXECUTE FUNCTION "ClaimPass_bound_is_fixed"();
