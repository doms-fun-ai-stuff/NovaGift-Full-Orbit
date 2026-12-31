# NovaPass keepsake contract

An optional NFT of an admitted guest's stamped concert stub. It grants no admission, re-entry, payment or perk, and nothing at the door reads it. How the app uses it is described in `scripts/pass-nft/README.md`. Nobody outside this project has audited the contract.

This project has deployed it on Stellar Testnet only; two of the collections are described below ("On Stellar Testnet"). The setup in the main README makes one more collection there, with the throwaway keys of whoever runs it. A deployment on any other network needs the owner's separate approval.

## On Stellar Testnet

On 28 December 2026 the built program (SHA-256 `a0b38c2b42585d129d25c0a709cfefc31a1a1325e3731c4c12bb7ebebab69bbd`, the file of the build record below) was uploaded once, one collection was created from it, and two tokens were minted to one test wallet:

| | |
|---|---|
| Collection | `CCJL37OB2XFJXSISD4ENOEN6GDCCBFAMIRBOHV7S5FPXH22W4AJNLZJW` |
| Name and symbol | "NovaPass: After Hours", "NPASS" |
| Issuer | `GA4OCLI5FJD3RGUAPXBKSRG7BWVLBQPF4RKY5WJP7ZJUNTDC7CXJQJCK` |
| Test wallet | `GD7DR7VGZ3PDIZX564AGSTBJ42OVHGM23ZYD43B7ZCXUMTRTFGVGDYYG` |
| Token 1 | transaction `1febd8302d6bbe3e639e74f90c5cc29c4a53c6fd1bf9f97cf0e096d8b0693848`, ledger 6492807 |
| Token 2 | transaction `4d6017c7f76ae30e1c92985aa275693ce5317ad4d9b32af731f24eb204e15f25`, ledger 6493082 |

The app's own page and server made both mints. They were started on one machine by the project's guarded launcher in `scripts/pass-nft` (a sandbox, and a relay that counts every transaction sent), each line approved beforehand. They were not made by a button of a publicly reachable app, and not by a mint from the command line.

A separate reading program of this project, which is not an outside audit, then read both issuances and the owner on the ledger ([the tables](../../docs/evidence/TESTNET-RUNS-2026-12.md)).

On 29 December 2026 (UTC) a second collection was made from the same program, by the way that the main README gives a judge: `npm run keepsake:testnet -- setup`, which uploads the program once more and creates the collection, then `npm run demo:testnet -- --events` and the clicks. One token was minted, to a wallet that the page made in the guest's browser and that has no account on the ledger:

| | |
|---|---|
| Collection | `CBZOCX24WQMKT2TQK42UG53YVL4T52UEWL7ECAE6NO6B5UOL25Q4X2NT` |
| Issuer | `GDEIWM3A7OB2VQ3JXSR33WPQ7LRKCY5TCZVTWBRNL4FLFGFIZJHXOSLJ` |
| Guest's wallet | `GALQ2PLCPEF7DNYBKVTYW6JW4J5QW2JDUSTHHKUYNYRZEKGLREPG7TT6` |
| Token 1 | transaction `bd048bd658340ed2ca444125df8b164cc2f84fa84a3b746f1772b9d815668f29`, ledger 6499367 |

The commands were typed on one machine, line by line from a page that was checked beforehand, and the clicks were made by the project's own journey in an automated browser, not by a person. The same reading program confirmed the issuance and the owner, and saw the contract refuse a second mint of the same number, in an unsigned trial that was never sent.

What this does not show:

- Nothing is on Mainnet, and readiness for Mainnet is not claimed.
- Testnet may be reset by its operators. Both collections and their tokens are then gone.
- The tokens' address text points to `keepsake.invalid`, a host that does not exist. No metadata page and no picture can be reached, so a wallet or an explorer shows no artwork.
- A token's owner entry on the ledger lives about seven days unless somebody extends it. A mint extends the issued-number record and the collection, not the owner entry.
- Display in a wallet and permanence are not claimed.

## Is this the program on Testnet?

Two questions, and each has a command. **Is the program in this folder the one that was uploaded, and were the two collections above made from it?** Horizon's saved records of the four transactions show it. After `npm ci`, from the repository root, without a network:

