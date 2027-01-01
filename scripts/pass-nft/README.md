# Local proofs of "Save as NFT" (NG-PASS-001)

Unless a section below says that it can reach Stellar Testnet, nothing here touches that or any other public network, and
no blockchain is involved at all. The ledger is a stand-in: a small local program (`sim-ledger.mjs`) that behaves like a
ledger, including when one fails.

First runs were made on 27 Dec 2026 on revision 35bce7e (journey: 56 of 57; browser: 3 of 17, the door step failed because
pages in the sandbox believed they were offline). The camera door, the online call and the part "Declined first, back later"
have not been run yet. What this page says about lines, times and order was read from the code.

## What "integrated locally" means here

The server's state machine and the page run against a scripted stand-in, on real PostgreSQL and with real calls to the
door. **No result from this folder is evidence that anything works on Stellar.** What the stand-in cannot show:

- Its transactions are unsigned JSON. The signing code, and the rule that a hash is stored before a signature exists,
  never run.
- It has no account sequence. Two transactions of one issuer can both land, so it would not show a breach of the
  one-at-a-time rule by itself. The scenarios look at the database for that.
- It checks no signer and no kind of wallet.
- It has no fees, no resource limits and no simulation errors.
- It has no contract authorization.
- It archives nothing and by itself remembers everything. Only its `forget` control plays a node with a limited history.
- Its ledgers close once a second by its own clock, and its answers have a format of its own.
- Its fault `apply-then-drop` only queues a transaction before it cuts the connection. The next ledger applies it.
- It names no network. That the server checks which network answers it is therefore never tried here.
- It has none of a real ledger's random nonces. The one in its own transactions only keeps two of them apart.
- It is one server with one consistent state. Two readings can never contradict each other or come from two servers, so
  no race between them shows here.
- A transfer or a stranger's mint made through its controls happens at once, inside the newest ledger. The ledger height
  that two such events share is artificial.
- After `forget` it still answers `DUPLICATE` when a forgotten transaction is sent again. A real node might not know it.
- After `reset` its ledger counter and its clock go on. After a real reset the counter begins again.

The stand-in's issuer address comes from a key that is derived from a public phrase, so anyone can sign for it. **Never
use that key or address on a real network.** The server refuses a real configuration that names it.

## A run

These proofs are the pilot's own and are kept here to be read. `outside.mjs` and `sandbox.sh` start only in the checkout
they were made in: one that is on the pilot's own branch and has no remote. In any other copy of this repository, a
public one included, they stop with one sentence and start nothing. What runs from any copy is in the last two sections
of this page: the keepsake in the ordinary demo, and on Stellar Testnet from one's own computer.

One command from the root of this checkout is a whole run. It starts everything, runs one proof, and stops everything
again.

```bash
node scripts/pass-nft/outside.mjs run paint                        # once, only in a checkout without the tracked picture
node scripts/pass-nft/outside.mjs run journey                      # the server's rules, about 18 minutes
node scripts/pass-nft/outside.mjs run browser                      # what the guest sees, about 5 minutes
node scripts/pass-nft/outside.mjs run browser --clip               # optional: only the short recording
node scripts/pass-nft/outside.mjs run journey --only "two doors"   # those whose name holds the text, whatever its case
```

**The recording is made only after a clean browser run of the same revision:** exit code 0, "19 passed, 0 failed", and
the windows line PASS. The command itself does not check that: `run browser --clip` is accepted on its own, and the
totals "N passed, M failed" do not count the windows line. Whoever runs it holds the condition; in a gate slot both the
runner and the coordinator do.

`--only` works for `browser` too. The names are in the list `SCENARIOS` near the end of `journey.mjs` and in `PARTS` near
the end of `browser.mjs`, each with the seconds we expect. A run accepts only this checkout, on its own branch and without
a remote. Do not start a second run while one goes on: they share the database, the pilot switch and the stand-in.

A run has three parts. The header of each file says what it does and what it may touch.

| Part | File | What it is |
| --- | --- | --- |
| Outside | `outside.mjs` | The only part that is not in the sandbox. It makes, starts and stops this checkout's own database container, writes the settings and the ownership record, and opens the way to the database for the sandbox through one socket file. |
| The sandbox | `sandbox.sh` | What every other process of a run lives in: no network but a loopback of its own, and nothing writable but three result folders of this checkout and a private `/tmp`. |
| Inside | `inside.mjs` | The one program that the sandbox starts. It brings up the rig's servers and the stand-in, runs the proof, and stops them. |

What outside and inside both have to know about whose database it is stands in `record.mjs`.

The servers are new in every run, so an edit in `src/` or `server/` counts from the next run on. The rig's own API has no
background sweep (`PASS_NFT_SWEEP` is 0 there). A scenario that needs one starts a second API with it. That way no sweep
works on a request at a moment a scenario did not choose.

### Ports

All of them are on the sandbox's own loopback. A browser on this machine cannot open them, and what runs on this machine
under the same number is neither seen nor disturbed.

| Port | What |
| --- | --- |
| 33023, 31850, 31852, 31853 | web, API, worker, scheduler |
| 31875, 31930, 33282 | captured mail, simulated Horizon, PostgreSQL |
| 31940 | the stand-in ledger for the NFT |
| 31851, 33024 | a second API and a second web server, only while a proof needs them |

None of them is on this machine. The database container has no network and publishes no port: nothing listens at
127.0.0.1:33282 here (an earlier version of the launcher published it there; such a container is no longer started).

### The tests of the test tools

They need no sandbox, no rig and no database, and the last of them starts the stand-in on a free local port:

```bash
node --test scripts/pass-nft/ownership.test.mjs scripts/pass-nft/support.test.mjs scripts/pass-nft/inside.test.mjs \
  scripts/pass-nft/door.test.mjs scripts/pass-nft/sim-ledger.test.mjs
```

## Before the first run

Nothing is installed or downloaded. When one of these is missing, the run stops with a sentence that names it:

- Node 20.19 or newer is on the `PATH`, and bubblewrap (`bwrap`), which makes the sandbox, is installed.
- `node_modules` is there. It is a private copy in memory, linked in by the lead's script.
- Playwright's browser is installed.
- The PostgreSQL image that `scripts/rig/lib/config.mjs` names is on this machine.
- Nothing of port offset 7850 exists yet: no container and no volume with that number in its name, and no container,
  running or not, that has port 33282. What this checkout did not make, it never adopts. Its own volume does not have
  that number in its name: Docker makes a name up for it, and the ownership record keeps that name.
- At the very first run the three folders that a run may write into hold nothing, or are not there: `.rig`,
  `test-results/pass-nft` and `public/pass-nft`. From then on they are this pilot's own, and the ownership record in
  `.rig` is the sign of that. There is one exception, for a checkout that holds the tracked picture: `public/pass-nft`
  may hold `after-hours-midnight-vinyl.png` and nothing beside it, as a plain file (no link) with exactly the byte count
  and the SHA-256 of the tracked record (`artwork-record.json`). Anything else stops the first run with a line that says
  what was found. The tracked record establishes the picture's byte count and digest; it does not say where the picture
  comes from or that nobody can be recognised in it.
- The public picture is there with a record of it. When the picture in the checkout is the one that the tracked record
  names, that record counts and nothing has to be painted. Otherwise `outside.mjs run paint` paints it, once: it writes
  the picture into `public/pass-nft` and its record, which holds the picture's hash, into `.rig/pass-nft-artwork.json`,
  and then that record counts. The settings of a run and the check inside the sandbox have this same rule. A proof never
  paints: it stops when picture, record and settings do not fit.
- `run paint` does not paint over the recorded picture. It stops with one line and starts nothing, also after an edit in
  `src/pages/tickets/pass/visual/ticket.ts`: a new artwork is a new picture and a new record, in commits of their own.
  To paint one, a person first takes the old picture out of `public/pass-nft`. The rule goes by the tracked record alone,
  not by whether git tracks the file: a tracked file that is not the recorded picture is painted over, and git then shows
  it as changed.
- When a tracked picture was changed or is missing, a person puts the tracked one back, and does not paint:
  `git restore public/pass-nft/after-hours-midnight-vinyl.png`. No script here does that.

## What a first run prints

In this order:

1. Lines that start with `outside ·`: the database volume and container were created, and the database is ready.
2. Lines that start with `inside ·`: the database is this checkout's own, the picture fits its record, one line for each of
   the rig's processes with `healthy` or `FAILED`, and the stand-in runs. What the processes themselves say goes to
   `.rig/logs/sim-7850/`.
3. A line that starts with `NETWORK`: every address in the settings with the names that hold it, and never a key.
4. A line that starts with `WATCHER`: the watch on connections has shown that it works.
5. One `PASS` or `FAIL` line for each scenario, then the last `NETWORK` lines and the count.
6. `inside ·`: the proof's exit code and what was stopped. `outside ·`: the sandbox ended, and the container is stopped.

Read the first `FAIL` first: later ones may follow from it. The exit code is 1 if anything failed.

**A stop about ownership means: stop, and tell the lead.** Such a line says "Nothing of it is touched", "stop here and
delete nothing", or that the ownership record is a link, cannot be read or was made by another checkout. Something on this
machine is not what this checkout made. Do not remove, rename or edit anything to get past it.

## What keeps it on this machine

**The sandbox is what keeps a run on this machine and in this checkout.** In it there is no network device but a loopback
of its own, so no address of this machine or beyond it can be reached, whoever asks: a server, a browser, a tool or a name
lookup. The only way out is the socket file, and the database is behind it. Everything but the three result folders and
`/tmp` is read-only. What this does not cover:

- `outside.mjs` is not in the sandbox. It connects to PostgreSQL's socket file in this pilot's own folder and to
  nothing else, it starts the container with this machine's own container service, and it never fetches an image.
- The database runs in its container, not in the sandbox. The container is PostgreSQL and nothing else, and it has
  **no network at all** (`--network none`) and publishes no port: it is made from the image by its pinned id, as the
  image's own `postgres` user, with no capability and no way to gain one. The form is the one of the USDC session's
  no-network harness. Docker's own description of the container is asked **before it runs**: one that is there
  already is asked and then started; a new one is made without being started (`docker create`), asked, recorded, and
  started last, and one that is not what was asked for is removed again without ever having run. A container that an
  earlier version of this file made, with a network and a published port, is not started (see "Start over"). Inside,
  process 1 has to be the database server by its name and show no capability, no new privileges and a seccomp filter.
  The run's end stops the container whatever went wrong after it was accepted, and asks Docker again that it does not
  run. A container that is refused is not touched at all: one that runs is left running, and that is said.
