# Crowd runs: what they are, and how to work the figures out again

One event with a ticket for each guest, 3 XLM a gift, on the local simulator. Four runs, each from a wiped copy:

| Run | How the event is funded | How the guests come |
|---|---|---|
| `xlm-together` | plain XLM | everybody has opened the ticket and typed the address, then all press Claim at once |
| `xlm-paced` | plain XLM | one guest every eight seconds opens, types and presses |
| `usdc-together` | USDC converted to XLM, then the deposit | as `xlm-together` |
| `usdc-paced` | USDC converted to XLM, then the deposit | as `xlm-paced` |

```bash
RIG_PORT_OFFSET=<offset> npm run test:usdc:crowd -- --guests 200 [run ...]                  # all four, or the ones named
node tests/rig/usdc/crowd/figures.mjs <folder of a run>     # the figures again, from the records alone
```

Nothing but the offset has to be chosen. The records go to `test-results/usdc-crowd` (ignored by git), or to the folder in `CROWD_EVIDENCE`. The runs wipe the copy at that offset. They wait up to half an hour for a quieter machine: at most 6,000 connections in TIME_WAIT (else they stop) and a load of 30 (else it is in the record). They are no part of `npm run test:usdc`: a paced run of 200 guests takes about 27 minutes.

**The folders are private.** They hold public addresses, ticket ids (not the ticket codes), the event's deposit memo and transaction hashes. They hold no keys, signed transactions, ticket codes, links or settings.

## How the guests reach the server

Every guest has a browser context of their own, in eight browsers. All of them reach the app through the copy's own web server, so **the app's server sees one address, 127.0.0.1, for the whole crowd** (`guestAddresses` in `run.json` counts what its log names). That is how a room behind one shared address looks: every limit that counts by address counts all guests together. One value differs from a deployment: the general limit is 1000 requests a minute on a rig and 100 elsewhere (`server/src/middlewares/rate.ts`). `underTheGeneralLimit` in `figures.json` says how many of the guests' requests fell under it.

Every guest does the same in all four runs: opens the link, answers the privacy banner, types the address, waits one second, presses Claim, and stays until the page says that the payment is confirmed. A guest told to wait does as the page says and presses again. In that one second the page asks the server what the wallet can be paid in (`payout options`).

## The files of a run

Times are UTC with milliseconds, all from one machine's clock. The ledger's close times are whole seconds, rounded down, so a payment can appear to settle up to a second before it was submitted. An empty cell means: not seen. Amounts have seven decimals.

Records, written while the run went:

| File | What it holds |
|---|---|
| `run.json` | Commit, uncommitted files, git trees of the product, offset, command, switches, limits with the file each is set in, start and end, the accounts (public), the ledger number before the event was funded (`openingLedger`), the ledger's request counter for the funding and for the crowd, price requests, five used tickets presented again, the organizer's look for a missing payment (`missingPaymentLook`: what the page says word for word, and the server's answer), what else ran on the machine, outcome, money check |
| `guests.csv` | One line for each guest, as the browsers saw it. `opened_at` the link was opened, `ready_at` the address was typed and Claim could be pressed, `asked_at` the first press, `answer_on_screen_at` the receipt appeared, `confirmed_on_screen_at` it said confirmed (these three taken inside the page). `request_sent_at` of the first claim request, `request_answered_at` of the last. `answer` the last HTTP status and code. `told_to_wait` each answer that said wait. `presses` how often Claim was pressed. `page_says_usdc` whether the page named USDC at the end. `problem` what stopped this guest |
| `database.json` | The event's tickets (`claimedAt`: when the claim was accepted) and payouts (`submittedAt`: the signed payment was stored, right before it was sent; `confirmedAt`; `attempts` and `rebuilds`: tried again), and the event's own sums |
| `transactions.json` | Every transaction of the simulated ledger, from its first, without signatures. Those after `openingLedger` belong to the run |
| `submissions.json` | How often each transaction was handed to the ledger, by hash |
| `balances.csv` | Host, paying account (`distribution`), market maker and each guest, before the funding and at the end. Empty before: the account did not exist |
| `guest-requests.csv` | Every request of a guest's page to the app: kind, times, status (0: the page gave the request up, for example when Claim was pressed before the answer came), code and sentence of a refusal, and the limit it was counted under (the answer's RateLimit-Policy, "requests;w=seconds"; claims name none) |
| `app-requests.csv` | Every request in the app server's own log: arrival, who sent it (`guest`, another `browser`, the `runner`), status, how long it took |
| `ledger-requests.csv` | The simulated ledger's count of requests it received, read about once a second. Running totals by sender (`api` and `worker` are the app; `other` is the runner), set to zero when the crowd starts. `worker_submit`: payments handed over |
| `machine.csv` | Every five seconds: load, connections in TIME_WAIT, free memory |
| `money-check.json` | The repository's money check after the run |
| the folder `journey` | What the shared journey code writes: the event's identities and its step times |

Worked out from them by `figures.mjs`:

| File | What it holds |
|---|---|
| `tickets.csv` | One line for each ticket: asked, accepted, submitted, settled or refused, each with its time and its source as above. `payments_on_ledger`, `settled_*` and `transaction` are read from the ledger alone; `times_submitted` from `submissions.json` |
| `requests-by-minute.csv` | Requests the app received and requests the ledger received, by minute of the clock. `app_busiest_second`: the most arrivals in one second of that minute |
| `figures.json` | All figures, and `problems`: what is not as it should be |

The five used tickets, the look for a missing payment and the runner's own checks come after the crowd: `requests-by-minute.csv` holds their requests in its last minutes, the crowd's figures do not.

## What the words mean

- **Accepted**: the database marks the ticket used. **Submitted**: the payment's hash was handed to the ledger. **Settled**: a successful transaction of the paying account in `transactions.json` pays the guest's address. A queued payment is not a settled one.
- **Deferred**: the server told the guest to wait (HTTP 429 or 503). A payment that took long is counted apart, by more than 30 seconds from acceptance to confirmation. **Refused**: the last answer was a refusal and the ticket was not used.
- **Median, 95th percentile, slowest**: by nearest rank. Of 200 values, the 100th, the 190th and the 200th in order.
- **Press until payment confirmed**: from the press to `confirmedAt` in the database, which has milliseconds. The guest's screen shows it at the page's next look.
- **While the crowd was there**: from the first page opened to the last payment confirmed or shown.
- **Unaccounted**: what host, paying account, guests and market gained together, plus all network fees. Zero when every stroop is explained.
