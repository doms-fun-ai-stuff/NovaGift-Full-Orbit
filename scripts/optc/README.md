# USDC funding: the walkthrough, the runner's gate and the private evidence tools

## Hands-on walkthrough

Use an unused, assigned rig offset and a fresh private browser window. `RIG_PORT_OFFSET` must be set in the environment and must not be 0. The command needs the local rig prerequisites, tmux, Linux `ss`, readable `/proc` process information and an existing local Postgres image. The demo checks the ports before starting. The demo, exporter and wallet control take one proof that the copy at an offset is this checkout's: this checkout's own mark on the database container and on its volume (`com.novagift.rig.checkout`, which the rig sets when it creates them), the container publishing the offset's own database port, this checkout's run file, and listener processes that descend from that run. A container or volume without the mark proves nothing, whoever made it, so use a fresh offset if an older one lacks it. From the repository root, with `OFFSET` set to that copy's offset, run

```sh
RIG_PORT_OFFSET="${OFFSET:?}" node scripts/optc/demo.mjs
```

Open the printed loopback address and connect the simulated dev wallet. Only a new dev wallet requests initial funding. The demo simulator gives every account it creates through its local faucet an authorized line with 250 simulated USDC alongside its XLM. Reopening an old wallet does not refill it.

Create a QR event with two 3 XLM tickets and choose USDC on Stellar. At the demo price of 0.2 USDC per XLM, the first approval buys 6 XLM for an estimated 1.2 USDC. The demo prints its quote lifetime, normally 90 seconds. Set `STUDIO_USDC_QUOTE_SECONDS` to override it with 10 to 300 seconds; under 10 a quote is over before a person can approve it, so the demo and the rig refuse less. The product default remains 30 seconds. The header ticker is a separate reference. The event still needs funding. Choose **Finish later** to try resuming in the same window, or **Fund event** to approve the separate XLM payment. Each included transaction costs 100 stroops, even a failed payment. Activation becomes available after verification.

Stop just that simulation with

```sh
RIG_PORT_OFFSET="${OFFSET:?}" npm run rig:down -- --mode sim
```

This demo sets the simulated market rate and restores its default depth. Keep it separate from evidence runs. `npm run demo` has the walkthrough's extra grant without its prompts. Any other simulation with `RIG_STUDIO_USDC_FUNDING=1` has neither. Every simulation closes an empty ledger every five seconds (`RIG_SIM_IDLE_CLOSES=0` turns that off). An unanswered approval needs ledger evidence after its time limit: a ledger that closed later. Moving the business clock alone cannot resolve it.

## The journeys' runner

```sh
RIG_PORT_OFFSET="${OFFSET:?}" npm run test:usdc -- --claim   # only says whose the offset is
RIG_PORT_OFFSET="${OFFSET:?}" npm run test:usdc              # every journey beside the runner, or the ones named
```

The runner (`tests/rig/usdc/run.mjs`) wipes and restarts the rig of its offset for each journey, so it first proves the offset. It refuses, exit 2, and touches nothing when `RIG_PORT_OFFSET` is unset or 0, and when the offset is neither free nor this checkout's own by the proof above. After each journey it runs the money check as `node scripts/rig/ledger-check.mjs --mode sim --settings rig --json` at that offset and keeps the report (`ledger-check-<journey>.json` in the evidence folder) only when it is the JSON that run wrote: text, an earlier run's report or one that disagrees with the check's exit code counts as a failed money check. The journeys themselves are `tests/rig/usdc/<name>.spec.ts`; while there are none the runner says so and starts nothing.

## Assumptions to probe

