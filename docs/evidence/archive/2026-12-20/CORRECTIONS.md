# Corrections to the 2026-12-20 evidence

Written on 2026-12-20, after the run, by the evidence-labelling correction. Two independent checks (the live Testnet review and the check of the last three transactions) confirmed the money trail of this session and found only labelling problems; later reviews found a few more. This file says what was mislabelled, how it reads now, and where the correction is.

**No amount, hash, ledger, fee, memo or result changed.** The session still has 33 transactions and 16 accounts. Every file that existed under `runs/`, `horizon/` and `sources/` before this correction is unchanged, byte for byte. Corrections are additions.

How to check that from this folder alone: `superseded/manifest.json` was written when the folder was first archived (2026-12-20, 06:04 UTC) and records the SHA-256 of each of the eleven JSON files under `runs/`; those files, and their copies under `sources/runs/`, still have exactly those checksums. The three Markdown audit reports under `runs/` carry no checksum in this folder. The `horizon/` records are Horizon's own and can be compared with Horizon itself while Testnet still holds them. We also checked every one of these files against checksums taken from the project's private history before the correction; that earlier revision of this folder exists only in the private history, not in this export.

## What was added

| File | What it is |
| --- | --- |
| `corrections/audit-report-2026-12-20T18-52-37-683Z.md` and `.json` | A fresh run of the corrected audit over the same snapshot and the same seven evidence files. PASS: 97 checks pass, 0 fail. The 90 checks of the run's last audit report, plus 7 new checks that prove each account missing from the snapshot had no account at the start. Every control copy fails, as it must: a changed amount, a changed hash, a payment left out; a gift payout relabelled as a Friendbot creation, a transfer, a return, a refund or a deposit with its gift dropped, a deposit relabelled as a gift payout to the distribution account with a made-up gift, and a guest left out of the evidence completely (these also when their file is audited alone); and a second record of one transaction that names the wrong fee payer, read after and before the accurate one. 100 read-only Horizon requests, at most one a second. It ends with what the audit establishes and what it does not. **This is the final audit report.** |
| `corrections/usdc-guest-setup.supplement.json` | The USDC guest account, its balances and its two set-up transactions (item 2). |
| `corrections/snapshot.supplement.json` | The 7 accounts the snapshot does not hold, with the ledger proof that each had no account at the start (item 3). |
| `corrections/label-notes.json` | Notes on labels the evidence files use, and one plain label for an internal one (items 4 and 6). |
| `sources/corrections/` | The archiver's copies of the four files above. |
| `superseded/INDEX.md`, `superseded/README.md`, `superseded/manifest.json` | INDEX.md, README.md and manifest.json exactly as they were before this correction (`superseded/manifest.json` is the one with the checksums described above). The ones at the top of this folder were then made again with the corrected labels, by `scripts/rehearsal/archive-evidence.mjs`, with no Horizon request. |

Both supplements say in their `writtenAfterRun` field that they were written after the run, from the ledger, and by which command. They are not part of the run's own evidence.

## The corrections

### 1. Friendbot rows named the wrong account as the sender

Mislabelled: the two accounts Friendbot created (the extension wallet, `a4747c59...`, and the USDC guest, `e0c65c81...`) showed GAIH...ZNSR as the sender, as if that account had sent the whole transaction.

Correct reading: Friendbot funded both accounts. GAIH...ZNSR is the source of the operation, Friendbot's own account, which supplies the 10,000 test XLM. The transaction itself was sent, and its fee paid, by a different account, one of Friendbot's channel accounts: GALU...5LDI for `e0c65c81...` and GB3C...2YDK for `a4747c59...`.

- Before (`runs/audit-report-2026-12-20T06-03-58-047Z.md`): `setup: usdcGuest created with 10000 XLM by an outside funder (Friendbot)`, sender `GAIH...ZNSR`. Before (`superseded/INDEX.md`): `create_account: GAIH3...ZNSR creates GAPU5...NII7 with 10000 XLM`.
- After (the corrected audit report): `setup: Friendbot (an outside funder) creates volunteer-night.usdcGuest with 10000 XLM`, sender `Friendbot (operation source GAIH...ZNSR)`, and a new column: `GALU...5LDI (transaction source and fee payer, a Friendbot channel account, not the operation source)`. After (`INDEX.md`): `create_account: Friendbot (operation source GAIH3...ZNSR) creates volunteer-night.usdcGuest with 10000 XLM; transaction source and fee payer GALUV...5LDI (a Friendbot channel account, not the operation source)`.