```bash
node --input-type=module -e '
import { createHash } from "node:crypto"; import { readFileSync } from "node:fs"; import sdk from "@stellar/stellar-sdk";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const did = (number) => { const { envelope_xdr } = JSON.parse(readFileSync(`docs/evidence/archive/2026-12-28/horizon/${number}.transaction.json`));
  return sdk.xdr.TransactionEnvelope.fromXDR(envelope_xdr, "base64").v1().tx().operations()[0].body().invokeHostFunctionOp().hostFunction(); };
console.log("the file in this repository", sha256(readFileSync("contracts/novapass-keepsake/program/novapass_keepsake.wasm")));
console.log("uploaded on 28 December    ", sha256(did("d53e707533030aa7245e4adef8384313c952d8860789fcd2d70cf7a0518b9982").wasm()));
console.log("the first collection is of ", did("1acff233ca3ea16b5fb6b340315ce7887f30347055e57d5d57519b96a80a5cc2").createContractV2().executable().wasmHash().toString("hex"));
console.log("uploaded on 29 December    ", sha256(did("e35978e81dee6ce10f7001f4d9755e1589d8ee5592bb632e04830808aa83d342").wasm()));
console.log("the second collection is of", did("7e103e1b7075abed09b116aebaac1842af40bea8d38fdfdda2ce260c99563b32").createContractV2().executable().wasmHash().toString("hex"));'
```