- The simulation uses a shared network passphrase. Check the launcher, exact offset, paired database and file, simulator identity and issuer together. A passphrase alone cannot identify this rig.
- A path request need not close a ledger. Counters are cumulative by endpoint. Only Studio strict receive and payout strict send may run on this isolated copy. Checkpoint both counters, their reset generation, per-hash submissions and every participant's balance at both boundaries. No reset, overlapping case, account setup or other traffic within an interval.
- A payment may land while another tab is reading the account. Close the first tab before recording its direct payment. Check that a quote and a deposit preparation find the receipt with zero price requests (`recorded: 1`), and that it is credited once. The reservation reads the owner's history in pages of 200 and carries on from its cursor at the next request. While that reading is unfinished a quote is refused with `history_incomplete` and no price is requested.
- Recheck each approval after the wallet answers. A repeat must preserve the original hash and time limit. Try an edit that keeps the total constant, event closure and a reply 150 ms after expiry. The simulator accepts the whole maximum second, so the server ends a conversion's time limit a whole second before its quote ends. A submission already in flight still needs reconciliation by hash. A lookup miss proves expiry only after a later ledger close or a verified competing transaction.
- The simulator closes one ledger per included transaction, and an empty one every five seconds, which adds no header to the ledger file. Check headers, decoded body, operation records, result, fee and balance changes independently. Try removing a transaction or operation, changing a destination, substituting the cap for the debit, and repeating a conversion.
- A new event can have prior verified deposits. It starts in draft with no claims or conversions. The database overwrites ACTIVE on early close. Observe it while live. A lost response, reload, repeated claim or abandoned approval must never invent a second receipt.
- A swap's or payment's `result` is the ledger's own name (the XDR result, `over-sendmax`). The server stores Horizon's name for a failed conversion (`op_over_source_max`); the exporter compares that one with the ledger record.
- Reverse uses the offset's provisioned synthetic rehearsal wallet. Check the trustline, reserve, quote identity, explicit cap and settlement. Compare database row versions before and after, including updates that keep every row count the same. Never retry a submission on a lost response.

## Runner handoff

`npm run test:usdc:cases` (`tests/rig/usdc/cases/run.mjs`) is such a runner: it plays the kit's 20 cases through the screens, each on its own wiped rig, and does all of the following by itself. The kit (`$KIT`, `OPTC_KIT`) is the project owner's own list of expected results and is not in this repository, so this command stops without it. `npm run test:usdc` and `npm run test:usdc:cases -- --flow 3` run without the kit.

Launch the copy with `RIG_USDC_PAYOUTS=0`: the exporter reads gifts paid in XLM only and refuses a case in which a guest took USDC. Use the same running simulation, offset, database, ledger and build through the final export. Set `RUN` to a fresh private directory outside the checkout. Reserve that directory for case folders and the export files. Keep separate runs in separate directories. Record any dirty diff identity privately alongside the tested revision.

```sh
export RIG_PORT_OFFSET="${OFFSET:?}"
umask 077
mkdir -p "${RUN:?}"
```

For each event case, create `$RUN/$ID/fixture.json` after setup, with exactly these fields. Finish any prior deposit and its verification first. The event should still be a draft.

| Field | Runner value |
| --- | --- |
| `case` | Exact case ID matching the folder |
| `build` | Tested hex Git revision, preferably full HEAD |
| `rigOffset` | Numeric offset |
| `networkPassphrase` | Actual simulator passphrase from its health response |
| `identities` | Distinct public keys for `host`, `distribution`, `issuer` and each guest involved. Use `maya` for ticket 1, then `guest-2` through `guest-200`. Include a planned saved guest even when the account does not exist yet. |
| `projectId`, `eventId`, `memo` | Actual Project and QrEvent IDs and the event's exact deposit memo |
| `tickets` | Map of decimal ticket number strings to internal `QrCode.id` strings for all paid, pending or saved tickets. Omit until the tickets exist. If generated later, add this map before use, preserving everything the opening helper wrote. Never use a printable code, token, email or claim link. |
| `opening` | Let `--open` capture this. If supplied by the runner, include numeric `ledger` (the newest ledger it saw, empty ones included) and `host.xlm`, `host.usdc` and `distribution.xlm` as decimal strings for the balances. The helper verifies them before adding the other observations. |

```sh
node scripts/optc/export-evidence.mjs "$RUN" --open "$ID"
# Only for an immediate retry of the same approval, before retrying
node scripts/optc/export-evidence.mjs "$RUN" --declined "$ID"
# Run the journey. If closing early, after saving and while still ACTIVE, run once
node scripts/optc/export-evidence.mjs "$RUN" --active "$ID"
# After the final observation, before any further setup or clock changes: write browser.json (below), then
node scripts/optc/export-evidence.mjs "$RUN" --close "$ID"
# After the export and the money check, right before the rig is wiped
node scripts/optc/export-evidence.mjs "$RUN" --after "$ID"
```

