# Testnet evidence archive, 2026-12-24

What this is: a dated, read-only copy of the Stellar Testnet records behind NovaGift's published evidence. For each of the 36 transaction hashes cited in the source files (34 in the run's own evidence files; 2 only in audit reports or supplements, because the audit found them on the ledger), `horizon/` holds Horizon's full transaction record (including the envelope, result and fee) and its operation records, fetched from https://horizon-testnet.stellar.org on 2026-12-25 (UTC). `sources/` holds the files the hashes came from, copied unchanged, and `INDEX.md` lists every hash with its ledger, time, what it did, the fee charged and where it is cited.

Why: Stellar Testnet is reset from time to time, and a reset erases every transaction on it, so the explorer links in the evidence would stop working. This archive keeps what the ledger said while it still says it.

Safety: the envelope of a confirmed transaction is public ledger data (anyone can read it from Horizon), so keeping it here discloses nothing new. No secret key, seed, sign-in token, email address, claim link, database URL or home-directory path is stored: the archiver refuses to write any file containing something shaped like a secret key and does not copy source files that hold any of the others.

How it was made: `node scripts/rehearsal/archive-evidence.mjs --date 2026-12-24` over the source groups listed below (a folder outside this repository's docs/evidence and test-results is given with `--source GROUP=DIR`; read-only Horizon calls, at most 2 a second and 300 in total). Horizon returned every hash. `manifest.json` records the request count of every run and a SHA-256 of every source file.

Sources: runs.

Which audit report is final: `runs/audit-report-2026-12-25T00-10-04-863Z.json`, the latest.

Supplements: `runs/setup.supplement.json`, `runs/snapshot.supplement.json` were written after the run, from the ledger, to fill gaps in the run's own evidence. Each says so in its `writtenAfterRun` field; none changes an amount, a hash or a result.