- PostgreSQL's socket file is the one way to the database. It lies in a folder beside the checkout
  (`../.pass-nft-db-<16 digits>/s`, mode 777 inside a parent of mode 700 that is this user's) that no sandbox is shown.
  Who may connect is written by `outside.mjs` and read back before anything is stored: the administrator only as the
  container's own `postgres` user, which is how `docker exec` comes in; every other role by its password. So a
  process in the sandbox, which reaches the socket through the relay, cannot be the administrator. That rests on the
  launcher's user having another number than the server's user in the container, which is asked; and the rules are
  tried as they are **in force**, before any sandbox is started, each once: through the socket file from outside the
  administrator's name has to be refused and the rig's role asked for a SCRAM proof; on the container's own loopback
  the administrator without a password must not be let in; and inside, as the container's own user, the administrator
  is let in. Nobody is let in by these tries: the first answer is read and the connection closed. A run in which one
  of them ends otherwise stops there.
- The database administrator's password is a random value that only the container's first start needs. Whoever may
  inspect containers on this machine can read it there.
- Whoever may use Docker on this machine can do to the container and its volume what Docker allows. Two things follow.
  Docker cannot be told to mount a volume only if it is a certain one: between the check of the volume and the
  container's first start there is a moment in which such a person could put another volume under the recorded name on
  purpose. The new container is read back before its first start, and a run that finds something else removes it
  again and goes no further. And Docker marks a volume that was made without a name as anonymous: once
  no container refers to it, anybody's `docker volume prune` removes it. It holds test data only (see "Start over").
- While a run goes on, the database can be reached from this machine through the relay's socket file
  `.rig/pass-nft-db-7850.sock` and through PostgreSQL's own socket file, both only by a process of this account (or by
  whoever may use Docker). Both ask for the role's password, which is in the settings file. No port is open: nothing
  listens at 127.0.0.1:33282 on this machine. Between runs the container is stopped.
- The sandbox cannot protect the three folders that a run writes to. What is in them can be changed by a run.

The checks that the scripts make themselves are still there. They are a second line, **not the proof** that nothing left:

- `firstCheck` reads every address in the settings and stops at one that is not on this machine. A process that a proof
  starts gets its whole environment checked in the same way. This looks at values that begin like an address, also in a
  list with commas. It is not a complete reader of every form an address can have.
- `localFetch`, the one function for requests of these scripts, refuses any other machine and any redirect.
- Every browser window cuts off a request to any other machine, and one such request fails the run.
- The watch looks at the TCP connections of the rig's processes four times a second, and a connection that leaves fails
  the run. This is sampling: a connection that lasts less than a quarter of a second can be missed, and name lookups
  (UDP) are not looked at. Its first step is a test of itself with one real connection of the script to the rig's own API,
  as if that left this machine.
- When a folder that is written to is a link, nothing starts.

`outside.mjs` writes the settings file `.rig/sim-7850.env` anew for each run and keeps only the keys in it. Do not delete
that file: this checkout's database and simulated ledger were set up with those keys.

## What it may delete

This machine holds databases and folders of other people's work. The rules are in `ownership.mjs`, and
`ownership.test.mjs` tests them without a database.

- **Rows** are deleted only through one function, only in the sandbox, and only at the exact address that the settings
  generate. It opens one transaction and reads in it the name of the database, its schema and the marker that `outside.mjs`
  wrote. The marker names this checkout, this container and a random value from the ownership record. Only when all of it
  fits are the rows deleted, in that same transaction. Otherwise nothing is deleted and the run stops. A copied `.rig`
  folder does not fit in another checkout.
- **A folder** is removed only when the same run made it and the very same folder is still at its path. What could not be
  removed is named in a `NOTE` line at the end.
- **A database** is never dropped by the scripts in the sandbox. `outside.mjs` makes one empty scratch database for a run,
  under a random name, and drops that one at the end.
- **The stand-in's files** are three, deleted by name when it is renewed: its state, its pid and its log. They are in
  `.rig`, which held nothing when this pilot first used it.
- **Half-written copies of four files** are removed at the start of a run, before anything else runs in the sandbox:
  plain files named `<file>.<digits>.tmp` for the run state, the stand-in's pid, the picture and the picture's record,
  and for no other file. These four are written under such a name and then renamed, and their writer refuses a name
  that exists; process ids repeat in every sandbox, so the next writer would stumble over what a killed run left.
