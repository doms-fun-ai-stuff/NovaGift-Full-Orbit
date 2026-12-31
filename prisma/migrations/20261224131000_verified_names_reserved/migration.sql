-- Keep underscores in the uniqueness key. Only the reserved-word check ignores them.
ALTER TABLE "VerifiedName"
  DROP CONSTRAINT "VerifiedName_reserved",
  ADD CONSTRAINT "VerifiedName_reserved" CHECK (
    strpos(replace("normalized", '_', ''), 'novaglft') = 0
    AND replace("normalized", '_', '') NOT IN ('admln', 'support', 'offlclal', 'help', 'securlty', 'team')
  );