The opening helper updates `fixture.json` in place. It captures the ledger sequence, balances, both path counters, business time, spendable XLM in stroops and current database state. A checkpoint is numbered by the newest ledger that holds a transaction. A supplied opening is usable only when no transaction landed after the ledger it names. An empty close does not change the ledger file; if the simulator renews its reservation of ledger numbers during a checkpoint the exporter takes a fresh reading, up to three readings in total. A guest without an account has a null opening balance. The active helper is needed for events that will end. Use it **after saving the spot and before ending the event**. It records the live activation and pass binding in `active.json`. The scheduler clears that binding on expiry. The closing helper records the final observations in `closing.json` and checks the trace. These helpers only read the rig.

Expired, unused approvals need no intermediate checkpoint. A conversion's hash, sequence and time limit stay on its reservation row (`EventDepositAttempt`, kind CONVERSION), and a deposit that was released and proven over keeps its own row, EXPIRED and still linked to the conversion. For a retry that could **reuse the same hash**, append `declined-swap` or `declined-deposit` and run `--declined` while the approval is still pending, before resuming. This records one `declined.json` per case. The exporter checks that the transaction was unused at this checkpoint and any later application has its own submission milestone. The wallet refusal itself is a screen observation. Record `ready` when the converted balance is confirmed, before any payment following that conversion.

Append one JSON object per observed milestone to `milestones.jsonl`. Use only `t` (wall-clock epoch milliseconds or ISO timestamp), `name` (contract milestone) and `seen` (`screen` or `api`). Preserve order. Record each actual submission. Do not add reply or read milestones that never happened. A completed event payment with no reply is still an observed case. For an interrupted case that cannot be read, write a case-local `blocked.json` with one `reason` from `setup`, `runner-interrupted`, `missing-feature`, `pending`, `unavailable` or `journey-failed`. Never copy raw errors into evidence.

`--after` is the last look. It exports the case again, which must give what the close gave, and refuses when the ledger has anything new since then: one more transaction of anybody, or one more submission of a known one. It also reads the balances, the price counters, the event's money, the host's bell, the row versions of `wallet-only` and every row whose transaction is on the ledger once more, and each must be what it was at the close. Only the clock may have been set back and a saved ticket may have run out since. It writes `after.json`. Wait at least ten seconds after the close, so that the payout worker has run several more times. It is for a rig that belongs to this one case; it works for `wallet-only` too.

## What the pages showed and sent: `browser.json`

The exporter cannot see a page. For every event case the runner writes what the pages showed and sent into `$RUN/$ID/browser.json`, once, before `--close`; without it the case is refused. For the kit's cases `tests/rig/usdc/support/seen.ts` does this. The file holds full addresses, hashes and the event's memo, so it stays private, like the rest of the folder. It is part of the closing fingerprint: a file that is changed after the close blocks the case. No part may be missing and none may be added.

| Part | What the runner writes | What the exporter compares it with (`browser.mjs`) |
| --- | --- | --- |
| `schema` | 1 | |
| `event` | the number of gifts and the XLM of each, as typed in the wizard | the stored event and its tickets |
| `clock` | each move of the copy's clock: the machine's time and the new offset | the offset the exporter reads itself at every checkpoint of the case (the opening, `--active`, `--declined`, the close). A move lies between two of them. The times of a refund, of a saved ticket's use and of an `expired` milestone are worked out with it |
| `quotes` | the five figures of every quote on a page | the stored quote; every stored quote must have been on a page |
| `wallet` | every request in the wallet's window: what it says, the hash of the transaction the page was handed, and the answer | the terms of the reservation row, which are proven against the transaction's hash. Every reservation row of the event needs its request here, and one that still waits at the end must have been declined last |
| `asked` | how often the window opened, by kind | the number of requests that were read |
| `handed` | how often the pages sent each transaction to the ledger | the ledger's own count of submissions, exactly, and after each milestone as many as the trace has submissions by then |
| `receipts` | every receipt: whose page, the whole hash, the amounts, the fee, the shortened address | the transaction on the ledger; every conversion and every gift needs its receipt. Two genuine notices of a deposit ("already recorded") name its whole hash and no amount: they are looked up by that hash among the event's verified deposits |
| `eventPage` | the event's page at the end: deposits, payouts, refund, the five figures of the budget. `null` only when another account looks at it | the ledger, the payout jobs and the event's own figures |
| `thanks` | each thank-you a guest's page sent and each message the host opened, with its times and the answer, never its words; how often all messages were marked as read | the stored times. A message counts as read only when the host opened that very message, after it was sent |
| `network` | for each milestone, what the organizer's pages asked of the server since the one before. A request about another project is written as `/projects/<other>` and stands for nothing of this case | the milestones that rest on a page alone, see below |