All five lines end with the same sum, `a0b38c2b…9bbd`. A third collection, made on 29 December with the same setup command, came from the same program ([the run](../../docs/evidence/TESTNET-RUNS-2026-12-29.md)). That these transactions were signed as they stand there, and that they made these two addresses, is checked by [the command beside the records](../../docs/evidence/archive/2026-12-28/README.md#check-it-yourself). That the ledger took them is Horizon's word.

**Does the source in this folder give that program?** Build it and compare the sum. It needs Docker and no Rust of your own:

```bash
# 1. Once, with network: the crates that Cargo.lock names, from crates.io, into a new folder outside the repository.
CRATES=$(mktemp -d)
docker run --rm --user "$(id -u):$(id -g)" -e CARGO_HOME=/cargo -e HOME=/tmp \
  -v "$CRATES:/cargo" -v "$PWD/contracts/novapass-keepsake:/src" -w /src \
  rust:1.100.1 cargo fetch --locked --target x86_64-unknown-linux-gnu --target wasm32v1-none

# 2. Without network: build from a copy in memory and print the sum.
docker run --rm --network none --user "$(id -u):$(id -g)" \
  -e CARGO_HOME=/cargo -e HOME=/tmp -e CARGO_TARGET_DIR=/target/build -e CARGO_NET_OFFLINE=true \
  --tmpfs /target:exec,size=6g,mode=1777 \
  -v "$CRATES:/cargo" -v "$PWD/contracts/novapass-keepsake:/src:ro" --entrypoint sh \
  stellar/stellar-cli:30.1.0 -c 'cp -r /src /target/work &&
    stellar contract build --manifest-path /target/work/Cargo.toml --out-dir /target/out --locked &&
    sha256sum /target/out/novapass_keepsake.wasm'
```

On 29 December 2026 we ran the second command on a fresh copy of this folder, twice, with two different names for the folder in the container. Both times it printed `a0b38c2b…9bbd`, the sum of the program on Testnet. It was the machine that had made the program, with the crates that it had already: the first command, the download, was not part of it, and no other machine has tried yet.

## What it guarantees by itself

- Only the issuer named at deployment can mint. The contract offers no way to change the issuer, to burn or to upgrade. Whoever creates a collection names its issuer, and that account is not asked. Every mint after that needs its authorization.
- A token number is issued at most once, for ever, also after a transfer and after its record has run out. The OpenZeppelin base (`stellar-tokens` 0.8.0, `mint_with_id`) does not refuse an existing number and would overwrite its owner; the test `the_library_alone_lets_a_second_mint_overwrite_the_owner` shows that on the bare library, and `a_token_number_is_never_issued_twice` shows this contract's refusal (error 1).
- Number 0 is refused (error 2). The base URI must have the shape `https://<host>[:<port>]/.../`, without `?` and `#`, and be at most 200 bytes (error 3); the name is 1 to 40 bytes and the symbol 1 to 10 (error 4). The URI check is of shape only.
- Anybody can ask whether a number was ever issued (`is_issued`) and who the issuer is (`issuer`).
- Everything else (`balance`, `owner_of`, `transfer`, `transfer_from`, `approve`, `approve_for_all`, `get_approved`, `is_approved_for_all`, `name`, `symbol`, `token_uri`) is the unmodified OpenZeppelin base. A holder can move the token or let someone else move it. The issuer has no special right to move a token: like anyone else, only if the holder, or somebody the holder has named as operator, approves it.

## What it does not guarantee

- The issuer can mint any unused number. "One per admission" rests on the server's records.
- There is no scheduled renewal of storage. The issued-number record is extended at mint only (to about 30 days where the network's minimum is shorter); the contract instance and its code are extended by a mint when they have less than about 29 days left; the library's owner and balance entries start at the network's minimum and are extended when a transaction on the ledger reads them with about 29 days or less left. A question that is only simulated, as a wallet or an explorer asks it, extends nothing. A persistent entry that runs out is archived: it is not lost, and its number never becomes free again. By Stellar's documentation, since protocol 23 a call can restore the archived entries that it needs in the same transaction, for a fee. We have not tried that with this contract, and this repository's app does not do it: it stops with `needs_restoring` instead. Approvals are temporary: they are deleted when they run out.
- Any address can be a recipient, including a contract and the issuer itself. The recipient signs nothing, and the contract does not ask whether anybody holds the address: a token sent to a lost one stays there. Refusing a destination is the server's job alone: this repository's app issues only to a wallet that has signed a challenge first.
- An approval for one token ends when the token moves. One that an operator gave stays when the holder takes the operator back.
- No burn and no freeze: a token and its record cannot be removed. The contract cannot replace its issuer. If the issuer's key leaks, only the signers of that Stellar account can be changed, by whoever is first, and what was minted until then stays.
- Approvals and every event are public, like owners and token numbers.

## Tests

The unit tests run in the Soroban test environment, with no network. The test library writes snapshot files beside the source after each test, so the source must be writable or copied first. From the repository root, with the folder `CRATES` and step 1 as [above](#is-this-the-program-on-testnet):

```bash
# Without network: compile and test from a copy in memory.
docker run --rm --network none --user "$(id -u):$(id -g)" \
  -e CARGO_HOME=/cargo -e HOME=/tmp -e CARGO_TARGET_DIR=/target -e CARGO_NET_OFFLINE=true \
  --tmpfs /target:exec,size=6g,mode=1777 \
  -v "$CRATES:/cargo" -v "$PWD/contracts/novapass-keepsake:/src:ro" -w /src \
  rust:1.100.1 sh -c 'cp -r /src /target/work && cd /target/work && cargo test --locked --offline'
```

`expected-interface.txt` lists the 15 functions the compiled program must export, with their signatures, no more and no fewer.

## Build and the gate before any deployment

The only deployments so far are those on Stellar Testnet. Before we commit a program, and so before any deployment, it is built from the committed lock file, compared with `expected-interface.txt`, and tested as a built file. The setup in the main README builds nothing: it takes the committed program only if its size and SHA-256 are those of `build-record.json`. Without network, in one container of `stellar/stellar-cli:30.1.0` (it carries Rust 1.100.1 and the `wasm32v1-none` target), from a writable copy of this folder (`/work`), with the crate store at `/cargo` and `CARGO_NET_OFFLINE=true` (the two commands under [Is this the program on Testnet?](#is-this-the-program-on-testnet) show how to start it):

```bash
cargo test --locked --offline                                              # the unit tests on the Rust code
stellar contract build --manifest-path /work/Cargo.toml --out-dir /out --locked
stellar contract info interface --wasm /out/novapass_keepsake.wasm --output rust > /out/interface.rs
mkdir -p built && cp /out/novapass_keepsake.wasm built/                   # built/ is not committed
cargo test --locked --offline --features built-program built               # src/test/built.rs, on that very file
```

Then, on the host, read-only: `python3 check-built.py <wasm> <interface.rs> expected-interface.txt`. It reads the export section of the file itself, prints its size and SHA-256, and fails unless the exported functions, the described functions and their signatures are exactly the expected 15, with no burn, upgrade, ownership function, metadata setter or test helper.

### Build record

| | |
|---|---|
| Built | 27 Dec 2026, 4:16 PM Toronto, no network, from this folder as committed with this record |
| Toolchain | rustc 1.100.1 (20ddd0171 2026-11-25), cargo 1.100.1, stellar-cli 30.1.0 (91ab0ef3), target `wasm32v1-none` |
| Lock file | unchanged by the build (`--locked`) |
| Program | `novapass_keepsake.wasm`, 16,262 bytes |
| SHA-256 | `a0b38c2b42585d129d25c0a709cfefc31a1a1325e3731c4c12bb7ebebab69bbd` |
| Exports | exactly the 15 functions of `expected-interface.txt`, signatures equal; besides them only the memory and one global |
| Unit tests on that day | 65 passed, 0 failed |
| Tests on the built file on that day | 9 passed, 0 failed |

A file with another hash has not passed this gate. The record is of the first build. Two later ones on the same machine gave the same bytes ([above](#is-this-the-program-on-testnet)); that another machine does has not been tried. The fee figure the test host prints for a mint on the built file (about 119 XLM, nearly all of it storage rent) is an artefact of the test host, which gives every new entry 4,096 ledgers and so charges the mint's 30-day extension of the instance and the code in full; it is not a network's charge and must not be quoted as one. A simulation against the network concerned gives an estimate, and the finished transaction's own record the charge.
