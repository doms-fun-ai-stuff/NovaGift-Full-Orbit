# How NovaGift Studio is checked

Two automatic rehearsals play an event from the first form to the last payment and compare the money with the ledger. Both use throwaway wallets and keep every email on this computer. Neither needs a real mailbox or an AI key.

The version with the new look [ran on Stellar Testnet on 1 January 2027](evidence/TESTNET-RUNS-2027-01-01.md), with automated browsers. It has not met a real wallet extension, real email, a public server or Safari. The other [Testnet runs](evidence/README.md), including those of ticket events and the keepsake, were played with earlier versions. Compared with `7493070e`, git shows no change in this version under `server/`, `prisma/`, `contracts/` and `docker/`, in `package.json` and `package-lock.json`, or in the three claim pages themselves (`BoundGiftPage.tsx`, `ClaimPassPage.tsx` and `QrClaimPage.tsx` in `src/pages/`), but the link **Create a gift of your own** under their receipts now leads to `/create`.

| Command | What it checks | Time |
| --- | --- | --- |
| `npm run demo:verify` | **The local rig in Chromium.** Every real program runs (web app, API, payout worker, reminder scheduler, mail inbox and Postgres) beside a simulated Stellar network. The browser plays three journeys: an event with tickets, gifts to a list, and one gift from Create. Then the money is added up. | About 3 minutes |
| `npm run demo:verify:testnet` | The same journeys with real transactions on Stellar Testnet, waiting in real time until the event ends. | 10 to 15 minutes |
| `npm run qa:studio` | **The router-level rehearsal: the server's rules without a browser.** It calls the server's routes directly, with a temporary database and a simulated ledger. It also tries two claims at the same moment, a payment whose answer is lost and a database that refuses a write. See [each step](#what-the-run-proves). | Our [workflow](../.github/workflows/studio.yml) allows it 20 minutes |
| `npm run qa:studio:testnet` | The same routes on Testnet. | Longer, because it waits for the real network |
| `npm run qa:studio:unit` | That rehearsal's own safety rules, for example that a wrong amount, address or network is refused. | A few seconds |

## Before the first run

You need Node 20.19 or newer (20.20.0 is pinned in `.nvmrc`), npm and a running Docker Engine. pnpm is not needed. We run it on Linux and WSL2; the README says what is known about a Mac.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npx prisma generate
npx playwright install chromium     # once, for the browser
npm run doctor                      # names what is missing; add -- --online for Testnet, Friendbot and the wallets
npm run demo:verify                 # starts the simulated rig, plays the journeys, stops the rig
```

`npm run demo` starts the same rig for a person. For Testnet, run `npm run wallets -- create` and `npm run wallets -- fund` first, then `npm run demo:testnet`. See [docs/RUNNING.md](RUNNING.md#how-to-run) for what each command prints.

## Full local rig: what the browser test proves

**An event with tickets** (`tests/rig/volunteer-night.spec.ts`). In simulation every run has a new host, new guests and new inboxes.

- The host makes Volunteer Night in the New Project wizard. It cannot be activated before it is funded, after a partial deposit, or after a deposit made for another event. The host's browser wallet pays the rest. Studio's funded, paid, reserved and available amounts are checked at each stage.
- The two downloaded QR pictures decode to two different ticket links, and Studio marks both tickets as exported. The host confirms that nobody was given the first one and emails it. The link opens the right event, leaves the ticket active and starts no payment.
- Guest A, on a phone screen, is paid exactly 3 XLM once. A second claim is refused (`code_already_used`).
- Guest B saves a spot, and a third guest cannot take that ticket. After the event one reminder arrives, and only one. B's claim from it creates B's account with exactly 3 XLM, and a refresh shows the receipt. Both links are then refused (`token_used` for the reminder, `already_redeemed` for the confirmation).
- A guest whose new wallet signed its own USDC trustline takes the other event's ticket as USDC: exactly 0.75 in simulation (at least 0.7425 promised), on Testnet at least the promised minimum of Circle's USDC. That event pays exactly 3 XLM.
- Every deposit and payout is read back from Horizon: successful, with the right source, destination, amount and memo. The USDC payout is one path payment of exactly 3 XLM in.

**Gifts to a list** (`tests/rig/standard-gifts.spec.ts`). Three recipients, two from a pasted CSV and one typed in. The host pays, and the emailed links expire soon. Two gifts are claimed, one into a new account. The third expires, and the host takes back the unspent 3 XLM once.

**One gift from Create** (`tests/rig/front-door-gift.spec.ts`).

- The sender opens Welcome at `/` and chooses **Create a gift**. A 5 XLM gift is sent from `/create` with a note, the sender's name and another free design. A double click on **Send gift** makes one project and one payment. The email's subject names the sender. The recipient is a browser window of a phone's size: it shows the design and the note and claims exactly 5 XLM into a new account, once. The sender's project shows the gift paid, with its transaction.
- A second gift of 3 XLM is reloaded while its payment is on Stellar but not yet recorded. It still makes one project and one payment, then expires and is taken back once. Expiry and taking back run only in simulation, where a test clock can pass the expiry, because the shortest expiry on Create is one hour. On Testnet the list journey covers both.
- A locked design is refused by the page and by the server (`403 skin_locked`).

A journey passes only if its test ran and passed on the first try. A skipped test, a retry or an empty report fails the run (`journeyProblem` in `scripts/rig/lib/journeys.mjs`). The API restarts before each journey after the first, and `npm run ledger:check` checks the money at the end. `npm run docker:verify` runs the same journeys and the money check inside the api container.

### Settings and reports

The launcher writes its settings to `.rig/<mode>.env` (mode 0600, gitignored) and passes them to each process. The Testnet signing secrets are the exception, see the table. The names, beyond the usual app settings, are:

| Name | Sim mode | Testnet mode |
| --- | --- | --- |
| `HORIZON_URL`, `VITE_HORIZON_URL` | `http://127.0.0.1:24080` (simulated Horizon) | `https://horizon-testnet.stellar.org` |
| `VITE_FRIENDBOT_URL` | `http://127.0.0.1:24080/friendbot` | `https://friendbot.stellar.org` |
| `DISTRIBUTION_SECRET`, `WEB_AUTH_SERVER_SECRET` | generated into the env file | read from `.rig/wallets.testnet.json` at launch, never written to the env file |
| `API_PROXY_TARGET` | `http://127.0.0.1:24000`: Vite proxies `/api`, `/auth` and `/hooks` there, so the browser uses one origin | same |
| `RESEND_API_KEY`, `RESEND_BASE_URL` | `re_rig_<random>` and `http://127.0.0.1:24025`: every email lands in the local inbox | same |
| `OUTBOX_WORKER_PORT`, `SCHEDULER_PORT`, `MAIL_SINK_PORT`, `SIM_HORIZON_PORT` | 24002, 24003, 24025, 24080 (health endpoints) | same (no simulated Horizon runs) |
| `REMINDER_INTERVAL_MS` | 5000 | 5000 |
| `MAIL_SINK_DIR` | `.rig/mail/sim` | `.rig/mail/testnet` |
| `NOVAGIFT_TEST_CLOCK`, `NOVAGIFT_CLOCK_FILE` | `1` and `.rig/clock.sim` (`npm run rig:clock` moves business time) | not set: real time only |
| `RIG_PORT_OFFSET` (shell only) | shifts every rig port and uses its own container | same |

Reports: `test-results/doctor.json` (`npm run doctor -- --json`), one Playwright report per journey (`test-results/rig-e2e-volunteer-night.json`, `rig-e2e-standard-gifts.json`, `rig-e2e-front-door-gift.json`), on Testnet also `test-results/rig-testnet.json`, the failure files under `test-results/rig/<journey>/` (no automatic screenshots, because they could show ticket codes) and the money check's `test-results/ledger-check.json`. Process logs: `.rig/logs/<mode>/`.

## Router-level rehearsal

After the preparation above, run `npm run qa:studio:unit`, then `npm run qa:studio`, and `npm run qa:studio:testnet` once the local run has passed. Use a fresh terminal without production settings. Two shorter runs look at one subject each:

- `npm run qa:studio -- --only usdc`: a guest with a USDC trustline receives a gift as USDC through a path payment, the cases that fall back to XLM, and the event that still pays the gift's XLM. `npm run qa:studio:testnet -- --only usdc` does it on Testnet with Circle's USDC. On 2026-12-19 the simulated scenarios passed and the Testnet run delivered 6.6496296 USDC for exactly 3 XLM; the hashes are in [docs/evidence/studio-testnet-usdc.json](evidence/studio-testnet-usdc.json).
- `npm run qa:studio -- --only reservation`: the deposit reservation against the ledger's clock. It covers a payment made outside the app, the 15-second pace of looks, Check again, a payment that was prepared and never signed, one that a lagging Horizon does not show, and one that a second browser finds at its first press. It exists in simulation only, where the runner closes the ledgers and moves the network's clock itself.

Each run starts a temporary PostgreSQL 16 on a random loopback port and builds a random schema from the committed migrations (`prisma migrate deploy`), because only they hold the deposit reservation's one-at-a-time indexes and the trigger that settles it with its deposit. When it ends normally it removes the container, or on your own database the schema. No deployment or user accounts are needed. A run stopped by force can leave its database behind. The schema's name starts with `ngqa_`; make sure it is yours before you delete it.

**Without Docker**, create a local PostgreSQL database named `novagift_qa` once, for this use only, with the right to create schemas. Put its address in `NOVAGIFT_QA_DATABASE_URL`, on loopback and without query parameters. The runner ignores the app's usual database address. Keep the password out of chats and commits.

No AI takes part in a run. The harness makes fresh keys, checks the network, source, destination, asset, operation, amount, signature and fee limit, and decides itself whether the run passed. The app has no AI running costs either.

## What the run proves

| Step | Evidence |
| --- | --- |
| Wallet login | A one-run owner signs the application's login challenge. An unauthenticated project request is denied. |
| Studio | A 6 XLM budget rejects three 3 XLM slots and accepts two. The operator's 5 test XLM float opens the shared distribution account (reserve and fees); the event is funded only by deposits carrying its own memo. |
| Deposit reservation | The host's full payments go through `POST /api/qr/projects/:id/deposits/prepare` with the amount due from the funding answer: the returned transaction is checked as the browser checks it (one native payment of the amount due from the owner to the distribution account under the project's memo, a 120 second limit, its hash the reserved one), signed, asked for once more with the same key, and only then submitted. A second window is refused with `funding_in_progress` and no transaction, and so is the same wallet's other project; the first such request for a project costs exactly one read of the ledger, the lookup of the held payment's hash, and the next ones inside 15 seconds cost none, whichever window asks (the runner notes every Horizon read the app makes); 15 seconds on the lookup is made again, and a hash that reads "not found" leaves the reservation `PREPARED` and releases nothing; the same window gets the identical transaction for exactly one read, the lookup of its own hash, and is never told to wait; every refusal of prepare and of Check again carries `serverTime`; recording the deposit settles the reservation at once. The retired `POST /api/wallet/build-xlm-payment` returns 404 with or without a project memo. It reads nothing and returns no transaction. A deliberately odd payment (a partial amount, another event's memo, one whose hash nobody posts) is built by the runner itself, as a wallet outside the app would. The reservation looks at the ledger for one project and wallet at most once in 15 seconds, so a check that looks at the same project again lets 15 seconds pass first: the runner mounts the reservation's router with the network's clock as the server's, moves that clock at once in simulation and really waits on Testnet. In simulation, where the runner closes the ledgers and its network's clock starts seven and a half minutes behind this machine's (a run lets about that much pass on it, and the worker's payouts are stamped by this machine's clock): a valid payment made outside the app is found by the next prepare, recorded once and reported; a second look inside 15 seconds is refused `429 look_throttled` with `Retry-After`, reads nothing and releases nothing although an amount is due, still so 10 seconds on with 5 left, and the look is let through at 15; Check again (`POST /api/qr/projects/:id/deposits/reconcile`) records what it finds and reserves nothing, and tells only the window that prepared a payment its hash; a payment prepared and never signed stays the project's one payment while the newest ledger closed at most 5 seconds past its limit, is over once a ledger closed later than that, and then a new one is released and funds the project; a payment that was sent, whose hash a lagging Horizon reports as not found while the account shows its sequence number used, is not called over when a ledger closes past its limit: no second payment is released, the preparing window is told `payment_expired`, and the payment is recorded once when Horizon has caught up; a payment that landed from one window and was never posted is found by a second window's first prepare inside the limit (one read, its hash): recorded once, answered `nothing_due` with `recorded: 1` and no transaction, and the first window asking again records nothing more. |
| Doorcrasher | Two independent QR images encode the same URL format as Studio's export. The decoder recovers the generated codes. Two concurrent attempts on one code produce one job. A reserved pass blocks the spare code. |
| Save My Spot | A resend rotates the original link. Early redemption fails. The runner moves only the fixture's end time, runs the reminder job twice, and redeems the single reminder. Replays fail. |
| Payouts | The worker pays 3 XLM to an existing guest and creates the second guest account with 3 XLM. In Testnet mode, each transfer needs a successful ledger receipt, a matching transaction hash and the exact recipient balance increase. |
| Email | Five captured requests cover the ticket invitation, the original pass, its replacement, the opening reminder and the gift invite. A simulated rejection must raise an error. A refused Save My Spot email undoes the spot (`502 email_not_sent`, ticket active, nothing reserved) and the same address can try again; a guest whose spot was released and who tries again gets `pass_ended`. A seeded envelope checks pre-funding refusal, signed invite content and sequential duplicate suppression. |
| Failures | In simulation, a PostgreSQL constraint forces each payout insert to fail once. The code or pass remains usable. A simulated transport failure tests reuse of the signed transaction by a new worker. |
| Recipients and tickets | (Simulation, real database.) A Standard send whose `expected` recipients differ from the project's is refused with `recipients_changed` and holds, issues and emails nothing, a stale repeat included; a ticket handout skips an emailed ticket, and an invitation for an exported ticket is refused with `ticket_already_exported`. |
| Final totals | Two claims, 6 XLM recorded as spent, no outstanding jobs and no extra payout. |

The sanitized reports are written to `test-results/studio-simulation.json` and `test-results/studio-testnet.json`. Check the timestamp, exit code and mode. Do not use an old report after an interrupted run. Testnet history can disappear after resets. The transactions are public on Testnet and the disposable signing keys are discarded.

## Limits and next work

- The router-level runner mounts real routers in Express through Supertest. It does not start the full web app, a scheduler or the browser, and renders QR pixel matrices from generated codes. The full local rig covers those parts: the browser test downloads the PNGs from the React export button and the scheduler process sends the reminder. Neither uses a physical camera.
- In the router-level runner a funded distribution wallet is a test fixture and the worker is stepped sequentially. Per-event deposits and the activation gate are exercised by the full local rig's browser test. Two different valid codes arriving together require a separate distribution-account sequence test.
- Capturing the provider request proves rendering and token behavior. It does not verify a receiving inbox, email domain, forwarding, bounces or deliverability. The invite uses a seeded FUNDED envelope and validates its signed short link. Verify the short-link redirect, full gift claim and expiry/refund separately. There is no Soroban deployment in this test.
- A failed Claim Pass email can leave an issued pass needing resend. Add durable email retries before going live. The router-level runner triggers the reminder function directly; the full local rig runs it from the scheduler process, which says nothing about a production scheduler.
- Mainnet stays out of scope. For a manual review, approve one Testnet transaction in Varial (formerly Freighter) or xBull and scan one QR using a phone against a reachable staging origin. Never import test-run keys.

## Short demo

Show the local result, then identify the version used for each Testnet report. Open the transaction links from the README's Testnet evidence and [docs/evidence](evidence/README.md). Point out the operator float, the event deposit, the existing-wallet payment and the new-account payout. Show the duplicate-scan assertion, the reserved slot and the final 6 XLM total. Finish with the five captured email types and the checks still open.

## References

- [Stellar networks and Testnet](https://developers.stellar.org/docs/networks)
- [Horizon accounts](https://developers.stellar.org/docs/data/apis/horizon/api-reference/resources/accounts)
- [Resend send-email response](https://resend.com/docs/api-reference/emails/send-email)
- [Resend test addresses for an optional provider test](https://resend.com/docs/dashboard/emails/send-test-emails)
