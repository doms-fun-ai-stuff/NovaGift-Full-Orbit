# Putting the keepsake contract on a network (NG-PASS-001)

**The tool has never been run against any network, local or public. Its tests run against a fake server only.** It was written from the declarations of the Stellar SDK 14.6.1 and from this repository's code. It may be run only after two reviewers have read it, and it may touch a public network only after the owner has approved that network action; the tool then refuses, reads included, unless `PASS_NFT_TESTNET_APPROVAL` is set. A local network on this computer needs no approval setting, and the tool asks for none: it needs a slot from the session that coordinates this machine, and the image for such a network is not on this machine and has not been agreed.

| File | What it is |
| --- | --- |
| `chain.mjs` | The commands, the private state directory, and the only code that signs and sends |
| `keyless.mjs` | The half without a key: guards, reads, simulations, `preflight` and `verify` |
| `chain.test.mjs` | Tests against a fake RPC and a fake Friendbot on 127.0.0.1. A pass says nothing about a real network |

## How to start it

```bash
node --import tsx scripts/pass-nft/chain/chain.mjs <command> --state <folder> [options]
node --import tsx --test scripts/pass-nft/chain/chain.test.mjs
```

The launcher `setup-contact.mjs` (`../README.md`, "The setup") is the only reviewed way to run the tool against Testnet.

The tool is plain JavaScript, but it needs `--import tsx` because it reads the ledger with the server's own TypeScript driver (`server/src/lib/tickets/nft/ledger-rpc.ts`). So what the tool reads back is read by the same code that the server will use for the mint, including the rule that an answer counts only when its envelope has the hash that was asked for.

Run it from the repository root, in a fresh shell. The driver's module refuses to load when `NETWORK_PASSPHRASE` in the shell names a network other than Testnet, or when `HORIZON_URL` or `SOROBAN_RPC_URL` is plain http outside this computer. Unset them if the tool stops before printing anything.

## The commands

| Command | Network | What it does | What it does not do |
| --- | --- | --- | --- |
| `keys` | none | Creates the state directory, the issuer key and a recipient test key. Fixes the network, base URI, name, symbol, program hash and submission limit for good | Overwrite anything. Print a secret key |
| `plan` | none | Checks the program file against `build-record.json`. Prints the network, the constructor arguments, the contract's future address, the three accounts and what each will hold, the transactions with a count, and the ceilings. An approval request quotes this | Contact anything |
| `preflight` | reads | Health, network, protocol, newest ledger, the issuer's and the recipient's account and balance (neither has to exist before `fund`), the fees counted so far, and simulations of the upload and (once the program is there) of the creation, compared with the fee ceiling and with what is left of the budget. A recorded `fund` that did not succeed, or whose two accounts were not read back as planned, makes it "not ready". At the end, one line says what the state directory's record lets be submitted next, or why nothing can be. It is information only and changes neither the result nor the exit code | Sign or send. It lives in a file without any key, and its client stops every request that is not a read |
| `fund` | 1 request to Friendbot, 1 transaction | Asks the network's Friendbot once for a bank account that is made for this step alone, and waits until it exists. The bank's one transaction then creates the issuer account with an exact balance, the budget and 1 XLM, and the recipient's account with 1 XLM. Reads both back, compares them and records the result; without a recorded "as planned" nothing follows. Needs `--budget-stroops` | Ask twice, ask when the issuer or the recipient exists already, or keep the bank's key |
| `upload` | 1 transaction | Reads both accounts once more, right before it reserves anything. Uploads the program, then reads its bytes back from the ledger and hashes them again | Run when `fund` is not recorded as done and read back as planned, when either account does not hold exactly what `fund` gave it, when an upload was reserved here before, however it ended, or when the program is already on the ledger (but see `--again-if-there` under the special cases) |
| `deploy` | 1 transaction | Creates the contract, then reads back the issuer, name, symbol, stored base URI, program hash and the kind of issuer account. Prints the server's settings only if all are as planned | Run when `upload` is not recorded as done, when a creation was reserved here before, however it ended, or when something is at the address |
| `verify <number>` | reads | `is_issued`, `owner_of`, `token_uri`; with `--tx <hash>` also that transaction's own status, ledger and close time | Sign or send |
| `status` | none | Prints what was submitted and what became of it, the fees counted so far, and in its last line what the record lets be submitted next, or why nothing can be | Ask the ledger, which can still refuse the step that is named |
| `status --reconcile` | reads | Looks up transactions whose outcome is unknown, and makes and records the read-back that a `fund` or a `deploy` still lacks. A recorded difference of `fund` is not read again: it is printed and ends the command with 1. Records a `fund` that stopped before its transaction was written down as failed | Send anything |

