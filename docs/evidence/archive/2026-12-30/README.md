# Horizon's records of the Testnet runs of 30 December 2026

[The page about these runs](../../TESTNET-RUNS-2026-12-30.md) lists 176 transactions in tables. This folder holds what Horizon, the public service that reads Stellar Testnet's ledger, answered about each of them, so that the tables can be checked without a network and after a reset of Testnet.

After `npm ci`, from the root of the repository:

```bash
node docs/evidence/archive/2026-12-30/check.mjs
```

It ends with `176 of 176 transactions agree with the page` and `PASSED`. It uses the functions of [the check of 28 December](../2026-12-28/README.md): what they compare, and what nobody can check here, stands on that page. `node --test docs/evidence/archive/2026-12-30/check.test.mjs` changes every cell of the tables once and sees that each change is found.

- `horizon/`: Horizon's two answers for each transaction, `<number>.transaction.json` and `<number>.operations.json`, fetched by `scripts/rehearsal/archive-evidence.mjs`. `SHA256SUMS` has a SHA-256 of each.
- `sources/runs/`: one file for each run, our notes: the names and sentences are ours, and the balances, the last sequence numbers and the SHA-256 of each signed envelope are those that our reading program saw on the ledger after the run. The rest is worked out from the records.
- [INDEX.md](INDEX.md): one line for each transaction. `manifest.json`: a SHA-256 of each file in `sources/`.

Before our own files here were written, a program looked through them for secret keys, e-mail addresses, claim links and paths of a computer.

The titles of runs 16 to 20 were reworded on the evening of 30 December, on the page and in our notes in `sources/runs`. Nothing else in those notes was changed.