- **The tracked picture** in `public/pass-nft` is removed by nothing here, although that folder is the pilot's own after
  the first run. `run paint` does not paint over it, and one proof replaces it for a moment ("To look at in the first
  run", the picture).
- **The socket file** is removed by the run that made it, when it ends. A later run removes one that it finds only when
  nobody listens on it any more. Each time the file is looked at first (is it a socket, is it still the same file) and
  removed in a second step. In the moment between the two, another process of this account could put a different file
  under that name in `.rig`, and that one would be removed. This gap is of the pilot's own making and is not closed.
- **The container and its volume** are removed by `outside.mjs remove` only, and only when both are the ones that this
  checkout made: the container by the id and the volume by the name in the ownership record, each carrying the
  record's random value, and the container mounting that volume and no other.

## Results

| What is run | What it proves | What kind of result it is |
| --- | --- | --- |
| `sim-ledger.test.mjs`, `ownership.test.mjs`, `support.test.mjs`, `inside.test.mjs`, `door.test.mjs` | The stand-in follows its own rules; what may be deleted; how the watch reads connections, and what a started process may receive; what the lines of `inside.mjs` may hold, and which record of the public picture counts; the file of the door's simulated camera, and what a failed door step may print. | Test of the test tools only |
| `journey` | The server's rules, see the tables below. | Integrated locally on the stand-in: real API, real PostgreSQL, real door calls, simulated ledger |
| `browser` | What the guest sees at 390x844 and 1440x900, from the door's scan to the saved keepsake, in a second tab, when she declines first and comes back later, and with the flag off. The door page decodes her QR code from its camera and sends its own scan. | UI simulation: real pages and API, a simulated camera at the door, simulated ledger, a planted test wallet instead of a real one |

An answer 503 `nft_busy` means that a queue of the NFT code was full. An answer 429 is something else: the rig's own
limit of 300 calls a minute to the guest's NFT route, or 1000 in general, for each API process. A proof that runs into
that limit says nothing about the feature. Run it again.

- `test-results/pass-nft/checks.json`: `journey`; with `--only` it is `checks-partial.json`
- `test-results/pass-nft/proof/`: `browser`, its `checks.json` (or `checks-partial.json`) and the screenshots
- `test-results/pass-nft/clip/`: the recording and its `checks.json`

Screenshots are taken only after the entry code is retired. They show no QR, link or entry code. The printed edition
reference on the stub is visible; it admits nobody. The recorded page is looked at before every frame it draws and at
every change of its content. When one of them shows a QR, a code, a link, a session, a key or a full address, the
recording is deleted. Text painted on the ticket's canvas cannot be read that way: the QR is not painted there, it is an
ordinary image of the page, and the view that shows it is looked for as well. The recording is probably longer than 15
seconds. Its `checks.json` gives the second at which the ticket, the admission and the saved keepsake appear, for cutting
it.

In the browser proof the organizer's wallet that has to survive is planted: the app's own entries and the wallet kit's
list. The guest uses the development wallet, so the code that opens a real wallet is not exercised.

### The door's camera and the online call

Three things are simulated in the browser proof: the camera, the ledger and the wallet. The door page is the
application's own, unchanged. It starts its camera, decodes the QR code and sends its own scan request, and the guest's
page then hears of the admission by itself. No real phone camera and no second physical phone is used.

- **The camera** (`door.mjs`) is Chromium's fake camera, which plays a file. One launch of the browser has one such file, so
  each door phone is a browser of its own. The guest's page draws her QR code into a dark frame, and the proof writes that
  picture into the file while the camera runs. The file then holds a live entry code. It is only ever in the sandbox's
  private `/tmp`, is dark again after the scan and is removed when the phone closes. No screenshot of the door page is made.
- **The online call** (`openBrowser` in `support.mjs`). The sandbox has no network device, so Chromium calls itself offline.
  The door page then pauses by its own safety rule, and the guest's page asks for no news. Therefore every page of a proof
  is told through the browser's developer tools that it is online. This is an arrangement of the proof, not of the product.
- **Which admission it was** stands in the facts of each check, as `admittedBy`. The two journeys and "Declined first, back
  later" use the camera. The other parts and the recording use the door's own call, with no page and no camera.
- **No script error, in every window, the door phones included.** Every window the browser proof opens is watched from
  before its first page until it is closed: the guest's windows and each door phone's own. A whole run opens eleven: seven
  of guests (one for each journey, one in 05, two in 08, one for the part with the session gone, one with the flag off)
  and four door phones (one for each journey, one in 05, one in 08). The recording opens two of its own. Two things ask
  for no script error:
  - a check asks where it ends ("no script error on the page", and "on the door page" after each camera admission), so
    that an error has the name of its check;
  - the run ends with one line of its own, after every window is closed and whatever became of the checks: "PASS · the
    11 windows of this run (7 of guests, 4 door phones) were all opened, each watched from before its first page until it
    was closed, and none raised a script error". The windows are required by name, from the parts that ran (`windows` in
    browser.mjs's PARTS): a run that opened fewer, because a check failed early or the run stopped, gets FAIL with
    "INCOMPLETE, not opened exactly once: ...", never a pass, since the silence of a window that was never opened shows
    nothing. An early end of a check, a failure elsewhere or an error after a check's last line cannot get past it. On a
    failure it names every error with its window, and every window that was not closed; the exit code is 1.
    `checks.json` has the same under `windows`. This line is not one of the 19 checks and replaces none of them; a clean
    browser run is 19 passed, 0 failed AND this line PASS.

  What is kept of an error is narrow on purpose (support.mjs, `pageError`), because its name, message, stack and page
  address are whatever the page made them: a kind from a fixed list or "another kind"; places only when the file named is
  in this checkout, under `src/` or `node_modules/`, with a line (a stack is text, and a code can be written in the shape
  of a file name; a file that does not exist is not kept); the page only as one of `/`, `/ticket`, `/passes`, `/door`, "blank" or
  "another page"; the check's name; and of the message only this proof's own words when it begins like a known one,
  never the message. Every check's facts of one window hold the same list, so each shows that window's total so far.

  The gate run of 28 Dec 2026 counted two errors in each journey. They were the proof's own: the script that plants the
  test wallet before every page load also ran on the blank page a new tab begins with, where storage is refused. It now
  does nothing on a page that is not the app's own. The check was not loosened: it still allows none. The scenario proof
  plants in the same way where it saves a souvenir in a browser (journey.mjs, exportedSouvenir) and is left as it is: it
  counts no script errors there, and the gate needs no change in that file.
- **When the door step fails**, its line says what the door page showed: its status, its mark, whether it was told that it
  is online, how many scans it sent and the result, all in fixed words.

"Declined first, back later" has two checks, so a full run has 19. In both, the guest keeps the ordinary stub first and saves
later. The app has no view called Past Events: in both checks she comes back to her pass list at `/passes`, where her stamped
pass is. In check 05 she leaves by the address of her ticket page, typed into the same tab, because the wallet page offers no
link away once a keepsake exists, and comes back by that page's link "Open Clover Passes". In check 08 her window is closed. Her invitation link works once, so in a
fresh window the page refuses it. She asks for a new link with her email address, and the proof reads that link from the
mail the rig caught.

What "then saves" stands on in both checks, by name in the facts:

- **The same admission before and after.** Her admission row is read at the door and again after the save: the same id and
  the same time of check-in, exactly one admission with its one keepsake.
- **Exactly one saved request**, which belongs to that admission, for the wallet that was shown, with one attempt. On the
  stand-in, the token of that request's own number is in that request's wallet; the wallet holds one token of the
  collection; one transaction was applied for that number, and it is the one the request and its attempt name, for
  this wallet (as the scenario proof's `savedOnce` asks it).
- **A second save attempt is refused.** The page offers nothing to press (no consent box, no "Choose wallet", no "Save to
  this wallet"), and with her own live session the server refuses a new wallet confirmation: for her own wallet HTTP 409
  `nft_unavailable` with the sentence "This keepsake already has a request." and the saved view (that code alone is
  also the answer when Save as NFT is unavailable for another reason), and 409 `destination_conflict` for another
  wallet. The rows are counted after these calls.
- **In 08, the old link is refused with HTTP 410 `link_used`**, read from the server's own answer and not only from the
  sentence on the page; the new link carries another invitation, and her session is a new one.

Every admission by the camera is also read back from the database: it is written as a QR scan (`method` `QR`) by the device
that the organizer made for this door phone. That row alone would not show that the camera decoded anything; it does so
together with the one scan the door page sent by itself and its ADMIT.

Not shown by 05 and 08:

- a view called Past Events, a return after the event has ended (the app refuses a new link then), a return on another
  physical device;
- a second `request` with a signed confirmation, or a replayed one: the second attempt here is a second wallet
  confirmation only. The scenario proof covers both (journey.mjs);
- that the page made no call before the save: "nothing asked" rests on the database's rows (no challenge, no request),
  not on a count of the page's calls. The two journeys count the calls;
- a fresh session in 05: it comes back in the same tab with the session it had. Only 08 signs in anew. The server does
  not end the first session; it is gone with its window.

### To look at in the first run

- **The sandbox.** That the rig's servers, the database tools and the browser work in it at all: most of the disk is
  read-only for them, and files cannot be moved or linked between the three writable folders.
- **The check before rows are deleted.** Its statement and its transaction were tested with a stand-in client only, never
  against PostgreSQL.
- **The migration.** It waits 3 seconds at most for its lock on `TicketAdmission`, and a run that gives up must leave
  nothing behind. That relies on the file being applied as one transaction. "The migration beside an open check-in…" is
  the first proof of it: a real deploy, on the scratch database, against a locked `TicketAdmission`. It also needs the
  migration tool to print PostgreSQL's lock timeout.
- **The logs.** "None of this run's private values is in a log" also reads what the web framework logs about each
  request, which no unit test covers.
- **The picture.** "A changed picture makes no request…" replaces the published picture for a moment and puts the same
  file back when it ends, fails or is stopped. If the run is killed in that moment (Ctrl-C at `outside.mjs` is such a
  kill), the changed picture stays: git shows the tracked file as changed, and the next run stops because the picture no
  longer fits its record. Put the tracked one back ("Before the first run"), or paint again in a checkout without the
  tracked picture. The killed run can leave a second copy beside it,
  `public/pass-nft/nft_picture_<32 hex digits>-recorded.png`, which is the original, or `-changed.png`. Nothing removes
  that one by itself; it is a copy of the public picture and holds nothing private.
- **The gate's own statements.** That its transaction reads the permissions last and then makes one update is tested in
  `mint.test.ts` only. The rig's PostgreSQL keeps no log of statements, and the rig's role may not switch one on.

### Which scenarios wait longest

The times are estimates. No scenario sits out the 90 seconds of a transaction's validity: the stand-in's clock is moved.

| Seconds | Scenario | What it waits for |
| --- | --- | --- |
| 70 | Reconcile mode with the feature off… | two passes of a sweep in which nothing may happen, and five starts of an API |
| 55 | A HOLD, the pilot switched off or a lease nearly over, each committed while the last gate waits for its lock… | 26 seconds of a lease of 30 |
| 50 | Killed between the reservation and the send… | a dead worker's lease |
| 50 each | A latest valid time shortened by hand… · An attempt record changed by hand… | sweeps, one of them with nothing to do |
| 48 each | A stranger's mint… (two), The open request of an unnamed deployment… | the same |
| 42 | Lease takeover… | a paused worker's lease |
| 40 | Two doors under a full guest queue… | 26 races at two doors, one after the other |
| 38 | An unnamed deployment: landed is recorded… | sweeps |
| 35 | Three failures on the ledger… | two browser windows that save the souvenir, and a ledger more for each dead transaction |

## The brief's test rows

The rows are those of the build specification, revision 4, section 9. Names are cut where they are clear; the lists
`SCENARIOS` and `PARTS` have them whole.

| Row | Scenarios in `journey.mjs`, and in `browser.mjs` where it says so |
| --- | --- |
| 1. The feature off for the event, a guest who declines, the stand-in offline | Without a pilot row, check-in and keepsake work as before, with the stand-in offline · PASS_NFT off at the server · Smoke check only: sign-in and gift settings · browser: "consent comes first, and the ordinary stub is always a choice", "going back or closing after choosing a wallet saves nothing", "05 · Maya keeps the ordinary stub, leaves, comes back…", "08 · In a fresh window she asks for a new link…", "With the flag off…" |
| 2. No request and no change: before admission, another guest, another event, the entry code as a session, a remembered device, HOLD, the wrong issuer | Before admission nothing can be asked or changed · Another guest, another event's edition and the entry code are refused · A remembered device is told two things… · A check-in on HOLD cannot make a request… · A collection with another issuer switches the feature off · An admission without its stored keepsake… |
| 3. Two doors and one ticket, with an NFT transaction open and with the ledger away | Two doors beside an open NFT transaction, with the ledger away · Two doors under a full guest queue and a flood of metadata reads |
| 4. Two tabs and a second API with one wallet, a restart; two tabs with two wallets | What one save leaves behind… · Two tabs and a second API with one wallet, then a restart · Two tabs with two valid proofs for two wallets |
| 5. The reply lost, the send lost, the send refused, a restart | The ledger's reply is lost… · A send that never arrived expires… · A refused send stays pending… · A send that arrives late… · Killed after a send that was lost… · Killed between the reservation and the send… |
| 6. Three failures, a changed picture, a stranger's mint, moved, issued without proof, a network reset | Three failures on the ledger… · A changed picture makes no request… · A stranger's mint… (two) · Moved away before the server looked · Owned without a transaction of ours · A realistic network reset |
| 7. Decisions while waiting and on the way, a lost reply, close succession, one pilot guest, another design | Waiting for the turn… · DENY while a transaction is on its way… · The guest's reply is lost… · Two guests in close succession… · One pilot guest only… · Another design cannot be saved |
| 8. Public metadata exact, logs private | Metadata is public only once saved… · None of this run's private values is in a log |

## What the reviews asked for

| Asked for | Scenario |
| --- | --- |
| A request and its proof are stored together | What one save leaves behind… · A request that fails after its proof was checked leaves the proof unused |
| Two requests at the same moment | Two tabs with two valid proofs… · Two guests race for one number on two processes |
| An answer cut off on the way | The guest's reply is lost… · The ledger's reply is lost… |
| A lease taken over, and the late worker's write refused | A late worker's write is refused… (by hand, both ways to lose a lease) · Lease takeover… (a real paused process) |
| The last gate sees what was committed while it waited for its lock, before its permission read. Nothing here shows a decision committed after that read: that window is at most 2 seconds, is bounded in the code and tested in `mint.test.ts`, and cannot be staged on the stand-in | A HOLD, the pilot switched off or a lease nearly over, each committed while the last gate waits for its lock… · A DENY committed while the last gate waits for its lock… |
| A remembered device can only read | A remembered device is told two things… · browser: "one sentence in a second tab" |
| A deployment is retired | A deployment retired while a reservation is prepared… · A stranger's mint… · A realistic network reset |
| The settings name another deployment | The open request of an unnamed deployment… · An unnamed deployment… |
| The issuer's turn is kept until the transaction is resolved, and a second deployment has to wait | A stranger's mint… (suspended; landed and dead) · A latest valid time shortened by hand… (blocked) |
| An attempt is written once, and one that was changed all the same proves nothing | The database refuses any change to an attempt but its outcome · An attempt record changed by hand… (the database's rule is switched off for that one change, in the rig's own database) |
| The door admits while NFT work is held up | Two doors beside an open NFT transaction… · Two doors under a full guest queue… |
| Metadata tells nothing private | Metadata is public only once saved… |
| Reconcile mode | Reconcile mode with the feature off resolves what was sent and sends nothing |
| A proof expires during a slow request | A proof that runs out while the request waits… |
| A lookup answers about another transaction | A lookup that answers FAILED… · A lookup that answers SUCCESS… |
| The ledger's clock is far ahead | The ledger's clock 1000 seconds ahead… · Read 50 seconds late… |
| The ledger is away when the API starts | An API started while the ledger is away… |
| The token names another address | A token that names another address… |
| A node with a short memory | Landed, then forgotten by the node… · A realistic network reset |
| The page with the feature off | browser: "With the flag off…" |
| The migration beside the door | The migration beside an open check-in… |
| **The fee ceiling** | **Not shown here.** The stand-in has no fees. The unit tests of the real driver (`server/src/lib/tickets/nft/__tests__/ledger-rpc.test.ts`) cover it with a mocked RPC. |

The smoke check is only that: one sign-in, the gift settings and the host's project list give the same answers with the
feature on and off. It is no test of payments.

### The door's two connections

The scenario "Two doors under a full guest queue and a flood of metadata reads" samples the database's own list of
connections and allows the door's server no more than the 2 its address gives it, idle ones counted. On 28 Dec 2026 it
measured 3: `server/src/db/client.ts` made two clients in each process, and the start-up check's connection stayed open
and idle beside the working pool. That file is corrected in this branch (one client per process; regression test
`server/src/db/__tests__/client.test.ts`), and the scenario's limit is unchanged.

- What is verified is this branch, on this rig's database address. Two other builds of that time have the same file
  with the duplicate; this branch changes neither.
- The worker and the scheduler are processes of their own and import the same module, so each made two clients as well.
  Only the API's start-up check ever used the first one, and a client opens no connection before it is used, so the
  extra connection was the API's.
- The NFT lane's own client (`server/src/lib/tickets/nft/db.ts`, its own limit and name) is separate on purpose.
- The regression test counts how often a stand-in client is made. It says nothing about PostgreSQL or Prisma's pool, and
  nothing about a client that cannot be made (the module then does not load, and nothing tries again).

## The stand-in's clock and memory

Its clock only moves forward, and what it was told to forget stays forgotten. Neither a new run nor its `reset` takes that
back. This does, and it runs no proof:

```bash
node scripts/pass-nft/outside.mjs run fresh
```

It also empties the stand-in, so keepsakes saved earlier no longer exist there. The proofs renew the stand-in themselves.
Run `fresh` by hand when a run stops because the saved stand-in ledger has another format.

## The first contact (Part One of the Testnet plan)

**Not approved to run, and never run.** This is the one piece of the pilot that can reach a real network, and only to
read. It needs its own approval and a slot. Its rehearsal reaches no network and needs a slot too.

Two readings (28 Dec) asked for changes before the real command. This section says what is built now and, at its
end, what is still open. The real command is not to be run while that list has an entry.

| File | Where it runs | What it is |
| --- | --- | --- |
| `chain/part-one.mjs` | in the sandbox | The tool's Part One mode: reads, and one simulation of the upload. No key, no state, no creation. |
| `part-one-script.mjs` | outside | The exact text of each of the run's ten calls, worked out from the source address, the salt and the program, without the Stellar library; and the network and protocol that two of the node's answers have to name. |
| `reads-relay.mjs` | outside | The only way from the sandbox to a ledger node: it passes that script's calls, in their order, and nothing else. A library: it starts nothing by itself. |
| `first-contact.mjs` | outside | The launcher: its checks, the run's name, the script, the relay and its log, the program's copy, the sandbox, the tidying. |
| `first-contact-inside.mjs` | in the sandbox | Reads the run's ticket from its standard input, opens the listener, then runs the Part One mode. |
| `inside-listener.mjs` | in the sandbox | A listener on the sandbox's loopback in front of the relay's socket file, which makes one new request to the relay for each of the library's, with the run's ticket and none of the library's headers. A library: it starts nothing by itself. |
| `first-contact-rehearsal.mjs` | outside | The same launcher with a stand-in on this machine in the place of the network, and two shows of a run that goes wrong. |
| `rpc-stand-in.mjs`, `tls-stand-in.mjs` | tests and rehearsal | What a made-up RPC answers, and a throwaway certificate so that the relay speaks real TLS to it. |
| `chain/part-one.test.mjs`, `reads-relay.test.mjs`, `first-contact.test.mjs` | the check block | The mode against the made-up RPC; the relay against a stand-in, every refusal with the stand-in's own count as the witness; the launcher, the files it finds and makes, and what it ends with; the listener inside against a stand-in for the relay. |

It is started only through the lead's wrapper, from a shell that is cleared first (the wrapper's head has the one
line), and the launcher refuses a start that holds anything but `PATH` and `HOME`:

```bash
contact-block.sh digest                                 # reads only: the revision, one digest of node and the library copy, the root file's digest
contact-block.sh rehearse <revision> <digest> <root file's digest>           # no network at all
contact-block.sh show-refusal <revision> <digest> <root file's digest>       # no network at all: the relay refuses a call and stops the run
contact-block.sh show-interruption <revision> <digest> <root file's digest>  # no network at all: the run is asked to end while a call is out
contact-block.sh contact <revision> <digest> <root file's digest> "<reference of the approval>" <expected protocol> <max fee in stroops>
contact-block.sh down                                   # ends what is left, and reports
```

The wrapper names the relay's own log itself, as a new file beside the run's log, and prints it whole after the run.
For every run, a rehearsal too, it compares the root file's digest with the one given before it starts anything.
These are the commands of the wrapper's NEXT version, which gives the launcher the words written below. The wrapper
that was installed for the rehearsal of 28 December has the older words and starts nothing of this revision: the next
one is read by the lead and both readers and given its own sum before any run.

The launcher's and the rehearsal's own words. The lead's wrapper passes these:

```bash
first-contact.mjs --approval "<reference>" --revision <commit> --wasm <program file> --protocol <expected protocol> \
  --max-fee-stroops <ceiling> --roots-sha256 <SHA-256 of the system's root file> --relay-log <new file, whole path>
first-contact-rehearsal.mjs --revision <commit> --wasm <program file> --roots-sha256 <SHA-256 of the system's root file> \
  --relay-log <new file, whole path> [--show refusal|interruption]
```

What the wrapper can and cannot vouch for:

- **The cleared start.** The wrapper refuses a start that it can see is another one. How its own shell was started
  it cannot see from inside. So the one line is given by the session that opens the slot and pasted unchanged, and
  that session pins the wrapper, its helper file and the library copy by sums of its own, before the slot and after.
- **The digest** is over node's binary and the whole library copy that `node_modules` points at: every file by its
  bytes and every link by its target, each with its path. That takes in each package's `package.json`, the libraries
  that the Stellar library and the HTTP client bring along, and the loader with its compiler. Not in it: `.vite`
  (the test runner's record of its last run, rewritten by each check block; no code is loaded from it), the empty
  `.vite-temp`, empty folders, modes and times, and everything outside the copy: the system's programs and libraries,
  and the kernel. Equal digests mean the same node and the same copy, in those words and no more.
- **The checkout.** Wrapper and launcher both ask git for the reviewed commit, for no changed file, and for no file
  that the commit does not hold, ignored or not, under `scripts`, `server` and the contract's folder, which is
  where code and the program's record are loaded from.
- **What runs.** The wrapper reads the processes from `/proc` itself. A listing that fails stops the start and fails
  the report; it never reads as "nothing runs". `down` signals only a process that is, asked again at that moment,
  this pilot's node started with exactly a first contact's or a rehearsal's words.
- **What is left.** The report fails (exit code 5) when a sandbox or a program of the pilot still runs in this
  checkout, when one of the three names is still in `.rig`, or when that could not be found out.
- **Nothing removes a leftover.** There is no step that removes what a killed run left. Such a step needs exclusion,
  a direct probe of each socket and a check of each file's identity first, and is not built.

**No key is made in Part One.** This machine hands a crashed process to a collector (`/proc/sys/kernel/core_pattern`
is a pipe to a program of the system's), and a limit of 0 on dumps does not stop a piped collector. So it cannot be
shown by reading that a key in a process's memory could never be kept somewhere. Part One therefore holds none: the
launcher draws 32 random bytes for the source address and 32 for the salt. No signing key was generated or is known
for that address. (That is all that is said: about half of all strings of 32 bytes are points of the curve, so a
key for such an address can exist. Nobody here has one, and whether the node accepts such a source in a simulation
is not known before the first contact.) There is no state folder, no `keys` step, no recipient, and no name, symbol
or base address anywhere in the program. With no key there is no secret to erase, and nothing is claimed here about
what a process's memory holds after it ended.

The unsigned draft cannot itself authorize a ledger change. Anyone receiving the program could independently upload
it using their own funded account and authorization.

**What Part One shares with Part Two, and what not.** Shared: the reader of `chain/keyless.mjs` with the server's own
driver behind it, so the same code makes the same six kinds of reads; the guards on network, approval and program
file; the preparation of the upload. Not shared: the `keys` step and the state file, which Part One does not have,
and everything that signs or sends, which is not in its files at all (a test reads the file for that).

What the real command does, in order:

1. The launcher checks its own start (no option of node's; `PATH` and `HOME` only, each with its one value), then
   this checkout: the reviewed commit given as `--revision` and nothing changed, the isolated branch, no remote. Git's
   own exit code is asked each time: a git that fails says nothing, and nothing is not "no remote". (`sandbox.sh`
   asks branch and remote once more at its line 17 and does not ask git's exit code there. That line is not changed
   by this work, because it is the rig's file; for a first contact the launcher's check just before it is the one
   that counts.) Then `.rig`: a
   real folder, this user's own, closed to others, with the two files `sandbox.sh` needs (a rig run of this checkout
   leaves them). Then the program file against `contracts/novapass-keepsake/build-record.json`.
2. It takes the name by which a run of this checkout is known: the database's socket name in `.rig`. `outside.mjs`
   does not start while that name answers, and the launcher does not start while it exists, so a rig run and a first
   contact cannot go on together. The kernel gives a name to one listener. Before the sandbox starts and again at
   the end the launcher asks whether the name still holds the socket file it made. If not, the run did not have the
   name to itself: the sandbox is not started, or the run fails at its end, and what holds the name is left alone.
3. It draws the source address and the salt, works out the run's script from them, the program and the expected
   protocol, and draws the run's ticket: 32 random bytes without which the relay takes no request. It makes the relay's
   own log as a new file, opens the relay with that script and ticket on `.rig/pass-nft-rpc-7850.sock`, and makes a copy
   of the program at `.rig/first-contact.wasm` as a new file.
4. It starts `sandbox.sh` with `first-contact-inside.mjs`, and gives that program the ticket through its standard
   input: it is on no command line, in no environment and in no file, and nothing prints it. Inside there is no
   network. The Part One mode asks,
   through the relay, on an empty network ten calls in this order: the network's passphrase (it stops when it is not
   Testnet's); its health; its protocol; the ledger's clock; the passphrase again (the server's driver asks for
   itself); three ledger entries (the source account, the program by its hash, the contract's address); the clock
   again; and ONE simulation, of the upload.
   It stops BEFORE the simulation, at the first thing found, when the RPC does not call itself healthy, when the
   protocol is not the expected one, or when the account, the program or the contract's address is not empty.
   When the relay stops the run, the launcher ends the sandbox at once and says the relay's word.
   Outside, the script takes the answers to the first and the fifth call only when they name Testnet's passphrase and
   the expected protocol, each in its own type; otherwise the relay stops the run before the sixth call.
5. It closes the relay, removes the copy it made (and only that: the file is known by what the system said about it
   when it was made, and is held open until then), gives the name back, closes the relay's log, and prints the relay's
   four counts.
6. It ends with 0 only when all of the run was as planned, and names in a NOTE line each thing that was not (see the
   exit codes below).

It removes nothing that it did not make. A socket file or a copy left by a killed run stops the next start and is
named in every report. Nothing built here removes it: a person looks at it and removes it, with the lead's word.

**What a rehearsal's PASS means.** All of this, and the line says so: the run ended with 0; the stand-in was asked
the ten calls of the mode in their order and nothing else; the relay itself counted ten passed, none refused, none
unanswered and none cancelled (what reached the stand-in says nothing about a call the relay refused), and did not stop
the run; every line of the relay's own log was written; and the launcher closed the relay, removed its copy and gave
the name back. "Closed" means that the relay
answered that it closed its listener under the word `closed`: a relay whose socket name is gone or holds something else
leaves its listener open and says so, and that is no closing. The relay's own closing line
(`closed passed_10_refused_0_unanswered_0_cancelled_0`) and the wrapper's report are read beside the PASS, each for
itself; a run without that line is rejected.

**The two shows** are rehearsals of something that goes wrong. Each is a run of its own, and ends with 0 and the line
`PASS (show <name>)` only when all of this held; in both, every line of the relay's own log was written, the relay is
closed, the copy removed and the name given back. In both the program inside the sandbox has to fail itself (the
launcher ends it, so its own code is 1): a show whose program inside ended with 0 is no PASS, whatever the command
ended with. The whole run, the other way round, is a PASS only when that program ended with 0.

- `--show refusal`: a call that the relay refuses, arriving through the listener inside the sandbox. The script is
  changed in one character of its eighth call, the third ledger entry. The stand-in is asked the first seven calls and
  nothing else; the relay counts 7 passed, 1 refused, none unanswered or cancelled, and stops the run with
  `not_in_the_script`; the run does not end with 0.
- `--show interruption`: the stand-in does not answer the fourth call, and when it arrives the rehearsal asks its own
  process to end (SIGTERM). The stand-in is asked four calls; the relay counts 3 passed, none refused, none unanswered,
  and 1 cancelled, since the launcher closes the relay while the call is still out; the launcher says that the sandbox
  was ended from outside; the run does not end with 0.

A start that finds a killed run's files is shown by `first-contact.test.mjs`: it stops, and the files are still there.

Accepted limits of the rehearsal of 28 December, in the reviewer's words: non-atomic PID identity checks, sandbox.sh:17
relying on the launcher's prior checked Git calls, and inability to verify the real pins from this rewritten copy.
On step B the same reviewer let two of the limits listed below stand (the moment between a check and a removal;
`sandbox.sh` line 17 and the missing removing step), in its words "under exclusive private operation, checked launcher
Git calls and manual stale-file disposition".

Nothing is funded, signed or sent. Exit code 0: everything read was as expected and the simulated upload is within
the ceiling, AND the run itself was as planned in every one of these: the sandbox ended by itself with 0, nobody asked
it to end, the relay did not stop the run, the relay counted exactly the script's ten calls as passed and answered and
nothing as refused, unanswered or cancelled, every line of the relay's own log was written, and the tidying was
complete (`verdictOf` in `first-contact.mjs`, with its own test). Exit code 1: stopped by something that was read, or
no answer, or the mode ended with 0 and one of those did not hold; each is named in a NOTE line. Exit code 2: refused
by a guard.

**What the node's operator sees:** the address this machine connects from; an address of random bytes and a contract
address that will never exist; the compiled program's bytes and hash (a simulated upload carries them), with a
sequence number, a fee and a time limit; lookups of a hash of 64 zeros; and three names that the relay writes itself,
the same with every call (`user-agent: axios/1.22.0`, `js-stellar-sdk`, `14.6.1`: how the installed library names
itself). No name,
symbol or address text exists to be seen, no guest and no event.

**What the relay lets through, and what not** (`reads-relay.mjs`). Each point has a test in `reads-relay.test.mjs`,
except what is marked "by reading":

- **Only this run's own program.** The launcher draws a ticket of 32 random bytes for each run. The relay does not open
  without one, and a request that does not carry exactly it (as `x-run-ticket`) is refused as `not_the_runs_caller`
  before its body is read, which stops the run like every refusal. The program inside the sandbox gets it through its
  standard input. It is passed on to nobody and is in neither log. What it is for: the socket file in `.rig` can be
  reached by any program of this user, and the ticket tells this run's program from all of them. What it does not do:
  tell one program inside the sandbox from another. `sandbox.sh` starts the one program it is given, as its last line.
- **The run's script, and nothing else.** The launcher works out the exact text of each of the ten calls before the
  sandbox exists (`part-one-script.mjs`), from the source address, the salt and the program: the methods in their
  order, the hash of 64 zeros, the three ledger keys, and the one unsigned envelope byte by byte (the source, one
  upload of the recorded program, no authorization, no signature). Only the simulation's time limit comes from
  outside: it is counted from the ledger's clock in the node's ninth answer, which the script hears before the caller
  does. Without a script the relay does not open (the send mode of "The setup" below is the one other way, and the
  first contact does not use it). A call at another place and an eleventh call are refused.
- **The network and the protocol, twice, outside.** The script also hears the node's answers before the caller has
  them. The first and the fifth are answers to `getNetwork`: each has to name Testnet's passphrase as text and the
  expected protocol as a whole number or its digits. If one does not, the caller still gets that answer, the relay
  writes `stopped answer_not_as_expected`, and the run is stopped: the next call is refused as `run_stopped` and never
  reaches the node. So the fifth call's protocol, which the server's own driver does not compare, is compared here,
  before the sixth call. A test with the real script and a stand-in that names protocol 29 at the fifth call holds it.
  An answer counts here only as ONE unambiguous success: JSON-RPC version "2.0", the script's own id, a result that is
  an object, no error beside it, and no object on any level that names a member twice. A text with two protocols of
  which the last is the right one is refused: a reader that takes the last would have said nothing. The ledger's clock
  in the ninth answer is taken by the same rule. (The library inside reads by its own rule, which is looser. The
  stricter one is outside, and it is the one that stops the run.)
  The answer is read token by token by a reader of its own (`tokensOf` in `part-one-script.mjs`: the grammar of RFC
  8259, strict UTF-8, no byte-order mark), which keeps what `JSON.parse` throws away: a member's name counts as it
  reads once its escapes are resolved, and every value keeps the characters of its own token. So the id counts only
  when it is written `1` (not `1.0000000000000001`, which a number would round to it), the version only as `"2.0"`,
  and the protocol only when exactly one member in the whole text is named `protocolVersion`, on whatever level and
  however the name is written, that one is the result's own member with its name written plainly, and its value's
  token is the digits themselves, `30` or `"30"`.
- **As it was written.** A call is one POST to `/` with one JSON-RPC call whose method is one of six: `getHealth`,
  `getNetwork`, `getLatestLedger`, `getLedgerEntries`, `getTransaction`, `simulateTransaction` (the six of
  `chain/keyless.mjs`; a test compares the two lists). It is written out again from what was checked, and that text has
  to be the received one byte for byte. So a duplicate member, another spelling, white space, another order and an
  extra level are refused, and what is sent is not larger than what was received.
- **One call at a time, one request on a connection.** A call that arrives while an earlier one is not finished is
  refused. A request is framed by its length and nothing else: refused are a transfer encoding, `Expect`, an upgrade,
  CONNECT (no tunnel), a second request on the same connection, a fifth connection at once, and whatever node's own
  reader rejects. With its answer the relay closes the connection, so a second request written after it is read by nobody.
- **The first refusal stops the run**, whatever it was for, and so do a call that the node did not answer and an answer
  that the script does not take. From then
  on every call is refused as `run_stopped` without being looked at, and the launcher ends the sandbox, says the word,
  and does not end with 0 (the launcher's part is for the rehearsal's `--show refusal` to show).
- Refused too, and the node is not asked: `sendTransaction` and every other method; a batch; anything that is no single
  call; another member; another verb or path, an address in the request line included; a call above 256 KB; a call
  after the 60th, an outer bound that the script never reaches.
- One host: `soroban-testnet.stellar.org`, port 443, path `/`, written in the file (a test holds the three values).
  No option, argument or setting of the environment names another (by reading: `first-contact.mjs` gives the relay
  no host, and only the rehearsal and the tests do). A redirect, like any status but 200, is reported as no answer and
  not followed. Friendbot is another host, so a first contact cannot reach it (the send mode has it as a second fixed
  host, for one request; "The setup" below).
- **Whom it trusts:** the authorities in one file, `/etc/ssl/certs/ca-certificates.crt`, read once when it opens. The
  file is a plain file and no link, root's own, writable by nobody else, at most 1 MB, and has exactly the SHA-256 given
  as `--roots-sha256`, and node has to read every certificate block in it and load the whole as the authorities of a
  TLS context, with nothing connected; otherwise the relay does not open. The log's first line names that digest. Node's own list is not
  used then, and nothing below TLS 1.2 is spoken (both by reading). The host's certificate and name are verified.
  The rehearsal reads and checks the same file in the same way, with the digest given to it, and then trusts the
  stand-in's certificate; its log's first line says so (`roots sha256_<digest>_checked_and_the_callers_trust_used`).
  A file that would stop the real command stops the rehearsal first.
- It does not start when the environment holds a proxy or trust setting (`HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS`,
  `NODE_TLS_REJECT_UNAUTHORIZED`, `NODE_OPTIONS` and eight more, in either case).
- It does not start while its socket name exists, whoever left it there, and it removes no file but its own.
- The answer comes back byte for byte, up to 2 MB and within 15 seconds; beyond either it is cut off and the caller is
  told that there was no answer.
- **None of the caller's headers is passed on.** What the relay says to the node beside the body is written in the
  relay: `accept`, `content-type`, `content-length`, and the three names above (`SELF_NAMING`). A test compares the
  three with the installed library's own version files, and another with what the library itself sends for all ten
  calls of the mode. The transport adds the host's name and its own word about the connection. The listener inside the
  sandbox passes none of the library's headers to the relay either: for each request of the library it makes one new
  request with the library's verb, path and body and headers of its own.
- The log has five words a line: time, phase, method, decision, outcome. A method that is not one of the six or
  `sendTransaction` is logged as `other`. No id, parameter, header or answer is ever logged. The lines go to the
  launcher's output, which is outside the sandbox: nothing inside can change them.
- **Its own log**, the file given as `--relay-log`: the same lines, and for each call passed on two more with the
  SHA-256 and the size of the body sent and of the answer heard, the one simulation's among them. The launcher makes it
  as a new file outside this checkout, in a folder of this user's own. Its first line names the revision and the phase.
  A call whose digest cannot be written down is not sent. Nothing here removes the file.
- **Closing.** A request that is still out at the node when the relay closes is ended and counted as cancelled. A call
  that is still being READ then (its head has arrived, its body not yet whole) is refused and counted once, as `closing`,
  before the counts are said, whether the rest of its body comes or not; it is never sent. A caller that hangs up in the
  middle of its call is counted once, as `not_http`. A connection whose head has not arrived whole is cut and is no
  request. What the second log did not take (a line or a digest, the closing line included) is counted on its own; the
  launcher says the number, the command does not end with 0 on it, and no rehearsal or show passes with it. The closing line has four counts: passed (passed on and answered),
  refused, unanswered (passed on, and the node failed or gave no answer in time), cancelled (still out at the closing).
- It closes itself 300 seconds after opening, whoever forgot it. The launcher ends the sandbox after 120, and the
  wrapper ends the launcher after 240 (by reading).

**Still open before the real command** (the readings of 28 Dec):

- The reviewer's word. The real read-only contact is NOT APPROVED. It needs, on one revision: every check of the block
  passed; the wrapper's next version read and installed; a second rehearsal with no network and both shows passed,
  with the relay's own log beside each; and the reviewer's "approved" on the exact command.
- What this section describes as the relay's script, its trust, its closing and its own log, and the two shows of the
  rehearsal: on the revision that is to run, its tests, a rehearsal and both shows are to pass, and the readers are to
  have read it. A PASS of an earlier revision counts for nothing here.
- The server's driver (`server/src/lib/tickets/nft/ledger-rpc.ts` 277 to 280), whose own check of the network is the
  run's fifth call, compares the passphrase and not the protocol reported with it. The reader (`chain/keyless.mjs`) and
  the mode compare both at the first call and the protocol again at the third, and take the node's health and both
  protocol numbers only in their own type (a list holding the right word or number is refused). NOTHING INSIDE THE
  SANDBOX reads the protocol in the fifth answer or after it: an earlier form of this page said so, and that was wrong.
  It is compared outside, by the script, before the sixth call (above). The driver itself is unchanged: Part One changes
  nothing in the server.
- A step that removes what a killed run left, with exclusion, a direct probe of each socket and a check of each
  file's identity. Until then a person removes it.
- `sandbox.sh` line 17 is to ask git's exit code. It is the rig's file, so that change comes with a rig run.

**What stays as it is, and is said:**

- That node adds none of its own authorities beside the root file is by reading and by no test: the test of the root
  file (`a server whose certificate the given root file does not vouch for…`) uses a throwaway authority that no list
  holds, so it cannot tell a relay that trusts the file alone from one that trusts the file and node's list. The
  evidence is the pinned node itself (20.20.0, SHA-256 `d01614ef…784e`), whose embedded source reads, found by a text
  search without starting it: `if (ca) { addCACerts(context, ArrayIsArray(ca) ? ca : [ca], \`${name}.ca\`); } else {
  context.addRootCerts(); }`. So node's own list is added only when no authorities are given, and the relay always
  gives them. That the store they are added to starts empty is in node's compiled part, which was not read. Node's
  own documentation for this version says of the option, as the lead looked it up (nodejs.org/docs/v20.20.0/api/tls.html):
  "Mozilla's CAs are completely replaced when CAs are explicitly specified using this option." The reviewer let this
  stand "with pinned Node replacement-semantics evidence".
- Between the look at a file's identity and its removal there is a moment in which another program of this user could
  put something else under the name (the relay's socket, the run's name, the program's copy). `.rig` is closed to
  everybody else, and nothing else of the pilot runs during a slot.
- If the source account did exist, the reader would ask for it a second time before it says so. That is a call out of
  place, so the relay stops the run there. Nothing is simulated, and the relay's word is then the answer.
- The script's texts are the library's by a test and not by the library itself: `part-one-script.test.mjs` compares
  the keys, the contract's address and the draft byte for byte with what the Stellar library 14.6.1 writes for the same
  values, and the mode's own ten calls with the script's ten texts. Another version of the library that wrote a call
  differently would be refused by the relay at that call (`not_in_the_script`), and the run would stop there.
- The clocks: the tool's own client 10 seconds for an answer, the relay 15 for the node's, the sandbox 120, the wrapper
  240 and 30 more before it kills, the relay 300. A node that takes longer than 10 seconds is given up by the tool
  first: the mode ends with 1, the launcher closes the relay, and the call that is still out is counted as cancelled.
  The relay's own clock is the last of them, so under the wrapper it is never reached; it is there for a start without
  one. In a run that goes as planned the relay is closed by the launcher, right after the sandbox ended.

**What is not shown by any test here:**

- Anything about Testnet. Whether its RPC simulates an upload for a source account that does not exist is not known.
  If it refuses, the mode says "The one simulation, of the upload, did not give a fee" and ends with 1; no account is
  funded to find out.
- The launcher as a whole, the inside program and the wrapper. `first-contact.test.mjs` tests what the launcher does
  with files (the run's name, the program's copy, the relay's log) and what the command ends with; the rehearsal runs
  the rest against the stand-in. The listener inside the sandbox has tests of its own, against a stand-in for the
  relay and with a plain request in the library's place (what goes on and what does not, the two sizes, the hang-ups
  on either side); that the tool's own library speaks through it is shown by the rehearsal. That the ticket arrives
  through the standard input, through `sandbox.sh` and the sandbox, is shown by the rehearsal and by nothing before it:
  when it does not arrive, the program inside stops with 1 before any call.
- That the real root file's authorities vouch for the real host. The rehearsal reads and checks the real file (its
  owner, its mode, its size, its digest, and that node reads every certificate in it) and then trusts the stand-in's
  certificate, so the first run that TRUSTS the real file is the real command. The tests use root files of their own.
- The creation's cost, a mint's cost, and how the library reads the three answers that only exist after something
  was sent. Part One cannot show them.

## The setup (Part Two of the Testnet plan)

**Not run on Testnet.** Every step needs its own approval and a slot. The rehearsal runs all of it with no network.

One run is one step, and one step is one command of the chain tool (`chain/chain.mjs`; what the commands do, the fixed
order fund, upload, deploy, and what bounds the spending are in `chain/CHAIN.md`). `setup-contact.mjs` is the launcher
outside the sandbox, in the pattern of the first contact: the same checks of its start and of this checkout, the run's
name, a ticket on the standard input, the relay's own log as a new file. `setup-inside.mjs` runs the one command inside.
The table of steps is `setup-steps.mjs`; no word of a command line is free.

| step | the tool's command | may send | may ask Friendbot | relay |
| --- | --- | --- | --- | --- |
| `keys` | `keys` (network testnet, the three details) | nothing | no | none: the sandbox has no way out |
| `plan` | `plan` | nothing | no | none |
| `preflight` | `preflight` | nothing | no | open, reads only |
| `fund` | `fund --budget-stroops <n>` | ONE transaction, the bank's | once | open |
| `upload` | `upload` | ONE transaction | no | open |
| `deploy` | `deploy` | ONE transaction | no | open |
| `status` | `status` | nothing | no | none |
| `reconcile` | `status --reconcile` | nothing | no | open, reads only |

`setup-contact.mjs` is the only reviewed way to run the tool against Testnet: the tool itself takes Testnet at no
address but the launcher's listener, `http://127.0.0.1:<port>`, and only protocol 30. The tool asks the protocol when it
connects. The relay asks it of every answer to `getNetwork` that passes through it in a step, whoever in the sandbox
asked (the server's driver, which the tool uses, compares only the passphrase): an answer that reports anything but
30 stops the run before the next call, so nothing is sent after it. The answer is read by Part One's rule and by the
same function (`networkIn`): one unambiguous JSON-RPC success, read token by token, with the id written `1`, exactly
one member named `protocolVersion` in the whole text, that one the result's own, and its value's token the digits
themselves (`30.0000000000000001`, `30.0` and `3e1` are not 30; a second member of that name on any level, under any
spelling, is no answer). `fund` refuses a budget below 200 stroops, the fee of the bank's own transaction, before it
reserves or asks anything.

**The approval of a real step** is not in this checkout. The wrapper outside (`contact-block.sh setup <step> ...`)
starts a real step only when the lead session's file for that step holds the SHA-256 of exactly that line's words: 64
digits and one newline, compared byte for byte, in a file with one name that nobody else can write. The lead session
writes it for one invocation and moves it into its folder `used` afterwards, so an approval that was used cannot meet
a history that was put back. The file and its folder stay as they are for the whole of that step's slot.

- **The state folder** holds the tool's state directory and in it the pilot's two disposable keys (the issuer's and the
  recipient's). It is a private folder outside this checkout (`--state-home`: this user's own, mode 700, named by its
  whole real path). `sandbox.sh` shows it inside as `/run/pass-nft-state` only when the launcher names it. Outside the
  sandbox one file of it is read, `state.json` in its folder `chain`, which holds no key, and only for its SHA-256; no
  key file is ever
  opened there. The bank's key is in no file at all: `fund` makes it in its own process and it is gone when that
  process ends.
- **The send record** (`--send-record`, `--sends`) counts every transaction that leaves, across steps and runs, in a
  private folder that the sandbox cannot see (neither this checkout nor the state folder). The setup's record allows 3,
  and each sending step has its one place in it: the relay opens for `fund` only on a record that counts no send, for
  `upload` on one, for `deploy` on two. A state that was put back to an earlier one cannot use a later step's send.
- **The witness.** Every step is given two words, `--state-sha256` and `--record-sha256`: the SHA-256 of the state file
  and of the send record as somebody else took them after the step before, by their own reading (for the real setup
  the lead session; in the rehearsal the rehearsal itself). `new` stands for a file that is not there yet. The launcher
  compares before anything is started and stops when either file is missing, put back or changed. `keys` begins both:
  its two words are `new`, and both folders hold nothing. At its end a step prints both sums as they then are.
- **The lock.** While a step runs, the file `<send record>.lock` is there. A second step, from this checkout or any
  other, stops at it. A lock that a run left behind stops every later step until a person has looked and removed it.
- **Dumps.** The wrapper starts every step under `prlimit --core=1`, and the program inside prints the limit it finds.
  This machine pipes crash dumps to a collector; with a limit of exactly one byte the kernel makes none.

### The relay's send mode

`reads-relay.mjs`, with `sends` in the place of a script. The first contact does not use it. A call is judged by a list
and not by its place: `getHealth`, `getNetwork`, `getLedgerEntries`, `getTransaction`, `simulateTransaction` and
`sendTransaction`, in any order, several at once. `getLatestLedger` is not on the list, because its answer carries a
whole ledger. Every other check stays: the ticket, one call a connection, the form, the sizes, the byte-for-byte
spelling, the one host, and the stop at the first refusal or missing answer.

The send record is a small text file, mode 600 in a folder of mode 700. Its first line says how many sends it allows
(1 to 20) and whether it may ever hold a Friendbot line. Then there is one line for each send, with its number, the
digest of its bytes and their size.

- The line is written and synced **before** the send leaves. A send is spent whether or not an answer comes. In the
  setup the same bytes sent again count again.
- For the app's mints (`again`) the sends that count are different transactions. The server sends the very bytes of a
  transaction again while it may still land and is not found; the network takes a transaction once, however often it
  hears it. Such a pass is no new send. It has a line of its own, `again <send> <pass>`, written and synced before it
  leaves, and there are at most as many for each send as the opening allows; one more is refused and stops the run.
- The next opening goes on from what is counted. The number can be lowered and never raised.
- Each opening has a bound of its own (`run`): a step that may send one transaction sends one, and a step that may send
  nothing does not touch the record.
- A record with a line out of form or place, another mode, or a link in its place does not open the relay. If somebody
  else changes it during a run, nothing more is sent and the run stops.
- Do not edit or copy a record. A record that does not open is looked at by a person.

### Friendbot, word for word

Friendbot is the relay's second fixed host, for ONE request in the life of a send record, and only in the opening of
the step `fund`. What is asked, at each hop:

1. The tool, inside the sandbox: `GET http://127.0.0.1:<the listener's port>/friendbot?addr=<bank address>`, no body.
2. The listener, to the relay's socket file: `GET /friendbot?addr=<bank address>`, no body, with the run's ticket.
3. The relay, over TLS verified against the same root file as every call: `GET /?addr=<bank address>` to host
   `friendbot.stellar.org`, port `443`, no body, with the headers `user-agent: axios/1.22.0`,
   `x-client-name: js-stellar-sdk`, `x-client-version: 14.6.1` and `accept: application/json`, and nothing of the
   caller's.

`<bank address>` is `G` and 55 characters of `A` to `Z` and `2` to `7`: the address of the bank account that `fund`
made for this step. Any other verb, path, query or a body is refused. The line `friendbot <bank address>` is in the
send record before the request leaves; a second request is refused, whatever became of the first. Friendbot's answer
goes back with its own status. No answer within 25 seconds is a 504 to the tool and does **not** stop the run: the tool
then reads the bank account, whatever Friendbot said or did not say. A redirect is not followed.

### What the launcher ends with

0 only when the sandbox ended by itself with 0, nobody asked it to end, the tidying was complete, and (for a step with
a relay) the relay stopped nothing, refused nothing, left no call unanswered or out, and wrote its whole log. Otherwise
the tool's own code: 1 stopped or failed, 2 refused by a guard with nothing signed or sent, 3 an outcome is not known
(run `reconcile` before anything else), or 1 when the tool said 0 and something else was not as planned. A step that
the launcher refuses before anything is started (a word out of form, a history that is not the witnessed one, the lock,
a send record that does not count the sends before this step) says `STOPPED:` with the reason and ends with 1.

### When something goes wrong in a step

- **The relay stops the run** (a refusal, or a call without an answer, a send included). It passes nothing more. The
  tool is left to end by itself: it waits for an outcome for 240 seconds, then says that the outcome is not known,
  gives back its own lock and ends with 3. Nothing is sent again. The next step is `reconcile`, which only reads.
- **The sandbox is ended from outside** (this command's clock after 420 seconds, or a signal). The tool's own lock,
  the file `lock` in the state directory, then stays, and `fund`, `upload`, `deploy` and `reconcile` are refused as
  `locked`. A person sees that no process of the setup runs, removes that one file by hand, and runs `reconcile`.
- **A send that the relay counted and that got no answer is spent.** Whether it landed is what `reconcile` finds.

### The rehearsal

`setup-rehearsal.mjs` runs all eight steps through the launcher as it is, with stand-ins on this machine in the place
of the two hosts and the tool's fake network behind them. It is the witness between its steps. It checks what was
signed (the bank's two account creations with their exact amounts for exactly the state's two addresses, the upload of
exactly the program file, the creation with its four arguments, each within its fee, each the transaction whose hash
the state records, each signature verified against the key that had to sign), that every send's line was in the
record when the send arrived, that in the relay's own log each send and Friendbot's request is counted directly
before it is passed on, that the fake ledger applied each transaction exactly once, and that nothing is left behind.
Four shows of things that have to go wrong: `--show refusal` (a third send on a record that allows two),
`--show lost-reply` (a send whose answer is lost; `reconcile` finds its outcome by reading alone, asking for exactly
that hash), `--show rollback` (the state put back after a spent send: refused by the witness, and by the relay's
count) and `--show protocol` (a later answer reports protocol 31: the relay stops the run and nothing is sent). For a
rehearsal alone the tool's patience is 6 seconds. A pass says nothing about Testnet.

## The app's mints (stage B of the Testnet plan)

**Run twice on Stellar Testnet, on 28 December 2026, each time on the owner's own approval, which is not the setup's
("What the two real mints showed", at the end of this section). Any further run needs its own.** After a finished
setup, one guest's journey with the app's NFT ledger on Stellar Testnet: the door admits Maya, she chooses Save as NFT,
the server mints once through the relay, her pass shows the saved keepsake, and other code than the server's reads the
token and its owner from the ledger (`testnet-journey.mjs`, `testnet-read.mjs`). The gift side keeps its simulated
ledger, and the database is this checkout's private one.

```
node scripts/pass-nft/outside.mjs run testnet --approval "<reference>" --revision <40 digits> --roots-sha256 <64 digits> \
  --relay-log <a new file> --send-record <the mints' own record> --sends <1 to 10> --mints <1, or 0> --again <0 to 20> \
  --state-home <the setup's state folder> --max-fee-stroops <the most one mint may cost> \
  --state-sha256 <64 digits> --record-sha256 <64 digits, or new> \
  --account <the mints' account, beside the record> --account-sha256 <64 digits, or new> \
  --budget-stroops <the approved budget> --setup-charged-stroops <what the setup was charged> \
  --attempt <this journey's number, or 0> --settle <none, or 1=41234567,2=0> --expect-hash <none, or 64 digits>
```

Every option has to be there. The reviewed way to start it is the wrapper's line `contact-block.sh mint`. The wrapper is
kept outside this repository and is no part of a copy of it. It gives the paths itself and starts only a line that the
lead session has approved by its sum.

- **The state folder** of the finished setup is shown in the sandbox read-only. The server gets the collection's
  address, the issuer and the address text from its state file (`readSetup` in `testnet-settings.mjs`, which opens no
  key file). Each key has a reader of its own: `issuerSettings` for the API process of a journey, `recipientKey` for
  Maya's one browser window.
- **One journey is one attempt, and one attempt is one transaction.** `--mints 1` lets one different transaction pass
  the relay in this run, and the server runs with `PASS_NFT_MAX_ATTEMPTS=1`: a transaction that died ends the request
  as failed, and nothing is prepared a second time. (Without that setting the server would prepare up to three.)
- **What is counted.** The mints have a send record of their own, apart from the setup's, with no Friendbot line ever.
  A different transaction is a send: `--sends` of them over the record's whole life. The server sends the very bytes
  of a transaction again every 5 seconds while it may still land (`RESEND_MS` in `decide.ts`), so the relay lets the
  bytes of a send that this record already counts pass again, at most `--again` times for each, and writes a line
  `again <send> <pass>` before each. Other bytes are a new send and are counted or refused as one. (The relay counts a
  send by the whole body of the call, its id included; the library always writes the same id.)
- **The account** (`mint-account.mjs`) is one small file beside the record that keeps what nothing else keeps: how many
  journeys were started, and what they may have cost. Its first line holds the approved budget for the setup and all
  mints together and what the setup was charged; both have to be what the setup's own state file records, or nothing
  starts. A journey is attempt `--attempt`, exactly one more than the account holds, ten at most, the failed ones
  included. Its line, which reserves the whole `--max-fee-stroops`, is written and synced after the relay is open and
  before Docker or the sandbox is touched; from then on it counts, whatever becomes of the run. A journey starts only
  when its highest fee fits in what is left: the budget, less the setup, less each earlier attempt's charge, or its
  whole reservation while it is not settled. An attempt is settled only by `--settle` on a later line, with the charge
  as somebody else read it from the ledger. No balance is read for any of this: a deposit changes nothing.
- **The witness.** As for a step of the setup: under a lock beside the record (`<record>.lock`) the launcher compares
  the setup's state file, the mints' record and the account with the three sums on its line, and starts nothing when
  one differs. It prints the three sums at its end. A file that was put back is refused by its sum.
- **The protocol.** Every answer to `getNetwork` that passes has to report protocol 30, read as for the setup.
- **`--mints 0` with `--attempt 0` is the run that only reads.** After a run that was stopped between a send and its
  lookup, a request holds a transaction whose end nobody recorded, and the next journey would wait behind it. No
  journey runs, and no key is anywhere in it: the launcher copies the state file alone into a new private folder,
  shows the sandbox that folder in place of the state folder, and removes it at the end; the program inside refuses a
  folder with a key file. The server starts with the feature off and `PASS_NFT_RECONCILE=1`, so its own pass looks each
  such request up and records what became of it, and prepares, signs and sends nothing. The relay passes no send (one
  would stop the run). `testnet-reconcile.mjs` says PASS only when every request of this issuer is at an end that
  nobody has to look at again: saved, with the transaction it names among its own attempts and recorded as succeeded;
  failed, with every attempt closed; or never begun. With `--expect-hash` that transaction has to be among them with
  its end recorded. Anything else when its 150 seconds are over is FAIL: a request still open, one back at the start
  after an attempt, a token that landed and is not saved. Run it after any run that did not end by itself, and start
  no journey before it passes. Do not remove the database in between.

**The rehearsal** (`testnet-rehearsal.mjs`, no network; the wrapper's lines `mint-rehearse` and `mint-show-...`): the
same launcher against a stand-in on this machine behind real TLS, on which the contract of a made-up finished setup can
mint (`testnet-stand-in.mjs`). The rehearsal is the witness between its runs. Without `--show` it is one whole journey:
all seven parts PASS, one send, counted in the record before it left, the issuer's signature verified, token 1 with the
recipient, applied and charged once. The shows: `duplicate` (the ledger takes the mint late, the same bytes arrive
again, each with its `again` line, and are applied once); `refusal` (the record allows one send, a first journey used
it, and the relay refuses the second journey's send and stops that run); `budget` (a highest fee one stroop above what
the budget has left starts nothing, and no account is begun); `interrupted` (the run is ended when its send has
arrived and before anybody hears the answer; then the run that only reads, with no key, finds what became of it);
`price` (the highest fee is one stroop below the first mint's whole fee, the stand-in's price for its resources and
the 100 stroops that the server offers for its inclusion: the server asks the price and refuses before it signs, no
send is tried, the request is BLOCKED with `fee_over_ceiling`, and the attempt counts in the account all the same; the
run that only reads finds the request like that and says FAIL).
They show the path. They show nothing about Testnet. What stays of them is in this checkout's private database:
requests of guests who were on no network, under an issuer made for the rehearsal alone.

**The first mint is dear, the later ones are cheap.** The contract's mint extends the collection's own life to about 30
days when less than about 29 are left. So the first mint that lands after a setup pays the rent for all of that time,
and the mints soon after it do not. That is why there are two highest fees: 65,000,000 stroops for a mint made while the
life is not extended yet, and 5,000,000 for every other one. The rehearsal's first journeys run with the first figure and
need it; the journey after one runs with the second. The stand-in's prices, 52,000,000 and then 150,000 for the
resources, go by one question, whether a token of the collection is issued. They are a model and say nothing about
Testnet's real price. One thing the stand-in does not model: a mint that fails in a real ledger gets its rent back and
extends nothing, so the mint after it is still a dear one.

**What the two real mints showed** (28 December 2026, at `89aac67`; the figures were read from the
ledger by a separate reading program of this project: no run of these tools prints a charge). Token 1, transaction
`1febd8302d6bbe3e639e74f90c5cc29c4a53c6fd1bf9f97cf0e096d8b0693848` in ledger 6492807, allowed at most 51,832,568
stroops under the limit of 65,000,000: charged 45,068,583, the 30 days of the collection and of the contract's program in it. Token 2, transaction
`4d6017c7f76ae30e1c92985aa275693ce5317ad4d9b32af731f24eb204e15f25` in ledger 6493082, allowed at most 195,766 under
the limit of 5,000,000: charged 166,905. And these limits:

- **A token's owner entry lives about seven days.** The contract's mint extends the issued-number record and the
  collection, not the base's owner and balance entries, which start at the network's minimum (token 1: until ledger
  6613766, which is 120,959 ledgers after its mint). A simulated read renews nothing. When its time runs out the entry
  is archived and can be restored, by a transaction that somebody pays for. Nothing here does that: extending it at
  mint, or keeping it alive, is a change to the contract or a paid step, and needs its own review and approval.
- **The run that only reads asks the ledger nothing about a request that is saved.** Both reading runs after these
  mints passed with the relay's count at "0 passed": a request that is SAVED, with its transaction recorded as
  succeeded, is not looked up again. Such a run settles the account and confirms the database's own record. That the
  ledger agrees was shown by a reader outside these tools. The run asks the ledger only for a request whose
  transaction has no recorded end, as in the show `interrupted`.
- **A second journey, from its send to "saved", was seen for the first time on Testnet.** The show `refusal` takes a
  second journey as far as its send.
- **The relay's record calls the phase of a reading run `testnet-journey`**, as it does a journey's. `run_0` in its
  first line is what tells the two apart.
- **The database goes with the collection.** The server numbers the next token from this database. Against a database
  without these rows it would ask for number 1, the contract would refuse it, and the server would mark the collection
  `OUT_OF_STEP` for good (`server/src/lib/tickets/nft/deployment.ts`). Do not remove the database.

**What a third mint showed** (29 December 2026, at `7fc74a0c`, by the judge's path: `npm run keepsake:testnet -- setup`,
`npm run demo:testnet -- --events` and the journey by clicks; the figures are again the reading program's). Token 1 of
a second collection, `CBZOCX24WQMKT2TQK42UG53YVL4T52UEWL7ECAE6NO6B5UOL25Q4X2NT`, transaction
`bd048bd658340ed2ca444125df8b164cc2f84fa84a3b746f1772b9d815668f29` in ledger 6499367, with a highest fee of 410,868
stroops: charged 353,950. It was the first mint of its collection and it was not a dear one. So the heading above says
too little: what is dear is the mint that pays for the 30 days of the contract's program, and the program is one entry
on the ledger for every collection made from the same build. The reader saw the program's life go from ledger 6,612,963
to 7,011,207 with token 1 of the first collection, and still stand at 7,011,207 before this mint, 511,840 ledgers ahead
and above the contract's threshold of 501,120. Both first mints extended their own collection by nearly the same
length, so the difference of 44,714,633 stroops belongs to the program; that is read from the two mints side by side
and not decoded from the fee. When the program has less than the threshold left, the next mint of any collection pays
for the days that have passed. The reader tried a second mint of this token 1 unsigned: the contract refused it with
`AlreadyIssued`. The owner is a wallet that the page made in the guest's browser and that has no account on the
ledger; its owner entry lives until ledger 6,620,326.

**What may be said of the two mints**, in words agreed beforehand: NovaPass minted two keepsakes through its own page and
server to Maya's Stellar Testnet wallet, and a separate reading program of this project, not an outside audit, confirmed
both issuances and the owner on the ledger. What may not be claimed: a check against the ledger by the two runs that only read (they recorded each attempt's real fee
and checked the app's record against itself), verified signatures, artwork that can be reached, display in a wallet,
permanence, or readiness for Mainnet.

## Stop

Press Ctrl-C, or end `outside.mjs`. Every process in the sandbox is killed at once, the scratch database is dropped and
the container is stopped. The data is kept. The next run puts right what the killed one left unfinished.

When `outside.mjs` itself was killed, the sandbox ends with it. Three things can stay: the container, still running;
the socket file, on which nobody listens; and the run's scratch database in the container. The next run removes the
socket file and starts a scratch database of its own. This stops the container:

```bash
node scripts/pass-nft/outside.mjs stop
```

## Start over

Needed when a run says that the pilot deployment is recorded as LOST or OUT_OF_STEP, which the server never undoes; that
the database holds deposits but its simulated ledger file is gone; or that this checkout's database container is gone. Also
when the database already ran an earlier version of the NFT migration. The database and the stand-in are emptied together:

```bash
node scripts/pass-nft/outside.mjs remove
node scripts/pass-nft/outside.mjs run fresh
```

The first line removes the container and the volume that this checkout made, and the folder of the database's socket
file. Before anything goes it asks Docker by the owner value and not only by the name: exactly one container carries
it, the one of this offset's name, of the pinned image, with the recorded volume, and no other volume carries it. It
looks at that folder as well (a real folder of this user's own with its mode, holding the socket and its lock file).
After each removal it asks Docker again, by the name and by the owner value, and fails when anything is left: something else in the
folder is not deleted, and the line can be asked again once it is gone. The ownership record stays and gets a new
random value, last, and only after all of that: the three folders remain this pilot's own. It is also the
way from a container that an earlier version made (with a network and a published port) to one with no network. It is no answer to a stop about ownership, and it refuses in
that case too. The settings, logs and captured mail in `.rig` and the results in `test-results/pass-nft` stay. Nothing
here deletes them.

The picture `public/pass-nft/after-hours-midnight-vinyl.png` stays as well. Neither line above touches it. Where it is
tracked, nothing has to be painted. Where `run paint` made it, keep it and its record `.rig/pass-nft-artwork.json`, and
paint again when either is missing.

## The keepsake in the ordinary demo

Everything above is about the pilot's own rig in its sandbox. The parts below are for the ordinary demo
(`npm run demo`), where the keepsake runs on the **simulated ledger**: a process on this computer, with no blockchain
behind it. Nothing of it is on Stellar, on Testnet or anywhere else, and what the section "What 'integrated locally'
means here" says about the stand-in holds here too.

- **The stand-in ledger can run as one of the rig's own processes**, named `nft-sim` (`scripts/rig/lib/processes.mjs`).
  It is in the list in sim mode only, and only when the rig's ports name one for it. Otherwise the demo runs what it
  always ran.
- **It makes its collection at its start**, from the rig's settings `PASS_NFT_COLLECTION`, `PASS_NFT_ISSUER` and
  `PASS_NFT_BASE_URI`, before its port opens. A collection that is there already stays as it is, with its tokens. When
  the saved one has another issuer or base URI, the process ends with one line that names the setting.
- **Its test controls are off in the demo.** The routes under `/__sim/` (move time, issue, transfer, reset, break things,
  show the state) are there only in a stand-in started with `PASS_NFT_SIM_CONTROLS=1`, which this pilot's own harness
  does (`sim.mjs`) and the launcher never does. Everywhere else each of them is an unknown route.
- **It takes transactions only from this copy's server.** The launcher makes a token for each copy
  (`PASS_NFT_SIM_TOKEN`, kept in the copy's settings file with its other secrets), the server sends it with a
  transaction, and the stand-in refuses a `POST /tx` without it. That keeps out a web page and a program that does not
  have the token. A program that runs as the same user can read the settings file, so this is no more than that. Reads
  are open. The pilot's own harness starts it without a token.
- **Its saved file says what it is**: its first keys are `simulated: true`, a `kind` and a sentence that nothing in it is
  on a blockchain or evidence of a transaction. `npm run rig:reset -- --yes` removes that file together with the database
  only when it says so and lies in this checkout. A file at its place that says anything else stops the reset before
  anything is wiped.
- **The picture's record is tracked** in `scripts/pass-nft/artwork-record.json`: the file, its SHA-256 and its size.
  `artwork-record.mjs` answers the hash only when the checkout has exactly that picture.
- **Without the picture** the server gets no hash and switches "Save as NFT" off, with one line in its log, and the
  pages are told not to show it (`VITE_PASS_NFT=false`): neither a host's guest list nor a guest's ticket offers the
  keepsake. Nothing else in the demo changes.

`npm run demo -- --events` switches the event line and the keepsake on for one start (`scripts/rig/up.mjs`). It starts
`nft-sim`, and the rig's settings take the picture's hash from the tracked record. When another picture is in its place,
they take it from `.rig/pass-nft-artwork.json`, if `run paint` has written one. Without the picture the launcher says so
in one line and starts the rest. A demo started without the option, and with neither `TICKET_EVENTS=1` nor `PASS_NFT=1`
in its shell, has none of this (`docs/RUNNING.md`, "Ticket events and the keepsake", says what each of the two switches
on by itself).

The tests of these parts need no rig and no picture:

```bash
node --test scripts/pass-nft/artwork-record.test.mjs scripts/pass-nft/sim-ledger.test.mjs scripts/rig/lib/processes.test.mjs
```

## The keepsake on Stellar Testnet from one's own computer

For anybody with a clone, with throwaway keys and without the sandbox and the guarded launchers of the sections above:
`npm run keepsake:testnet -- setup` makes a collection of its own, and `npm run demo:testnet -- --events` runs the
ordinary Testnet demo with it. How it is used, what it refuses and its limits are in `docs/RUNNING.md`, "The keepsake on
Stellar Testnet". Which file does what:

| File | What it does |
| --- | --- |
| `judge-setup.mjs` | The one command: `setup`, `status`, `verify <number>` and `show`. It drives the chain tool step by step, asks before anything is sent, goes on where it stopped, and says where the keys are. It signs nothing itself. |
| `judge-relay.mjs` | The one way from this computer to Stellar Testnet. It counts a transaction on disk before it passes it on, and stops at a fixed number of transactions and a fixed sum of fees. It passes only transactions of the named account that this account signed. The setup opens it inside its own process for one step at a time. The demo runs it as the process `nft-relay`, between the app's server and Testnet. It is given no key. |
| `chain/` | As before: the tool that makes the keys, signs, sends and keeps the setup's record (`chain/CHAIN.md`). New in it is one allowed place for that record inside a checkout, `.rig/keepsake-testnet-keys/chain`, and a word for a second upload of a program that is on the ledger already. |
| `testnet-settings.mjs`, `setup-steps.mjs` | As before: the reader of a finished setup, and the table of its steps. |
| `scripts/rig/lib/keepsake-testnet.mjs` | The launcher's side: what a start reads from its shell, what it refuses, the settings, the count of one collection's keepsakes, what is left of the budget, and the API's two keys for the API process alone. |

`demo-clicks.mjs --ledger testnet` walks the clicks against such a demo, and each run of it saves one more keepsake on the
public ledger.

The tests of these files need no network and no rig. In the place of Testnet they put a stand-in on this computer, so a
pass says nothing about Testnet itself:

```bash
node --test scripts/pass-nft/judge-relay.test.mjs scripts/rig/lib/keepsake-testnet.test.mjs
node --import tsx --test scripts/pass-nft/judge-setup.test.mjs scripts/pass-nft/chain/chain.test.mjs
```