A milestone that only a page shows needs the request that belongs to it, and `provenance.json` prints those requests with their status under `pages.network`:

| Milestone | What the network must show |
| --- | --- |
| `blocked-issuer`, `blocked-fee`, `no-route` | the request for a quote, refused with that very error |
| `account-changed` | the event refused to the other account (403), and its wallet asked for nothing |
| `declined-swap`, `declined-deposit` | a request in the wallet's window that was read and declined, and nothing sent |
| `resume`, `expired` after a quote | the page's own reading of the event's funding, answered, and nothing sent |
| `expired` after a saved ticket | the page's own reading of the project and of its saved tickets, answered, and nothing sent |
| `active` | exactly as many answered requests to activate as the row has activations |

The other steps marked `screen` (such as `checking-swap`) are printed with their requests as well, also when there were none.

## The raw records of a case

Before it wipes the rig, `npm run test:usdc:cases` writes `raw-records.json` into each case folder (`tests/rig/usdc/support/records.mjs`, mode 600), so that a row can be checked later without the exporter and without the rig. It is a second reading: it uses none of `scripts/optc`, compares nothing and works nothing out. It holds

- every transaction of the simulated ledger, as its file has them: ledger, time, hash, success, source, sequence, fees, memo, time limits, the operation with its amounts, assets and accounts, and how often each was handed over (`submitted`). Those since the opening are `transactions`, the earlier ones `transactionsOfTheSetup`. What was handed over and is on no ledger stands under `submittedButOnNoLedger`;
- every account of the ledger with its XLM, USDC and sequence number at the opening and at the end, and the name the case gives it. The opening was read at the opening, into `raw-opening.json`;
- the event's rows as the database holds them (`stored`): project, event with its own figures, conversions, quote replies, reservations, deposits, tickets, saved spots, payouts, refunds, thank-yous and all alerts of the host, each with all its times; and how many rows each of these tables has on the whole copy. `wallet-only` has no event: `stored` is `null`.

Signed and unsigned bytes, signatures, keys, ticket codes, addresses of people and all words are left out. The file names every column that is not in it (`leftOut`), and a test holds that list against the schema. It still has public addresses and the event's memo, so it stays private. A case without this file ends the run with exit 1.

## Where each field of a row comes from

No figure of a row is read from a page. The pages' figures are compared with the records (`browser.json`, above) and are not in the row. "Set by the script" means that the runner or the exporter chose the word or the number: the owner's checker cannot see that.