`runs/extension-testnet.json` still gives GAIH...ZNSR as the `source` of `a4747c59...`. In that file format the source of a Friendbot entry is the funder, that is the operation's source, so read it that way.

### 2. The USDC guest's set-up was cited only by the audit

Mislabelled: the USDC guest account (GAPU...NII7) and its two set-up transactions, its creation by Friendbot (`e0c65c81...`) and its USDC trustline (`f1061bef...`), appeared only in the audit reports and the index, marked "found on the ledger". The journey's own evidence (`runs/rig-testnet.json`) names the account only as the receiver of the USDC payout (`aa1c93f9...`) and gives no balance for it.

Correct reading, now in `corrections/usdc-guest-setup.supplement.json`: the account, labelled `volunteer-night.usdcGuest`, had no account at the session start (ledger 6344044). Friendbot created it with 10,000 XLM in ledger 6344147. It added a trustline for USDC (issuer GBBD...FLA5) in ledger 6344148, paying a 100 stroop fee. It then received 6.6240857 USDC for exactly 3 XLM in ledger 6344149. It now holds 9999.99999 XLM and 6.6240857 USDC. The supplement lists both hashes with their ledger, fee, transaction source and fee payer, and points to the payout in `runs/rig-testnet.json`.

- Before (`runs/audit-report-2026-12-20T06-03-58-047Z.md`): file column `found on the ledger`, and no file of the run listing the account.
- After (the corrected audit report): file column `found on the ledger; listed in usdc-guest-setup.supplement.json (supplement written after the run)`. The audit read the supplement back as evidence: PASS, 97 checks pass, 0 fail.

### 3. The snapshot did not cover every account

Mislabelled: `runs/snapshot.json` holds the nine accounts named before the first transaction, but was described as holding every run-owned account. Seven accounts of the session are not in it.

Correct reading, now in `corrections/snapshot.supplement.json` and in the corrected audit report's Accounts table. Each had no account at ledger 6344044:

| Label | Key | Proof from its whole ledger history |
| --- | --- | --- |
| volunteer-night.usdcGuest | GAPU...NII7 | first transaction is its creation by Friendbot, ledger 6344147 (`e0c65c81...`) |
| volunteer-night.guestB (...EOY7) | GBPN...EOY7 | first transaction is its creation by distribution (gift payout), ledger 6344170 (`0361eefa...`) |
| standard-gifts.newAccount | GALP...KXJH | first transaction is its creation by distribution (gift payout), ledger 6344179 (`a51c1226...`) |
| front-door-gift.recipient | GDXM...5BJQ | first transaction is its creation by distribution (gift payout), ledger 6344215 (`7dc79454...`) |
| open-and-track.recipient1 | GAZ5...DU3W | first transaction is its creation by distribution (gift payout), ledger 6344544 (`bab54d74...`) |
| persona.guestC (...6T2T) | GAIG...6T2T | never existed: Horizon has no account and no history for it (HTTP 404) |
| open-and-track.recipient2 | GBAX...FFVQ | never existed: Horizon has no account and no history for it (HTTP 404) |

For the five created accounts, the sequence number each holds now also starts at its creation ledger, which is how Stellar numbers a new account. An account that existed at ledger 6344044 would have its creation at or before that ledger in its history.

### 4. One label named two accounts

