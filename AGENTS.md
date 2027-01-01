# AGENTS.md: running and checking NovaGift Studio

Use these instructions when working in this repository. For a walkthrough, see [docs/RUNNING.md](docs/RUNNING.md) or the [quick start](README.md#quick-start).

## Rules

- Stellar **Testnet** or the local simulation only. Never use a Mainnet passphrase, Mainnet Horizon, a real wallet, or a real mailbox.
- Never print, log or paste secrets. This includes `.rig/*.env`, `.rig/wallets.testnet.json`, seeds (`S...`), signed XDR, JWTs, mail bodies, gift and event reply keys, the text of a thank-you or database URLs. Report public keys, names and states only.
- Do not run `docker compose` yourself. The rig manages its own database container (at offset zero, `novagift-orbit-db`, label `com.novagift.rig=orbit`), and every Docker task has an npm script (`docker:up`, `docker:down`, `docker:clock`, `docker:ledger`, `docker:verify`) that names its project explicitly. Never stop containers you did not start.
- Do not weaken or delete tests to make them pass. Report failures with the failing step and the log path.
- Some code comments cite internal design notes that are not in this repository: contract notes, numbered rulings, scripts of later gift models, or commits of an earlier design prototype. The code and the documents here are complete without them.

## Setup (once per clone)

Use the [prerequisites](docs/RUNNING.md#prerequisites) and [quick start](README.md#quick-start). Install Chromium for browser checks as described in [Checks](README.md#checks).

## Commands and what success looks like

Review [known limits](docs/known-limits.md) before paying or interpreting a report. Use one `RIG_PORT_OFFSET` throughout a run, including checks, clock changes and shutdown. Follow [Run the checks](docs/RUNNING.md#run-the-checks) for commands, planning times, exit codes and what to record.

| Task | Where to start | Watch for |
| --- | --- | --- |
| Local judging | [One gift](docs/MORE-TO-TRY.md#send-one-gift) and [verification](README.md#checks) | Resolve every doctor FAIL. Review WARN and SKIP separately. Start verification stopped so the runner can restart the API. A skip or pass only on retry fails verification. |
| Interactive work | [Launcher and tmux](docs/RUNNING.md#what-you-will-see) and [switches](docs/RUNNING.md#demo-settings) | Check the launcher output on each restart. Use `/landing` for **Enter NovaGift**, `/create` for **Create** and `/overview` for **Overview**. Wallet gifts and usernames start off. Host funding from USDC is on by default in `npm run demo` and `npm run demo:testnet`. |
| Money checks | [Ledger results](docs/RUNNING.md#run-the-checks) and [payment recovery](docs/RUNNING.md#funding-and-checking-a-payment) | Keep PostgreSQL running. Review unmatched incoming payments even on exit 0. |
| Clock, shutdown and reset | [Stop and reset](docs/RUNNING.md#stop-and-reset) | Simulation clock only. Check the offset before erasing a stopped disposable copy. Use `--db` only for a container you started. |
| Rig and database tests | [Test commands](docs/RUNNING.md#run-the-checks) | Look for `# fail 0` from `npm run test:rig`. Run database suites separately on a disposable nonzero offset. |
| Browser rehearsals | [Judging and rehearsal groups](docs/RUNNING.md#run-every-browser-journey) and [six people](docs/RUNNING.md#rehearse-six-people-over-two-days) | The group runner repeatedly wipes the selected copy. The six-person run keeps history. Read every money result in its private report. |
| Host conversion from USDC | [Walkthrough, offset checks and separate browser suite](docs/RUNNING.md#fund-an-event-from-usdc) | On Stellar Testnet only for this computer's own browser with the throwaway wallet: off with `--real-wallet` or a public origin. The walkthrough and suite are simulation only. Use a fresh disposable offset. The suite repeatedly wipes its copy. Never bypass the container and volume checks. |
| Docker stack | [Docker commands](docs/RUNNING.md#run-it-in-docker) | Use `--sim` for local startup. Reserve the test project for verification, which removes its containers and volumes. |

**Simulation rehearsals.** Use the [exchange and recipient commands](docs/RUNNING.md#rehearse-the-gift-exchange-and-the-double-payment-guard). Set an unused nonzero offset before either command. Without it, both scripts and reset target the main simulation. Keep each `test.fail` in the [exchange spec](tests/rig/rehearsal/first-exchange.spec.ts) until its defect is fixed. Check conditional markers separately from observed results.

For a single spec on a running simulation, use `npx playwright test --config playwright.rehearsal.config.ts <name>.spec`. Check its switches and register new rehearsal specs in the [group plan](scripts/rehearsal/lib/all-journeys-plan.mjs). Use `npm run rig:up -- --tmux --no-reload` and `npm run rig:down` on the same offset if starting and stopping it yourself.

### Testnet (real network, disposable keys)

Use the [Testnet sequence](docs/RUNNING.md#run-against-stellar-testnet-with-disposable-wallets). All Testnet offsets share the disposable wallet file. Check the online doctor and guest B before each verification. Inspect sanitised reports before sharing and explain new files in [the evidence index](docs/evidence/README.md).

Leave `npm run demo:real` to a human. A saved relay can enable real forwarding. Do not set up a relay or use `--real-mail` for these checks. Only the inbox process should receive relay credentials.

## Where things are

| Path | What |
| --- | --- |
| `scripts/rig/up.mjs`, `down.mjs`, `reset.mjs`, `verify.mjs` | Launcher, stop, reset, browser-test runner |
| `scripts/rig/doctor.mjs`, `scripts/rig/lib/checks.mjs` | Doctor and its checks |
| `scripts/rig/wallets.mjs` | Disposable Testnet wallets |
| `scripts/rig/lib/config.mjs` | Ports, names and file locations (one place) |
| `scripts/rig/lib/envfile.mjs` | Generated settings for the rig |
| `scripts/rig/lib/listeners.mjs` | The launcher and doctor check the rig's listening addresses where the kernel exposes them |
| `scripts/rig/sim-horizon.mjs`, `mail-sink.mjs`, `clock.mjs` | Simulated Horizon, local mail inbox, test clock |
| `tests/rig/volunteer-night.spec.ts`, `standard-gifts.spec.ts`, `front-door-gift.spec.ts`, `tests/rig/support/` | The three browser journeys and their helpers (`RIG_SCREENSHOTS=1` makes them write `docs/screenshots/`, sim only). `RIG_WEB_URL`, `RIG_MAIL_URL`, `RIG_HORIZON_URL`, `RIG_CLOCK_FILE` can point the tests at the Docker stack |
| `tests/rig/rehearsal/`, `playwright.rehearsal.config.ts` | The rehearsal specs and their Playwright configuration (no retries, traces, videos or automatic screenshots). See `tests/rig/rehearsal/thanks-kit.ts`, `tests/rig/support/personas.ts` and `scripts/rehearsal/lib/privacy-notice.mjs` |
| `scripts/rehearsal/first-exchange.mjs`, `gift-recipient.mjs`, `beneficiary-audit.mjs`, `payout-hash-preflight.mjs`, `db-suites.mjs` | The exchange and recipient rehearsals, the "who was paid" audit, the check for payout jobs that share a transaction hash, and the database suites. The first four are simulation only |
| `landing.html`, `src/pages/Overview.tsx`, `src/components/layout/`, `src/components/ui/header/WalletPanel.tsx`, `src/components/profile/` | Entrance, Overview, navigation and project search, **My wallet** and **My profile** |
| `src/pages/guide/topics.ts`, `src/pages/guide/Guide.test.tsx` | Guide topics, label checks and destinations |
| `server/src/routes/thanks.ts`, `server/src/lib/event-thanks.ts`, `src/components/thanks/`, `src/hooks/useNotifications.ts` | [Personal and event replies](docs/RUNNING.md#the-private-thank-you-and-the-notifications-bell) and the bell |
| `server/src/jobs/scheduler.ts`, `server/src/jobs/gift-receipts.ts`, `server/src/jobs/outbox.ts`, `server/src/lib/gift-receipt.ts` | [Emailed receipts](docs/RUNNING.md#emailed-receipts) after confirmed payouts. Check `receipts` separately in scheduler health. Compare payment hashes privately if mail repeats. |
| `server/src/routes/auth.ts`, `server/src/lib/signer-policy.ts`, `server/src/lib/identity-ledger.ts` | [Sign-in and stricter username checks](docs/api.md#sign-in-and-public-requests) |
| `scripts/rig/real.mjs`, `scripts/rig/lib/copilot.mjs`, `real-run.mjs`, `guests.mjs` | `npm run demo:real` and its co-pilot |
| `docker-compose.yml`, `docker/`, `scripts/rig/docker.mjs`, `scripts/rig/lib/docker-stack.mjs` | The Docker stack and its npm scripts |
| `.rig/<mode>.env` (`.rig/<mode>-<offset>.env` for a shifted copy) | Generated settings and secrets (0600, gitignored). Never expose the values. See [USDC and Swap settings](docs/RUNNING.md#other-assets) |
| `scripts/rig/with-sim-usdc.mjs` | In simulation, reads the simulator's USDC issuer from `/__sim/assets` before starting the server processes |
| `.rig/logs/<mode>/<process>.log` | Each process's output |
| `test-results/rig/<journey>/` | Playwright's failure files, including nested `<test>/error-context.md` files. Automatic screenshots are off to protect ticket codes. `test-results/rig-e2e-<journey>.json` is each journey's JSON report |
| `.rig/sim-ledger/` | The simulated ledger, one file per database (paired by an id stored on the database), and beside each its `.idle.json` file recording the newest empty ledger's number and close time |
| `scripts/rig/ledger-check.mjs` | The money-balance check |
| `server/src/lib/deposit-attempt.ts`, `server/src/lib/deposit-history.ts`, `src/components/studio/useEventDeposit.ts` | The server reserves one deposit per project and paying wallet before approval. An incomplete history blocks new payments. [Payment recovery](docs/RUNNING.md#funding-and-checking-a-payment) covers decline, reload and a payment arriving after refund. |
| `server/src/routes/standard.ts`, `server/src/routes/bound-gift.ts`, `server/src/routes/verified-names.ts`, `server/src/lib/run-again.ts` | Recipient and design checks, recipient wallet access, usernames and what each new draft carries. |
| `server/src/routes/activity/received.ts`, `src/components/activity/ActivityView.tsx` | [Activity reads](docs/api.md#activity-and-the-bell), including confirmed payouts to the signed-in wallet |
| `server/src/routes/studio-conversions.ts`, `src/components/studio/UsdcConversionPanel.tsx`, `scripts/optc/demo.mjs`, `tests/rig/usdc/run.mjs` | [Conversion requests](docs/api.md#funding-a-qr-event-from-usdc), the two payment steps and their simulation checks |
| `prisma/migrations/` | [Migration order and deployment](docs/RUNNING.md#database-migrations) |

Do not run `tests/e2e/studio.spec.ts` with `playwright.studio.config.ts`. It targets another stack on port 5182. The other `tests/e2e` suites are outside these checks.

## When something fails

1. Run `npm run doctor` for the selected copy and address every FAIL. Regenerate a stale client with `npx prisma generate`. If `sim-ledger` or `reservation` fails, check the database and migrations before considering a reset of a disposable simulation.
2. Look for `FAILED` and the process log path. Keep logs private. If the launcher detects a listener beyond loopback, check `LISTEN_HOST` and `RIG_PUBLIC_ORIGIN`. See [operating precautions](docs/RUNNING.md#before-any-public-demonstration).
3. For browser failures, find the first failed step, the journey report and the nested `<test>/error-context.md`. Report the step and log path only. Neither Playwright configuration takes automatic failure screenshots. The six-person script has its own private failure pictures.
4. For busy ports, follow the [offset instructions](docs/RUNNING.md#start-it) in each terminal before launch.
5. `scripts/rig/fresh-clone.sh <parent-dir>` checks committed HEAD in a fresh clone on shifted ports. Add `--from-working-tree` before the directory for tracked and non-ignored untracked work. It installs dependencies, generates the client, installs Chromium, runs the doctor and verifies the demo, then cleans up its database container and volume.
6. For a private phone demonstration see [Volunteer Night](docs/RUNNING.md#walk-through-volunteer-night-by-hand). Keep `RIG_PUBLIC_ORIGIN` unset otherwise.
7. For stalled expiry checks, see `RIG_SIM_IDLE_CLOSES` under [Demo settings](docs/RUNNING.md#demo-settings).
