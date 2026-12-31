# Horizon's records of the six Testnet runs of 28 and 29 December 2026

[The page about these runs](../../TESTNET-RUNS-2026-12.md) lists 41 transactions in tables. This folder holds what Horizon, the public service that reads Stellar Testnet's ledger, answered about each of them, so that the tables can be checked without a network and after a reset of Testnet.

Each record is Horizon's answer, and the answer itself is not signed. Inside it stands the transaction as it was sent, with its signatures: these prove who asked the ledger for what. What came of it, the result, the ledger, the time, the fee and what a swap paid out, is Horizon's word.

## Check it yourself

After `npm ci`, from the root of the repository:

```bash
node docs/evidence/archive/2026-12-28/check.mjs
```

It ends with `41 of 41 transactions agree with the page` and `PASSED`. For each row it

- works out the transaction's number from the bytes that were signed, and checks every signature on them;
- compares every field of the record that those bytes decide, so that Horizon's words about who, to whom, how much and which asset are not taken on trust;
- writes the row's cells anew and compares them: who, to whom, how much of what, the fee offered and taken, the ledger and the time;
- adds up every account that one of the rows opens, and compares the sum with the page and with the balance that our reading program noted after the run's last row. There is one exception: in run 1 the owner's balance was read at ledger 6493046, before the final mint at 6493082, which gave that account a keepsake and moved none of its money. For runs 1 and 5 the page has no table of balances, so there the sum is compared with our notes alone.

Every line of the page that is drawn as a table has to be one that it can check, and every cell of it is compared. Every field of the records and of our notes is compared too, but for the few that the end of this page names. Whatever is missing or differs, or is not known, is named, and the command then ends with exit code 1. Its own trials change all 530 data cells, 636 compared note values and selected record fields, and see that each change is found: `node --test docs/evidence/archive/2026-12-28/check.test.mjs`.

## What is here

| | What it is |
| --- | --- |
| `horizon/` | 82 files, 270 kB: for each transaction Horizon's two answers, `<number>.transaction.json` (with the signed envelope, the result and the fee) and `<number>.operations.json`. Fetched on 29 December 2026 from `https://horizon-testnet.stellar.org` by `scripts/rehearsal/archive-evidence.mjs`, which keeps every value and only sets the lines anew |
| `sources/runs/` | Six files, one for each run: what our reading program took from the ledger after that run (one balance of run 1 before its last mint, see above), with the balances of the accounts that the run opened. These are its notes, brought into one form later, not Horizon's records. For 36 of the 41 it noted the SHA-256 of the signed envelope, and `check.mjs` compares the bytes in `horizon/` with it. Of the five transactions of run 1 it kept no such fingerprint |
| [INDEX.md](INDEX.md) | One line for each transaction, made from the records, and the accounts by name |
| `manifest.json` | A SHA-256 of each file in `sources/`, and how many questions were asked |
| `SHA256SUMS` | A SHA-256 of each file in `horizon/`: `cd docs/evidence/archive/2026-12-28 && sha256sum -c SHA256SUMS` |

The folder is about 410 kB in all, and is named after the day of the first run. The signed envelope of a finished transaction is public. There is no secret key, e-mail address or claim link here.

## What this does not show

- That our words are right. The column "What it did" and the names of the runs and accounts are ours. The command sees only that the page and our notes use the same ones. The sentences around the tables it does not compare at all, except the SHA-256 of a contract's program.
- That a person clicked. An automated browser did, with throwaway wallets.
- Whom an account belongs to. The names in the tables are ours; the ledger knows only keys.
- That the ledger took a transaction. The signed bytes prove who signed what. That it was taken, in which ledger, when and for which fee, and what a swap or a payment that changes the asset on its way came to (`source_amount`, `amount` and `asset_balance_changes` there), is Horizon's word. The command only sees that this word agrees with our page, with our notes and with the limits that were signed for. Of each record it does not read three things: the web addresses (`_links`), the fee's own entry (`fee_meta_xdr`) and, in `result_xdr`, more than the success, the fee and the amounts of a payment that changes the asset. The address of the swap's pool is Horizon's word as well. While Testnet remembers them, the numbers can be looked up on [Stellar Expert](https://stellar.expert/explorer/testnet).
- How our notes were made. Two things in them nobody can work out: the four sentences of `writtenAfterRun`, and the ledger at which a balance was read (`readAtLedger`). For that one the command only sees that it was not before the run's last row, or, for the one exception above, not before the last row that moved the account's money.
- The rest of this folder. The command does not read `INDEX.md`, `manifest.json` and `SHA256SUMS`, which are made from the records and the notes.
- That nothing else happened. The records are those of the 41 transactions on the page.