| Field of `observed.json` | Read from a record | Read from a page | Set or worked out by the script |
| --- | --- | --- | --- |
| `id` | | | the case's name, chosen by the runner |
| `network` | | | always the word `rig`, written only after offset, network name, issuer and ledger file agree |
| `routeReads`, `guestRouteReads` | the simulator's two counters of price requests, by endpoint | | end minus opening. That one endpoint is the organizer's and the other the guests' is the exporter's assumption; a counter names nobody |
| `swapAttempts`, `deposits`, `credits`, `refunds`: which list, and the order | the ledger's transactions between opening and close, in ledger order | | the exporter sorts them by operation, payer and receiver |
| … `tx` | the transaction's hash, computed again from its signed form | | the prefix `tx-` |
| … `feeXlm` | the fee charged, from the ledger's result | | |
| … `from`, `to` | the accounts in the signed transaction | | shown as names. Which account is `host`, `maya` or `guest-2` is what the runner wrote into `fixture.json` |
| … `operation`, `result` | the signed transaction and the ledger's result | | the result's name without its first part (`over-sendmax`) |
| … `assetIn`, `assetOut`, `asset` | the signed transaction | | `USDC@rig` stands for USDC of this copy's issuer |
| … `maxIn`, `exactOut`, `amount` | the signed transaction | | |
| … `spent` | the simulator's own record of the operation; the signed form and the result do not hold it | | must equal the change of the host's balance |
| … `received` | the ledger's result | | 0 when it failed |
| … `memo` | the memo in the signed transaction, compared with the event's | | a deposit's is written as `event-<case>`, a conversion's as `null`. The lists of gifts and refunds have no such field |
| … `ticket` | the payout job that names the transaction, and the ticket it paid | | the ticket's number is the runner's order in `fixture.json` |
| `hostDeltaXlm`, `hostDeltaUsdc`, `distributionDeltaXlm` | the balances on the ledger at the opening and the close | | the difference |
| `activationCount` | the project's status: draft at the opening, active at a later reading | | 0 or 1, never more. It is not a count in the database. The runner's record of the requests must have as many answered activations |
| `replies` | the rows of `EventThankYou` for the event's tickets | | the count. In `wallet-only` it is 0 because no row of any table changed |
| `notifications` | | | the same number as `replies`, once every one of them was found with an alert of its own for the host. It is not a count of its own |
| `unread` | `readAt` of those alerts | | the count of those without |
| `fundedXlm` | the event's deposit rows, each found on the ledger | | their sum, which must equal the event's own figure. Deposits from before the opening count here and not in `deposits` |
| `reservedXlm` | the event's booked and paid sums, and its saved spots | | booked minus paid, plus the spots still held |
| `uncommittedXlm` | | | worked out from the four sums above and the size of the event; the database has no such figure |
| `trace`: which steps, and their order | each step must find its transaction or row, in ledger order, except the steps that only a page shows (`screenOnly` in `provenance.json`) | that the page came to that screen: the script waits for it and then writes the step. `swap` and `deposit` are no screens: they are written when the browser was seen handing the transaction to the ledger | the names are the script's. Two rules are the runner's own: a "Checking" screen counts as a step once it stands for two seconds, and the 200 gifts of `crowd` are one step, `all-paid`. In `wallet-only` there is no page: the wallet script writes its own three steps |

Beside the row, `milestones.jsonl` has two more fields that the script sets: `t` is the time at which the script noted the step, shortly after it happened, not the time of the ledger; `seen` says `screen` for every step of the browser cases, also for `swap` and `deposit`, and `api` in `wallet-only`. The exporter checks the order of the times, that they lie within the case, and for `expired` that the time was over by then.

## Wallet-only control

```sh
node scripts/optc/wallet-reverse.mjs "$RUN" --init
# Provision the synthetic wallet during ordinary isolated fixture setup.
node scripts/optc/wallet-reverse.mjs "$RUN"
```

Initialization uses the rig rehearsal helper to create or reuse the private offset-specific simulation roles. It writes only the public host identity to `$RUN/reverse-host.json`. Use `roundTripA` from `simWalletsPath(offset)` for setup. Provision 100 simulated XLM and 250 rig USDC with an authorized line and room for another 10 USDC. Configure the simulator market at 0.2 USDC per XLM during setup. The script never provisions balances, changes prices or uses a faucet. It creates its own `wallet-only` case folder exclusively. Leave a failed or interrupted folder intact. The reverse payment uses a single price read and the server cap function with 50 bps. The before and after proof compares persisted IDs and PostgreSQL row versions, including event, envelope, receipt, deposit, reservation (`EventDepositAttempt`, `EventDepositCursor`), conversion and payout records.

## Batch export and checks

```sh
node scripts/optc/export-evidence.mjs "$RUN"
node "$KIT/verify.mjs" "$RUN/observed.json"
node scripts/rig/ledger-check.mjs --mode sim --settings rig --json
```

The exporter rereads the ledger and database and compares each row against the closing checkpoint. A live final event can also be closed by the batch command. Earlier cases need their own closing checkpoint since the simulator has no historical counter or balance snapshots. Do not reset counters or wipe the rig during a run. Only the current strict-receive organizer and strict-send guest endpoints are distinguished. The counters do not identify a caller. The ledger stores one receipt for identical retransmissions. Repeat the submission milestone for every actual request. The exporter checks the per-hash count and charges the fee once for the included transaction.