Mislabelled: "guestB" named two different accounts: GCIZ...3WWK (the rig's guest B wallet, in the snapshot and the persona run) and GBPN...EOY7 (a fresh wallet the Volunteer Night journey made). The old audit report's balance table had a row "guestB / persona.guestB" and another row "guestB". In the same way "guestC" (GDZP...ASGJ, the snapshot's guest C) and "persona.guestC" (GAIG...6T2T) looked like one account but are two. Rows also joined every name an account had, such as "host / open-and-track.host / persona.host / design-status.host / sender".

Correct reading: every account now has one label, used everywhere the corrected audit report, INDEX.md and the supplements name it. The other names the files use are listed beside it ("Also called").

- Before (`runs/audit-report-2026-12-20T06-03-58-047Z.md`, balance table): `guestB / persona.guestB` and `guestB`; `guestC` and `persona.guestC`.
- After: `guestB (...3WWK)` and `volunteer-night.guestB (...EOY7)`; `guestC (...ASGJ)` and `persona.guestC (...6T2T)`. Where two labels end in the same role, both carry the last four characters of the key.

All 16 labels: host, distribution, guestA, guestB (...3WWK), webAuth, guestC (...ASGJ), roundTripA, roundTripB, extensionHost, open-and-track.recipient1, open-and-track.recipient2, persona.guestC (...6T2T), front-door-gift.recipient, standard-gifts.newAccount, volunteer-night.guestB (...EOY7), volunteer-night.usdcGuest. INDEX.md's Accounts table gives each one's full key.

The evidence files' own sentences, such as "payout of ticket 2 to guest B" (persona) and "guest B, account created by the payout" (Volunteer Night), cannot be changed. Notes 2 and 3 in `corrections/label-notes.json`, shown in the corrected audit report and in INDEX.md wherever "guest B" or "guest C" appears, say which account each file means.

### 5. Three audit reports, and nothing said which was final

Mislabelled: `runs/` holds three audit reports of this session side by side.

Correct reading: the final audit report is now `corrections/audit-report-2026-12-20T18-52-37-683Z.md`, with its `.json` beside it (97 pass, 0 fail). Of the three made during the run, 06:03 UTC was the last and the only one covering all 33 transactions (90 pass, 0 fail). 05:33 UTC (27 transactions, before the wallet-extension run) and 05:45 UTC (30 transactions, before the open-and-track journey) were partial. All three are kept unchanged and are superseded. The corrected audit report, README.md and INDEX.md each say so.

### 6. Other labelling problems found while doing this

- **The open-and-track evidence records no balance for the distribution account.** It records the host and the two recipients only. The corrected audit report now has a table "Balances around each evidence file", replayed from the ledger, for every file and account. For open-and-track, distribution held 10004.99987 XLM before its first transaction there and 10004.99985 XLM after its last.
- **Internal wording in a label.** `runs/extension-testnet.json` labels `a4747c59...` "Friendbot creates the extension wallet (funded by the lead)". "Funded by the lead" meant only that the person running the session asked Friendbot for the test XLM. The corrected audit report and INDEX.md say "Friendbot creates the extension wallet" instead and show the original in note R1. No tool in this repository writes that wording; the label was written by hand for that run.
- **"QR-001" is not the ticket's code.** The extension run calls its ticket "QR-001" (the label of `a7c47d86...` and the gift id `extension-test.QR-001`). That is the ticket's on-screen numbering in the app. The database stores a different code for it. Note 1 says so wherever QR-001 appears in the corrected audit report and INDEX.md.
- **"host" in the extension run's facts.** In `runs/extension-testnet.json`, the `facts` sentences (for example "host sequence stayed 27248290433073152") use "host" for the extension wallet, extensionHost (GBC3...57L2), not the session's host (GDPF...SJFI).
- **The README overstated where the hashes came from.** The old README said each of the 33 hashes was "cited in the evidence files". Two of them (the USDC guest's set-up) were cited only by the audit reports. The new README says 31 come from the run's own evidence files and 2 only from audit reports or supplements.
- **The index counted reports as evidence.** The old INDEX.md said "33 transaction hashes from 11 Testnet evidence files". Three of the 11 were audit reports and one was the snapshot, which names no transaction. The new INDEX.md says what each file is: run evidence, snapshot, final or superseded audit report, supplement, or label notes.

## What these corrections do not cover

They change labels only. Some limits the reviews named are not labelling and stay as they were: which event or project a deposit belongs to rests on NovaGift's database, not on the ledger (the ledger proves memo, amount and route); "rejected, nothing sent" is half observable (the ledger proves nothing was submitted, not that nothing was signed); nobody decoded the raw transaction envelopes or checked signatures.