There is no command that mints. The mint goes through the app's server, so that the real request path is what gets proven.

Exit codes: 0 done, 1 stopped by something that was read or happened, 2 refused with nothing signed or sent, 3 outcome unknown.

## The rules it keeps

- **Networks.** Only `local` (`Standalone Network ; February 2017`, RPC on 127.0.0.1 or localhost) and `testnet` (`Test SDF Network ; September 2015`). The public network's passphrase is refused by name. The RPC must report the planned passphrase before anything else is asked.
- **Protocol 30 and no other.** Every command that asks a ledger compares the protocol that the RPC reports with its passphrase. Any other number is refused (`rpc_protocol`) before anything else is read, reserved or sent. Report it: another protocol needs a new review.
- **Testnet only through the listener.** Its RPC address has to be exactly `http://127.0.0.1:<port>`, the listener that the reviewed launcher opens. Any other address is refused before anything is asked (`rpc_not_the_listener`, or `rpc_url` for one that no network accepts).
- **Testnet** needs `PASS_NFT_TESTNET_APPROVAL` in the environment, for reads too. Its text is written into the state file with each action, so it must be a reference and nothing private.
- **The state directory lies outside the repository, with one exception.** It holds keys, so every place inside the repository is refused (`state_inside_repository`), directly or through a link. The one exception is exactly `.rig/keepsake-testnet-keys/chain` in this checkout, for a judge's own setup (`../judge-setup.mjs`): its keys are throwaway Testnet keys like the app's other ones, which lie in `.rig` already, and whoever deletes the clone has then deleted them all. The place is compared by its real path, and no part of it may be a link (`state_place_linked`). Before any command makes or uses anything there, git has to say that it ignores every file this tool writes there (`state_place_not_ignored`) and that it tracks nothing under `.rig/keepsake-testnet-keys` (`state_place_tracked`). A checkout without a `.git` of its own is asked about all the same, and the repository around it answers. No answer is a refusal (`state_place_git_silent`), so in a downloaded archive no key is made until `git init` was run in it. `.rig` has to be this user's own and closed to others' writing (`state_place_shared`), and the two folders in it closed to others altogether (`state_not_private`). A state directory outside the repository, the pilot's among them, is asked none of this.
- **Settings are plain text.** Every command checks the saved settings before it contacts anything. If one of them is not plain text, or the network is not exactly `local` or `testnet`, the whole state file is refused. The words of the command line pass the same check.
- **An RPC address is never shown whole**, only its scheme, host and port. A user, a password, a query or a fragment in it is refused.
- **Reserve, then sign.** The exact unsigned transaction and its hash are in the state file, on the disk, before the key file is opened. The hash is computed again after signing and must be equal. The transaction is sent once. The signed form is never stored, printed or returned. `fund` differs in two points. It is reserved, with the bank's address and the budget, before Friendbot is asked, so before its transaction can exist; the transaction's bytes and hash are written down as soon as the bank account exists, and still before anything is signed. And its key comes from no file: the bank's key is made in the process, is written nowhere, and is gone when the process ends.
- **The answer to a send is never an outcome.** The hash is looked up until the ledger answers, or until a ledger closed after the latest valid time (90 seconds, on the ledger's clock) without it. "Not found" counts only from an RPC whose memory reaches back to when the transaction was prepared.
- **An unknown outcome blocks everything that submits** until `status --reconcile` has resolved it. No transaction is ever rebuilt.
- **One order, each step once.** The order is `fund`, `upload`, `deploy`. Its reservation uses a step up, whatever becomes of it: after a failure or an expiry the same step is refused (`step_used`). A step is also refused (`out_of_order`) unless every step before it is recorded in this state directory as succeeded, even when the ledger itself would allow it. So after a failure or an expiry nothing more is sent from the state directory. What happened is found out read-only and reported. A repeat is a new decision by the owner, not a command. A refusal before the reservation (a fee above the ceiling or beyond the budget, too small a balance, a changed balance, a refused simulation, an account that exists already) uses nothing up.
- **`fund` counts only once both accounts were read back and were exact.** The read-back is recorded with the numbers that were read. Without that record `upload` and `deploy` are refused (`funding_not_read_back`): run `status --reconcile`, which only reads, records what it finds and prints it. With a recorded difference they are refused for good (`funding_differs`), also when the balance is right again later.
- **`upload` looks once more.** Right before its reservation it reads both accounts: the issuer has to hold exactly the budget and 10,000,000 stroops and be a plain account, and the recipient exactly 10,000,000. Anything else is refused (`accounts_changed`), and the step is not used up. That is a stop, and what follows is a decision by the owner. `deploy` has no such look, because the fee charged for the upload leaves no exact number; it prints the issuer's balance as information.
- **Limits.** One fee ceiling for each transaction and one limit on submissions for the state directory: three, one for each step, and `--max-transactions` can only lower it. Every reservation counts, also one that failed or expired. The one of `fund` covers its one request to Friendbot and the bank's one transaction. What the pilot can spend in all is bounded by the issuer's balance and by the tool's own sum of the fees ("What bounds the spending").
- **The limit holds only while the record remains intact.** The tool does not refuse any of the following. A second `keys` on another path makes a new issuer with an empty history. A copy of the state directory made before a step was reserved can send that step again after the original's attempt failed or expired. A restored earlier state file frees every step reserved since. A state file from which a person removed the last action, and put the read-back entry, if there was one, back to `null`, frees that step. An outcome word edited by hand is believed for the last action only when the file keeps a valid form: a failed upload marked succeeded passes, because both words carry the same fields; a reserved or expired one marked succeeded passes only when the ledger and its time are written in as well; and the recorded hash, fee and times must still be those of the recorded bytes. This holds for `fund` too: it has transaction bytes like the others, and without them it is accepted only as open or failed. A `lock` deleted beside a live run lets two runs reserve the same step, when both have read the state file before either writes its reservation. Closing this needs a run record outside the state directory that rejects replacement, rollback and altered outcomes, which this tool does not have; until then one fixed state path and one `keys` are a rule for the operator, not something the tool enforces.
- **The issuer** must be a plain account: its own key only, no further signer.
- **Friendbot's address.** On a local network it has to be on 127.0.0.1 or localhost. For Testnet it is `https://friendbot.stellar.org`, or exactly the path `/friendbot` beside the RPC, on the same scheme, host and port, when the RPC's host is 127.0.0.1. That second form is for a run inside the sandbox: a listener is there, and a relay outside passes the one request on to Testnet's Friendbot and counts it. The request is a `GET` without a body, with the bank's address as `?addr=`.

## The fee ceiling

The default is 1,000,000,000 stroops (100 XLM) for each transaction, storage rent included. `--max-fee-stroops` can lower it and cannot raise it. `--most-setup-stroops` names one ceiling for the fees of `fund`, `upload` and `deploy` together. `keys` writes it into the state file; a later command can lower it and never raise it. `plan` and `preflight` only count with it and write nothing. The judge's setup therefore writes one that is confirmed for a setup already begun into the state file, under the lock, before it runs any command (`holdMostSetupStroops`). A step that does not fit is refused before it is reserved (`setup_ceiling`).

No figure for this program on any network exists yet, so the default is an outer limit and not an estimate. It is the highest ceiling the server accepts for its own mints (`config.ts`). It is not what bounds the spending: the issuer never holds that much (next section). The 119 XLM that the contract's test host prints for a mint is not a network's charge and was not used.

**Lower it before anything is submitted.** `preflight` prints the real figure for the upload. Pass a ceiling a little above it, for example that figure plus a quarter. If the network asks for more than 100 XLM, the tool refuses; that is a decision for the owner and a change to reviewed code, not something to work around.

The upload and the creation offer the minimum inclusion fee, 100 stroops, as the server's mints do. When a network is busy, such a transaction may not get in. It then expires. That costs no fee, but the step is used up and nothing more is sent from the state directory.

## What bounds the spending

**The issuer can never spend more than the budget, because its account does not hold more.** `fund` takes the budget as `--budget-stroops`, a whole number from 1 to 100,000,000 (10 XLM), and has no default for it. The issuer account starts with exactly the budget and 1 XLM. That 1 XLM is the minimum every account has to hold, and the ledger takes no fee out of it. So the ledger itself refuses a transaction whose fee could go beyond the budget, whoever sends it and whatever a ceiling says. `upload` and `deploy` look at the same balance first and refuse (`balance`) before anything is reserved. The budget covers everything the issuer pays: the fees and the rent of the upload, the creation **and the server's mints**. It cannot be raised later with this tool, so choose it from the figures of the read-only first contact and the server's ceiling for a mint.

**The tool also counts the fees itself,** because anybody can pay into the issuer account and so raise what the ledger lets it spend. The ceiling of the sum is the budget that `fund` recorded. For each step the sum holds:

- the fee that the ledger charged, read from the result of the transaction when its outcome is established, also when it failed there;
- 0 when it is established that it never landed;
- otherwise its maximum: while its outcome is open, or when the ledger's answer had no readable fee. The tool does not guess a fee and does not ask for it again later.

`upload` and `deploy` are refused (`fee_budget`) before anything is reserved when the sum and the most the new transaction can cost are together above the budget, whatever the issuer account holds. That is a stop and a decision by the owner: the budget cannot be raised. `status` prints the sum, the ceiling, what is left, and for each step whether its number is the charged fee or its maximum. `preflight` prints the same line and counts a simulated fee that would not fit as a problem, for a step that is not reserved yet.

What this does not bound, and what it rests on:

- **The bank keeps almost everything.** On Testnet Friendbot gives 10,000 test XLM. What the bank does not pay out stays in its account, and nobody can spend it once the process has ended, because its key was never written anywhere.
- **The bank's own fee is counted, although the bank pays it.** It is two base fees, 200 stroops, so the tool's own steps can cost at most the budget less 200. Friendbot pays for its own transaction, which is not counted.
- **The server's mints are not in the tool's sum.** Only the issuer's balance and the server's own ceiling bound them.
- **The 1 XLM minimum stays locked** in the issuer account, and so does the recipient's 1 XLM in the recipient's. It pays no fee. A person who holds the issuer key can close the account and move all of it; this tool and the server never do.
- **Anybody can pay into an account.** Whoever sends test XLM to the issuer raises what the ledger lets it spend. `fund` compares the balance right after the creation, `upload` compares it again before its reservation, and after that the sum of the fees bounds what the tool sends. Nothing but the server's own ceiling then bounds the mints. `preflight` prints the balance at any time.
- **The minimum is an assumption.** The tool takes it to be two base reserves of 0.5 XLM. If a network asked for more, it would refuse to create the accounts and the step would fail. If one asked for less, the issuer could spend the difference on top of the budget.

**When the process dies between Friendbot's answer and the record of the bank's transaction,** a funded bank account is left that nobody can use, the step is used up, and there is no issuer account. Nothing was signed, so nothing can still land. `status --reconcile` then records `fund` as failed, and nothing more is sent from the state directory. A new attempt needs a new state directory and new keys, and it is a new decision by the owner. When the process dies after that record, `status --reconcile` finds the bank's transaction by its hash, without the bank's key.

## One token on Testnet, in order

The count is **five transactions, setup included**: Friendbot's own one, which creates the bank account, the bank's one, the upload, the creation, and one mint by the server. The tool makes the three in the middle, and asks Friendbot once for the first.

Those three are also the most the tool can reserve from one state directory, and there is no room for a repeat: `--max-transactions` is 3 when it is left out, and cannot be higher. The tool asks Friendbot once and sends the bank's transaction, the upload and the creation once each. The mint is not in the tool's count: the server itself reserves at most three distinct transactions for one request. A reservation is not a send. While a reserved mint can still land, the server may send the same reserved bytes more than once, each time more than 5 seconds after the time it recorded with its last permission to send. That time is written before the transmission and can be earlier than it. So the most is 6 reservations of distinct transactions, three by the tool from one state directory and three by the server for one request. Friendbot's own transaction comes on top. An approval should name that number, the one request to Friendbot and the budget, and say that the number counts reservations of distinct transactions, not sends, of which there can be more.

Before starting, the owner has to have decided the public base URI (condition 5 below). It can never be changed.

On Testnet each command below is one step of the launcher `setup-contact.mjs`, which writes the command line itself. The commands are written out here to show the order and what each one is given.

```bash
cd <the root of this checkout>
CHAIN="node --import tsx scripts/pass-nft/chain/chain.mjs"
STATE=/path/outside/the/repository/novapass-testnet-1     # must not exist yet; its parent folder must
WASM=/path/to/novapass_keepsake.wasm                      # the built file that passed the gate in the contract's README
RPC=http://127.0.0.1:<port>                               # the launcher's listener; no other address is accepted
```

1. Without a network. Put the output of `plan` into the approval request.

   ```bash
   $CHAIN keys --state "$STATE" --network testnet --passphrase "Test SDF Network ; September 2015" \
     --base-uri "https://<decided address>/" --name "After Hours" --symbol "AFTR" --max-transactions 3
   $CHAIN plan --state "$STATE" --wasm "$WASM"
   ```

2. After the approval, reads only. Read every line, then choose the fee ceiling.

   ```bash
   export PASS_NFT_TESTNET_APPROVAL="<reference of the approval>"
   $CHAIN preflight --state "$STATE" --wasm "$WASM" --rpc-url "$RPC"
   ```

3. The bank, its transaction, and the upload. The budget is the approved ceiling for everything the issuer pays, the mints included. `preflight` in between shows both balances and must say nothing is missing.

   ```bash
   $CHAIN fund --state "$STATE" --rpc-url "$RPC" --budget-stroops <budget>
   $CHAIN preflight --state "$STATE" --wasm "$WASM" --rpc-url "$RPC" --max-fee-stroops <ceiling>
   $CHAIN upload --state "$STATE" --wasm "$WASM" --rpc-url "$RPC" --max-fee-stroops <ceiling>
   ```

4. The creation can be simulated only now. Look at its figure, then create the contract.

   ```bash
   $CHAIN preflight --state "$STATE" --wasm "$WASM" --rpc-url "$RPC" --max-fee-stroops <ceiling>
   $CHAIN deploy --state "$STATE" --rpc-url "$RPC" --max-fee-stroops <ceiling>
   ```

5. Hand the printed settings to the server (next section). The mint is the guest's request in the app.

6. Read the token back. The hash is the one the server recorded for the request.

   ```bash
   $CHAIN verify 1 --state "$STATE" --rpc-url "$RPC" --tx <hash of the mint>
   $CHAIN status --state "$STATE"
   ```

**On a local network** the order is the same with `--network local`, `--passphrase "Standalone Network ; February 2017"` and an RPC on this computer, and no approval variable. The RPC of a container may name its Friendbot by the container's own port. Check what listens there, and give the right address with `--friendbot-url`.

**Inside the sandbox** the RPC is a listener on 127.0.0.1, and Testnet's own Friendbot cannot be reached. Give the listener's address with `--friendbot-url http://127.0.0.1:<port>/friendbot`, with the port of `--rpc-url`: what the RPC itself names is Testnet's Friendbot.

## Handing the result to the server

`deploy` prints the lines `PASS_NFT_LEDGER`, `PASS_NFT_RPC_URL`, `PASS_NFT_NETWORK_PASSPHRASE`, `PASS_NFT_COLLECTION`, `PASS_NFT_ISSUER` and `PASS_NFT_BASE_URI` exactly as the server reads them. Put them in the server's private environment file, and add by hand:

- `PASS_NFT_RPC_URL`, if the RPC address has a path. The tool then prints a remark in place of that line, because the path can hold a provider's credential. On Testnet the printed address is the launcher's listener, which is gone when the step ends, so the server's own address has to be put in its place.
- `PASS_NFT_ISSUER_SECRET`: the content of `issuer.key`. Copy it with an editor, never through a command line, a log or a message. From then on there are two copies of the key, and each can mint.
- `PASS_NFT_TESTNET_APPROVAL`: the reference of the approval, if it covers the mint.
- `PASS_NFT_MAX_FEE_STROOPS`: the server's own ceiling for a mint. Without it, 5 XLM.
- `PASS_NFT_MAX_ATTEMPTS`: how many transactions one request may ever reserve, 1 to 3. Without it, 3. The launcher of a Testnet journey sets 1 (`testnet-settings.mjs`).

The other settings of the feature (the switch, the challenge key, the artwork and its hash) do not come from this tool.

Three things to know first:

- No script in this copy starts the app against a real ledger. `scripts/pass-nft/local.sh` removes every `PASS_NFT_` name from the environment, and the rig then writes the settings of the stand-in ledger. How the server gets the settings above has to be agreed and reviewed separately.
- One admission can have one request on a real ledger, for ever, local and Testnet together. A guest whose stub was saved in a local rehearsal cannot be used on Testnet in the same database.
- `recipient.key` is the test wallet that receives the token. `fund` creates its account with 1 XLM. By the code a mint does not need that: the server refuses a contract's address and an account that its own single key does not fully control, and takes a wallet that has no account on the ledger yet (`accountControl` in `server/src/lib/tickets/nft/ledger-rpc.ts`, and its use in `mint.ts`). The contract's `mint` asks the recipient for nothing. A mint to a wallet without an account has not been seen on a network. `recipient.key` signs only the app's proof-of-control challenge.

## What becomes public, for ever or until the test network is reset

- the program's code and its hash;
- the collection's name and symbol and the base URI;
- the bank's, the issuer's and the recipient's addresses and the contract's address, and that they belong together: one transaction of the bank names both accounts and their balances, and so the budget;
- the token number and that this address received it;
- the times, fees and hashes of all five transactions.

No name, email, ticket or entry code is in any of them. The operators of the RPC and of Friendbot also see the internet address the requests come from.

## When to stop

Stop, submit nothing more and tell the lead when:

- a command prints `OUTCOME UNKNOWN` (exit code 3). Run `status --reconcile` until it is resolved. If the RPC has forgotten the ledgers in question (`rpc_history_too_short`), another RPC of the same network that still has them can be given;
- `deploy` prints a line with `DIFFERENT`. The contract is not the planned one. Do not mint;
- `fund` prints a line with `DIFFERENT` (`read_back_differs`, exit code 1). An account does not hold what was planned, or the issuer has another signer. The transaction and the difference are both recorded, and `upload` and `deploy` are refused from then on (`funding_differs`);
- `upload` says `accounts_changed`. Somebody paid into one of the two accounts, or something else changed it. Nothing is reserved and the step is not used up; do not try it again without a decision by the owner;
- `upload` or `deploy` says `fee_budget`. The fees counted so far and this one could be above the budget. Nothing is reserved;
- a command says `rpc_protocol`. The network is not on protocol 30. Nothing else was read, and nothing was reserved or sent;
- `fund` stops with `funding_not_sent`. The bank account did not appear, or its transaction could not be prepared. Nothing was signed, the step is used up, and nothing more is sent from the state directory;
- a transaction failed on the ledger (`transaction_failed`, a fee was charged) or can never land any more (`transaction_expired`, no fee was charged). The step is used up, and nothing more is sent from the state directory. Find out why, read-only, and report it. A repeat is a new decision by the owner, not a command;
- a fee is above the ceiling, or a simulation is refused;
- the RPC reports another network, or the program file is not the recorded one;
- the tool says `unexpected`. That is a mistake in the tool.

Special cases:

- **Friendbot gave no answer or refused.** Its answer is never an outcome: `fund` reads the bank's account, 12 times and 5 seconds apart, and goes on as soon as it exists. If it does not appear, the step ends as failed (`funding_not_sent`), with nothing signed or sent. Should the account appear later, nobody can use it, because the bank's key is gone. That directory is spent and nothing more is sent from it. Whether and how to go on is a new decision by the owner, not a command.
- **Refused with `issuer_key` after a line that begins with `Reserved`.** The key file is opened only after the reservation is on the disk, so a wrong key file uses the step up although nothing was signed. Run `status --reconcile`, which needs no key file; after its latest valid time the reservation is recorded as expired, and nothing more is sent from the state directory.
- **`fund` succeeded and its two accounts were not read back** (the ledger could not be read, or the run ended). `upload` and `deploy` say `funding_not_read_back`. Run `status --reconcile`. When it records both as planned, `upload` can follow; when it finds a difference it stops with `read_back_differs`, and nothing follows.
- **The program was stopped by force.** The file `lock` stays in the state directory, and `fund`, `upload`, `deploy` and `status --reconcile` are refused (`locked`). A person removes the file by hand, and only after seeing that no process of the setup runs. Then run `status --reconcile`.
- **The program is on the ledger already, and its upload is not recorded here.** A program is found by its hash, so anybody's upload of the same file has this effect. `upload` then refuses (`already_uploaded`), and `deploy` refuses because no upload is recorded (`out_of_order`), so this state directory can create no contract there. `preflight` prints "Program: already on the ledger" and does not count it as a problem, and its line about the record can still name `upload` as the next submission, because the record alone does not show it. If it does so before anything was submitted, submit nothing and report it. The one way past it has to be asked for by its own word: `upload --again-if-there` prints that the program is there already and uploads the same file once more from this account, reserved, bounded, recorded and read back exactly as a first upload, so that `deploy` can follow. By the ledger's own source such an upload succeeds and writes nothing: its simulation names the program's key as one to read, and the fee is charged. The tool asks nowhere that something was written. Without the word nothing has changed, and the launcher `setup-contact.mjs` does not write it. In the same way `fund` refuses when the issuer account or the recipient's exists already (`issuer_exists`, `recipient_exists`), and then nothing can follow.
- **A recorded action is not in the tool's own form, not in the one order, or follows one that did not succeed.** Every command then refuses the whole state file (`state_unreadable`), and a person has to reconcile by hand and read-only, on Testnet under the same approval, by looking up the bank's, the issuer's and the recipient's account and every hash in the file and in the printed output of earlier runs, before anything else is sent from that issuer.
- **The state file was written by an earlier version of this tool.** That version allowed a limit of up to 6, which was also the default, and the same step more than once. A state file with a limit of 4 to 6, or with a repeated step, is now refused whole (`state_unreadable`) by every command that reads one, `status`, `status --reconcile` and `verify` included. So a transaction that is still open in it cannot be reconciled with this tool. For recovery a person reads the state file itself, read-only, and the tool signs nothing. The file holds the public addresses of the issuer and the recipient, and the hash of each `upload` and `deploy`; for the `fund` of that version the issuer account is what shows the outcome. That the account exists establishes the outcome of that funding step and never that Friendbot made it: anybody can create an account. The person looks these up with the ledger's own lookups, on Testnet under the same approval. The tool gives no command for it.
- **The state file holds the earlier form of `fund`.** Before there was a bank, `fund` asked Friendbot for the issuer account itself and recorded no transaction bytes, no bank and no budget. Such a record is not in the tool's form any more, so the whole file is refused (`state_unreadable`) by every command that reads one, whatever follows the `fund` in it. Its issuer holds what Friendbot gave it, which no budget bounds. For recovery the same holds as for the case before this one.
- **A recorded action and its transaction bytes disagree.** An action is believed only through the bytes recorded with it, so the whole file is refused in the same way when they are not the planned transaction with the recorded hash, fee and times: for `upload` and `deploy` from this issuer, for `fund` from the recorded bank, with exactly the two accounts and the balances that follow from the recorded budget. A `fund` without bytes is one that stopped before its transaction was written down. It is accepted only as open or failed, it is in no ledger, and Friendbot is never asked for a second time.
- **A read-back entry is damaged.** The whole file is refused as well, so that `status` cannot print "as planned" and `status --reconcile` cannot leave out a read-back because of it. For the two accounts of `fund` the word has to follow from the numbers recorded beside it, and an `upload` recorded after a `fund` without a read-back as planned is refused too. The same goes for a charged fee that is no whole number from 0 to the transaction's maximum.
- **What the form checks cannot see.** The word that records an action's outcome is not in its bytes. Every action before the last one has to say "succeeded", or the whole file is refused; the word of the last action is believed. A state file in which a person changed that word from "reserved" to "expired" by hand is accepted, and the transaction is then no longer looked up, although it could still land. An open `fund` from which a person took out the transaction's fields looks like one that stopped before they were written, and is recorded as failed without a look at the ledger. One in which it was changed from "failed" to "succeeded" is accepted too, and the next step is then stopped only by what the ledger holds. An action that was taken out leaves no gap when it was the last one, and its step can then be sent again. For `deploy`, a second creation is stopped by the tool itself, before anything is sent: by its record of a success (`already_done`), or, when that record was rolled back, by what the tool finds at the fixed address when it looks before it submits (`contract_exists`). That look is one reading of one node at one moment. It is not the ledger refusing. A creation that failed or expired made no contract of its own, which does not guarantee that the address is vacant; where the tool finds nothing there, what refuses a second attempt from the same state directory is the tool's record (the step is used up). For `upload` another submission costs a fee only if it is included in a ledger, and the tool sends one only while it does not find the program on the ledger when it looks before it submits; when it finds it, `upload` refuses (`already_uploaded`), unless it was given `--again-if-there`. A well-formed read-back entry that says "read" when nothing was read is believed in the same way, and so is a charged fee that a person made smaller. The state file is private to its owner and is not a record against a person who can edit it.
- **The state directory was lost.** This tool cannot go on: its copy of the issuer key and its record of the submissions are gone. Whether there is another attempt is a new decision by the owner, not a command. **That does not end the right to mint.** The server holds a copy of the issuer's secret for as long as it is configured, and any other copy is as good. What was already submitted still counts against the approval.

Whoever has any copy of the issuer key can mint every number that is not issued yet, to any address, for as long as the contract exists. The contract cannot stop a leaked key (only the signers of the issuer's own account could still be changed): it has no owner functions, cannot be given another issuer, and cannot be upgraded. So know where every copy is, and take the one in the server's settings out when the demonstration is over. That stops the server; it does not revoke the key.

Keep the state directory until the demonstration is over. Afterwards the keys in it still control the issuer account and the test token.

## The ten conditions of the design, section 10

For one token on a throwaway Testnet deployment. "Met by" means that the code is there; it has never been run against a network.

| | Condition | Answer |
| --- | --- | --- |
| 1 | Reservations and history that survive a database restore | **Not needed for one token because** there is one request and one number, and the contract itself refuses that number a second time. It holds only while the server's database is neither restored nor emptied during the demonstration. If it is, stop. The tool's own submissions are recorded outside the database, in the state directory |
| 2 | Deployment generation and continuity checkpoint | **Not met. Not needed for one token because** the evidence is read from the ledger on the same day with `verify`. After a reset of Testnet the app could go on showing the token as saved, so nothing may be claimed from its screens later |
| 3 | Old deployments' attempts, paying for restoration, releasing the issuer's turn | **Not needed for one token because** the issuer and the deployment are new, so there are no old attempts, and nothing is meant to live long enough to be archived. The tool's own open transactions are resolved by `status --reconcile`; a server request that nothing can resolve ends the demonstration |
| 4 | Watching and renewing storage time, and who pays | **Not needed for one token because** the deployment may be archived after the demonstration. `upload` and `preflight` print the ledger until which the program and the contract live. Check that it is later than the demonstration. Nobody renews or pays afterwards |
| 5 | A public address for metadata and picture, decided and approved | **Not met.** The owner has to decide it before `keys`, because `keys` fixes it. An address that can never serve anything (a host under `.invalid`) is possible, but then the token never has a picture in any wallet; that too is a decision |
| 6 | Database capacity reserved for the sweep | **Not needed for one token because** one guest makes one request while no door is open. Do not run it beside an event |
| 7 | Fee and rent ceiling, and a balance check before each reservation | **Met by** `fund`, which gives the issuer the budget and no more, so the ledger holds the ceiling for all its transactions together, the mints included; and by `upload` and `deploy`: the ceiling for each transaction, the balance above the locked minimum compared with the fee before reserving, the sum of the fees compared with the budget, and the limit on submissions. **For the mint only in part:** the server has its ceiling but no balance check of its own, so read the balance with `preflight` before the guest's request |
| 8 | First run of SDK 14.6.1 against the network's protocol, read-only first | **Met by** `preflight`, once it has been run and read. Until then not met |
| 9 | The deployment's inputs read back before any mint | **Met by** `deploy`, which compares issuer, name, symbol, stored base URI and the issuer's signers, and prints the settings only if all are equal; and by `verify 1` after the mint for `token_uri` |
| 10 | The identity of what is deployed | **Met by** three checks against `build-record.json`: the file before use, the program's bytes on the ledger hashed again, and the program hash that the contract itself runs. The record names the toolchain. That another machine builds the same bytes has not been tried |

## What only a run can show

- that this SDK understands the network's current protocol, and what the upload and the creation really cost;
- that a real answer about a landed transaction carries its result as the SDK's types say, with the fee after any refund. If the fee cannot be read, the maximum is counted;
- that a real simulation of the creation returns exactly one authorization, of the kind and content that `inspect` accepts. If it differs, the tool refuses with `not_the_planned_transaction` and sends nothing;
- that a real second upload of a program is answered as the fake server answers it: the key only read, nothing written, a smaller fee, and success. That was read in the ledger's source and has not been seen on a network;
- that a real RPC answers a question about a transaction hash of zeros with "not found" and its ledger times, and names its oldest ledger's close time, as the SDK's types say;
- that a simulation works for an issuer that does not exist yet. If not, the first `preflight` says that the upload could not be simulated, and the figure comes after `fund`;
- how Friendbot words its answers, and that it still answers a `GET`. The tool relies only on the bank's account;
- that the bank account is there within the minute that `fund` waits for it, and that the network takes the bank's transaction at the base fee and with 1 XLM as an account's minimum. If it does not, the step fails or expires and is used up.