The money check prints its lines for people and writes its report to `test-results/ledger-check.json`. Keep that file as the report, never the printed text under a JSON name.

`observed.json` contains actual rows only. `blocked.json` lists gaps by ID and reason. `provenance.json` records submission counts, screen-only observations, what the pages' record gave (`pages`), the digests that tell two cases apart (`identity`) and measurement limits. It also says what each credited deposit funded from (`fundedFrom`): the conversion its reservation is linked to, or no conversion, as for a plain payment or one made outside the app. Each decline also needs the corresponding persisted preparation. Activation is inferred from project state. Exit 0 means complete export, 1 means an error or blocker, and 2 means only unrun cases remain. The independent checker evaluates expectations. A full export can therefore still fail the checker.

## The guests' thank-yous

`replies`, `notifications` and `unread` are counted from the rows of `EventThankYou` for this event's tickets and from the alerts those rows name (`scripts/optc/replies.mjs`, the one place that names the table). The words of a thank-you and the key a guest writes with are never selected. `provenance.json` lists each one by guest alias, ticket number, the transaction that paid it and its two times.

A build without that table has nothing to count. The three figures are then `null` and the provenance says "not observed: this build has no table EventThankYou". They are never 0 for that reason, so the checker does not accept such a row.

A `replied` milestone stands on a row whose guest was paid earlier in the trace, a `read` milestone on an alert the host has opened (`readAt` later than the thank-you). A row or an opened alert that the trace does not mention is refused as well. The opening counts the thank-yous the host's bell shows already (`opening.hostThanks`).

## What the exporter refuses

The exporter reads a conversion from its own row and its deposits from the rows linked to it, and rebuilds every transaction's hash from the row's sequence, time limit, amount and fee. Beyond a record that does not rebuild, it refuses a case whose records do not agree with each other:

- a conversion called COMPLETE without exactly one linked deposit row that is VERIFIED, on the ledger and credited to the project;
- a linked VERIFIED deposit while its conversion says anything but COMPLETE;
- a quote whose expiry is not later than its transaction's time limit;
- a thank-you without a confirmed payout of that very ticket, without that payment among the guest's credits, or without a `THANK_YOU` alert of its own for the host's wallet;
- an alert that says it was read without a time, or with a time not later than the thank-you;
- a host with more thank-yous than at the opening that no row of this event explains;
- an estimate, a tolerance and a maximum that do not agree, where the tolerance is measured against this copy's own setting (`STUDIO_USDC_TOLERANCE_BPS` in its settings file), so that one signed maximum fits one estimate only;
- a quote that did not live as long as this copy's setting says (`STUDIO_USDC_QUOTE_SECONDS`), or that is not for the XLM the event still needed;
- a ledger number, fee, result or time in a conversion or reservation row whose state cannot have it (a failure code on a conversion that succeeded, a fee on a payment that was never sent), or another fee than the ledger's;
- a credited deposit whose reservation is not VERIFIED, and a deposit the app released while a conversion waited for it that names no conversion;
- a time of a quote, a reservation, a conversion, a counted deposit or a payout job that lies before what it follows from (the opening, or its ledger) or after the reading itself;
- a ticket that is held although no spot is saved, and a ticket or a saved spot that names a payment though nobody collected it;
- a payout job that names two amounts, another asset, another claim's key, an error beside its confirmation, or times that do not surround its ledger;
- a payout or a refund that was sent more than once, and any other transaction that was sent another number of times than the page sent it;
- a refund that was sent before the saved ticket it takes back had run out, on the copy's own clock, and a saved ticket that was collected after its time;
- a gift paid after the event's end to anybody but the holder of a saved ticket;
- a milestone from before the opening or after the close, and an `expired` milestone from before the time was over;
- a held gift whose ticket is not reserved, and a quote called expired before its time;
- a conversion called CLOSED while the event still needs its XLM, and a transaction the app released that no window of the wallet asked about;
- an opening whose balance of the host and whose spendable part of it do not belong together;
- a thank-you that is not later than the confirmation of its payment;
- a transaction of the case's host or guests after its close, or one of the case's own sent again;
- a receipt, a quote, a window or a list in `browser.json` that says something else than the records, or a hash that is not complete;
- a public address anywhere in a row or its provenance: both hold names, digests and transaction hashes only.

