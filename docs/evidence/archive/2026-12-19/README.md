# Testnet evidence archive, 2026-12-19

What this is: a dated, read-only copy of the Stellar Testnet records behind NovaGift's published evidence. For each of the 45 transaction hashes cited in the evidence files, `horizon/` holds Horizon's full transaction record (including the envelope, result and fee) and its operation records, fetched from https://horizon-testnet.stellar.org on 2026-12-19. `sources/` holds the evidence files the hashes came from, copied unchanged, and `INDEX.md` lists every hash with its ledger, time, what it did, the fee charged and where it is cited.

Why: Stellar Testnet is reset from time to time, and a reset erases every transaction on it, so the explorer links in the evidence would stop working. This archive keeps what the ledger said while it still says it.

Safety: the envelope of a confirmed transaction is public ledger data (anyone can read it from Horizon), so keeping it here discloses nothing new. No secret key, seed, sign-in token, email address, claim link, database URL or home-directory path is stored: the archiver refuses to write any file containing something shaped like a secret key and does not copy source files that hold any of the others.

How it was made: `node scripts/rehearsal/archive-evidence.mjs --date 2026-12-19 --source docs-evidence=docs/evidence --source full-orbit-test-results=<the baseline checkout's test-results folder>` (read-only Horizon calls, at most 2 a second and 300 in total). Horizon returned every hash. `manifest.json` records the request count and a SHA-256 of every source file.

Sources: docs-evidence, full-orbit-test-results.
