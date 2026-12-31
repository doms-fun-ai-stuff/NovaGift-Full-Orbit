-- Run it again (feature 09): what a draft made from an earlier project starts from (its look, a reusable message and
-- signature, a suggested gift amount and count), kept with the draft so it is there wherever the draft is opened.
-- Additive. One optional column on "Project". Nothing is dropped or rewritten: the statement changes the catalogue
-- only, and every existing row keeps NULL.
ALTER TABLE "Project" ADD COLUMN "startsFrom" JSONB;