The runner's own reading of a page (`tests/rig/usdc/support/screens.mjs`) goes by the words a person sees. Where the page also carries a hidden mark (`data-status`), the two must agree: a payout that reads "Not confirmed" and is marked `confirmed` stops the case.

`every-column.test.mjs` changes every filled column of every stored row, and every figure of the pages' record, one at a time in six kinds of case. Each change must refuse the case, apart from a short list with a reason for each entry.

The settings must say the tolerance and the lifetime, so a case with a conversion is exported while the copy runs with USDC funding on. The third compares a time on the ledger with one on the business clock, so it holds on a copy whose clock was never set back.

Limits of what the screens cover. The page names a refund's transaction only beside a link to a public explorer, so on the simulation it shows a refund without its hash: status and amount are compared, and the shortened hash in the list of payouts. And someone who comes back to a deposit that was found meanwhile is told so without a hash: such a deposit is named under `pages.shortHashOnly` in `provenance.json` and is compared by its line in the list of verified deposits. In the kit's cases that is `deposit-restart` only; the exporter does not refuse it elsewhere, because the page can say it truthfully in any case. The exporter compares figures, hashes, addresses and requests. It does not judge the layout or the wording: a person reads `$RUN/$ID/wording.md`.

## Which rows count

`npm run test:usdc:cases` joins a row into the file for the owner's checker only when all of this passed: the journey, the exporter, the money check and `--after`. The event must also have the gifts the case was set up with, and none of its money may have come from outside the app. The provenance must belong to the row: it names the row's digest, the commit and the close it was made from, that close must be the one `--after` looked at, every ticket of the event must be named, the pages' record may not be empty, and the journey must report the same milestones and nothing it could not do. Everything else is listed in `not-joined.json` with its reasons and its row, and the run ends with exit 1. Over all joined rows no transaction, event, project, ticket or rig may appear twice; `results.json` has the count of each kind under `nothingTwice` (`all` and `different` must be equal, `repeated` empty). Tickets are all tickets of each event, also those nobody used (236 in the 20 cases). Transactions are all conversions, deposits, gifts and refunds of the rows, and also the payments an event was set up with before its opening, which `provenance.json` names as `setupDeposits` (`already-funded` and `partial` have one). `provenance.json` names event, project, tickets and rig by digests, so the proof needs no private value.

## What the owner's checker does not check, and where to look instead

`verify.mjs` of the kit reads one file of rows and compares the money, the counts and the trace with what each case expects. It cannot know the following. For each there is evidence elsewhere, and none of it is in `observed.json`.

| Not checked by the kit | Where the evidence is |
| --- | --- |
| Where the rows come from | `results.json` of the private run: the commit, uncommitted files (none), start and duration, one rig for each case. The exporter reads the running rig itself, after proving that the offset is this checkout's. The strongest proof is to run the command again. |
| That the servers were really restarted | `tests/rig/usdc/cases/support/restart.ts`: the process numbers behind the ports before and after must differ. The step stands in the run's log and in `run.json`. |
| How long a quote lives | The rig is started with 30 seconds (`results.json`, `quoteSeconds`). The exporter measures every stored quote against the copy's setting, and its transaction's time limit against the quote's end. |
| How the tickets were set up | `browser.json` has what was typed; the exporter compares the stored event with it; the runner compares the exporter's reading (`provenance.json`, `gifts`) with its own table. |
| Privacy | The case files: a guest's page never shows USDC, the organizer's account or the funding account (`seesNoFunding`), the bell never shows a guest's words, and no request leaves 127.0.0.1. The exporter refuses to write anything that looks like a secret, a link or an address. |
| Who asked | The wallet's window names the account that signs, compared with the host. A thank-you must come from the browser of the guest who was paid. `wallet-switch` needs the server's 403. The two price counters do not know who asked. |
| That the screens are right | `browser.json` against the ledger, as above. The words themselves are in each case's `$RUN/$ID/wording.md`, for a person to read. |

## What this cannot show

