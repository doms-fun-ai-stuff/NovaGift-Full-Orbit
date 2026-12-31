# Full Orbit venue rehearsal

Run it from the repository root on Linux or WSL. This suite uses the installed Node 20 dependencies, Prisma client, local Docker image `postgres:16-alpine`, cgroup v2, and installed Playwright Chromium. It does not need a real wallet, a real Horizon URL, a tunnel, a migration on any shared database, or any external funding. Keep evidence, service logs and environment files private.

## Repeating a cohort

Choose new, unused offsets for each run. Keep other worktrees and host activity in mind. Check space with `df -h .`, active listeners with `ss -ltn` and containers with `docker ps -a`. Each run requires more than 2 GiB free to start, plus space for its own database and generated caches. Follow the repository's separate space requirement before building. Offsets below are examples. A used offset or busy listener is a hard stop. Run sequentially for clean timing comparisons.

```bash
bash scripts/rehearsal/venue-check.sh 6111 12 burst
bash scripts/rehearsal/venue-check.sh 6121 30 burst
bash scripts/rehearsal/venue-check.sh 6131 60 burst
bash scripts/rehearsal/venue-check.sh 6141 61 burst
bash scripts/rehearsal/venue-check.sh 6151 100 burst
bash scripts/rehearsal/venue-check.sh 6161 browser
bash scripts/rehearsal/venue-check.sh 6171 failures
bash scripts/rehearsal/venue-check.sh 6181 200 burst
bash scripts/rehearsal/venue-check.sh 6191 200 staggered
bash scripts/rehearsal/venue-check.sh 6201 200 burst --single
bash scripts/rehearsal/venue-check.sh 6211 500 burst
bash scripts/rehearsal/venue-check.sh 6221 1000 burst
```

For the six-run gate repeat the 200 burst and staggered pair three times using six fresh offsets. Each 200 run needs about 18–19 minutes. Use two 100-ticket projects by default or `--single` for the concentrated 200. The guest API driver opens all tickets together or one every four seconds, checks options, sends one claim and reads a receipt. It discards some successful replies and pauses selected clients to model closed screens, lost connections and refreshes. The browser run interrupts real Chromium traffic. The failures run uses server and worker restarts and the simulator's failure controls. These tests never change the clock or lengthen a session.

The organizer test client signs a new local SEP-10 challenge after 14 minutes. To reproduce the expired-session diagnostic append `--no-reauth` to a 200 run. Its final completeness assertion should fail on host 401s even if the ledger is clean. The actual Studio user still needs to authorize a fresh session. Stress runs above 200 intentionally report first-wave refusals without replaying a claim. An exit code of zero there means money and receipts reconcile for accepted guests. Inspect `complete`, `outcomes` and `requests` for coverage.

## Interpreting results

Each runner stops its own isolated processes and database. It keeps the private test volume and evidence in `.rig/venue-<offset>/`. The cohort writes a pre-claim manifest, individual timing rows, 600 ms resource samples and a summary. Browser and failure runs write their own JSON. Request fulfillment is measured at receipt of the HTTP response. Confirmation is the worker's database timestamp. Display time is the first simulated client read with settled status and matching destination and hash. Inspect actual browser assertions separately. Check `p95` for accepted claims even when `complete` is true.

Verify one cohort with `python3 scripts/rehearsal/venue-verify.py .rig/venue-6181`. The packaged evidence ZIP is not part of this repository. With that ZIP, extract it and run `python3 verify.py` from its root. Python 3.9 or later is enough. No network or npm is required for this replay. It checks the saved expectations, receipt and job digests, timing formulas, amounts, per-project balances when available, and ledger totals. The ZIP carries a file checksum manifest. Replay does not submit transactions or query a public ledger.

## Regression checks

```bash
npm run typecheck
node_modules/.bin/tsc --noEmit -p server/tsconfig.json
npm run lint
npm test -- --maxWorkers=2 --minWorkers=1
npm run test:server -- --maxWorkers=2 --minWorkers=1
npm run test:rig
npm run qa:studio:unit
node --test --test-concurrency=2 scripts/rehearsal/*.test.mjs scripts/rehearsal/lib/*.test.mjs
RIG_PORT_OFFSET=6311 node scripts/rehearsal/db-suites.mjs
RIG_PORT_OFFSET=6321 npm run rehearsal:offline -- --only qa-sim,journeys,personas,reliability
```

Use only a fresh, dedicated rehearsal worktree with no credentials, external endpoints or shared environment overrides. The offline regression command resets its own simulator copy and uses tmux. Its local demo traffic settings are separate from the ordinary-limit experiments. The venue launcher explicitly clears the ambient environment and checks the 100-request general allowance. A 5,000 ms simulator delay paces ledger application. The public network may have other latency and provider constraints.
