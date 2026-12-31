# NovaGift Soroban contracts

> **Status (2026-12-19):** `escrow` is a **technical preview**. It is tested
> with 21 unit tests and was exercised on **Stellar Testnet** with real
> transactions (evidence below). It is **not audited** and **NovaGift Studio does not use it**.
> [NovaGift Studio](../README.md#what-is-real-and-what-is-simulated) pays gifts
> from one operator account on Testnet or the local simulator. PostgreSQL
> keeps each event’s accounts separately. `envelope` is a **legacy experiment**: not deployed, not used,
> and unable to work with the live Reflector oracle.
>
> Before 2026-12-19, the escrow source in this folder did not compile (and never
> could), and no contract id recorded in older documents still exists on
> Testnet. Testnet was reset on 2025-12-17.

| Crate       | What it is                                                                                                                                                           | Status                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `escrow/`   | One-to-one gift. The contract holds a token (for example native XLM) until the intended recipient claims it with a secret, or the sender takes it back after expiry. | Technical preview: tested on Testnet, not audited, not wired to the app |
| `envelope/` | Earlier attempt at a USD-denominated envelope priced by an oracle                                                                                                    | Legacy experiment: compiles and its tests run, nothing more             |
| [`novapass-keepsake/`](novapass-keepsake/README.md) | The optional NFT that a checked-in guest of a ticket event can save, built on OpenZeppelin's Stellar library | Used by the app's keepsake page on Testnet, not audited, holds no money. It has its own page, lock file and build steps |

`escrow` and `envelope` use `soroban-sdk` 21 (locked at 21.7.7 by `Cargo.lock`) and build
for `wasm32v1-none`. Everything below runs in Docker. You do not need Rust or
the Stellar CLI on your machine.

## Escrow interface

| Function                                                                                                                          | Who must sign         | What it does                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `initialize(admin)`                                                                                                               | `admin`               | Sets the admin. **Callable once.** A second call fails with #1.                                                                                             |
| `create_escrow(escrow_id: BytesN<32>, sender, recipient_hash: BytesN<32>, token, amount: i128, expiry_ledger: u32) -> BytesN<32>` | `sender`              | Moves `amount` of `token` from `sender` into the contract. Needs `amount > 0` and `expiry_ledger` in the future, at most (network max TTL − 30 days) ahead. |
| `claim(escrow_id, recipient, claim_secret: BytesN<32>)`                                                                           | `recipient`           | Pays the recipient if `sha256(XDR(ScVal::Address(recipient)) ‖ claim_secret) == recipient_hash`.                                                            |
| `refund(escrow_id)`                                                                                                               | the escrow's `sender` | Pays the sender back once the ledger sequence reaches `expiry_ledger`.                                                                                      |
| `admin_refund(escrow_id)`                                                                                                         | the initialized admin | Emergency refund to the sender, at any time.                                                                                                                |
| `get_escrow(escrow_id) -> EscrowData`                                                                                             | nobody                | Read-only.                                                                                                                                                  |

- **Storage:**
  - Instance storage holds `Admin`.
  - Persistent storage holds `Escrow(escrow_id)`, an `EscrowData { sender, recipient_hash, token, amount, expiry_ledger, is_claimed, is_refunded }`.
- **Time-to-live:** on create, the escrow record is kept alive until `expiry_ledger` plus 30 days, and so are the contract instance and code. This means an unclaimed gift is never archived before it expires. The token balance itself belongs to the token contract. On Testnet (protocol 23 and later), an archived entry is restored automatically inside the claim or refund transaction.
- **Events:**
  - `["escrow_created"] → (escrow_id)`
  - `["escrow_claimed"] → (escrow_id, recipient, ledger)`
  - `["escrow_refunded"] → (escrow_id, sender, ledger)`
- **Oracle:** none.
- **Expiry rules:** `expiry_ledger` is a ledger number (about 5 s per ledger), not a timestamp. A claim is still accepted after expiry until someone refunds.

Error codes (`Error(Contract, #n)`):

| #   | Name               | #   | Name                     |
| --- | ------------------ | --- | ------------------------ |
| 1   | AlreadyInitialized | 7   | ExpiryTooFar             |
| 2   | NotInitialized     | 8   | AlreadyClaimed           |
| 3   | EscrowExists       | 9   | AlreadyRefunded          |
| 4   | EscrowNotFound     | 10  | InvalidRecipientOrSecret |
| 5   | InvalidAmount      | 11  | NotExpired               |
| 6   | ExpiryNotInFuture  |     |                          |

A missing signature is rejected by the host with `Error(Auth, InvalidAction)`,
not by a contract code.

## Test, lint and build (Docker only)

Run these from the repository root. The sources are mounted read-only, and
build output stays inside the container, so nothing is written into the repo.

```sh
# Unit tests: escrow (21 tests) and envelope (3 tests)
docker run --rm -v "$PWD/contracts:/contracts:ro" -w /contracts/escrow \
  -e CARGO_TARGET_DIR=/tmp/target rust:1.100.1 cargo test --locked
docker run --rm -v "$PWD/contracts:/contracts:ro" -w /contracts/envelope \
  -e CARGO_TARGET_DIR=/tmp/target rust:1.100.1 cargo test --locked

# Clippy with warnings denied (the image has no clippy, so it is added inside the throwaway container)
docker run --rm -v "$PWD/contracts:/contracts:ro" -w /contracts/escrow \
  -e CARGO_TARGET_DIR=/tmp/target rust:1.100.1 \
  sh -c 'rustup component add clippy && cargo clippy --locked --all-targets -- -D warnings'
docker run --rm -v "$PWD/contracts:/contracts:ro" -w /contracts/envelope \
  -e CARGO_TARGET_DIR=/tmp/target rust:1.100.1 \
  sh -c 'rustup component add clippy && cargo clippy --locked --all-targets -- -D warnings'

# Build the optimized escrow wasm into /tmp/novagift-wasm (outside the repo)
OUT=/tmp/novagift-wasm; mkdir -p "$OUT"
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/contracts:/contracts:ro" -v "$OUT:/out" \
  -e CARGO_TARGET_DIR=/tmp/target -e CARGO_HOME=/tmp/cargo -e HOME=/tmp \
  stellar/stellar-cli:30.1.0 contract build --manifest-path /contracts/escrow/Cargo.toml --out-dir /out
```

With these images, the build gives `escrow.wasm`: 6,491 bytes, wasm hash
`6527fe9c8cdd7db8848486db9ff9706be974ed0e8722bfd1f7f9b35ccf8dc2c0`. That is the
hash deployed below. Both images were pulled by tag on 2026-12-19
(`rust:1.100.1` and `stellar/stellar-cli:30.1.0`).

## Deploy and try it on Testnet (Docker only, Testnet only)

The key directory holds secret keys. Keep it outside the repo and never commit it.

```sh
S="$HOME/.novagift-testnet"; mkdir -p "$S"; chmod 700 "$S"
stellar() { docker run --rm -i --user "$(id -u):$(id -g)" \
  -v "$S:/config" -v /tmp/novagift-wasm:/build:ro \
  -e STELLAR_CONFIG_HOME=/config -e STELLAR_DATA_HOME=/config/data -e HOME=/tmp \
  -e STELLAR_RPC_URL=https://soroban-testnet.stellar.org \
  -e "STELLAR_NETWORK_PASSPHRASE=Test SDF Network ; September 2015" \
  stellar/stellar-cli:30.1.0 "$@"; }

stellar keys generate sender --fund      # disposable Friendbot-funded accounts
stellar keys generate recipient --fund
SND=$(stellar keys address sender); RCPT=$(stellar keys address recipient)
XLM=CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC   # native XLM asset contract on Testnet

stellar contract deploy --wasm /build/escrow.wasm --source sender --alias novagift_escrow
stellar contract invoke --id novagift_escrow --source sender -- initialize --admin "$SND"
# If initialize fails with Error(Contract, #1), someone initialized first: deploy again.

# A gift for RCPT: 32-byte secret, and hash = sha256(XDR(ScVal::Address(RCPT)) || secret)
SECRET=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
ADDR_XDR=$(echo "{\"address\":\"$RCPT\"}" | stellar xdr encode --type ScVal)
HASH=$( (printf %s "$ADDR_XDR" | base64 -d; printf %s "$SECRET" | xxd -r -p) | sha256sum | cut -d' ' -f1)
ID=$(printf %s "my-first-gift" | sha256sum | cut -d' ' -f1)
NOW=$(curl -s -X POST https://soroban-testnet.stellar.org -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}' | grep -o '"sequence":[0-9]*' | cut -d: -f2)

stellar contract invoke --id novagift_escrow --source sender -- create_escrow --escrow_id "$ID" \
  --sender "$SND" --recipient_hash "$HASH" --token "$XLM" --amount 100000000 --expiry_ledger $((NOW + 100000))
stellar contract invoke --id novagift_escrow --source recipient -- claim --escrow_id "$ID" \
  --recipient "$RCPT" --claim_secret "$SECRET"
stellar contract invoke --id novagift_escrow --source sender --send=no -- get_escrow --escrow_id "$ID"
# Refund instead of claim: create with --expiry_ledger $((NOW + 15)), wait ~75 s, then
# stellar contract invoke --id novagift_escrow --source sender -- refund --escrow_id "$ID"
```

Rejected calls stop at simulation and print their error code, for example
`Error(Contract, #10)` for a wrong secret.

## Testnet evidence (2026-12-19)

Hardened escrow: **`CDPP4DWFXXDKAIXMAPOR2SUIZH46VJ7H6CMPZCNTECNKF4J6GZYKOCSN`**, wasm `6527fe9c…c2c0`.
Accounts (disposable Testnet):

- sender `GDGCKOJVBY5FUED4TRANVJ2ND73NZFPWFITYO6S6KOZRFJZ67VNDRSZH`
- recipient `GB5JDMKN5YMODFJDVRDB2I5YJ5PPGIBVC6MKLNP7YBSBKE6AGBCGI4ED`
- outsider `GCQZ4D2HTY6SJASAY4UA6LZHMWWRGKM7Y6ZSL56ZPNIKZ7XU6PUUVFHL`

Look up any hash at `https://stellar.expert/explorer/testnet/tx/<hash>`.

| Step                                                                                                | Result                                                                                                                                                                                                     | Tx hash / error                                                                                                                        |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Upload wasm, deploy                                                                                 | OK                                                                                                                                                                                                         | `8f61dd12e21e613aec125a58792f8d75ceb4e6339a55f0d48dd191056f642fff`, `7663686696505c0a065fd961cfb304465271cc16224c3179808a80d678ce367a` |
| `initialize(admin = sender)`                                                                        | OK                                                                                                                                                                                                         | `1f41fd411b012dad1ede42e26d0d64f686a2119bfa22ae2165df29b2c93ee2ec`                                                                     |
| Second `initialize` by the outsider (attack that **succeeded** before hardening), and by the sender | Refused                                                                                                                                                                                                    | `Error(Contract, #1)` both                                                                                                             |
| `create_escrow` A: 10 XLM, expiry = now + 100,000 ledgers                                           | OK                                                                                                                                                                                                         | `aa851b457acc5ca93b6c6251dfce015d0617c3058cc76b4a14bdd268f2099e19`                                                                     |
| Amount 0, amount −5                                                                                 | Refused                                                                                                                                                                                                    | `#5` both                                                                                                                              |
| `expiry_ledger = 1` (attack that **succeeded** before), and now − 5                                 | Refused                                                                                                                                                                                                    | `#6` both                                                                                                                              |
| Expiry 10,000,000 ledgers ahead                                                                     | Refused                                                                                                                                                                                                    | `#7`                                                                                                                                   |
| Duplicate id; `get_escrow` of unknown id                                                            | Refused                                                                                                                                                                                                    | `#3`; `#4`                                                                                                                             |
| Claim A with wrong secret; outsider claims to itself with the right secret                          | Refused                                                                                                                                                                                                    | `#10` both                                                                                                                             |
| Outsider claims A for the recipient without the recipient's signature (forced submission)           | **Failed on-chain**, auth `invalid_action`, fee charged to outsider                                                                                                                                        | `f62ce235ca517fd43c0ca054ef9e20b554eefc9ae286a5c29c505c8f776499f5`                                                                     |
| Refund A before expiry                                                                              | Refused                                                                                                                                                                                                    | `#11`                                                                                                                                  |
| Claim A by recipient                                                                                | OK, +10 XLM                                                                                                                                                                                                | `b3ff664e153718b37ba4a7780a7027c84584091989e576e2695e7ff6c53bf768`                                                                     |
| Claim A again; refund A after claim                                                                 | Refused                                                                                                                                                                                                    | `#8` both                                                                                                                              |
| `create_escrow` B: 5 XLM, expiry ledger 6,337,130                                                   | OK                                                                                                                                                                                                         | `192d8463893f48b76973653ca885270adc14ff8525d4681a74aeda98dd01a55e`                                                                     |
| Refund B before expiry                                                                              | Refused                                                                                                                                                                                                    | `#11`                                                                                                                                  |
| Refund B after expiry                                                                               | OK, sender +5 XLM                                                                                                                                                                                          | `9bdc9a057bcc59b2e8c7a06ec389e0192a3e4fae086c2404157ce095ca4455a9`                                                                     |
| Refund B again; claim B after refund                                                                | Refused                                                                                                                                                                                                    | `#9` both                                                                                                                              |
| `create_escrow` D: 2 XLM                                                                            | OK                                                                                                                                                                                                         | `00f37c80bae6c354f03194468e193572b7f423bcbaa602c30e6ae1405301de98`                                                                     |
| `admin_refund` D by the outsider (forced submission)                                                | **Failed on-chain**, auth                                                                                                                                                                                  | `178ceb7b649bd9500f2819a4d8eac8bb1a4725148adfb3e83c5fb66e1d8cb33d`                                                                     |
| `admin_refund` D by the real admin; again                                                           | OK; then `#9`                                                                                                                                                                                              | `1938f83d55d99950916a39b08da95d7f59f1841db64cf6bd458e8f19b193a64e`                                                                     |
| TTL check (RPC `getLedgerEntries`)                                                                  | Record A lives until ledger 6,955,508 = 6,437,108 (its expiry: 100,000 ledgers after ledger 6,337,108, the latest when the call was prepared) + 518,400 (30 days). Instance and code live until 6,955,515. | –                                                                                                                                      |
| End state                                                                                           | Contract holds 0                                                                                                                                                                                           | –                                                                                                                                      |

Rows marked Refused stopped at simulation, so they never reached the ledger and
have no hash: the public ledger confirms only the rows with a transaction hash,
including the two forced submissions that failed on-chain. The TTL figures come
from a Soroban RPC `getLedgerEntries` query; re-checking them needs another such
query.

For comparison, the same session's run of the **unhardened** contract
(`CD47PZPRT3K6J6FSVIV5DWYS3M2S6FGTEZE2SBGHOGAZZ6RRSGBRK42O`):

- An outsider re-initialized it (`cba37e5bc0360cc9518562435b11ce908d184007b4d76a7e2a90ffaeff97f70a`) and cancelled a gift (`2f8e95bd67c8229de00b9837378256cb4e0d84e89318aca17c1fe499708be65b`).
- A gift with `expiry_ledger = 1` was accepted (`e964b5493d101b8501d566e34a524078bf8a7cdd599ec8f0b372dbf5ddd7abcc`) and refunded at once (`786379979e80937bb68c6eaa862efdb12503f9081d664bf861fd21a3e7c38bcd`).

## What was fixed on 2026-12-19

**escrow**

- **Compile fixes.** The event `Symbol`s were `const`s built with `Env::new()`; they are now built per call. The hash input used `Address::to_bytes()`, a `Vec<u8>` and a `Hash`-to-`BytesN` comparison; it is now `recipient.to_xdr()` followed by `Bytes::from(secret)`, then `sha256(...).to_bytes()`. `crate-type` gained `rlib` so the tests can link.
- **Reproducible build.** `Cargo.lock` is committed, pinning `ed25519-dalek` 2.2.0 (3.0.0 breaks `soroban-env-host` 21) and `ethnum` 1.5.3.
- **Hardening:**
  - `initialize` works once only.
  - `create_escrow` requires `amount > 0` and a future expiry within the TTL limit.
  - A `contracterror` enum replaces the string panics.
  - Persistent and instance TTL are extended on create.
  - State is written before each payout.
  - `EscrowData` derives `Debug`/`PartialEq` for tests.
  - The interface (function names and parameters) is unchanged.
- **Tests:** 4 original tests kept, 17 added (21 total). Test snapshots are turned off, so nothing is written into the tree.

**envelope** (legacy):

- Compile fixes: `#[contracterror]` on `Err`, `symbol!` replaced by `symbol_short!` or `Symbol::new`, `register_contract` returns an `Address` in SDK 21, a duplicate client was removed, and `extern crate std` was added to the tests.
- `ethnum` bumped to 1.5.3, because 1.5.2 fails on Rust 1.100.
- The tests now call `mock_all_auths` and assert exact error codes. The stale-price test therefore really fails on `PriceStale` (#4), not on missing auth.
- A legacy notice was added at the top of `envelope/src/lib.rs`.

## Gap between the server's old calls and this escrow

NovaGift Studio does **not** call this contract. The older server calls
below would need changes before they could use it.

| File                            | Function                         | What would have to change                                                                                                                                                                                                                                                                      |
| ------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/src/lib/stellar.ts`     | `buildCreateXDR`                 | It calls `create_envelope(id, sender, asset, amount, hash, expiry_ts)`, which no contract has. Call `create_escrow(sha256(envelopeId), sender, recipient_hash, XLM contract, amount, expiry_ledger)` instead, signed in the sender's wallet, with `expiry_ledger` = latest ledger + seconds/5. |
| `server/src/services/gift.ts`   | `calculateRecipientHash`         | It hashes the address _text_ plus the hex preimage, which is proven unclaimable on Testnet, and email recipients can never match. It must use `sha256(XDR(ScVal::Address) ‖ 32-byte secret)`, which needs the recipient's address when the gift is created.                                    |
| `server/src/jobs/outbox.ts`     | `ESCROW_FUND` handler            | The operator key signs for the user's wallet, so sender auth fails. `expiry_ledger = expiryTs/1000` (would now get #6). The USDC id `CCW67…` does not exist.                                                                                                                                   |
| `server/src/lib/escrow.ts`      | `buildEscrowClaimTx`             | The arguments match. Remove the extra CreateAccount operation: a Soroban transaction allows one operation only.                                                                                                                                                                                |
| `server/src/routes/envelope.ts` | `POST /open`                     | It wraps the transaction in a fee bump before the recipient signs. Make the sponsor the transaction source and have the recipient sign only the auth entry (shown working on Testnet), or fee-bump after signing.                                                                              |
| `server/src/routes/claim.ts`    | `POST /claim/:id/build`          | It calls `claim(recipient)`; it needs `(escrow_id, recipient, claim_secret)`.                                                                                                                                                                                                                  |
| `server/src/lib/stellar.ts`     | `buildClaimTx`, `buildCancelXDR` | The argument order is wrong, and `cancel` does not exist (use `refund`).                                                                                                                                                                                                                       |
| `server/src/lib/escrow.ts`      | `submitEscrowRefund`             | `refund` needs the sender's own signature, not the operator's. `admin_refund` works only for the initialized admin.                                                                                                                                                                            |

## Known limitations

- Not audited.
- The recipient's address must be known when the gift is created. Link gifts to "whoever opens the link" would need a redesign, for example a one-time claim key.
- `initialize` is a separate transaction after deploy. Check that it succeeded with your admin; a front-runner would make your call fail with #1.
- Testnet is reset from time to time, which wipes every deployment.

## envelope (legacy experiment)

`create_envelope(creator, recipient, asset, amount_in, denom, expiry_secs) -> u64`,
`open_envelope(recipient, id) -> i128`, `refund_after_expiry(creator, id)`,
`init(reflector_fx)`.

It was deployed once more on 2026-12-19, only to confirm that it fails against the
real oracle (`CBP5EPHMZJWD7UYLDMDRERYW3OXEDSAWDVONUTVEQLEIJODRN2W43RCL`):
`create_envelope` traps inside `lastprice([USD])`. The reasons:

- Reflector's Testnet oracles (for example `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63`) expose `lastprice(Asset) -> Option<PriceData>`.
- The contract asks a USD-based FX oracle for "USD".
- It rejects prices older than 60 s, while Reflector updates every 300 s.

Do not deploy it. NovaGift Studio never calls it. One older part of the server still
could: the routes in `server/src/routes/envelope-mvp.ts`, which only the developer
pages under `/debug` use. They build a call only when `NOVAGIFT_CONTRACT_ID` is
set, and no command in this repository sets it.