- **Made-up records that agree with each other in everything cannot be told from observed ones by comparing them.** These rules make a slip or a careless edit visible. That the run took place rests on the private run folder and on running it again.
- The join compares what the exporter and the runner wrote for each case. It does not protect against somebody who rewrites those files by hand so that they agree, digests included.
- A plain second export compares a case with its close, but not the row versions and counters of the whole copy, because several cases may share a copy there. `--after` does, and `npm run test:usdc:cases` takes no case without it.
- Saved spots after the close: the last look does not read their state and the clock again, so it would not notice a spot that is released too early after `hold` was closed. `raw-records.json` is read after the last look and has the spot, its ticket and its times: look there.
- Times on a copy whose clock was moved: a time from before the move is read with every move of its case in mind, and the use of a saved spot is judged by the payout, not by `redeemedAt`. `raw-records.json` has the stored times as they are, and `browser.json` has each move.
- The last look compares the tickets in the order in which the database returns them. Another order would refuse a genuine case; it cannot let a wrong one pass.
- Not everything a page says is recorded: the note about the issuer, the time limit in the wallet's window and the rate beside a quote are not. The check for USDC on guests' pages and for requests that leave this machine covers the screens and requests the runner looked at, not every one.
- The count in `observed.json` is to be believed only together with the runner's own exit 0, which also asks for every case's raw records.
- Who asked for a price is not known from the counters alone, and a deposit's sender outside the app is known only by its account.

## A wallet for receiving USDC by hand

A guest is offered USDC only for an address that already holds an authorized USDC line of the simulator's issuer. A phone cannot make one: the simulator's Friendbot, which also gives new accounts their USDC, listens on this machine only. For a hand test on a running simulated copy:

```sh
RIG_PORT_OFFSET=<the copy's offset> node scripts/optc/phone-wallet.mjs
```

It creates one account on that copy's simulated ledger, adds the USDC line with one change-trust, prints the public address and keeps no key: the wallet can receive, nobody can send from it. With the address it prints the balances the ledger itself shows for the new account: its XLM, and what its USDC line holds (0 USDC on a plain copy, 250 USDC in `npm run demo` and the walkthrough). The line counts only when the ledger says `is_authorized: true`. Paste the address on the claim page.

It refuses, before a key is made and with nothing created:

- an unset or zero `RIG_PORT_OFFSET`;
- any mode but the simulation, in `--mode` or as `RIG_MODE` in the shell;
- a proxy in the shell: any of `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, their lowercase forms or `NODE_USE_ENV_PROXY`, set to anything;
- a ledger that does not answer as this checkout's simulator on 127.0.0.1 does: `GET /__sim/assets` must say `simulated: true` and USDC of the simulator's own fixed issuer (`SIM_USDC_ISSUER`), `GET /health` must say `role: sim-horizon` and the same issuer, and the root and the health answer must name the simulator's network passphrase. A simulated ledger from before the fixed issuer keeps another issuer and is refused: reset that copy;
- any redirect. Every request (those three, Friendbot, the account, the submission) goes to `http://127.0.0.1:<the copy's simulator port>` and nowhere else, with a time limit, and a redirect fails the request instead of being followed.

**A limit.** The tool does not prove that the simulator at that offset was started by this checkout. Every checkout's simulator answers with the same role, issuer and passphrase, so another checkout's simulator on that port, or a local listener that copies those answers, is accepted. Nothing leaves 127.0.0.1 and no key is kept; the harm is one account on that other simulated ledger. Give the offset of a copy you started.

After the key is made, a Friendbot or a submission that fails, redirects or is refused, and a ledger that does not show the authorized line or cannot be read, end the run without an address. Until Friendbot has created the account, nothing exists. From then on the tool says what is true: an account was created on the simulated ledger (named by its first and last four characters only, so nobody pastes it), it has no confirmed USDC line and no key was kept, so it must not be used; running the tool again makes a fresh one. A submission that got no answer is said as that: the line may or may not have been added.

## Tests

No listener and no database is needed, apart from one test that listens on a port of its own and one that starts the runner far enough to see it refuse.

```sh
npm run test:optc           # the launcher, the exporter, the wallet control and the ownership proof
npm run test:usdc:support   # the runner's gate, its reading of the money report and of the screens, the join, the fixtures
```