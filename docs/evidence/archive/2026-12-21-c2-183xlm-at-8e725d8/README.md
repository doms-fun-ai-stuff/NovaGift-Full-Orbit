# Testnet evidence: the 183 XLM run of 21 December 2026, made on revision 8e725d8

What this is: the public record of one larger run on the Stellar Testnet. One event was funded with a single deposit of 183 XLM and paid 61 gifts of 3 XLM to 61 new wallets. It is kept here because a Testnet reset erases every transaction on the network.

**The revision that was tested is not the revision this folder ships with.** The run was made on commit `8e725d875b9929e7d9a11b4ee2e7e836a5182794` of the private development history (the revision that added the claim limits per network and per ticket), on 2026-12-21 between about 18:58 and 19:06 UTC. `revision.txt` holds that commit id as the run recorded it. Code that came after that commit has not had a live run of this size; the run says nothing about it.

## What the run shows

| Measure | Result |
| --- | --- |
| Deposit | one payment of 183 XLM from the host to the distribution account, with the event's memo, ledger 6371170 |
| Gifts | 61 payments of 3 XLM, each to a different new wallet, ledgers 6371185 to 6371246 |
| Paid in total | 183 XLM; fees 6,100 stroops for the gifts and 100 for the deposit |
| Failed, duplicated or unexplained transactions | none |
| Balances afterwards | host 9,816.99999 XLM, distribution 9,999.99939 XLM, an untouched control account 10,000 XLM: each equals opening balance plus received minus sent minus fees |

## Files

| File | What it is |
| --- | --- |
| `audit/independent-finance.md` | The run's own reconciliation, written from the ledger: one row per gift with ledger, operation, amount, fee and transaction hash, and the account reconciliation |
| `audit/independent-finance.json` | The same reconciliation as data: 2,198 checks, no exception |
| `audit/public-ledger.json` | What Horizon said at 19:09 UTC: the history and the record of each of the 65 transactions (3 that set the accounts up, the deposit, the 61 gifts) and the balances of the 64 accounts before and after. This is the copy that survives a Testnet reset |
| `revision.txt` | The commit the run was made on |
| `reread/independent-reread-2026-12-21.json` | A second reading, made separately at 21:22 to 21:24 UTC with a different script: every one of the 62 run transactions read again from Horizon (192 read-only requests), plus everything the distribution account sent after 18:30 UTC. All 61 gifts and the deposit matched; nothing was paid that is not in the list; the balances were the same |
| `SHA256SUMS` | A SHA-256 of every file above. The three `audit` files are unchanged copies of the files the run's own review marked as holding public data only |

This folder was packaged by the run's own tooling, not by `scripts/rehearsal/archive-evidence.mjs`, so it does not have the layout of the folders named by a date alone (an index, one Horizon file per transaction, copies of the source files). The per-transaction table is in `audit/independent-finance.md`.

## Checking it yourself

While Testnet still holds the records, any hash in `audit/independent-finance.md` opens at `https://horizon-testnet.stellar.org/transactions/<hash>`. Offline, `sha256sum -c SHA256SUMS` in this folder confirms the files are the ones described here.

## Safety and limits

- No secret key, seed, sign-in token, email address, claim link, ticket code or database address is in this folder. Account ids and transaction hashes are public ledger data. The project id that appears is an internal database id.
- The ledger proves what was paid. What the application's database recorded is compared in `audit/independent-finance.json` from an extract that is not published here.
- The run used about three times the 40 XLM limit of the other rehearsals in this archive; it was approved separately as a one-off.
