# A clean installation, 29 December 2026

We tested the same public export of commit `7091b7db` on two computers. On ours, a program followed the [README](../../README.md#how-to-run) with the differences listed below. On GitHub's, the project's own [workflow](../../.github/workflows/studio.yml) ran. This is the local simulation, not Testnet.

| | Our computer: Linux under Windows (WSL2) | GitHub's computer: Ubuntu 26.04 |
| --- | --- | --- |
| When (UTC), 29 December | installed 07:39, `demo:verify` 07:56, the walk from USDC 08:00 to 08:05 with two stops | 07:36 to 07:55 |
| Node and npm | 20.20.0 and 10.8.2 | 20.20.0 and 10.8.2 |
| Installing the packages | 14 seconds with the README's command and an empty npm cache, then 1 second for `npx prisma generate` | 24 seconds with `npm ci`, npm cache miss |
| `npm run doctor` | 25 pass, 0 warn, 0 fail, 4 skipped | not run on its own |
| The first start, which also makes the database | part of the next line, not timed alone | 14 seconds, part of the next line |
| `npm run demo:verify` | 42 pass, 0 warn, 0 fail, in 1 min 57 s | 42 pass, 0 warn, 0 fail, in 2 min 59 s |
| `npm run demo` after that, with the database there | 5 seconds | - |
| The README's walk [from USDC to the refund](../../README.md#an-event-paid-from-usdc-from-deposit-to-refund), in its own order | every step, by a program that drives a browser | - |
| Then a gift sent by email and collected from the local inbox, its thank-you, a contact, "Run it again" | every step | - |
| `npm run ledger:check` after all of it | 58 pass, 0 warn, 0 fail, difference 0 XLM | - |
| Type check, lint, frontend, server and rig tests | - | every step succeeded: 5,135 frontend tests passed, 3,268 server tests passed and 383 were skipped |

The skipped tests comprised PostgreSQL-dependent tests and three disabled suites. Neither run included the database suites. The workflow now runs them in a step of its own.

**What stopped on the way.** Two lines of our browser program, both faults of the program: it read the wrong part of a page. The app showed the right thing. The walk went on each time. While the event was being paid from USDC, one request was answered with HTTP 429 and `Retry-After: 15`. The funding continued by itself.

**What this does not show.**

- A Mac. Two were tried later that day: see [the README](../../README.md#how-to-run).
- The time to download the PostgreSQL image and the test browser. GitHub's computer fetched the image before the first start. On ours the image was already there, and Chromium was already installed and checked with `--dry-run` only.
- The README's own order and addresses. On our computer `demo:verify` ran before `npm run demo`, the files came from a folder on the same computer, and the copy used other ports, because the computer is shared. Another test's database container started beside it near the end of `demo:verify`.
- A person. A program pressed the buttons.
