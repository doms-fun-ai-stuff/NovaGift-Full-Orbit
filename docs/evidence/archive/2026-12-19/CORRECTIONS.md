# Corrections to the 2026-12-19 evidence

Written on 2026-12-20, after an independent verifier checked this archive. All 45 of its transactions matched the ledger; the verifier found three labelling problems. Every file that was in this folder is unchanged, byte for byte; this file is the only addition. No amount, hash, ledger, fee or result changed.

## 1. The fetch date is a local date

Mislabelled: `README.md` says the Horizon records were fetched "on 2026-12-19".

Correct reading: `manifest.json` records the run that fetched them at 2026-12-20T00:42:30Z (90 requests), and a second run at 2026-12-20T02:07:48Z that fetched nothing. Both are 2026-12-20 in UTC, which every other time in the evidence uses; "2026-12-19" was the local date (the evening of 2026-12-19 in US Eastern time). The folder keeps its name. `scripts/rehearsal/archive-evidence.mjs` now writes the UTC date of the runs that fetched records, for example "fetched ... on 2026-12-20 (UTC)", and names a new folder by the UTC date unless told otherwise.

## 2. The money-balance check covers more than the final run

Mislabelled: `sources/docs-evidence/ledger-check-testnet.json` reads as the check after the final run only.

Correct reading: it checks all 21 events that the distribution account's database held that day, from the earlier runs as well as the final one. It names 20 deposits by the first 12 characters of their hashes. 15 of those 20 belong to earlier runs and are not among the 45 hashes archived here, so those 15 cannot be checked again from this archive once Testnet is reset. The other 5 are archived. (The archive counted 0 hashes in this file because a 12-character prefix is not a full hash.)

## 3. One file has no account roles

Mislabelled: nothing in the index says that `sources/full-orbit-test-results/studio-testnet.json` names no accounts.

Correct reading: that file lists its transactions with a label, a hash, a ledger and an amount, but gives no account roles (no host, guest or distribution key). Its labels can be checked against the ledger only by amount and memo, not by which wallet is which.
