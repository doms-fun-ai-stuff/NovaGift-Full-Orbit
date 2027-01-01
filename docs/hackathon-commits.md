# Commits since 14 December 2026

This public repository has three commits. The list below belongs to the first one. The second was made in a separate copy, so its steps are not listed: a new look of the host's pages and of the introduction, clearer words in the event wizard, and documents and pictures to match. The third changes only documents. Below are the subjects of the commits in our private working repository since 14 December 2026, 00:00 in Toronto, the day submissions opened. The newest is last. A script wrote the list from the history of the first commit.

- **1959 commits since then, all listed below:** 156 merges and 1803 others.
- **125 commits from before, not listed:** 16 merges and 109 others.
- No listed commit was first written before 14 December.

Each line has the day in Toronto, the short hash in the private repository and the subject. 57 subjects are reworded, and the list marks each: the original words named a reviewer, a tool, a branch, an internal report or another private detail of ours, or they held a slip that the new words correct.

```text
2026-12-16 f85f4723 Test Studio with disposable Stellar wallets and make payout queueing atomic
2026-12-17 874cdc21 feat: save NovaGift Skin Studio, gift presentations and local development setup
2026-12-17 fc9db585 chore: remove KALE token gating
2026-12-18 0bad55f5 feat: local dev wallet for wallet-free Studio access; fix Activity sign-in
2026-12-18 3a9629ba chore: add local demo seed for Studio projects and dummy recipients CSV
2026-12-18 f8b69819 fix: correct Studio project progress, timeline and list details
2026-12-19 64083385 Merge Studio Testnet QA harness into the local Studio branch
2026-12-19 3c2253da feat: Full Orbit checkpoint for Studio funding, claims and test rig
2026-12-19 bce6acdb fix: keep sign-in replay records and project retry keys in the database
2026-12-19 6352bd2d test: add the rehearsal suites, transaction runner and offline command
2026-12-19 0dd8bd24 docs: archive Testnet evidence, add public export tooling and rehearsal notes
2026-12-20 5fd1b3fb test: audit every rehearsal transaction against a balance snapshot
2026-12-20 5615dbcd test: live Testnet rehearsal evidence, open-and-track journey, audit hardening
2026-12-20 e57b557a fix: remove the QR code from the event poster; count expired gifts in the projects list
2026-12-20 dc8996e2 test: harden rehearsal tests an independent review found weak
2026-12-20 9ad44567 test: correct evidence labels and close two audit holes
2026-12-20 e295e93a docs: review every public document, fix broken references, add a link checker
2026-12-20 97fbde7e test: redact claim links in the judged journeys' failure reports
2026-12-20 da778b85 docs: close the gaps a first-time judge hit in the export rehearsal
2026-12-20 2dfb15a1 test: close the remaining claim-code leaks in test output
2026-12-20 149ce098 test: audit rules per entry kind and for conflicting duplicate records
2026-12-20 586eb0a3 docs: correct limitations two reviewers disproved; leave Blender sources out
2026-12-20 f861699d fix(server): close wrong-recipient and stuck-payout paths found in final review
2026-12-20 cdf2a02e fix(web): honest statuses, safe exports and invites, working poster download
2026-12-20 d4e6b93e docs: describe the corrected behaviour and the limitations that remain
2026-12-20 67afcc07 fix(server): second review round: reconciler pages, Assigned paths, invite and link races
2026-12-20 3c4a6011 fix(web): second review round: current data in exports, coherent progress, plainer wording
2026-12-20 4dc0a003 test: independent money check and audit roles
2026-12-20 f3f93139 docs: say exactly what the money check proves; limitations after round two
2026-12-20 61fab3d1 docs: limitations and operating conditions from the final review
2026-12-20 f28400d0 docs: working notes on the state of the build, with dated notes on the earlier ones (reworded)
2026-12-20 aa46761f fix(server): third review round: send states its recipients; an exported ticket is not emailed unasked
2026-12-20 b583fa2e fix(web): third review round: changed-gift notice, no wallet request without a click, exports through handouts
2026-12-20 6df623ec test: journeys for the third round; database suites in the rehearsal; evidence keeps records keyed by public ids
2026-12-20 5a2bcc23 docs: describe the third-round behaviour; remove three limitations that no longer hold; re-measured counts
2026-12-20 f32fd016 fix(server): review follow-ups: same-address re-invite stays idempotent; Assigned tickets can be downloaded
2026-12-20 d7e0de1c fix(web): review follow-ups: a replaced payment can be found again; true wording in edge cases
2026-12-20 cf75ecc2 docs: correct statements two independent reviews found untrue; recovery controls; re-measured counts
2026-12-20 49385e69 fix(web): last review items: no wallet request when nothing is due; a forgotten payment stays forgotten
2026-12-20 ce90cdab docs: funding is read before any wallet request; Check this payment; per-ticket confirmation
2026-12-20 6c5d6316 fix(web): the pay button and the wallet always name the same amount
2026-12-20 9d59bab8 test(qa): the QA fixture removes its throwaway database's volume
2026-12-20 00e702b5 evidence: live Testnet rehearsal of the corrected candidate, 2026-12-21
2026-12-20 7f3e822f docs: working notes on the corrections and the rerun, and the list of Testnet transactions, 2026-12-21 (reworded)
2026-12-21 b483c859 docs: working notes on what to correct before the freeze and what to check on 27 December (reworded)
2026-12-21 9a95b073 fix(server): a Save My Spot whose email cannot be sent is undone
2026-12-21 0c1ebdbd fix(web): Release spot in Studio; true wording for ended spots and failed refunds
2026-12-21 5623282e test(rehearsal): the Release spot journey joins the offline rehearsal
2026-12-21 3627c6b5 docs: Save My Spot recovery, Release spot, and two limits stated plainly
2026-12-21 b96c09da fix(audit): the two wrong-payer scenarios fail the evidence audit
2026-12-21 196b85b9 fix(rig): the money check reads again while money is landing
2026-12-21 dcb185d1 fix(server): review follow-ups for the Save My Spot undo
2026-12-21 1b2e93bb fix(web): review follow-ups for Release spot and the refund status
2026-12-21 750b0ee7 docs: review follow-ups (the failed-undo case, resend time limit, one phrase)
2026-12-21 4a5798de fix(audit): review follow-ups, two more wrong-payer cases and a true closing line
2026-12-21 97125b1a test(rig): the money check's read order, exit code 3 and UNSTABLE are tested
2026-12-21 864a1d01 docs: restore the claim-limit paragraph that the previous commit took in by mistake
2026-12-21 de30c6de fix(rig): the evidence sanitizer keeps records keyed by an asset
2026-12-21 28aa5f38 fix(server): the server says whether a spot ended early
2026-12-21 f21777a4 fix(web): ended or expired follows the server, not the device clock
2026-12-21 775397a8 test(rehearsal): a repeatable claim-throughput measurement
2026-12-21 c9ec34b4 docs: working notes on the corrections and on what to check on 27 December (reworded)
2026-12-21 8e725d87 fix(qr): isolate ticket and venue claim limits with accurate retry advice
2026-12-21 c8e714b2 Separate verified venue traffic and reconcile due signed payouts before queued jobs
2026-12-21 3f3cfbd5 Recover QR receipts and cooldowns without replaying claims or confirming unsettled gifts
2026-12-21 a9963e62 Exercise venue cohorts, mobile recovery and worker failures on an isolated simulated ledger
2026-12-21 f50b7210 Verify both failure-report formats and cross-check browser and independent evidence
2026-12-21 7fd0186a Pace sequential organizer fixture reads while preserving simultaneous overbooking checks
2026-12-21 aa5eb11b evidence: the 183 XLM Testnet run of 2026-12-21, made on revision 8e725d8
2026-12-21 54b9a6de fix(guest): a paid guest who taps again keeps their receipt (R3)
2026-12-21 9e5ac83a fix(guest): a reopened ticket on a shared phone no longer says "you entered" (R4)
2026-12-21 07e1f949 test(guest): pin that a receipt says "Paid" only with a transaction hash (F7)
2026-12-21 778b2a17 fix(guest): the wait notice says what actually happened (F9, F5)
2026-12-21 546f8185 fix(studio): "nothing to take back" no longer says "already refunded" (O2)
2026-12-21 173b3e48 Studio no longer says a signed, unconfirmed payment is "still held"
2026-12-21 9f3ccfc3 Studio's Reserved figure no longer says "not yet paid"
2026-12-21 b26ccf9f Studio says when its money figures may be out of date, and waits as the server asks
2026-12-21 e07c361b Studio reads its money figures far less often on a busy event
2026-12-21 67ba74af Studio no longer marks unchanged saved spots as out of date
2026-12-21 7813f89e Studio windows of one browser share one reader of the money figures
2026-12-21 1fd1b7e9 Fund with wallet says a refused check of the amount due is temporary
2026-12-21 11a0b6e0 Rehearsal: Studio in three windows during a busy event (sim)
2026-12-21 9e4e594e Studio money feed: drop an input it no longer uses
2026-12-21 39158968 test(web): npm test -- --maxWorkers=4 runs instead of stopping
2026-12-21 2a198660 test(rehearsal): the runner's evidence check no longer fails on account ids that spell XDR
2026-12-21 612d71ec test(web): unit tests stay off the network, and a test that tries fails naming the address
2026-12-21 b3b7c38f fix(rig): the Prisma CLI no longer reports usage to checkpoint.prisma.io
2026-12-21 cebf9d73 test(web): the network guard also stops http requests to bare IP addresses
2026-12-21 60180d71 fix(web): a guest page that loses one of its files reloads itself instead of loading forever
2026-12-21 4de5466b fix(docker): the gateway's log no longer shows ticket codes, Claim Pass tokens or wallets
2026-12-21 56550ead test(web): the boot-screen test type-checks without @types/jsdom
2026-12-21 f034ecf3 test(docker): the gateway's log redaction is checked without starting the stack
2026-12-21 9daf0e6c docs: the limits, test counts, legacy suites and Docker checks as they are now
2026-12-21 9ce0f582 test(guest): pin two more R3 rules (review T1)
2026-12-21 ee504b9a Studio reads the payouts list at every reading, so a failed payout always shows
2026-12-21 927bca33 Studio's saved spots keep their own time and are re-read from what the feed saw
2026-12-21 1eafa454 Studio orders its readings by a counter and ages them by a clock that never runs back
2026-12-21 59983f5a Studio windows share their readings without ticket codes or emails
2026-12-21 4cf74b3f A Studio window that is not the reader keeps the promise of its note
2026-12-21 d019e3e9 A Studio window's own read of new saved spots waits as told and keeps its note
2026-12-21 f4da20be fix(guest): a payout that could not be confirmed keeps being checked (H5)
2026-12-21 be49fc00 Studio keeps reading while anything shown can still change, and says when figures are final
2026-12-21 d92b7fa9 Studio reads its figures again at once when the server refuses what the page offered
2026-12-21 69640fea Studio shows Paid beside payout rows that agree, or says they are being reconciled
2026-12-21 8b57a8d9 Studio's header "Updated … ago" follows the same reading as "Figures as of" and keeps counting
2026-12-21 c5694f0c A Studio window takes over from a reading window that is frozen or offline
2026-12-21 2844a13c A hidden Studio window reads nothing, and catches up when it is shown
2026-12-21 378c23b5 A Studio window keeps its own fresh answer when another window's reading ties with it
2026-12-21 5660ac62 Rehearsal: Studio on separate devices, and with a frozen reading window (sim)
2026-12-21 1307b6bc fix(web): the loading screen's retry never reloads a page that is already showing
2026-12-21 973c84f6 fix(docker): the stack starts again on Docker engines older than 25
2026-12-21 76169223 fix(server): sim mode's health report asks no public server
2026-12-21 ce0d33b6 fix(rig): the rig's logs no longer show a ticket code or wallet when the API is down
2026-12-21 032533ac fix(web): the loading screen no longer blames the connection for a server error
2026-12-21 2f809075 fix(docker): when the stack does not come up, docker:up says which service and why
2026-12-21 8df53342 test(rehearsal): the evidence check stops flagging public ids and catches more leak forms
2026-12-21 8c94896c test(web): the network guard also stops DNS resolver queries and synchronous XMLHttpRequest
2026-12-21 d8765328 docs: screenshots and wording after the corrections; sim mode's outside calls stated
2026-12-21 1b0b39f8 docs: working notes on the state of the build and the corrections, with a revised plan (reworded)
2026-12-22 f5cc7aaa snapshot: preserve the local ticket-only Event Mode base for Pass Wallet
2026-12-22 282f3b7d Add the guest Pass Wallet, personal ticket artwork and admission keepsakes
2026-12-22 6b89e08f Use the NovaGift signature and offer two small centred leather wallet imprints
2026-12-22 d6a7d2c9 Set the raised ivory clover and arched NovaGift lettering on all pass wallet leathers
2026-12-22 a589ea90 Connect the local ticket simulator and wallet to the NovaGift preview sidebar
2026-12-23 0584a116 fix(claims): re-check a QR claim after the wallet lookup (a second builder's change, taken as is) (reworded)
2026-12-23 cf39d798 feat: Build B of the offline rehearsal, taken as is (frozen tree 30b9c637)
2026-12-23 f17f8bf0 fix(web): a gift paid for in a second tab is emailed, and a tab whose gift went out elsewhere says so
2026-12-23 18b2bbb1 fix(web): the header shows her Aura Points about two seconds after the page signs in, not "Sign in" for up to 30
2026-12-23 7bf57ff0 test(server): a QR claim is refused on PostgreSQL when the ticket's contact changes during the wallet lookup
2026-12-23 1187cc38 test(rig): the gift exchange gets its three README pictures from a spec of its own
2026-12-23 fd35998e fix(web): a paid gift's page names no network until the server has said which
2026-12-23 6f69430d fix(web): a project in Studio's list opens with the keyboard
2026-12-23 760ae5a1 fix(web): Add recipients says a Stellar address does not decide where the gift goes
2026-12-23 16ed8146 fix(web): an empty Activity list says it covers envelopes only, and where gifts are
2026-12-23 4ab36d58 test(rig): the sending test persona is called Jules
2026-12-23 e2809969 test(rig): the exchange spec's part E names the four defects that are still open
2026-12-23 bca40ec9 test(rig): P3 fails when the second tab does not say the gift was emailed
2026-12-23 770c452a fix(web): the Aura Points check keeps a mark of the session, not the session itself
2026-12-23 6035256d fix(web): a paid gift's page names a network only when the server has named one
2026-12-23 c8fe6bad fix(web): editing a recipient says a Stellar address does not decide where the gift goes
2026-12-23 9e35bd1a test(server): a QR claim is refused on PostgreSQL when the ticket is unassigned during the wallet lookup
2026-12-23 760f2461 test(rig): the first exchange picture waits until the header shows her Aura Points
2026-12-23 2479b290 docs(readme): untrue counts and limitations replaced; the thank-you, the rehearsal commands and the open limitations stated
2026-12-23 73a665f8 docs(running): untrue statements replaced; the thank-you and the bell, the rehearsal commands, migrations and LISTEN_HOST described
2026-12-23 6fa0cd96 docs(agents): failure screenshots corrected; the rehearsal commands, specs and the loopback check added
2026-12-23 5877e26e test(rig): the persona smoke test waits for the payout row it expects
2026-12-23 33862549 docs: figures at this head, the two-tab limit, and the pictures regenerated
2026-12-23 865a0306 docs: Docker run on this head; two sentences about the thank-you corrected
2026-12-23 172a90d3 test(server): bound gifts, written first and failing: who may do what, the setting off, races, ordinary gifts unchanged
2026-12-23 f8bd9ab1 feat(db): three optional bound-gift fields on a pass, and its email made optional
2026-12-23 76013f4e feat(server): the bound-gift core library: the type, the locator, the recipient, the binding check, the two views
2026-12-23 f7c556b3 test(server): B-22, the sender cancels an uncollected bound gift, written first and failing
2026-12-23 7b3fd8cd test(server): a sent bound gift cannot be deleted by its recipient row or its project
2026-12-23 f7380928 feat(server): the BOUND_GIFTS setting, off by default, for making new bound gifts only
2026-12-23 5e5af110 feat(server): the older routes refuse a bound gift by its stored type; the collect and reply cores can be called for one
2026-12-23 3516dc0d feat(server): a recipient can be bound to a wallet, and sending makes a bound gift with no link token
2026-12-23 97c389d6 feat(server): the bound-gift routes: the link, collect, reply and the sender's record
2026-12-23 0c55c5c4 test(server): B-18, the existing worker opens the missing account with the 3 XLM of a bound gift
2026-12-23 94d09f68 test(server): B-23, a bound gift can be thanked after its expiry once paid, written first and failing
2026-12-23 f394af1a fix(server): a bound gift keeps its one thank-you open after its expiry, once the payment is confirmed
2026-12-23 f97481a5 test(server): the collect core refuses a bound gift for any wallet but the stored one
2026-12-23 b26cd2dd test(rig): the test sender is called Jules, in the rig tests and in the two README pictures that show the name
2026-12-23 6ba617b0 test(rehearsal): the rehearsal wipes its copy before the judged journeys, as a step of its own
2026-12-23 d69773a9 test(rehearsal): a busy evening that is never reset: one press of Fund with wallet after 250 payouts in ten minutes
2026-12-23 dba8154a S29: test(server): the Studio mails as they are today, and the checks for the NovaGift layout, written first and failing
2026-12-23 65aaf547 S29: feat(server): one NovaGift layout for the Studio mails: the wordmark, a logo-blue action, a reference, and the link to copy in plain text too
2026-12-23 d89aecf0 S29: style(server): the reference cell states its size once
2026-12-23 fcfbbd17 S29: test(server): the gift-title test uses the neutral address jules-friend@example.test
2026-12-23 a4bf8720 S29: feat(server): the gift email carries the reference of its gift
2026-12-23 2d355227 S29: feat(server): a reminder carries the reference of the gift or spot it is about
2026-12-23 cc9296bb S29: feat(server): the invitation and the saved-spot email carry their reference; a link sent again keeps it
2026-12-23 e1e82af1 feat(rig): the simulated ledger closes an empty ledger every 5 seconds while idle
2026-12-23 efd8bc11 test(rig): the simulator's answers pinned as the deposit reservation reads them; a ledger's own paging token corrected
2026-12-23 5b97bc9f test(rig): the command-line idle-close test lets the simulator pick its own port
2026-12-23 ea1d7dfe test(rig): a transaction must not enter a ledger that closed after its time limit
2026-12-23 fd017a1f fix(rig): the simulator reads the clock once for a transaction and its ledger
2026-12-23 af85e7f7 test(rig): losing the idle file must not move the simulated ledger number back
2026-12-23 5a7a5d8f fix(rig): the simulated ledger number never falls back when the idle file is lost
2026-12-23 c9c4636a S02: the new look's three tokens in both themes, and the logo-blue pill as a class nothing uses yet
2026-12-23 ec8f1164 S01: bring in the art for the new gift designs (files only, nothing loads them)
2026-12-23 f424b64d S04: shared form and dialog pieces of the new look, without a new package
2026-12-23 9fbef4e5 S05: notices in the new look, with Dismiss, swipe, Clear all and a project label
2026-12-23 efafd738 S06: the privacy banner, the page-not-found page and the two old project pages in the new look
2026-12-23 4382d364 S13a: the Open page in the new look
2026-12-23 ae721704 S18: the Activity page in the new look
2026-12-23 3c0c8d12 S05: the stack of notices closes again after a notice is put away with its button
2026-12-23 09027c93 S19: fixtures of every stored design, built before the design contract changes
2026-12-23 3c5f2285 S19: tests first, failing: the design contract for editions 3 to 5
2026-12-23 3f5ee5c1 S19: the design contract learns editions 3 to 5, with one schema to read a stored gift and one for a new gift
2026-12-23 3cb56fe1 S19: a stored design through a real PostgreSQL jsonb column, read back as chosen
2026-12-23 3ba006d4 S19: tests first, failing: no route stores a design of editions 3 to 5 until the browser draws them
2026-12-23 725cf9d2 S19: no route stores a design of editions 3 to 5 until the browser draws them (one gate), and the points check is held on all four routes
2026-12-23 5f9dc5d5 S20: tests first, failing: the 22 current designs in the catalogue, each drawn with its own picture
2026-12-23 bc9a8687 S20: the catalogue offers the 22 current designs, each drawn with its own picture, and editions 3 to 5 are issued
2026-12-23 47239fc4 feat(rig): a rig started with RIG_BOUND_GIFTS=1 lets gifts to a wallet be made; any other start leaves them off
2026-12-23 c40b8c99 feat(server): the public settings say whether a gift to a wallet can be made (one boolean, creation only)
2026-12-23 5363b771 feat(web): the app reads from the public settings whether a gift to a wallet can be made
2026-12-23 750c2ed7 feat(web): the gift form can send to a wallet, after the sender confirms the network and the whole address
2026-12-23 f96b52a8 feat(web): Studio can add a recipient by wallet and confirms each wallet before sending
2026-12-23 784290b1 feat(web): after a gift to a wallet is created the sender sees "Invitation created", shares its link, and has its record in Studio
2026-12-23 7801711a feat(web): the page of a gift to a wallet: generic for everyone but the recipient, who opens, collects once and replies once
2026-12-23 f30c612f test(web): Add recipients "To a wallet" on its own: what it says first, Back from the review, the address as stored
2026-12-23 e6364f51 fix(web): the gift page restores a wallet this browser had already connected, so a returning recipient is signed in
2026-12-23 a0ed0435 test(rig): the rehearsal of one private gift: Jules sends to Maya's wallet, Ari and a signed-out visitor see nothing, in two runs (feature on, feature off)
2026-12-23 916195fc fix(web): Studio no longer says a gift to a wallet was "sent": its row reads "Invitation created, waiting to be collected"
2026-12-23 a0af3204 test(web): the new form tests paste a wallet address instead of typing it key by key
2026-12-23 17584b7a test(web): the gift page when a second wallet signs in with no signed-out moment, and presses on Collect before its answer
2026-12-23 fc29638c test(web): Add recipients falls back to its first way when the settings answer flips to off on "To a wallet"
2026-12-23 66bcc004 test(web): a gift whose binding differs in Studio is a changed gift, and its Studio version cannot be taken from the front page
2026-12-23 a86d903a test(rig): B-10 allows the note with no session only in the measured gap after a sign-out in another tab, and records that gap
2026-12-23 cb551c1b fix(server): a bound recipient whose gift cannot be paid is refused when it is added, before anything can be funded (rule G9)
2026-12-23 e25471ee fix(web): the confirmation says, before the sender confirms, when a gift is too small to open a wallet that is not on Stellar yet
2026-12-23 f856eb71 fix(web): a gift to a wallet that is paid for and then refused says where the money is and how to go on, and money taken back is not asked for again
2026-12-23 0ee39f10 fix(web): a gift to a wallet whose sender gave no name says so instead of "Someone sent you a gift"
2026-12-23 2fb11d0f fix(web): Studio says one true thing about a gift to a wallet: one status in the list and the record, no promised thank-you that cannot arrive, no take-back offered after the take-back
2026-12-23 69b450b4 test(rig): the journey covers the hands-on corrections: the refusal before any payment, a gift made in Studio, one status on the Studio page, and the take-back
2026-12-23 fea8ea2d fix(server): one request adds at most 10 recipients by wallet, so it makes at most 10 ledger reads
2026-12-23 0d4ed12b S03: the device's preferences and the motion hook are in the app, mounted above every route
2026-12-23 b24dbde4 S03: one answer to "is motion on": the gift stage and the thank-you card read the motion hook
2026-12-23 d6849ebb S03: the notices are still when motion is off in the app, as they already are when the device asks
2026-12-23 4c2c39b3 S14: the Studio projects list in the new look, usable on a phone
2026-12-23 1e534a35 S16: the project wizard and Add recipients in the new look
2026-12-23 05a0e46c S14: the project's name can be pressed again in the Projects list
2026-12-23 57c15ca6 S17: the guest pages in the new look (ticket, emailed gift, receipt, thank-you)
2026-12-23 574301da S21a: the 3D model code of editions 3 to 5, in its own folder (nothing loads it yet)
2026-12-23 6c209a9b S21a: tests first, failing: which model draws a gift, when it is loaded, and that money and words never wait for it
2026-12-23 24e36456 S21a: a gift of editions 3 to 5 is drawn in 3D and opens like the others; a model is loaded only when it is about to be drawn
2026-12-23 ff28f3cd S21a: the gift form and Skin Studio mount the 3D gift on arrival again, as before this step
2026-12-23 525c84c1 S21b: the platform's two pictures, the cannon and the two pickers, in the collection folder (nothing loads them yet)
2026-12-23 499d4070 S21b: tests first, failing: the platform, the confetti, the record and the ribbon initial
2026-12-23 63db47ba S21b: a gift can stand on the pale platform, confetti comes from a cannon, the record can be paused, and two gifts take a ribbon initial
2026-12-23 e9dd9f58 test(web): failing first: a paid gift's page asks for the thank-you state once under StrictMode
2026-12-23 1404653a fix(web): a paid gift's page asks for the thank-you state once, also in the development build
2026-12-23 b3b3d7e3 S09: the header's controls sit on the header as one quiet group, and their panels are plain cards (a sheet on a phone)
2026-12-23 b40ea018 feat(server): the rule for Run it again: what a new draft takes from a project that ran, and nothing else
2026-12-23 e626ca32 feat(server): a host can run a project again: one request makes a new draft of their own, safe to repeat
2026-12-23 0c9816a3 test(server): Run it again on PostgreSQL: the six acceptance checks against the stored rows
2026-12-23 7f18113e feat(web): the browser can ask for a Run it again draft and keeps what the draft starts from until it is used
2026-12-23 3f62eab2 feat(web): a host sees Run it again on a project page, names the new draft, and lands on it with its design, message and suggested amounts
2026-12-23 c8f92889 test(rig): Run it again walked in a browser on the simulator, for a Standard project and a QR event
2026-12-23 4e2ca36a test(rig): the Run it again walk no longer needs a minute to pass between the two wizards
2026-12-23 b536f6f1 feat(server): a Run it again draft keeps what it starts from in its own stored row
2026-12-23 a20d38dc fix(web): a Run it again draft shows what it starts from wherever it is opened, and says when a message was left behind
2026-12-23 8ae496fe test(rig): the Run it again walk reads the draft's start from its stored row and from a second browser
2026-12-23 4725db44 fix(server): a message that names a recipient by a short or unaccented name, or holds a date in a plain form, is no longer carried
2026-12-23 8dea75ce fix(server): only plain words are carried as a reusable message: no digit, address, link or payment reference in any form
2026-12-23 20fbfefa fix(server): Run it again no longer loads a project before knowing it is the caller's
2026-12-23 dc6839dd fix(server): a stored value the start cannot hold no longer refuses Run it again as the host's mistake
2026-12-23 7dfa5fe9 test(server): the I-2 test says truly which carried values the draft's own columns hold
2026-12-23 8010fd6d feat(server): the host can edit or drop the message and signature of a Run it again draft, under the same rule as carried words
2026-12-23 a77c9cc0 feat(web): on a Run it again draft the host can edit the message and its signature, or leave them out, and keep the design
2026-12-23 42a91fda fix(web): a QR draft made by Run it again is no longer shown as a creation that stopped
2026-12-23 5c2acbea fix(server): only a project that was set up can be run again
2026-12-23 04e16203 fix(web): Run it again is offered only on a project that was set up
2026-12-23 5ccfa455 test(rig): the Run it again walk covers the host's own words, the truthful draft page, and the set-up rule, and paces its reads
2026-12-23 18c177d6 feat(web): a host can write a message and a signature for a Standard project at Prepare funding
2026-12-23 3183057e test(rig): the walk types the campaign's message and signature in Studio, and a wallet gift shows the signature
2026-12-23 27d8eac3 feat(db): the deposit reservation tables, their one-at-a-time indexes and the settlement trigger
2026-12-23 db443366 feat(server): the deposit reservation, the reconciliation of the owner's payment history, and their two routes
2026-12-23 6b4fd31e feat(server): mount the deposit reservation routes before the Studio routes
2026-12-23 26c6edc2 feat(server): the general payment builder refuses a project's deposit memo
2026-12-23 59510ec7 fix(server): a draft with a deposit reservation is deleted only when no payment for it can exist
2026-12-23 ff63e6cc feat(studio): a project's deposit is prepared and reserved by the server before any wallet is asked
2026-12-23 ff9f2516 test(server): the deposit reservation pinned: unit, route, PostgreSQL and acceptance tests C-22 to C-25
2026-12-23 de147b6d feat(rig): the money check names every incoming payment credited to no project; the doctor checks the reservation's indexes and trigger
2026-12-23 cfcec0dc test(qa): the QA harness funds projects through the deposit reservation, and checks it
2026-12-23 b409a38f test(rig): the recipient and exchange rehearsals run on the deposit reservation
2026-12-23 4e329a0c test(rig): the busy-evening scenario on the deposit reservation: A, B1 and C are no longer declared to fail
2026-12-23 c9027d3a docs: the deposit reservation in the running notes
2026-12-23 aac0e038 fix(server): prepare reads the owner's account before the history; prepare's 200 answer says the server's time
2026-12-23 627e6ea9 fix(studio): the window's reservation key survives a reload; four refusals say what to do next
2026-12-23 0018e4dc fix(server): no payment is offered for an event its organizer has ended
2026-12-23 a0ef1f84 fix(studio): an ended event is said as that, before and after the wallet
2026-12-23 da7d3c10 fix(studio): corrections from the acceptance verifier's review of the kept reservation key
2026-12-23 768a9865 test(server): the amount due under the event row lock is proven again
2026-12-23 0bca8782 Test the default and validation for VERIFIED_NAMES
2026-12-23 217fb375 Gate verified names behind an opt-in server setting
2026-12-23 484a66a5 Test wallet and network claims on existing routes and give token fixtures a network
2026-12-23 90bb351d Bind SEP-10 sessions to the configured network and assign a session ID
2026-12-23 885c6762 Count ledger starts from outside the identity reader across rolling windows
2026-12-23 140b0fda Share a bounded account reader across identity requests and distinguish an unavailable ledger
2026-12-23 3a0ce92a Exercise signer policy through signed challenges and fake ledger reads in replay tests
2026-12-23 d03188c6 Check sole signer and all thresholds at sign-in and record pending activation
2026-12-23 38be260c Specify private exact lookup, reservation races and immutable PostgreSQL names over existing contacts
2026-12-23 ed4ebfa4 Test network-private contact operations, verified provenance, rollback and ledger effects
2026-12-23 9d4f29a3 Enforce permanent normalized names in PostgreSQL and preserve existing contact books
2026-12-23 92164d10 Add authenticated reservation, owner consent and session-limited exact name lookup
2026-12-23 12dfddc9 Scope contacts by network and derive labels from current ledger and lookup results
2026-12-23 cf99ae32 Test gift name rechecks including consent withdrawn during a ledger read
2026-12-23 b5017eff Provide a read-only name recheck for the later gift integration
2026-12-23 434c1d35 Verify the shared budget at fetch and trace a pending session across routes
2026-12-23 b2c59faa test(server): the name suite creates its private schema only if the connection has not
2026-12-23 0dc497f7 Add session-aware name requests and verified contact saves
2026-12-23 82491baf Explain signer and ledger refusals at sign-in and check the challenge network
2026-12-23 82733fa1 Reserve permanent usernames and manage exact lookup consent in Settings
2026-12-23 33a56300 Show current contact labels and confirm exact name matches before saving
2026-12-23 3f313984 Reset private views on wallet or network changes and discard late reads and writes
2026-12-23 de0b6838 Keep contact checks available during an owner outage and exercise a two-wallet collision
2026-12-23 11f136a6 Exercise disabled keys at zero thresholds and direct Contact updates
2026-12-23 31d7efc7 Specify reserved spellings and compare generated names against PostgreSQL
2026-12-23 98bbb748 Apply underscore-insensitive reserved words and block the product anywhere
2026-12-23 ddfe9309 Specify case-only public lookup and confirmation of stored spelling
2026-12-23 1f8217c0 Accept capitalization changes only and show the stored name before saving
2026-12-23 d4eb27ab Prove identical bound gift access for all three signed-in account states
2026-12-23 1195364f Require the displayed network and a checked sender for gift resolution
2026-12-23 ef1e0e11 Specify unchecked sessions, passing policy reuse and reserved capacity for fresh reads
2026-12-23 79b86ff8 Reproduce refused replay, new key traffic and the hour of Contacts browsing
2026-12-23 3cabff54 Issue unchecked sessions, reuse passing signer checks and protect fresh ledger capacity
2026-12-23 c1efb6d6 Reject missing display networks and unchecked senders before gift resolution
2026-12-23 aeb21b9f Limit verified challenges per wallet and group ledger starts by source address
2026-12-23 a762045e Specify cache-only contact views, ages and ownership during individual refresh
2026-12-23 e922d6c4 Render aged contact labels without reads and refresh one saved address on request
2026-12-23 22478a35 Keep underscore removal compatible with the server ES2020 target
2026-12-23 526f52ac Specify wallet limits, existing-name short circuit and retry guidance
2026-12-23 557dded5 Limit reservations and lookups across sessions and send retry guidance
2026-12-23 2671ebc0 Specify wallet rechecks from Contacts and Settings without signing out
2026-12-23 943c4b08 Explain unchecked sessions and let the wallet approve a replacement in place
2026-12-23 10073168 Cover individual contact refresh, response isolation and visible expiry
2026-12-23 bd008030 Refresh by saved contact ID and retire aged labels without polling
2026-12-23 2e84c175 Test that a gift confirms the canonical spelling displayed by the preview
2026-12-23 83aad57d Check the displayed spelling before and after the fresh gift read
2026-12-23 5ce2070c Require public-only case matching in the database query itself
2026-12-23 0e253bd5 Use literal ASCII case equality on public spellings without consulting the uniqueness key
2026-12-23 5d0f8386 Prove that sign-ins and contact checks share a rolling one-second limit
2026-12-23 04dafeaf Reproduce contact activity leaks between viewers, networks and sign-ins
2026-12-23 8024d534 Isolate contact checks by network, viewer, row and address from signer and gift reads
2026-12-23 aecaca3d Specify the per-wallet contact check allowance and retry boundary
2026-12-23 5ce94e14 Limit explicit contact checks to ten requests per wallet per hour
2026-12-23 235df17b Cover contact check retry guidance and preservation of the previous age
2026-12-23 eb59f289 Explain the wallet’s hourly contact limit using the server retry time
2026-12-23 72443504 Include verifiedNames in public settings before sign-in
2026-12-23 88e534c3 Offer name controls only when public settings enable them
2026-12-23 3c69dddc Age contact labels from the returned row across redraws and sleep
2026-12-23 23dd1359 Apply a saved address before resetting contact filters
2026-12-23 e4f41eda Clear verification and the linked name after an unsuccessful contact check
2026-12-23 f1880066 Re-read lookup consent after an uncertain visibility update
2026-12-23 861883a3 Provide shared settings in the Contacts sign-in tests
2026-12-23 dcbae5b7 Respect server retry deadlines in reservation and lookup forms
2026-12-23 8c48bc86 Preserve contact drafts on approved wallet rechecks and explain late or unchecked results
2026-12-23 3de406bd Keep search results and concurrent row checks independent
2026-12-23 60cfed07 Offer an owner read before retrying an unconfirmed reservation
2026-12-23 bcd34495 Tailor pending and unchecked wallet guidance to available actions
2026-12-23 cacba6a6 Exercise the generation guard when a lookup returns to the original session
2026-12-23 ab13bed5 Check held name updates, contact saves and row checks across wallet replacement
2026-12-23 d8589792 Prove a double press issues only one reservation, lookup or by-name save
2026-12-23 784631ba Assert zero wallet signing calls through both save paths, editing and deletion
2026-12-23 dbe0f520 Retire expired contact readings even if the device clock moves back
2026-12-23 1bc11cdd Hide the previous lookup state until the visibility request settles
2026-12-23 63fd25c5 Unmount identity views before clearing their test sessions
2026-12-23 ce46a8d7 test(server): the two settings tests know each other's field and pin both switches
2026-12-23 1f2dbca0 fix(server): the worker's log names a mail by its template, never by its recipient
2026-12-23 aa6b04c6 fix(web): "Open a gift" opens the link of a gift to a wallet
2026-12-23 5161a622 fix(server): Run it again leaves one person's ribbon initial behind, and the draft names its design as the gift does
2026-12-23 7919587d test(server): a Standard project whose gifts were all sent is offered no more payments (failing)
2026-12-23 41461fd2 fix(server): a project whose gifts were all sent is offered no more payments (gifts_sent)
2026-12-23 0e13b214 test(web): the page's words when a project's gifts were all sent (failing)
2026-12-23 319bb538 fix(web): say that the gifts were sent when the server refuses the payment for it
2026-12-23 763abc06 test(server): an End, or a send, during the asking-again releases no stored bytes (failing)
2026-12-23 97e9fe14 fix(server): the status is read again after the lookup, before stored bytes go out
2026-12-23 bac84f5d test(server): a look that found no record stores no position (failing)
2026-12-23 e085dabb fix(server): a look that found no record stores no position
2026-12-23 ae19183d test(server): an account seen and then not seen in one request is no empty history (failing)
2026-12-23 feb1c3cc fix(server): an account seen and then not seen in one request is no usable answer
2026-12-23 5a6badf3 test(server): the payment that took a reserved sequence number is recorded (failing)
2026-12-23 201716d0 fix(server): the payment that took a reserved sequence number is recorded before anything new is released
2026-12-23 9ab1b90d test(server): the walk to a reserved slot goes on where the last one stopped (failing)
2026-12-23 b508e37f feat(db): a reservation keeps the place of the walk to its sequence number
2026-12-23 2f762125 fix(server): the walk to a reserved slot goes on where the last one stopped
2026-12-23 59425feb test(server): an owner whose wallet is the distribution account is offered no payment (failing)
2026-12-23 211e89f0 fix(server): an owner whose wallet is the distribution account is offered no payment
2026-12-23 27b3965b test(server): an unmatched payment of another project names that project (failing)
2026-12-23 4ace7db8 fix(server): an unmatched payment of another project is answered with that project's id
2026-12-23 f8bf64db docs(server): what the expiry proof rests on, its one stated limit, and which case stays unresolved
2026-12-23 23c4210f test(web): a recorded payment must be called recorded, and held when localStorage refuses (failing)
2026-12-23 6ac4d8d5 feat(web): say that the approved payment is recorded, and keep it in the tab when localStorage refuses
2026-12-23 b426155b test(web): an answer without the attempt field proves nothing (failing)
2026-12-23 9733857a feat(web): an answer that names no reservation field is unreadable
2026-12-23 a2fd5b00 test(web): a failure on the ledger is not "No funds moved" (failing)
2026-12-23 b42ba0d2 feat(web): a payment that failed on the ledger says its fee was charged; only a 400 is the network's verdict
2026-12-23 a32f690c test(web): after a signature only the ledger can say that nothing left the wallet (failing)
2026-12-23 c1149d47 feat(web): after a signature the page says what NovaGift did, never what the wallet did, and offers Check again
2026-12-23 5dfd9f97 test(web): the sign-in ends while the wallet is open, on the front page's payment step (failing)
2026-12-23 ae57e59d feat(web): the front page's payment step offers the sign-in when it ended during a payment
2026-12-23 04cae3d9 test(web): an unverifiable reservation of another project is not blamed on this one (failing)
2026-12-23 e9802be5 feat(web): name the other project when its reservation cannot be matched
2026-12-23 8d6a98ba test(web): a press must stop after the first funding answer for a panel or a wallet that is gone (failing)
2026-12-23 e8774a3a feat(web): a press ends after the first funding answer when its panel or its wallet is gone
2026-12-23 d136ebf1 test(web): the live account is read again before the prompt; a session or a panel that is gone submits nothing (failing)
2026-12-23 7ab57962 feat(web): read the live account again before the prompt; submit nothing for a session or a panel that is gone
2026-12-23 3c906514 test(web): the confirmation must be the identical unsigned transaction and network (failing)
2026-12-23 13f9a5ac feat(web): submit only what the confirmation repeats letter for letter
2026-12-23 1f3dd796 test(web): a confirmation that arrives after the time limit must not be acted on (failing)
2026-12-23 f0bda1e2 feat(web): discard a signature whose confirmation arrives after the time limit
2026-12-23 96a55377 test(web): a changed device clock must not stop recovery, and an uncertain payment is called uncertain (failing)
2026-12-23 e21fe700 feat(web): recovery follows the server's word, not the device clock; an uncertain payment is called uncertain
2026-12-23 d527ba51 test(web): a listed payment settles at once, nothing hangs, only a scheduled check is promised (failing)
2026-12-23 0d62b095 feat(web): a payment the server lists settles at once; checks by themselves neither hang nor hold back a press
2026-12-23 a64d39a0 test(web): a closed panel opens no wallet, and an ended event is not offered again (failing)
2026-12-23 b71c6701 feat(web): a late answer opens no wallet on a closed panel; an ended event is no longer offered, and Check again stays
2026-12-23 9fcf3f0d test(web): a payment the network refused must be known to every tab of the browser (failing)
2026-12-23 825951fe feat(web): a refusal by the network is told to every tab of the browser
2026-12-23 1f1300d5 test(web): one mounted panel keeps its reservation key until it settles (failing)
2026-12-23 e912c914 feat(web): a mounted panel keeps its reservation key until the reservation settles
2026-12-23 d0fd0ac4 test(web): the safeguards of points 2, 5, 7, 8 and 9 at their other places (three failing)
2026-12-23 c4bc39e1 feat(web): the note about an unsent payment reaches a panel opened again meanwhile; a second reading settles too
2026-12-23 53f971ed test(web): Check again says nothing about a payment that another tab settled meanwhile (passes, pins a guard)
2026-12-23 48384de0 test(web): the wallet gifts are paid from is told plainly that it cannot fund a project (failing)
2026-12-23 0b02f4f7 feat(web): say plainly why the wallet gifts are paid from cannot fund a project
2026-12-23 3b0c9d3e test(web): an unmatched payment of another project whose id is gone is not blamed on this one (failing)
2026-12-23 f95293fe feat(web): the field alone says that an unmatched payment is another project's
2026-12-23 ddbda9c2 test(web): on tx_bad_seq it is not known yet whether the payment arrived (failing)
2026-12-23 525f855e feat(web): a payment the network did not take is held, looked for and settled by the server
2026-12-23 a0d06d5f test(web): two refusals must not say that nothing was paid (failing)
2026-12-23 1e6a308b feat(web): two refusals say what NovaGift could not do, not what was not paid
2026-12-23 cc9e4321 Exercise contact checks from sixteen viewers sharing two source addresses
2026-12-23 877d52eb Allow two neighbours to check ten rows each in the same minute
2026-12-23 06b310b0 Limit contact starts per source on the shared rolling clock
2026-12-23 0c36daf6 Cover concurrent tabs, row identity, expiry, own status and refused checks
2026-12-23 6b1e61dd State the own-wallet exception beside contact reading selection
2026-12-23 8f4fc9a1 Require matching retry waits and exercise clients without the header
2026-12-23 8a98c3f1 Carry identity retry delays in JSON and show them across origins
2026-12-23 23b80cb7 Specify the verified names switch for each rig launch
2026-12-23 a85adb6b Derive VERIFIED_NAMES independently at every rig start
2026-12-23 7d00dc4a Specify username checks and immutable bindings on recipient creation
2026-12-23 39472034 Resolve and lock confirmed usernames before storing wallet recipients
2026-12-23 ab53b0ad Cover ten holds, both PostgreSQL visibility orders, replay and wallet-only recovery
2026-12-23 4814cc15 Check the displayed names under row locks and allow explicit wallet-only recovery in the send
2026-12-23 bbe327f9 Specify username selection, lookup refusals and session isolation in Studio
2026-12-23 da2ad574 Choose and confirm a verified username in Studio Add recipients
2026-12-23 5ea4e676 Pin front-page username confirmation, lost answers and funded recovery
2026-12-23 da9b7129 Isolate the empty-project response for each front-page lookup test
2026-12-23 817cae03 Confirm usernames before project creation and resume paid gifts by the same wallet
2026-12-23 ffc52553 Check stored spelling, selective reconfirmation and the sender record in Studio
2026-12-23 a01eca66 Show stored usernames in Studio and reconfirm only the refused wallets
2026-12-23 d16b0a48 Exercise a second username review against the still-empty refused project
2026-12-23 0526adfb Invalidate the old match immediately when a refused add reopens lookup
2026-12-23 78cb96e6 Prove a deliberate second gift to one username gets another project key
2026-12-23 bbaad117 Cover retry guidance for named additions and both pre-hold outages
2026-12-23 fd3b072f Carry the retry interval through named gift checks without changing address-only answers
2026-12-23 05bbf9fa Check wallet project titles and a second guest’s mail, reminder and pass
2026-12-23 a37e5894 Cover existing wallet titles and require the neutral title in the form
2026-12-23 daffdfb0 Keep personal wallet titles and email addresses out of guest gifts and receipts
2026-12-23 78517b33 Require matching words and design on the locked Standard ledger
2026-12-23 9e4c61e7 Compare the displayed gift under the recipient lock before the first hold
2026-12-23 1ead14b5 Exercise displayed gift requests, delayed saves, conflicts and Run it again edits
2026-12-23 4091b159 Wait for displayed words and reconfirm changed gifts on both sending pages
2026-12-23 9a21aee0 Cover both delivery switches, mixed recipients and missing issued details
2026-12-23 bed34163 Require the issued design on the last-gift line
2026-12-23 d3251bdc Rebuild Studio confirmations and last-gift details from issued gifts
2026-12-23 40984fa7 Distinguish refund requests, confirmations, retry and later deposits for either gift kind
2026-12-23 d313ffca Use refund payout states and leave fully refunded gifts in Studio for both delivery kinds
2026-12-23 c8de0fe1 Record one unchanged hold when a named destination gains a second signer
2026-12-23 398b2009 Require an exit after Start over is refused and evidence after a zero send
2026-12-23 e1cc334d Keep refused projects in Studio and verify zero sends before reporting delivery
2026-12-23 f7125014 Check successive wallet clears with both settings and on PostgreSQL
2026-12-23 a6fa9cfc Persist blank contact wallets as null and preserve omitted wallets
2026-12-23 0b344cf5 Cover contact wallet selection and disabled wallet gift guidance
2026-12-23 e523ad98 Explain delivery and wallet restrictions and prefill wallet review from contacts
2026-12-23 65edbb6a Keep changed server test fixtures compatible with the ES2020 type target
2026-12-23 d60908ca Expect a neutral sender on a gift pass with a withheld title
2026-12-23 58c2b77a Treat withheld titles as nullable and avoid crediting the gift to a fictitious event
2026-12-23 70ad2dda Check editing a signature during final wallet review
2026-12-23 ed47599f Allow Back and keep the confirmation label while a message needs saving
2026-12-23 aa68c5d2 Keep the new-gift exit hidden until a pending deletion is refused
2026-12-23 302989c0 Expose the exit only after Start over fails
2026-12-23 35e8f85a Check a refund requested in another tab during send
2026-12-23 ed858bb1 Use fresh refund figures when the send itself reports a funding shortfall
2026-12-23 a5447a1d Cover a Studio recipient replacement combined with a refund request
2026-12-23 c31291bd Use the unsent replacement row in the refund regression
2026-12-23 bc8f8755 Subtract requested refunds from funds shown after a recipient change
2026-12-23 155158c9 S16: Add recipients no longer styles its parts by counting them
2026-12-23 90830c6b S17: the gift to a wallet takes the guest look (its page, the check before sending, the link, the sender's record)
2026-12-23 648d8162 S18: the sender's thank-you list, the thank-you dialog and the "closed" notice take the new look
2026-12-23 7f0fb951 S16, S18: the keyboard's place is visible on every pill button of a dialog
2026-12-23 686dcba7 Cover the username cap and mixed wallet batches before recipient reads
2026-12-23 ee5807df Limit named additions to the shared reader capacity before any account read
2026-12-23 228c3595 Check both gift send signatures, posted design and browser route usage
2026-12-23 62d09016 Require the displayed design before expiry on both browser gift sends
2026-12-23 f56aba70 Check changed gift notices against recorded, pending and refunded payments
2026-12-23 21a14c7d Describe recorded payments when a gift changes in Studio
2026-12-23 ba191638 test(server): a holder the forward read passed before the reservation, and one that pays another project of the wallet
2026-12-23 325a9c1a docs(server): how a third project of the wallet finds the payment that took a slot
2026-12-23 c5ec15f1 test(server): an account answer that contradicts itself proves nothing (failing)
2026-12-23 af78d307 fix(server): an account answer that contradicts the ledger it names proves nothing
2026-12-23 222a7f85 S24: an address can open the studio page at one design: /skins?reward=<design>
2026-12-23 9dc9d314 S24: the clover in the header opens the Aura panel: points, gifts delivered, the next unlock, and every design with its threshold
2026-12-23 fd70a09e S25: a sender who stays on the front page sees the points as soon as the gift is paid
2026-12-23 daaf6074 S24: on a phone the clover's name still carries the points, and the panel's sign-in is drawn in the page's own type
2026-12-23 0cc27d14 S25: test(rig): the unlock journey through the screens, checks H-1 to H-6
2026-12-23 9b1d8f9d S22: the deck of designs, its motion and its style sheet (files only: nothing loads them yet)
2026-12-23 82d47e9c S22: tests first, failing: the deck, the grid switch, the banner, and the lock unmoved
2026-12-23 520270b0 S22: the studio page in the new look: a banner, the designs as a deck with previous and next, and a grid switch
2026-12-23 4a2139dd S22: with the keyboard in the deck, Alt and Left is the browser's Back again
2026-12-23 d6b1c00f S22: the arrow keys take the keyboard along to the card they bring to the front
2026-12-23 c38d839d S22: no dot in the deck is without a result
2026-12-23 86529469 S22: a card pulled aside with the mouse and let go early no longer turns over
2026-12-23 ce689786 S22: the switch between deck and grid is off while the filter shows nothing
2026-12-23 1b78ad19 S22: previous, next and the layout switch look off when they are off
2026-12-23 dc96dfc3 test(web): after tx_failed the fee may have been charged, as the submit alone knows it (failing)
2026-12-23 d13e09e2 feat(web): after tx_failed say that the network may have charged its fee
2026-12-23 862db223 test(web): any refusal of the submit except tx_failed is not known yet (failing)
2026-12-23 af6f1a99 feat(web): any refusal of the submit except tx_failed is not known yet
2026-12-23 f919671e test(web): a signature of another account: say that NovaGift did not submit it (failing)
2026-12-23 adf5e61f feat(web): a signature of another account: NovaGift did not submit it
2026-12-23 030871c0 test(web): the wallet is stopped through NovaGift, not altogether (failing)
2026-12-23 46a88d5b feat(web): an unmatched payment stops this wallet through NovaGift only
2026-12-23 eac3287a test(web): the short sentence for a submit the network did not take (failing)
2026-12-23 8970230a feat(web): say in short that a payment is not confirmed yet
2026-12-23 ef79e914 test(web): Check again must look also when the project is paid by then (failing)
2026-12-23 b6073b05 feat(web): Check again asks the server also when nothing is due any more
2026-12-23 919316a4 test(web): Check again must also see a payment from another wallet (failing)
2026-12-23 0fb7ebd7 feat(web): Check again also asks the scan by memo, and says what it could not look at
2026-12-23 ef69f7ec test(web): after tx_failed the payment stays held until the server has the ledger's record (failing)
2026-12-23 8a6c96de feat(web): after tx_failed keep the payment held until the server has the ledger's record
2026-12-23 0800dc52 refactor(web): remove the note of a refused payment, which nothing reads any more
2026-12-23 4c7014d2 test(web): a wrong signer and an unreadable wallet answer offer Check again (failing)
2026-12-23 d18a37fd feat(web): Check again is on offer after any answer of the wallet that NovaGift did not submit
2026-12-23 1e0d7c2a test(web): Pay again must not say that nothing is paid while a payment is held (failing)
2026-12-23 042d8685 feat(web): Pay again waits in the words for a held payment
2026-12-23 cc316d06 test(web): an automatic look must leave its pace to a payment being prepared (failing)
2026-12-23 c0b8b555 feat(web): an automatic look waits while a payment is being prepared in any tab
2026-12-23 8888a83c test(web): the payment that opens by itself must not clear the note about an unsent one (failing)
2026-12-23 e8b75adf feat(web): the note about an unsent payment is read before the front page opens the wallet by itself
2026-12-23 909fdc72 test(web): name the payment that was recorded in place of the held one (failing)
2026-12-23 dc50cbc5 feat(web): say which payment was recorded when it took the place of the held one
2026-12-23 1beda183 test(web): two tests do what their titles say (one failing)
2026-12-23 1d5b5cb1 feat(web): Check again for a held payment also says when it recorded another one
2026-12-23 be285751 feat(web): the design page is called Gift Studio, in the menu, on the page and in the Guide
2026-12-23 4458261e test(rig): two specs follow the name Gift Studio
2026-12-23 43c4d01b feat(server): a new gift is issued only in a design of today's collection; an old gift keeps its own
2026-12-23 59f21a4f test(rig): the Run it again walk starts from a design that is still issued
2026-12-23 0ed6cbc0 test(web): the ten-screen contract test has 20 seconds, not the default 5
2026-12-23 bab9320f Reproduce lost send answers and failed recovery reads for both gift kinds
2026-12-23 88aae0d9 Cover incomplete sends and guard recovery against a second payment
2026-12-23 2e45445f Remember unresolved sends and check issuance before offering another gift
2026-12-23 285e12d3 Check public event names and private gift titles from mail through receipt
2026-12-23 4cd712e1 Show QR event names verbatim on passes and receipts
2026-12-23 fcfc041d Reproduce a refund while the wallet review is open
2026-12-23 4b703b53 Keep Back available when funding changes during wallet review
2026-12-23 2653b29a Exercise unavailable and incomplete stored usernames before Studio sends
2026-12-23 536c2a19 Block sending until stored wallet bindings can be read and offer a retry
2026-12-23 aad6b351 Distinguish a stored username from the current lookup in wallet reviews
2026-12-23 0f49abf8 Label stored usernames without implying a fresh verification
2026-12-23 caa0775d Count account reads on refused additions and test the locked recheck
2026-12-23 6e0d9f54 Reject invalid username additions before reading any destination account
2026-12-23 b1349681 Catch a missing name lock during single and bulk recipient additions
2026-12-23 591d5bb8 Expose the extra account start allowed by the advancing test clock
2026-12-23 4b5889ba Hold the test clock still within each username batch
2026-12-23 775e2236 Cover address review after usernames switch off during a refused add
2026-12-23 7ef755ef Offer a fresh address confirmation when a username add is no longer available
2026-12-23 db42142f Check that guests never see the generated wallet gift title
2026-12-23 5d078c21 Use the neutral sender for projects titled Gift to a wallet
2026-12-23 9c845814 Cover a zero send from Studio for email and wallet recipients
2026-12-23 199215f2 Report that no new gifts were sent without showing an expiry
2026-12-23 7bd5f054 Catch coded timeouts and prevent recovery reads under a different wallet
2026-12-23 a5b0d2ae Check transport errors with the sending wallet and ignore late send answers
2026-12-23 a04d241c test(web): a wallet that does not answer for two minutes leaves an unknown outcome (failing)
2026-12-23 11bcd8fa feat(web): hold a payment whose wallet did not answer, like any other whose outcome is unknown
2026-12-23 52348b59 test(web): a network fee above 10,000 stroops is not shown to the wallet, and the server's refusal for it is worded (failing)
2026-12-23 92d4736b feat(web): refuse a network fee above 10,000 stroops before the wallet, and word the server's refusal for it
2026-12-24 59afa291 test(web): the page's own checks for a payment that never resolves must become rarer (failing)
2026-12-24 6ce30fd0 feat(web): the page's own checks for a payment that never resolves become rarer
2026-12-24 2c84a339 test(web): a prepared payment in another asset, or with a second operation, is refused for that reason (passes, pins two checks)
2026-12-24 09d0b76d refactor(web): remove sendXlm and the general payment builder's client
2026-12-24 b513290c test(rig): after a lost answer the page itself finds the gift that was sent
2026-12-24 a66fb283 Check health read sharing, expiry and the unchanged response
2026-12-24 cfe7b31a Share Horizon and RPC health checks and retry failures after five seconds
2026-12-24 fb273503 Require a missing payment builder on the application and in deposit checks
2026-12-24 3c36f5de Remove the general XLM builder and retire its QA and acceptance mounts
2026-12-24 e05487f7 Exercise the wallet window, whole batches and both address fallbacks
2026-12-24 560633d4 Admit all username reads together within 120 starts per sender per hour
2026-12-24 75934d69 Explain wallet wait times and keep address confirmation available in both forms
2026-12-24 269469b2 Specify bounded simulator counts, launch attribution and the offset report
2026-12-24 c64dc5b3 Count simulator requests and retain per-sender and combined peaks in fixed rings
2026-12-24 5a1f1009 Mark local simulator fetch and HTTP requests from each rig server
2026-12-24 714a9fb1 Report simulator request peaks against both hourly figures
2026-12-24 d62480c2 Reproduce a shared Horizon probe stuck after the response headers
2026-12-24 1295866a Keep the Horizon probe deadline until the body has been read
2026-12-24 9cd702ba Check that the report shows a single request over the hourly allowance
2026-12-24 4423b1ed Show one-request differences when comparing peaks with hourly limits
2026-12-24 02a7e157 test(server): a sequence number a settled attempt already used is never reserved (failing)
2026-12-24 22a90f3f fix(server): a payment is reserved only above every sequence number the wallet's settled attempts used
2026-12-24 11befd62 test(server): no payment is prepared at an unusually high network fee (failing)
2026-12-24 9ef238e6 fix(server): no payment is prepared at more than 10,000 stroops for the operation
2026-12-24 dc0f37ec S15: the Studio project page fits a phone
2026-12-24 a2b33487 S27: Settings keeps only what works and lasts
2026-12-24 7ee35dd9 S26: Contacts and the username picker take the new look
2026-12-24 a5c6b23e test(rig): the wallet-gift walk follows two texts the username range changed
2026-12-24 0913c569 test(web): clearing the cache keeps the note a funding panel left, in place of the refused payment
2026-12-24 4d3337d9 test(web): the default-expiry tests name the send's arguments in their present order
2026-12-24 40557960 fix(web): a recipient being edited in Studio is saved or cancelled before anything is sent
2026-12-24 670124e4 fix(web): the form starts empty after a gift was sent or left in Studio
2026-12-24 bc316084 fix(web): a letter in the demo minutes no longer breaks the wallet confirmation
2026-12-24 f432dbde fix(web): Send in Studio waits when step 1 has to be done again
2026-12-24 fb86b9ad fix(web): a paid project shows Funded on its timeline before the gifts are sent
2026-12-24 5fb3bb6e fix(web): a lost answer to Collect is checked before Collect is offered again
2026-12-24 ee8e9196 test(web): who a transfer must come from is read before it is copied, and none is explained while a payment may be on its way
2026-12-24 c2afb158 fix(web): the funding panel names the one wallet that counts above the copy fields, and explains no transfer while a payment may be on its way
2026-12-24 c398c521 test(web): a press goes on only for the figures the page shows, and a gift that was taken back is not asked for again
2026-12-24 a2e106c6 fix(web): a press asks the wallet only when what came in and what was requested back are what the page showed
2026-12-24 e8edfe62 test(web): money that was requested back is not counted as funding in the panel
2026-12-24 49120f4c fix(web): the funding panel counts what is still credited, not what once came in
2026-12-24 87e813a0 test(web): a funding answer without one of its counters is unreadable
2026-12-24 4681a227 fix(web): a funding answer is read only with every counter in it
2026-12-24 348f24da test(web): pin two parts of these rules that no test had seen
2026-12-24 01372fac test(rig): the wallet-gift journey reloads while the outcome of the send is still unknown
2026-12-24 150c38d0 fix(web): a gift lowered in Studio is not offered for payment again when it is already paid
2026-12-24 4559b66a fix(web): a gift whose total changed elsewhere is shown before the wallet is asked
2026-12-24 3222a806 fix(web): a gift already started in another tab is continued, not started a second time
2026-12-24 2afba021 fix(web): a gift whose send is still running is never called "not sent"
2026-12-24 15dcc7f9 fix(web): sentences about a gift's money say only what is so
2026-12-24 9670028b test(rig): the wallet-gift journey waits for Check again, not for the panel that also shows a send in progress
2026-12-24 6b799f76 test(rehearsal): one rule for the limit of ten creations a minute, counted from the server's answer
2026-12-24 77a07426 test(rig): everything under tests/rig that creates a gift, a project or an event takes the same turn
2026-12-24 b11e4807 test(rig): the limit on creations, met after all, is a named step and not a wait that runs out
2026-12-24 430a9b70 test(rig): the wallet-gift journey says before its second part that the hand-over belongs to another database
2026-12-24 367a446b fix(rig): a start of the rig ignores the libraries an older commit bundled, so no page is reloaded in the middle of a test
2026-12-24 4c942bb0 feat(rig): rig:up takes --no-reload, for a rig that a spec will drive
2026-12-24 3bc31400 feat(rig): rig:up says where the logs of its processes are
2026-12-24 5a23df9b test(rig): a page is read only once its application has started
2026-12-24 01d7a56d test(rig): W3 compares the page without the 3D gift's caption, which says how fast the machine is
2026-12-24 c630f884 test(rig): gifts to a verified username on the combined build, and a page that goes away while its gift is being sent
2026-12-24 5fc8d4fa test(web): the check that ties the journeys to the source reads both ids of a condition
2026-12-24 2f174bca S15: the event project page fits a 1024 px window
2026-12-24 82e68d8b S26: Contacts tells a screen reader what it shows
2026-12-24 130488cb S28: the Guide tells a newcomer what this application does
2026-12-24 60e49ef1 S28: the Guide names the third way in which a saved spot stops holding money
2026-12-24 33dfff60 S28: "Show tips" lasts while the Guide is open, and a Studio project's 7 days are named
2026-12-24 d4970329 S27: three sentences in Settings say no more than what happens
2026-12-24 ca2e2582 Prove earlier gift designs survive reading, rendering and delivery
2026-12-24 8051025d Check each Studio mail's fields in HTML and plain text and both parts at delivery
2026-12-24 b9f9183c Rehearse captured gift, ticket, spot and reminder mail at two phone widths
2026-12-24 c79c4cf8 fix(web): a Studio project never shows what was open or typed for the project before it
2026-12-24 c147b805 fix(web): Add recipients opens empty after its people were added
2026-12-24 6e660958 test(web): a saved change of the amount alone holds Send until the list shows it
2026-12-24 7888ef76 test(rig): an unpaid gift takes its turn like every other creation
2026-12-24 25a2ef2c test(rehearsal): six people use NovaGift for two days on one copy, the money path by request
2026-12-24 14ad6400 test(rehearsal): each mark of the six-person run also carries the rig's own clock
2026-12-24 f7835674 test(rehearsal): the six-person run marks its build as changed when a file is not committed yet
2026-12-24 44409c47 feat(server): the bell says once that Aura Points unlocked a design
2026-12-24 5c640920 feat(web): "Holo Blue unlocked" in the bell opens Holo Blue in the studio page
2026-12-24 b79ee282 fix(web): when the session ends, the studio page locks its designs at once
2026-12-24 05f75fa4 fix(server): the points follow a gift as soon as its sender sees it paid
2026-12-24 3c17e803 test(rig): the unlock alert in a real browser, from the payment to the studio page
2026-12-24 e48d6f0f fix(server): the unlock alert is there at the first look after the payment
2026-12-24 0bd944d1 test: the bell counts the unlocked designs beside the thank-yous
2026-12-24 d4a55b55 S13b: Create a gift takes the new look: the banner, pill buttons, the form and its preview
2026-12-24 51cea72b S13b: the progress and payment panels take the new look, by the style sheet alone
2026-12-24 afb03132 S13b: the test of which model draws a gift no longer depends on a one-second load
2026-12-24 1f824afa S13b: a sentence about money stands above the button it is about, for a started gift
2026-12-24 376bdfb3 test(rig): the points journey presses the header's Aura Points, not the Guide's topic of that name
2026-12-24 4a2ee01c Require one clean name across Studio subjects, previews and both mail bodies
2026-12-24 f0eb3f7b Clean each Studio mail field before building the subject, HTML and plain text
2026-12-24 d9b7a0da Require every sender note line to stay separate from Studio details
2026-12-24 cd107724 Quote each gift note line in plain text and preserve the same breaks in HTML
2026-12-24 e88763da Read the downloaded activity and recipient CSVs as rows of spreadsheet cells
2026-12-24 def57755 Apply the Studio spreadsheet text guard to activity exports
2026-12-24 b1fa261b Resolve the CSV route test imports under the server NodeNext settings
2026-12-24 f12dd7f6 fix(web): a paid gift that cannot be read after a reload is not shown as still to be paid
2026-12-24 baf7f425 test(rig): the username journey takes its turns in creations.ts, and a paid gift that cannot be read after a reload
2026-12-24 49bd27a0 test(rig): the Standard sample journey sees Send wait for a changed address (F-7) and the transfer details (C-27)
2026-12-24 975e1900 fix(web): the project wizard can be used with the keyboard alone
2026-12-24 fef7b15e test(web): Escape leaves the wizard open while a project is being created
2026-12-24 f6997668 Exercise repeat deposit approvals and direct transfers at the HTTP and ledger boundaries
2026-12-24 50fafd2e Exercise keeping and cancelling one invitation between two take-backs on the Studio page
2026-12-24 56d49309 Describe cancellation conditionally and offer sharing only while the record offers a link
2026-12-24 25a68dc8 Match take-backs by payout ID and show returned funding while the list catches up
2026-12-24 ff75b5bb Follow one gift from a blank form through payment, a missing send answer and receipt expiry
2026-12-24 1c3ad428 Use the send or recovery balance and stop promising a live gift on an old receipt
2026-12-24 2d31abc0 Reproduce a single Refresh straddling Send in three read orders
2026-12-24 e863dd39 Recheck conflicting Standard gift holds once within the existing reconciliation step
2026-12-24 38d8fe62 Type the receipt test wallet as a partial submit response
2026-12-24 e275b63c Catch an invitation expiring within one project refresh
2026-12-24 93d0246f Compare outstanding invitations with the amount held before showing a take-back
2026-12-24 dd3b65c3 S13b: the gift form reads in the order it is shown
2026-12-24 f0ecb1af S13b: a started gift with a locked design says why it cannot go on
2026-12-24 02c44723 S13b: Continue signs in again for a started gift whose design needs points
2026-12-24 399954f0 test(rig): the test's own Studio reads wait when the server asks them to
2026-12-24 b60758a4 test(rehearsal): the six-person run ends at once when the observer refuses a stage, and names each test inbox in its private cast
2026-12-24 55ca81fa test(rehearsal): in the six-person run two people sign in within the same second, and the one who was not checked signs in again
2026-12-24 a108bce9 test(rehearsal): Run it again takes no turn in the six-person run, because the server counts it apart from new projects
2026-12-24 c111b6a2 test(rehearsal): the six-person record has one line for each person and press, and room for browsers
2026-12-24 d2b70080 test(rehearsal): the six people do the whole story on screen, each in a browser of their own (six-people --browser)
2026-12-24 ee0e93f4 test(rehearsal): a second collection counts as refused only when the server says the gift was used, and no payout more is booked
2026-12-24 8443e079 test(rehearsal): Ari uses the New Project dialog's radio cards as a keyboard does, and has no mouse to fall back on
2026-12-24 fc06e9ef docs: how to run the six-person rehearsal in browsers, what it keeps and how long it takes
2026-12-24 9a2dded3 Remove a storage hook that no page uses, with its test
2026-12-24 f8905a89 test(rig): an answer read after its page has gone does not end account-switch
2026-12-24 b2e84992 S26: the contact form holds the keyboard, closes with Escape and gives the focus back
2026-12-24 dda51038 S15: "Run it again" asks for the name in the shared dialog frame
2026-12-24 0358a8ad S15: the project page takes the new look
2026-12-24 8d375b0a S28: the Guide says a collected gift is committed, not arrived, and keeps the two ways of sending apart
2026-12-24 8c709d10 S14: the project list says what a visitor can do when the server is away or has had too many reads
2026-12-24 ff95365f S26, S15: a press beside a form closes nothing
2026-12-24 7eddab5b S14: a refused project list loads by itself once, then waits for a press
2026-12-24 b4ad276e test(rig): the first test of account-switch also survives an answer read after its page has gone
2026-12-24 2f499b5a fix(server): a design just unlocked is no longer refused as locked
2026-12-24 4df7d490 fix(web): signing in again no longer brings an old "unlocked" notice back
2026-12-24 76a3f9e0 fix(web): "Mark all read" also tells the studio page which designs you know
2026-12-24 67bda1b7 fix(web): the unlock notice has a space after its heading
2026-12-24 a403b7e1 fix(web): the points panel promises new points in the Guide's words
2026-12-24 c7d2e56c test(db): the bell's rows are compared by what they are, not only counted
2026-12-24 8658e042 test(rig): thank-yous are counted by their kind, the unlock alerts by title
2026-12-24 64c626d0 test(rig): the bell latency starts from a number it has worked out
2026-12-24 efb1bff3 test(rig): only the two known captions of the 3D gift are left out of a comparison
2026-12-24 de6887a9 test(rig): aura-unlock keeps one sign-in for each wallet, and passes with usernames on
2026-12-24 bbda49ef test(rig): the header has one control for the Aura Points
2026-12-24 1a1f88a1 fix(web): a paid gift is never asked for its payment while it is being read
2026-12-24 f440ac49 fix(web): Add recipients takes no other list while people are being added
2026-12-24 5f42bb45 fix(web): what a host started on a project is still there after a visit to another one
2026-12-24 6eb657fe test(rig): F-7 also visits another project while the save is on its way
2026-12-24 143563da test(rehearsal): the six-person run gives the copy's clock back when it ends, and does not start on one that is moved
2026-12-24 b9b3342c S15: the available money of a finished project is no longer called "Left for new claims"
2026-12-24 86565481 S26: the username card names the network as the header does
2026-12-24 3dbb4e3a S15: a gift project is not called an event when the sign-in ends
2026-12-24 0b54e568 S15: a gift project says when all its gifts are collected and paid
2026-12-24 abdc2c06 S15, S14: one sign-in card on every Studio page, and no step on an ended event
2026-12-24 fc669914 S15: the figures of Progress and Save my spot are easy to read in the light
2026-12-24 303a27a0 S15: the event schedule gives the hours and names the kind of event in words
2026-12-24 24866692 S13b: Send signs in again for a design that needs points
2026-12-24 d1a2aba0 S13b: Send with something missing goes to the first field that needs it
2026-12-24 b921b0ad S13b: a page opened by a link starts at its top
2026-12-24 46aca206 test(rig): E15 keeps the simulation's own sign-in out until she presses "Sign in"
2026-12-24 174e21e6 S15: an event past its end no longer says its money is "Left for new claims"
2026-12-24 e1dc2cd7 S14: the dates in the project list are the host's own
2026-12-24 997f6623 S26: the "I understand" box on the username card is dark in the dark
2026-12-24 9856eb30 S26: a slow save of a contact can no longer close or mark the next contact's form
2026-12-24 3a7af8eb S14: a refused project list starts no second reading beside one on its way, and none signed out
2026-12-24 fd44be10 S15: one way to Projects at every width, and no nameless cell on a phone
2026-12-24 c83e1011 S28: the Guide says of an emailed gift what the pages offer, not that nothing can stop it
2026-12-24 2c842d4f test(server): a payment is not built on a number this request saw used on the ledger (failing)
2026-12-24 a009a7b5 fix(server): a payment is built above every sequence number its request saw used on the ledger
2026-12-24 fd865d12 test(web): a wait for the look speaks only for the wallet, held payment or not; the amount is not for copying while no transfer is explained
2026-12-24 29296277 fix(web): every wait for the look says that the wallet is not asked meanwhile, and no more
2026-12-24 84de58b1 test(web): a payment that was prepared and is not settled can still arrive, and nobody is told to pay beside it (failing)
2026-12-24 1479a371 fix(web): what a look names as not settled is kept, nobody is told to pay beside it, and nothing is sent to a closed or covered project
2026-12-24 91d21e34 test(web): the same payment is handed to the wallet again only as long as it is open (failing)
2026-12-24 5b9156ae fix(web): the pay button is said to ask for the same payment again only as long as that payment is open
2026-12-24 23e1095a test(web): after a reload the page still knows that a payment prepared in this tab is not settled (failing)
2026-12-24 4f63d294 fix(web): a page that is loaded again knows the payment this tab prepared, and nobody is told to pay beside it
2026-12-24 6633a6fd fix(server): a gift tried again days later is the same gift, not a second one to pay for
2026-12-24 b605e331 fix(web): a second change to a recipient no longer puts the old address back
2026-12-24 1b0cadd4 fix(web): a gift whose creation is tried again is not called unpaid before it was read
2026-12-24 0da47b6b fix(web): only what a press reads decides whether a gift is called paid or due
2026-12-24 37835c44 fix(web): when a payment being checked is settled, the gift is read before it is called due
2026-12-24 40f7656b fix(web): a recipient removed in Studio is not added again by Continue
2026-12-24 c4cf7fdc fix(web): the money of gifts just sent is not offered to be taken back
2026-12-24 49a53e09 fix(web): a receipt stops saying that a gift is held when its link has expired
2026-12-24 6790b629 fix(web): saving one recipient no longer closes the editor of another
2026-12-24 9dca2474 test(web): a change of wallet between two visits, and a list that shows a change before its answer
2026-12-24 4add1318 S10: the bell's panel in the new look
2026-12-24 8f67f351 fix(server): Run it again no longer frees the key of a gift that may be paid
2026-12-24 40b7632b test(rig): npm run rehearsal:all runs every browser journey, and a spec in no group stops it
2026-12-24 3aed67cb test(rig): the contact is found by its own name, and every journey moves the clock from zero
2026-12-24 1af650ee test(rig): rehearsal:all says why a test was skipped and keeps no pictures of passed specs; docs
2026-12-24 d3b205a5 fix(web): the line that says when the figures were read has its place from the start
2026-12-24 6a6a13b2 feat(db): a conversion from USDC, and one table for every transaction released to sign
2026-12-24 1c516e3b feat(server): three settings for funding from USDC, off by default and refused off the simulator
2026-12-24 4081994a feat(rig): the simulator converts USDC, the switches of the feature, and rigs that belong to one checkout
2026-12-24 1918f4e0 feat(server): quotes, conversions and their settlement, under the one reservation of a project and wallet
2026-12-24 e4dfb36d feat(server): the owner's funding answer carries the conversion
2026-12-24 2eaae345 feat(web): fund an event from USDC in two approvals
2026-12-24 44dca1af test(usdc): the walkthrough and the browser journeys
2026-12-24 367146ae docs: funding an event from USDC
2026-12-24 e9cc07f7 test(rehearsal): Sam can pay his campaign from USDC, by request
2026-12-24 f8749279 test(rehearsal): Sam can pay his campaign from USDC, on screen
2026-12-24 a067cea3 test(rehearsal): six people with campaign A paid from USDC
2026-12-24 989f88d0 N7: the wizard says that a lost first press may have made the project
2026-12-24 9e793fee N10: signed out, the way on after a username limit is offered again
2026-12-24 24301833 N8: a recorded address that was emptied is not lost in silence
2026-12-24 fe2cc0ba test(web): the reason a design is locked is checked to be seen again
2026-12-24 e69bf53e test(web): once funding is closed, no older sentence on the card still invites to pay (failing)
2026-12-24 e0e21db3 fix(web): once funding is closed, no older sentence on the card still invites to pay
2026-12-24 a51964cc test(web): after its time limit, a payment prepared here earlier is told as one the wallet may have sent (failing)
2026-12-24 99b743a1 fix(web): after its time limit, a payment prepared here earlier is told as one the wallet may have sent
2026-12-24 37afae98 test(server): the made-up ledger of the deposit tests is in 2036, not at noon today
2026-12-24 a5685a5e test(web): the made-up event of the page tests no longer ends on 31 December 2026
2026-12-24 68997b1b test(web): the sent gift of the front-door tests expires in 2036, not on 26 December
2026-12-24 e58f5864 test(rehearsal): run any Node suite as if it were some days later
2026-12-24 e7f658ae test(rig): the phone's sheet is measured at rest, not while it slides up
2026-12-24 2a66c095 Clarify how NovaGift Studio accounts for gifts separately from the escrow preview.
2026-12-24 de0fc680 Document the judging walkthrough, server payment rules, rehearsals and limits of this build.
2026-12-24 a4b51b0b Align agent instructions with the current rig commands, safeguards and expected failures.
2026-12-24 5a2f3f55 Start judging with one simulated gift and explain delivery, payment recovery and verification.
2026-12-24 369e00ac test(rig): a row of the bell is read by its title, not by counting its lines
2026-12-24 eb7878b5 S10: the wallet control says "Connect wallet", and shows whose wallet is connected
2026-12-24 35d1004f S10: a browser spec for the wallet control at nine widths, in both themes and by keyboard
2026-12-24 b331ceac S28: the Guide says "Connect wallet" where the header now says it
2026-12-24 3a836fe8 2.2: a gift arrives sealed and opens by itself, once
2026-12-24 d2e29e53 3.5, 2.13: a new project starts with a design, and with the default of Gift Studio
2026-12-24 d5b27a5b 3.16, 4.16: the original designs have a place in Gift Studio, under their names
2026-12-24 30e57dbf 4.8: the receipt says the amount once, and a gift is not called a preview
2026-12-24 bad48b0a fix(studio): 2.9 a ticket keeps its number when more tickets are made
2026-12-24 72ca3603 feat(studio): 1.1 and 2.8 more tickets are made in the app's own dialog, which says what they are worth
2026-12-24 2a8b221e feat(guest): 1.1 a ticket says on opening that no gift is free, not after the address is typed
2026-12-24 f62a30f5 feat(studio): 1.3 and 2.6 after the event's end no invitation goes out and no ticket is made
2026-12-24 f82ae65a feat(studio): 1.9 and 1.4 a project whose money is there reads Funded, and "budget" has one meaning
2026-12-24 9e84ed36 feat(studio): 1.8, 3.4, 2.15 and 4.18 the event wizard starts from values that work
2026-12-24 3ea3e5e1 fix(studio): 2.5 Back, Cancel and Next of the project wizard are always in sight
2026-12-24 8a0d8273 feat(studio): 2.4 a ticket picture carries the event's name and its code in letters
2026-12-24 767d538b feat(guest): 3.2 and 3.3 a guest reads which event it was, when it ended, and from when a saved spot can be collected
2026-12-24 81bbad2e fix(studio): 2.7 the ticket table keeps its PNG buttons in sight
2026-12-24 7d532d99 test(studio): 2.4 the hand-out tests read the QR code of a picture back, so they run without a canvas
2026-12-24 75ddb894 feat(studio): 3.17 "Delete draft" asks once
2026-12-24 e22967ea feat(studio): 3.7 the workings of the gift budget are behind Details
2026-12-24 0633c2a2 fix(studio): 4.7 one recipient is "The recipient", not "Each of the 1 recipient"
2026-12-24 4e60e299 feat(studio): 3.8 one honest word for each state of a project
2026-12-24 49db1e3b feat(studio): 3.7 the details for paying by hand come after "Fund with wallet"
2026-12-24 aa27742b fix(studio): 2.7 the USDC a guest got is not cut by the ticket button
2026-12-24 9bc5e273 fix(studio): 2.8 the number field of "More tickets" follows the dark theme
2026-12-24 494a6dd9 test(server): 1.1 the fake event of the venue tests has its money columns
2026-12-24 c73ccbf5 fix(web): who collects a gift that was sent together with others reads why there is no thank-you
2026-12-24 79b6613c fix(web): a sign-in goes on when the answer to its first request was lost on the way
2026-12-24 c7ab6de0 fix(web): an amount above what the wallet holds is remarked while it is typed, and can be changed after the refusal
2026-12-24 37130287 fix(web): "From contacts" says that its amount is for each person, and shows the sum against the budget
2026-12-24 6aca4ad9 fix(web): a stranger who opens the link of a wallet gift reads where they are and where to get a wallet
2026-12-24 2bfdc59e fix(web): a ticket code can be typed in small letters, and one that is not found can be tried again
2026-12-24 eed36888 fix(web): a double press on Send no longer selects the text that takes its place
2026-12-24 c69bc2ef fix(web): the host reads under which name a project's gifts arrive
2026-12-24 419c48e7 fix(web): the one who collected a gift reads "You collected this gift" after a reload
2026-12-24 9c37bd67 fix(web): the sender of a gift to a wallet reads that it is paid, and for whom, once
2026-12-24 ed47f806 fix(web): a ticket's gift is "on its way" in the words of an emailed gift
2026-12-24 dabf29e7 fix(web): a username typed as a wallet address is told where it belongs
2026-12-24 dc06165e fix(web): the funding panel points at the hash field where it is, and at the button that checks it
2026-12-24 7f20b591 fix(server): the receipt of a gift to one person answers exactly as before
2026-12-24 ca07b052 fix(web): the sum for the chosen contacts reads against the budget in one sentence
2026-12-24 1040c52d fix(web): the second half of a double press on Send selects nothing, wherever it lands
2026-12-24 3fd5e78d test(rig): E15 waits until both requests of the page's own sign-in were turned away
2026-12-24 a7c9f4fb fix(studio): a deleted draft leaves Projects and the search at once
2026-12-24 4e52b0f5 fix(studio): Activate is not offered for an event whose times are over
2026-12-24 b673703b 1.2: the simulation has one price for XLM
2026-12-24 c4e57341 2.12, 3.24: the privacy box covers nothing and names only what the app does
2026-12-24 d42d72b9 1.5: a wallet can read the gifts it received
2026-12-24 f83b7bf5 S08/S12: the host's project list for places beside the Projects page, in one read with it
2026-12-24 222af019 1.5: Activity lists the gifts a wallet has sent and received
2026-12-24 11688b27 2.10: a search in Contacts that finds nobody says so, and the figures stay those of the whole book
2026-12-24 051cf374 2.11: the search over the projects always answers, and Enter opens the first match
2026-12-24 86cac718 3.14: "Send a gift" on each contact a gift can go to, and several tags stay several
2026-12-24 6a81e5c0 3.14: a username that was found names its network as every other page does
2026-12-24 28fc8da6 3.13: the username card begins with what a username is for
2026-12-24 0def38fc 3.15: the Standard Gift start names what it has
2026-12-24 ad7fcb9e 4.12: "Pay from" speaks of no earlier way to pay
2026-12-24 7c1f4642 3.18: an empty Projects page says what a project is, and when Create is the shorter way
2026-12-24 97b583a2 3.19: one word for one press, and a gift is a gift
2026-12-24 82fa3100 3.22: the Guide's start ends with a gift, and USDC is spoken of only where it can be used
2026-12-24 2516cde8 4.1, 4.15: each page has its name in the tab, and "Skip to content" stands before the entries it skips
2026-12-24 9a3ab86a 3.20: the network's name stands in the header on the phone too
2026-12-24 e9432d11 3.13: what "Lookup starts off" means is said
2026-12-24 70f64c75 3.14: the way from a contact to the gift form is proven in a browser, and the list keeps its lines whole
2026-12-24 3a52cfe3 3.14: two tests render the Contacts page with the surroundings the app gives it
2026-12-24 b95193c8 1.5: the test of the received gifts sets the ledger's address itself
2026-12-24 3c832a5d 3.19: the signed-out panel says "Sign in" again
2026-12-24 4f06f07b 1.5: the gifts sent are listed without their recipients' email addresses
2026-12-24 d3ef45ce 1.5: the frame's spec finds the sent gift by its title, and that no address is in the list
2026-12-24 8d95fe99 test(studio): the deleted-draft test finds the new project search
2026-12-24 6ef39e62 fix(rehearsal): a turn from before the clock was set back holds nobody up
2026-12-24 128be354 test(usdc): the offset test takes ports that the system gives to nobody
2026-12-24 b3c85b70 test(rig): the dead address of the mail test cannot become the sink itself
2026-12-24 bf32b1f6 docs: which offset to choose when the USDC commands refuse a database volume
2026-12-24 22b1ab70 test(usdc): crowd runs, one event and up to 200 guests, with records that can be worked out again
2026-12-24 2bc1325b test(usdc): the crowd runs end with the organizer's look for a missing payment, and need only an offset
2026-12-24 80bb2835 test(usdc): the crowd figures count payments that took more than 30 seconds apart from guests told to wait
2026-12-24 79f1b0cd docs: the API notes of 2025 go to the archive
2026-12-24 8832753f Document the browser API for gifts, Activity, ticket deadlines and event funding.
2026-12-24 f786f36a Explain event deadlines, ticket and gift states, simulation settings and the checks for USDC funding.
2026-12-24 f0aa70da Point repository checks at the shared runbook and identify the Activity and USDC routes.
2026-12-24 c4af9e31 Walk judges through sending, collecting and finding a simulated gift before exploring Studio.
2026-12-24 81d991f7 fix(web): a funded card no longer says that a payment is in progress in another tab
2026-12-24 ad40f5cb test(usdc): the 20 cases of the Studio kit, played through the screens
2026-12-24 3deeee20 test(usdc): every guest of a crowd run waits a second between typing and pressing
2026-12-24 f2ac6e8a fix: a funded card keeps no stale USDC refusal, and no price is asked for without XLM for the fees
2026-12-24 4cb179c2 Review 6, S8: Activity reads its lists again when it opens, and a gift makes them old
2026-12-24 6af659dd Review 6, S3: Activity counts an event's gifts, not its tickets
2026-12-24 4821c922 Review 6, S4: Activity shows only the projects of the wallet that is signed in
2026-12-24 180a32d7 Review 6, N5: a sent gift is dated by the day it was sent
2026-12-24 fafe565d Review 6: the closed funding card takes the hash of a payment as well
2026-12-24 1b73312e Review 6, S5: an event whose times are over offers no way to pay
2026-12-24 afe091c4 Review 6, B1 (first half): do not remove the project while a payment by hand is on its way
2026-12-24 531beb79 Review 6, S10: a gift that is claimed is not called collected
2026-12-24 af116224 Review 6, S6: the sentences about a held gift promise nothing
2026-12-24 46b94eb8 Review 6, S9: "Total funded" says that money asked back is not counted
2026-12-24 45e72607 Review 6, S11: saved spots keep their own times
2026-12-24 5126ac02 Review 6, S2: the remark beside the amount speaks of the last reading
2026-12-24 95f5a6a9 Review 6, S1: "Send a gift" reads every contact again before it fills the form
2026-12-24 be5fb531 Review 6, B2: a project page stops offering a payment once the server said the project is gone
2026-12-24 0e0faed1 Review 6, S16: a part of the amount found on Stellar is not called "funded"
2026-12-24 10c718f7 Review 6, S3 (second reviewer): an event that is over sent only what was collected or still can be
2026-12-24 2bd9bfc5 Review 6: a removal whose answer was lost counts as removed at the next try
2026-12-24 9526c7c1 Review 6: opening Projects reads the list again
2026-12-24 321ba863 Usernames on: a session never gives more than the wallet's own key has on the ledger
2026-12-24 df655359 Usernames on: the page says why a wallet with other signers has no username
2026-12-24 e9b6c9ea Rig: the simulated ledger can list several signers on an account
2026-12-24 f0dc8b1f Usernames on: wallets with two signers in the browser
2026-12-24 d1e63bfe Guide: what sign-in does not check, among the known limits
2026-12-24 474ab461 feat(server): a place for one thank-you for each paid ticket of an event
2026-12-24 8f0e3ecf feat(server): a guest can thank the host of an event for a paid ticket
2026-12-24 fc57d37e test(rig): the audit also checks the thank-yous of an event
2026-12-24 8c4eda06 feat(server): guests who thank the host at a venue take nothing from the next guest's ticket
2026-12-24 1a40a8c8 feat(web): a guest at an event can thank the host from the paid receipt
2026-12-24 f63c9a7d feat(web): the host reads which event and ticket a guest's thank-you answers
2026-12-24 d9976bb5 feat(web): the bell says when there is more than the five rows it lists
2026-12-24 dadc28ba test(rig): two guests of an event, one who thanks the host and one who skips
2026-12-24 2a911d37 fix(web): Skip never says that no thank-you was sent when one may have been
2026-12-24 647effda docs: the browser API names the guest's thank-you to the host
2026-12-24 f35ad7b4 test(rig): the first receipt's heading and state are read in one look
2026-12-24 54ef3e6a test(usdc): the third review's boundaries on the server: 200 to 1,001 transactions, late answers, an edited amount, a taken sequence, a lost further quote
2026-12-24 9bd62b13 docs(usdc): what status 0 means in the crowd runs' record of requests
2026-12-24 cdaccc11 fix(web): after Send the receipt keeps no word of the note, and an unclear send stays unclear
2026-12-24 ad4335e8 fix(server,web): the optional thank-you can never cost a guest the answer of a collection
2026-12-24 df212b1d fix(web): the bell says how many more are unread, not how many older ones
2026-12-24 858eff07 fix(web): "All thank-yous" reads the list again when it is already on the screen
2026-12-24 a4ba21e3 test(usdc): the exporter counts the guests' thank-yous from their stored rows
2026-12-24 e7e761f3 test(usdc): maya and repeat write a thank-you and the organizer reads it, hold and return skip it
2026-12-24 76acfab7 Merge the day's fixes and guides into the work on the Studio kit's 20 cases (reworded)
2026-12-24 81da7877 test(usdc): the tab changing hands on the event page, a wallet on another network, a lost further quote, another address in the second answer
2026-12-24 db7fb2dc test(usdc): the funding card with the keyboard alone, and a hidden tab that asks nothing
2026-12-24 b893a8dc test(usdc): going back from Convert again, and the list of projects when the tab changes hands
2026-12-24 d20ec884 test(usdc): the offer to ask the wallet again names its terms and goes away by itself
2026-12-24 79b52600 test(rig): E11 has a sender of its own
2026-12-24 60b40c5b fix(web): a funded card no longer says that a payment is in progress in another tab
2026-12-24 5bb1fb76 fix: a funded card keeps no stale USDC refusal, and no price is asked for without XLM for the fees
2026-12-24 ea460d0a test(usdc): the cases the findings map left to a browser
2026-12-24 d81a5ca5 test(server): a guest's ticket answers name nothing of how the host paid for the event
2026-12-24 22f3006e Merge the submission candidate (5bb1fb76) into the 20 cases (reworded)
2026-12-24 238b20f2 test(usdc): the last browser cases judge what the page really promises
2026-12-24 08a7d7c3 test(usdc): a payment that is held back is followed until the card lets it go
2026-12-24 eae0a24a test(usdc): the held-back payment, left alone and asked about, with every button pressed
2026-12-24 dbeaa16c Merge the submission candidate (5bb1fb76) into the tests of the findings, for the final runs of last-gaps (reworded)
2026-12-24 921c6771 test(server): the ticket answers may name a guest's own reply key, never the host's conversion
2026-12-24 a592c160 test(usdc): the second browser's folder goes for certain, and the funded card's own buttons are pressed too
2026-12-24 19c47310 test(usdc): the exporter refuses records that contradict each other, the pages or the clock
2026-12-24 c733b43b test(usdc): the cases write down what the pages show, and only a case that passed counts, once
2026-12-24 43374c57 docs(usdc): what the exporter refuses now, and what the kit itself does not check
2026-12-24 7b2b4e20 test(rig): the parts of the exchange that run alone start with a full minute of reads
2026-12-24 05e0f169 test(usdc): a saved ticket runs out in the project, not in the funding; count the requests to activate
2026-12-24 5e888b8d test(usdc): a payment from outside the app takes a case out of the joined file
2026-12-24 586ae3ae test(rig): a few checks of part E share a sender, not all of them
2026-12-24 3540877a docs(usdc): a payment from outside the app keeps a case out of the joined file
2026-12-24 f5438f15 test(usdc): read both 'already recorded' notices, and what a page says before its hidden mark
2026-12-24 de5715bb test(usdc): the second review: times in their order, every request explained, a fresh last look
2026-12-24 f81beca2 test(usdc): a row counts only with the provenance, close and commit it was exported with
2026-12-24 e9225f75 docs(usdc): what the evidence covers, and what it cannot show
2026-12-24 0c420a13 Merge the crowd runner for tonight's runs (local) (reworded)
2026-12-24 7c9e9f28 test(rig): the privacy notice is pressed until it is gone, by one helper
2026-12-24 478a3947 test(usdc): the clock is set back after a case; that is no change of its records
2026-12-24 ca4c6d56 Merge two corrections of the rig's tests into the work on the Studio kit's 20 cases (reworded)
2026-12-24 999edf10 Merge the privacy helper (local)
2026-12-24 8784c9ca test(usdc): the crowd answers the privacy notice with the shared helper
2026-12-24 23fc6d77 Merge the test helper for the privacy notice into the work on the Studio kit's 20 cases (reworded)
2026-12-24 56439d76 docs: what to do after declining in the wallet, with funding from USDC on
2026-12-24 d83794a8 test(usdc): each case keeps what ledger and database hold, read without the exporter
2026-12-24 135eb174 docs(usdc): the raw records, and where each field of a row comes from
2026-12-24 0bfeb10c test(ui): the notice of a new design may come one render after the button
2026-12-24 3447f122 feat(web): two sentences: who sees a saved email address, and that a wallet gift can be thanked for later
2026-12-24 248c53f9 S07: an entrance page of its own, whose link into NovaGift works from the first paint
2026-12-24 4868a93f S07: the Docker demo mounts landing.html beside index.html
2026-12-24 8be42bb4 S07: the entrance in a real browser: clean address, keyboard, less motion, no WebGL, no script, six window sizes
2026-12-24 bd444421 S07: the dark ground behind the words of the entrance is a soft oval, not a bar
2026-12-24 dc422139 S07: the browser spec of the entrance runs with every other journey
2026-12-24 63ff44ad S12: /skins?finish=<gift>:<finish> opens Gift Studio with that design of the collection in front
2026-12-24 83c1d3cf S12: the Overview at /overview: the designs with a link to each, Create and Open, and the host's own projects
2026-12-24 75819006 S12, 4.1: the Overview has its name in the browser's tab
2026-12-24 a8b11c10 S12: the browser spec of the Overview runs with every other journey, and holds one read
2026-12-24 cf36eec8 S12, 3.8: the Overview calls a project what the Projects page calls it
2026-12-24 dfb09c5d S12: in the Overview's list the state stands under every name
2026-12-24 38e9536f S08: the rail in its new look: the night sky, a Studio group, and a search over the project list the page already has
2026-12-24 f46ea49d S08: the rail folds to its icons, a choice kept with the other preferences of this device
2026-12-24 742f633d S08: the rail and the drawer in a real browser: one read, search, folding, keyboard, seven window sizes
2026-12-24 6fca6086 S08: the word Studio begins on the line of the other words of the rail
2026-12-24 8d7521f2 S08: the browser spec of the rail runs with every other journey
2026-12-24 0195096c S08, 2.12: the privacy box stands beside the rail, also when it is folded
2026-12-24 806589ca S08, 2.11: the test of the search reads the reason in the search itself
2026-12-24 5110852c S08: "All" in Gift Studio keeps its width beside the rail
2026-12-24 36169093 S08: Overview is the first link of the rail
2026-12-24 835ace50 S08: in a window under 1280 px the rail starts folded
2026-12-24 a5956807 Settings: "a gift you start on Create", now that a visit can begin at the entrance page
2026-12-24 6d2aeb3a S10 a: "Balance" opens "My wallet": the assets with their prices, the address to copy, Activity and Disconnect
2026-12-24 8e8bd23f Settings: the theme and "Reduce motion" are a component, so that the profile can show the same two
2026-12-24 b1f505f1 S11: "My profile": a photo and a display name on this device, and Settings' theme and motion beside them
2026-12-24 06b455f4 S12: the Overview reads the project list again each time it opens
2026-12-24 727cc987 docs: a judge starts at the entrance, /landing, and the root address goes straight to Create
2026-12-24 91cdb9f1 docs: the page called "the front page" is called Create, now that a visit begins at the entrance
2026-12-24 7f508a6b S07, B1: the way in at the entrance is the browser's own at every moment
2026-12-24 08ef0e6c S07, B2: without JavaScript the entrance and the application say so, instead of loading for ever
2026-12-24 128eee30 S07, S5: in a low window the foot of the entrance no longer lies over the way in
2026-12-24 9c08368a S07, S6: playing the introduction no longer makes the development server reload other open pages
2026-12-24 03a925fb S12, S1: the Overview says when its figures were read, and a gift just sent is on it
2026-12-24 c7b71bc9 S08, S4: "To a wallet" fits its field, and what it means stands under it in full
2026-12-24 7081cbe6 S08, S7: folding the rail stores the rail's state and nothing else
2026-12-24 178f9d51 S08, S8: no width between 990 and 991 px is left without a navigation
2026-12-24 475c76c2 S08, S2: the search brings the chosen result into view
2026-12-24 2c0e4532 S08, S3: the link to the debug tools is there exactly where their page is
2026-12-24 32305d23 S08, N1: Create shows that it is the open page, and so does a closed Studio group with that page in it
2026-12-24 ec9874fd S08, N5: in the drawer Escape closes the search's results first and the drawer second
2026-12-24 4f2b2f21 S07, N6: the entrance asks about motion again before it starts by itself
2026-12-24 22813e0c S07, N17: the entrance's styles are in the page itself, so the way in never waits for a second file
2026-12-24 b44560c6 S08, N13: the test of the rail without a wallet counts requests from the first moment of a page
2026-12-24 92437ac0 S08, N2: while the list is refused for too many reads, nothing that opens asks for it again
2026-12-24 e16085b6 Lists, S5 and S7: a list that was being read before a change does not answer for it, and a removal is no reading
2026-12-24 c76107ba Create, S6: one read of the list for a whole send, and a removed gift leaves the list at once
2026-12-24 45c8c065 S08: a folded rail, and the rail that a phone does not show, read no project list
2026-12-24 814a5088 S10: My wallet tells the native XLM from a token of that name, and says nothing it does not know
2026-12-24 8ecf7ecb Settings, N1: the switch says what else it keeps
2026-12-24 42361e96 S11: My profile is only for a wallet that has confirmed its address, and goes when the permission goes
2026-12-24 c76a8a9f Merge the crowd runner (reworded)
2026-12-24 0501740a Merge a test for every finding of the first build (reworded)
2026-12-24 448b012a Merge the 20 cases of the Studio kit (reworded)
2026-12-24 c53dfa4b docs(usdc): what an outside review of the evidence tools left open
2026-12-24 96f31591 feat(server): the receipt of a paid gift, as an email in the layout of the others
2026-12-24 484620da feat(server): a job that queues one receipt for each confirmed payment of an emailed gift or a saved spot
2026-12-24 8f43e3a7 feat(server): the scheduler looks for payments without a receipt every five seconds
2026-12-24 63172e26 feat(server): receipts are sent beside the payments, never before them
2026-12-24 2e78fe14 test(rig): the mail journey collects its gift and its spot and reads both receipts
2026-12-24 c3c5e031 test(rig): the counts of mails that a receipt changes, and nothing else
2026-12-24 28c65f4e docs: the emailed receipt, who gets one, and its limits
2026-12-24 944802a0 test(server): the receipt suite uses its own mail server in a run of all suites too
2026-12-24 d6165584 fix(server): receipts take no payment's place in the worker's batch
2026-12-24 a0fe253a test(server): the silent mail server's test bounds the first tick too
2026-12-24 19574c59 fix(server): a failure without a message no longer ends the scheduler
2026-12-24 eb90fdc2 fix: three reasons for a payment in XLM say what the payment knows, on the page and in the mail
2026-12-24 d1d4a8d2 fix(server): the receipt of a saved spot does not say that its reader asked for it
2026-12-24 906a0f70 docs: a receipt can arrive twice after a crash or a lost answer
2026-12-24 1b5db2dc test(rig): the second mail of the two paid people is the receipt, by its subject
2026-12-24 ab2b1b3c fix(ui): before a claim, the page says that the USDC limit leaves too little room for this gift
2026-12-24 1405f15a fix(server): no tick waits for the look for receipts
2026-12-24 762de638 fix(server): only an email can be among the receipts, whatever key a payment has
2026-12-24 b0bd3d00 fix: two of the reasons for a payment in XLM speak of the conversion that was tried
2026-12-24 71254a5e fix(server): no tick waits until the old locks of receipts are released
2026-12-24 b385fdd9 fix(server): the worker takes two receipts at a look, not ten
2026-12-24 b50100bc fix: every reason for a payment in XLM speaks of the attempt, not of the moment of payment
2026-12-24 75376ade docs: the pictures show this build: the new navigation, the receipt and the thank-you
2026-12-24 3ac7e726 Merge what the review of the evidence tools left open (reworded)
2026-12-24 3245e53e test(server): the page and the mail give the same words for every reason a payment came in XLM
2026-12-24 7c769660 test(server): receipts with old locks are sent with no payment waiting, and by a new worker after a restart
2026-12-24 ce0da0cb docs: how long receipts take when many people collect at once, as measured
2026-12-24 9aee962a fix(web): the Guide names the Projects page and its first button as the app does
2026-12-24 99be9e8e test(usdc): the probe of the phone width sets its id itself, so the id check of the app stays right
2026-12-24 7ebe1c0b merge: the USDC test kit, the crowd runner and 18 browser cases for the findings of the first build
2026-12-24 d90f0674 chore(test): a comment without the name of a reviewer
2026-12-24 9e9e296e chore(test): five comments without the name of a reviewer
2026-12-24 f2603892 docs: the guide for the final build, and all known limits in one file
2026-12-24 038f7be3 docs: eleven known limits corrected against the code, and thirteen more stated
2026-12-24 0459f585 test(server): no server or database test can leave this machine, and a database error leaves only its code in the log
2026-12-24 eb224dad test(rig): the inbox of the personas holds one gift, and its receipt beside it once it is paid
2026-12-24 eb67ee1a test(usdc): the second browser answers the privacy notice with the shared helper
2026-12-24 3b84370a docs(limits): five more limits of funding from USDC that a host can meet
2026-12-24 721b1107 docs(limits): the review closes on a second tap only on a phone held sideways
2026-12-24 58eb0117 docs: a Check-in ticket pays the gift too, and the USDC suite takes about 45 minutes
2026-12-24 a6eb9a24 test(usdc): the journeys' kit can duplicate a tab, keep an answer back, and tell when a window is finished
2026-12-24 de09e5a9 test(usdc): Ask my wallet again in two tabs, while the page's own question has no answer
2026-12-24 9c13927e test(usdc): two windows in every order at both approvals
2026-12-24 39bc6bc5 test(usdc): two tabs on a fresh copy, and in a session and account with a busy evening behind them
2026-12-24 9a2ed0a1 test(usdc): fourteen cases the first build had browser tests for, by the rules of contract v2
2026-12-24 c87bf60d docs(running): the USDC suite takes about 75 minutes with the two-tab cases, or one journey at a time
2026-12-24 e36de8dc test(live): the newer features on Testnet, a limit for the whole live command, and a stop at the first failure
2026-12-24 bbf201bd test(live): one start for each paying part, a check in front of every payment, and strict stops
2026-12-24 97806326 test(live): the payment check also reads fee, time limit, memo and purpose; one command at a time
2026-12-24 160e8a9b test(rehearsal): the second tab may have noticed by itself that the gift went out; one more known limit
2026-12-24 566986f5 docs: the live Testnet records of 24 December and the results of the last full run
2026-12-24 f444addf docs: the archive of 24 December leaves out the six account openings by the faucet
2026-12-24 fc993c17 feat(gift): the wax seal family is called Blue Seal, like its artwork
2026-12-24 a73bc628 docs: README pictures of this build, with the name Blue Seal
2026-12-24 617d252e fix(standard): refuse a list no project can send before the host pays
2026-12-24 61c3a4c0 docs: the limit of 500 gifts, waiting behind a large send, and what two outside readers found
2026-12-24 176be4da docs: the measured wait behind 500 gift emails, and buttons that stay grey without a reason
2026-12-24 409e6dc2 test(rehearsal): read the archived live record, not the current one
2026-12-25 4ca19dec test(rig): the header test waits until the new width is drawn
2026-12-25 214fe133 docs: the last full run, 24 and 25 December
2026-12-25 9d545c16 docs: prepare the cleaned submission copy
2026-12-25 d742f624 docs: the evening's full window, the 5 XLM that stayed, and the passkey packages
2026-12-25 801b3220 docs: say where the pictures come from
2026-12-25 dab5a330 fix(rig): the development server gives out no file under .rig
2026-12-25 c4fe57c8 test(rig): the launcher's test makes .rig as private as the doctor wants it
2026-12-27 55e67613 feat(guest): say before confirming that a USDC gift is paid in XLM when USDC cannot be delivered
2026-12-27 ac6d12fd feat(claim): refuse a USDC claim, consuming nothing, when the quote now promises less than the guest was shown
2026-12-27 5622bba9 feat(guest): the claim page sends the USDC minimum it showed and explains a changed quote
2026-12-27 9f8357ba docs(api): the claim and the pass redemption accept shownMinReceiveAtomic
2026-12-27 d5a1e1c4 test(qa): USDC payouts in flight, failed on the ledger, refused for a full or unauthorized line, and refused on the pass route
2026-12-27 ff406b7f test(qa): the end-of-run totals count the two new simulated USDC payouts
2026-12-27 f84b543f fix(guest): after a changed USDC quote the choice stays USDC and nothing can be confirmed until the new minimum is shown
2026-12-27 cf2180d2 test(qa): a malformed shown minimum is validation_failed; a used ticket and a redeemed pass are refused as used before the quote is looked at
2026-12-27 f8e30f8f fix(guest): a USDC quote asked again that fails, stalls or comes back without USDC never arms the button for XLM
2026-12-27 ec1c74ae test(qa): on Testnet the changed-quote check does not lean on the 15 second quote cache
2026-12-27 0a7f6ba4 fix(guest): the page stops waiting on a USDC quote after 10 seconds without cancelling the request
2026-12-27 1d1c982d feat(optc): a wallet that can receive USDC, for a hand test on the simulation
2026-12-27 51d6f3d5 fix(payout): USDC is not offered when the quote's minimum rounds down to nothing
2026-12-27 453e44db fix(guest): the sentence about XLM says NovaGift will try, and names the minimum as a cause
2026-12-27 abac2c72 fix(guest): a USDC quote that arrives late brings the chooser back but confirms nothing by itself
2026-12-27 c76309c5 fix(guest): a refused USDC quote speaks for this attempt only, and the ticket or pass is read again
2026-12-27 86e0331a fix(guest): a pending receipt shows a recorded XLM fallback at once, not the USDC promise
2026-12-27 d33ecf23 docs(api): what a refused USDC quote leaves untouched, and that it counts toward the claim rate limits
2026-12-27 ad48dda8 fix(payout): the USDC issuer a minimum was quoted in is stored with the payout, and another USDC is never substituted
2026-12-27 1731de8e fix(guest): the pass redemption and the read of a pass have a time limit, like the ticket claim
2026-12-27 2040f472 test(qa): a lower shown minimum is accepted at the server's higher promise, on ticket, saved spot and emailed gift; counters are checked right after each refusal
2026-12-27 6b7b2ea6 test(qa): the issuer a USDC minimum was quoted in is stored with the payout, on ticket, saved spot and emailed gift
2026-12-27 d334d7a0 fix(claim): the claim names the issuer of the USDC the page quoted, and another issuer's USDC is refused before booking
2026-12-27 426fe909 test(qa): another issuer's USDC is refused with nothing consumed; the ticket claims on the exact quoted minimum; the saved spot is quoted by its token
2026-12-27 89110fcf test(server): ten reasons for a payment in XLM instead of USDC, with issuer_changed
2026-12-27 da191737 fix(api): an answer whose body does not arrive is a lost answer, not a raw browser error
2026-12-27 d4580e3a fix(guest): the pending USDC receipt is conditional, and Studio stops saying "converting" once XLM is being paid
2026-12-27 aec7d794 fix(guest): a reset of the choice takes precedence over a withdrawn USDC offer
2026-12-27 5da406eb fix(guest): after a refused USDC quote the ticket page offers the claim again only after it has read the ticket
2026-12-27 14d1688d fix(api): a body that arrived and is not JSON is passed on as before; only a stalled or cut body is a lost answer
2026-12-27 f18d450f fix(guest): after a refused USDC quote the pass page offers the claim again only after it has read the pass, and remembers the wallet it tried
2026-12-27 49623b69 fix(guest): the pass page keeps reading after an acknowledged redemption, says a look is a look, and the time limits work without AbortSignal.timeout
2026-12-27 5e1ac630 Take the recipient's side of USDC, round 1 and round 2 (0a7f6ba4..49623b69), after two passes of a second review (reworded)
2026-12-27 505deae4 fix(optc): the phone wallet helper talks to this copy's simulator only, with no redirect and no proxy, and prints the real balances
2026-12-27 bd2fb80e fix(optc): the phone wallet helper says what is true after a failed submission
2026-12-27 b4b76969 docs(optc): the phone wallet helper does not prove whose simulator it talks to
2026-12-27 6837108f Add the NovaPass keepsake contract and the pilot design (NG-PASS-001)
2026-12-27 15dd8a1c fix(guest): USDC is offered only with a valid issuer, which is shown in full and always sent with the claim
2026-12-27 876297dc fix(guest): a changed USDC issuer is said as that, and Studio never calls a failed payout under way
2026-12-27 82507e86 fix(guest): the issuer-change sentence promises nothing that may not be on screen
2026-12-27 56c4521a Add the server part of Save as NFT, off by default (NG-PASS-001)
2026-12-27 f1cf4b9b Add the Save as NFT page to the Pass Wallet, off by default (NG-PASS-001)
2026-12-27 90a1e438 Add the local proofs of Save as NFT and its stand-in ledger (NG-PASS-001)
2026-12-27 e66646bc Take the recipient's side of USDC, final round (49623b69..82507e86), after a second review's third and fourth pass (reworded)
2026-12-27 a032a498 fix(optc): a 504 from the simulator on the change-trust is an uncertain outcome, not a refusal
2026-12-27 b47b0b18 Apply the two contract reviews and record the first built program (NG-PASS-001)
2026-12-27 52dd2af2 Correct the ledger drivers and the stand-in after the code reviews (NG-PASS-001)
2026-12-27 d8fa47c0 Correct the mint worker after the code reviews (NG-PASS-001)
2026-12-27 fdd49bae Correct the routes, the view, the challenge and the migration after the code reviews (NG-PASS-001)
2026-12-27 982f2eb6 Design revision 5: what the code reviews changed (NG-PASS-001)
2026-12-27 e2227bd6 Correct the Save as NFT page after the code reviews (NG-PASS-001)
2026-12-27 3a421cff Add the keepsake contract's build record as data (NG-PASS-001)
2026-12-27 695868bf Round 2, ledger drivers: nothing awaited before a signature; fee, time and history checks (NG-PASS-001)
2026-12-27 765d8932 Round 2, the worker: one gate to a signature; evidence from the attempt (NG-PASS-001)
2026-12-27 d63b020e Round 2, the edges: the NFT's own connection pool and lanes; the two-key view (NG-PASS-001)
2026-12-27 3cb63bd5 Round 2, the page: a remembered device sees one sentence; busy and rate-limited answers (NG-PASS-001)
2026-12-27 0993b01c Design revision 6: the second pass of both code reviews (NG-PASS-001)
2026-12-27 932a2975 Deployment tool for the keepsake contract, for review only (NG-PASS-001)
2026-12-27 a4b2499c Rounds 1 and 2, the rig scripts and journeys: nothing beyond this machine; 55 scenarios (NG-PASS-001)
2026-12-27 ff7af580 RPC driver: a "not found" is confirmed by a second read (NG-PASS-001)
2026-12-27 8c4d65a8 Design revision 7: checked against Stellar's own sources; section 11, Sources (NG-PASS-001)
2026-12-27 7d4ffae3 Pass NFT deployment tool, for review only: settings and recorded actions checked for form and against their own bytes
2026-12-27 bb497c5a Pass NFT edges, round 3: challenge locks before it takes the time, attempt records unchangeable, the pool names itself
2026-12-27 4c68fe69 Pass NFT ledger drivers, round 3: a monotonic limit before every signature, own time limit per read, readiness that expires
2026-12-27 af5bc9a7 Pass NFT worker, round 3: permission read last and at most 2 seconds old at the signature, attempts believed only when whole
2026-12-27 b6c16363 Pass NFT rig scripts, round 3: remove only what a run made, delete rows only in the rig's own marked database, a watch that shows it works
2026-12-27 467cf1b9 Pass NFT design, revision 8: what the third review pass changed
2026-12-27 21aeb637 Round 4, ledger driver: every ledger a lookup's answers name is compared
2026-12-27 379e747b Round 4, worker: one budget for a pass's ledger reads, and counted misses
2026-12-27 72d58008 Round 4, the sandbox: every process of a run inside it, the database outside
2026-12-27 0c46800f Round 4, the rig library's settings: the test gets a folder of its own
2026-12-27 ceaac85e Round 4, ownership: bound to this checkout, checked in the deleting transaction
2026-12-27 cc5f8ebc Round 4, the proofs: the new shapes and the reviewer's scenario points
2026-12-27 f32fbb2a Pass NFT design, revision 9: what the fourth review pass changed
2026-12-27 f1d97fc3 Round 4, the rig library's settings: import the rig folder's name
2026-12-27 3d093aa7 Round 4: a test of the ownership record's rules, and one README limit
2026-12-27 a0d77933 Round 4, the outside part: the volume by a name Docker makes up, and exact tidying
2026-12-27 328c234a Pass NFT README: the socket file's look-then-remove gap, named as a limit
2026-12-27 35bce7ea Round 4, the outside part: what the readings marked for later, after the first probe
2026-12-27 1b7cc539 pass-nft proof: say which processes carry the door pool's name in scenario 40
2026-12-27 5dc970d3 Save as NFT: say that it is a simulation also when it is not available
2026-12-28 34e8465a pass-nft proof: tell every page that it is online
2026-12-28 ba028ee1 pass-nft proof: the door admits through its own page and a simulated camera
2026-12-28 463c25aa pass-nft proof: declined first, back later (cases 05 and 08)
2026-12-28 9bd3b63e Design note: what a device without a session is told when there is no request
2026-12-28 7b14fdf1 pass-nft proof: scenario 40 keeps both peak samples and its facts survive an earlier failure
2026-12-28 a6520e9d pass-nft proof: checks 05 and 08 are named by exactly what they do
2026-12-28 17367cb4 pass-nft proof: a window's script errors are kept with their kind, place, page and check
2026-12-28 d8a44c18 pass-nft proof: the planting script leaves the blank page alone; every window ends with "no script error"
2026-12-28 0ffba940 server db: a regression test that one process has one database client (fails on today's client.ts)
2026-12-28 60c475d0 server db: one database client per process (decision 12, this branch only)
2026-12-28 e6bffffe pass-nft proof: checks 05 and 08 say by name what "saved once" stands on; camera admissions are read back
2026-12-28 1bdbeb2b pass-nft proof: the camera note is said only in a run that used the camera; changelog for 28 Dec
2026-12-28 28d2e185 test(qa): the USDC scenario claims as the page does, opens the paid ticket again and writes a public record
2026-12-28 f1520ae5 pass-nft proof: what is kept of a page's script error is fixed words and plain file names (a second review, before the run) (reworded)
2026-12-28 b40ce77a pass-nft proof: every window is watched until it closes, door phones included, and the run ends by asking each (a second review, before the run) (reworded)
2026-12-28 2d42eb76 pass-nft proof: in 05 and 08 the token and the transaction are the request's own; the own-wallet refusal is for its reason
2026-12-28 ccfe1f0f server db: the regression test for one database client is one test
2026-12-28 7973b0f3 pass-nft README: every window and the door phones, what is kept of an error, what 05 and 08 stand on and do not show, the two connections
2026-12-28 eba64652 pass-nft tests: the made-up "storage refused" error is an object with a fixed stack, not an error created in the test file
2026-12-28 9fe4719e pass-nft proof: an error's place is kept only when that file is in this checkout (a second review of 7973b0f) (reworded)
2026-12-28 51a6900d pass-nft proof: the windows of a run are required by name; fewer is INCOMPLETE, never a pass (a second review of 7973b0f) (reworded)
2026-12-28 b25ac0d9 pass-nft README: eleven windows, required by name; a place only for a file of this checkout; the recording's condition is held by the runner
2026-12-28 3c13e1f4 test(qa): the Testnet gift trial's harness after a second review's first reading (reworded)
2026-12-28 23dfb96a pass-nft proof: an error's place with a "." or ".." part is never kept (a second review of b25ac0d) (reworded)
2026-12-28 bba8071f test(qa): the Testnet gift trial's harness after a second review's second reading (reworded)
2026-12-28 b5774689 pass-nft: a reads-only relay, the one way from the sandbox to a ledger node (NG-PASS-002, Part One)
2026-12-28 35d51d3c pass-nft: the read-only first contact and its rehearsal with no network (NG-PASS-002, Part One)
2026-12-28 030d3352 pass-nft README: the first contact, what the relay lets through, what no test shows
2026-12-28 6785028f test(qa): an interruption while the database is being set up removes the run's container too
2026-12-28 78ce8d49 test(qa): no container of a run is left at any ending, and an interruption is heard before the run is judged
2026-12-28 eb87bb58 pass-nft: Part One as a mode of its own, with no key and no creation (NG-PASS-002, points 1 and 4 of a second review) (reworded)
2026-12-28 907547e8 pass-nft: the first contact starts stricter, runs the Part One mode, and removes nothing it did not make
2026-12-28 9ada9be9 pass-nft README: the first contact as it is built now, and what is still open before the real command
2026-12-28 48b9b401 part-one test: an operation without a source of its own is `undefined` in the library, not null
2026-12-28 b0726983 test(qa): the Testnet gift trial's harness after a second review's third reading (reworded)
2026-12-28 61139006 test(qa): docker commands out of an interrupt's reach, a removal tried twice, outcomes written when verified
2026-12-28 13cede87 first contact: the run's name is asked again before the sandbox and at the end; no file the commit does not hold; "no key" in the words that are true
2026-12-28 70f04de7 rehearsal: PASS also needs the relay's own counts and a complete tidying; openssl by its whole path
2026-12-28 47e3d673 README, first contact: what the wrapper can vouch for, no removing step, the true words about the key, what a PASS means
2026-12-28 ada58c45 relay and launcher: only the relay's normal closing counts as closed; the mode prints the true words about the key
2026-12-28 82aca590 test(qa): the Testnet gift trial's harness after a second review's fourth reading (reworded)
2026-12-28 a62a678e chain tool: one fixed order, each step reserved once (critical point 3 of a second review of the Testnet plan) (reworded)
2026-12-28 8a243524 part one: the exact text of the run's ten calls, worked out without the library
2026-12-28 f6cc97c4 reader and mode: answers by their type, and the protocol reported with the passphrase
2026-12-28 950c056d relay and launcher: the run's script, one named root file, cancelled calls, the relay's own log, two shows
2026-12-28 cf23dbf2 chain tool: the document says what the limit does not hold against; two test names say what their bodies show
2026-12-28 097dd3ba chain tool's document: five sentences made exact, as the reviewer of cf23dbf asked
2026-12-28 71727d1e First contact, step B: the readers' corrections 1 to 6
2026-12-28 1abed0eb First contact, step B: the README says what the corrected step does, and its limits
2026-12-28 855baca0 First contact: an answer counts for the script only as one unambiguous success
2026-12-28 c385b36c Relay: node has to read the root file when the relay opens; tests the readers named
2026-12-28 bc340d04 First contact: the listener inside the sandbox as a module of its own, with tests
2026-12-28 1ab4680f First contact: the README for the last three corrections
2026-12-28 df013cd8 Fixed order: two sentences that still claimed the ledger refuses
2026-12-28 dbc1440d Relay test: the sample answer with a clock is a whole JSON-RPC answer
2026-12-28 b6f62916 feat(usdc): host funding from USDC on Testnet behind a second switch (experimental), with an offline harness scenario
2026-12-28 39fbc550 test(qa): the host funding journey runs with a database that has no network, supplied as a socket folder
2026-12-28 bd11e72c Join the chain tool's fixed order (df013cd) into the first contact's head (dbc1440) (reworded)
2026-12-28 aeda5047 feat(usdc): the live path of the host funding journey behind a key; redirects refused; confirm compares the issuer
2026-12-28 695cdc9c test(usdc): the refused confirm's reads are counted from an emptied counter
2026-12-28 03b85397 Join the event-mode, pass-wallet and NFT-keepsake line (dbc1440) onto the submission candidate (a032a498) (reworded)
2026-12-28 1c72bcd0 Setup on Testnet, one step a run: the launcher, its half inside, the table of steps (not parsed, not run)
2026-12-28 d8fab049 test(qa): on a real network the quote's own key may answer "expired" by the time it is asked again
2026-12-28 3cb5f98c Chain tool: fund through a bank with an exact balance; preflight without getLatestLedger (not parsed, not run)
2026-12-28 ca9047ef Relay: a send mode, with a send record that counts before a send leaves (not parsed, not run)
2026-12-28 a923fe0a Join the relay's send mode (ca9047e) and the tool's bank step (3cb5f98) (reworded)
2026-12-28 e53d9a4a Keep the submission candidate's logo and favicon: the joined line's brand files restored to a032a498 (reworded)
2026-12-28 3d85f3f0 Setup: the README's section, Friendbot's request word for word; eight connections at once for a step
2026-12-28 662bbfbc fix(qa): the live host funding run as a second review's reading requires: three accounts, the price question, the ceiling (reworded)
2026-12-28 0a966916 Setup: a rehearsal with no network; the tests' fake network in a module of its own
2026-12-28 4206936f Theme bootstrap: /passes and /ticket start dark only with VITE_TICKET_EVENTS=true
2026-12-28 4383e108 Install the ticket rate lanes only with TICKET_EVENTS=1
2026-12-28 87b06d4e The host preview needs the ticket events switch, and only /studio/events and what is under it
2026-12-28 c12dcd5b fix(qa): a second review's second reading: the live price question is a GET for exactly 6 XLM; the deposit is recorded before it is signed; the same-key quote is judged by the clock before it is asked (reworded)
2026-12-28 add2d0ee Rig settings: the pilot's key only with the pilot, and nothing of the event line or the pilot inherited by a rig process
2026-12-28 015cc345 Listener test: its cases about LISTEN_HOST no longer depend on RIG_LOOPBACK_ONLY in the launching shell
2026-12-28 bb121334 fix(qa): a second review's third reading: the quote's own key, asked again while it stands, must give the original terms and nothing to sign (reworded)
2026-12-28 5ba5b10c Chain tool: protocol 30 only, funding read back before anything follows, a sum of the fees, Testnet only through the listener
2026-12-28 d440c9bc Setup launcher: each send in its place, two witness sums, a lock; a stop by the relay no longer kills the tool
2026-12-28 b6a926c6 Join the chain tool's blocks with the launcher's
2026-12-28 31f2f488 Rig settings: a process learns of the pilot from the file of its start, never from its own environment
2026-12-28 9831e8f3 Rig settings: no inherited guest ceiling, entry key or loopback switch for a rig process
2026-12-28 d9278e70 Join host funding from USDC on Testnet (bb121334, switched off by default) onto the integrated build
2026-12-28 750f163a README: the setup's witness, lock, place among the sends, what happens when a step goes wrong, the rehearsal
2026-12-28 ff68c871 Stage B, first draft as the builder left it: one guest's journey with the app's NFT ledger on Stellar Testnet
2026-12-28 da07f093 Merge the setup launcher and the chain tool into the minting tests (reworded)
2026-12-28 c060fdd9 Door: a 429 reads as throttling whatever its body says
2026-12-28 46fadf60 Ticket events: the guest's and the host's calls read a 429 as throttling whatever its body says
2026-12-28 9d57157a Live event: the host's door calls read a 429 as throttling whatever its body says
2026-12-28 57a66e46 Setup, head 3: every later report of the protocol is heard by the relay; fund refuses a budget below the bank's fee
2026-12-28 253a9d53 The relay's send mode for the app's mints: the very bytes of a counted send pass again as no new send (`again`)
2026-12-28 4025b324 Merge the setup, head 3, into the minting tests (reworded)
2026-12-28 7499cb9a Setup, head 4: the protocol read unambiguously and from the text; the rehearsal verifies signatures, recipients, applications
2026-12-28 ea594ffa Merge the setup, head 4, into the minting tests (reworded)
2026-12-28 a6fecce2 The app's mints: lock, witness sums, the protocol, repeated bytes bounded, and the run that only reads
2026-12-28 283c7b61 Setup, head 5: a node's answer is read token by token; names count resolved, values and the id by their own token
2026-12-28 3811c242 Merge the setup, head 5, into the minting tests (reworded)
2026-12-28 d3f53754 All journeys: the five ticket journeys are a group of their own, run by hand on the copy they name
2026-12-28 24cf3760 All journeys: a switch of the event line left in the shell is dropped before anything starts
2026-12-28 8f123e78 Stage B: one attempt a journey, the mints' account, a reading run without a key
2026-12-28 a42a2e3d Stage B, head 3: the database container has no network; reconcile accepts the issuing transaction it still holds
2026-12-28 3f5a389a Stage B, head 4: the reading run writes a BigInt token number as a number; the container is asked before it runs
2026-12-28 75b8d5f7 Stage B, head 5: remove asks by the owner value; a refused container is not touched; a sandbox that cannot start is an end
2026-12-28 c7d930ae feat(web): funding from USDC may be approved on Stellar Testnet in a test build (switch off by default)
2026-12-28 a47d96e0 Stage B, head 6: mounts read from Docker's own list; the sandbox's end waited for; the stop asked of the accepted id
2026-12-28 89aac67c pass-nft rehearsal: the first mint is dear, and a sixth show of the fee guard
2026-12-28 74b779d9 feat(qa): the page run of host funding from USDC: the organizer's funding made by the real page in a browser, behind the harness's own gate
2026-12-28 d6d95a5e feat(qa): the host funding run's journal; the page run's browser gets an environment of its own and one name to look up
2026-12-28 4cbc0484 Stage B: what the two real mints showed, in the manual's limits
2026-12-28 bb6e2536 Stage B: what may be said of the two mints, and what may not
2026-12-28 3627b017 fix(qa): the page run's browser: its own sandbox on outside a box; a redirect answered to the page fails the run; the test runner's interrupt handlers off; an outer look at the run's sockets
2026-12-28 613376d7 fix(qa): the page run after the reviewer's two readings of revision 2: the browser sends nothing to Horizon; one tx alone; the quote compared as shown; stop on an unknown outcome; the door; interrupts
2026-12-28 28377e7a fix(qa): the page run after the reviewer's reading in principle: the browser opens no connection of its own; the signed bytes in three places; the SDK's clients follow no redirect; the relay shown offline
2026-12-28 b1bcf447 Join the keepsake's Testnet tooling and its three server files (bb6e2536) onto the integrated build
2026-12-28 ba3f6706 Join USDC's page run and its test-build switch for Stellar Testnet (28377e7a) onto the integrated build
2026-12-28 e67e5f8c feat(web): one small signal that a wallet's balance may have changed
2026-12-28 97a3e7fc fix(server): an expired quote no longer hides an earlier released conversion
2026-12-28 cf587aff feat(rig): the simulator can stop the 250 USDC grant for wallets made afterwards
2026-12-28 255731aa fix(usdc): a conversion is settled only on the ledger it was made on, and a deposit goes only where it was prepared for
2026-12-28 aa7489ba feat(rig): npm run demo and demo:testnet offer paying an event from USDC
2026-12-28 66af070e test(rig): the Volunteer Night walk reads what this copy's faucet gives
2026-12-28 0f5a789c docs: paying an event from USDC with npm run demo and demo:testnet
2026-12-28 7eb25de1 docs(rig): the example settings say where funding from USDC is switched on
2026-12-28 3fe8d2f2 test(rig): a recorder for journeys: one video per person, a picture at each station, nothing secret in either
2026-12-28 937c21ed Merge the rig part: npm run demo and demo:testnet offer paying an event from USDC
2026-12-28 74dc2ea6 fix(web): the Swap page says only what it knows: one press at a time, the wallet's answer checked, a lost answer looked up
2026-12-28 45b1b3c5 fix(web): a project's figures are never final before the refund they count is in the list
2026-12-28 88d5155e feat(web): the Projects list and the Overview keep themselves up to date
2026-12-28 c9c965da fix(web): a refund shows its transaction on the simulation too, and no view without data
2026-12-28 41e4dd63 feat(dev): the throwaway wallet asks for its account on the ledger in use
2026-12-28 dda599f6 fix(server): a payout option that says "not yet" is forgotten after two seconds
2026-12-28 71d3be95 feat(web): a guest can let the connected wallet hold USDC, on the claim page
2026-12-28 27969e2e feat(web): a confirmed receipt says what the connected wallet now holds
2026-12-28 086445f9 feat(usdc): the event's funding answer keeps a record of each payment made from USDC
2026-12-28 cfa7651a feat(web): a wallet's balance is read again after a confirmed change, and never shown for another wallet
2026-12-28 b38b3af9 feat(web): the funding card says what was paid from USDC, what the wallet holds, and where test USDC is to be had
2026-12-28 fa788a00 fix(web): a failing listener of the balance signal stops nobody
2026-12-28 87016426 Merge the core branch's third commit: a failing listener of the balance signal stops nobody
2026-12-28 6fdf6a98 Merge the swap part: the Swap page as a safe way to get test USDC on Stellar Testnet
2026-12-28 2818a4ff Merge the dashboard part: refunds appear by themselves, the lists read again, the throwaway wallet is not stranded
2026-12-28 afd76044 fix(web): the claim page keeps to a request limit, and Save My Spot waits while the wallet is asked
2026-12-28 f5437858 test(rig): one judge's journey by clicks alone, in both USDC directions, compared with the ledger
2026-12-28 d8361971 fix(rig): a rig process is told when funding from USDC is off
2026-12-28 b52a9ab0 test(rig): demo:verify's own copy must give a new account no USDC again
2026-12-28 45142806 test(swap): the failing balance listener is caught by the signal itself now
2026-12-28 7efa4448 Merge the host part: the organizer's side of paying from USDC is complete on screen
2026-12-28 6be5bcc1 Merge the rig corrections: a rig process is told when funding from USDC is off, and three sentences made true
2026-12-28 7204e482 Merge the guest part: a guest can let the connected wallet hold USDC, on the claim page
2026-12-28 72bb3bd7 fix(web): the Overview recovers from a refusal by itself, and a failure note stands still
2026-12-28 0a7d99fb fix(web): "Transaction" before a refund's number, and a plainer label for the event page's box
2026-12-28 4741f71e docs: how Projects and Overview go on after a refusal, and three limits said truly
2026-12-28 58421c6d Merge the dashboard corrections: the Overview recovers from a refusal by itself, and five sentences made true
2026-12-28 7d5a1c3a test(rig): the judge's journey on Stellar Testnet, only when it is asked for, and read against the joined screens
2026-12-28 61b839e9 fix(web): after a confirmed change a wallet's balance is read at once and once more six seconds later
2026-12-28 2b69758a fix(web): the funding card's sentences about the wallet and the payment from USDC are true in the cases a reading found
2026-12-28 4c74fe5a fix(web): the refusals of paying from USDC no longer call it a prototype of the local simulation
2026-12-28 4601200d Merge the host corrections: the funding card's sentences about the wallet are true in the cases a reading found
2026-12-28 7920df00 fix(web): a used sequence number no longer says that the wallet cannot hold USDC
2026-12-28 3d9416e4 fix(web): the guest's USDC step and receipt line name the ledger they are on
2026-12-28 69607b24 fix(web): the simulated wallet's prompt says what opening one asset line does
2026-12-28 4a5fb386 Merge the capture part: one judge's journey by clicks alone, with pictures and video, compared with the ledger
2026-12-28 ef069519 fix(web): swaps and new lines: the network's answers told by their own cause, one signature only, a time limit to every open outcome
2026-12-28 db673710 fix(web): the Swap page keeps what is on its way or not known yet, and holds the next swap back until it is answered
2026-12-28 1b9e8b26 Merge the guest corrections: the USDC step and the receipt line name their ledger, and a used sequence number no longer says "cannot hold USDC"
2026-12-28 2b22518b Merge the swap corrections: the Swap page keeps what is on its way or not known yet, and holds the next swap back
2026-12-28 6af732e5 fix(rig): a recorded journey names its ledger on every page, and the Testnet run cannot start without its evidence or twice
2026-12-28 def9cddc docs: README leads a judge through an event paid from USDC, step by step
2026-12-28 a20f47a2 docs: the running guide describes the judge's USDC journey and today's pages
2026-12-28 8f9f48fd docs: known limits, the in-app guide and two older guides match the code
2026-12-28 3af133c1 fix(rig): a stopped run of the judge's journey asks nobody for money, and its record says "failed" whenever it may not be shown
2026-12-28 4439cb61 fix(web): on the local simulation a refund, a payout and a pending gift are said to be there, not on Stellar
2026-12-28 8ada84d7 fix(web): the count of saved spots that ended says "Expired or released"
2026-12-28 61aa2f94 fix(rig): the judge's journey reads today's words, and a request to an RPC that nobody can read is refused
2026-12-28 9ec9a70e Join the simulation's words into the recorder's corrections
2026-12-28 8f413db9 fix(rig): a journey reads a refund on the ledger it is played on, and refuses one that is said to be anywhere else
2026-12-28 068e9bc3 fix(web): the headline of a verified deposit names the ledger that the server has named
2026-12-28 9d0fe6d3 Merge the documents made true for the merged branch (README, running guide, known limits, the guide)
2026-12-28 23d1b3c8 Merge the simulation's words: a simulated payment is no longer said to be on Stellar
2026-12-28 83f9523b Merge the recorder's corrections after the independent reading, and the journeys' readers for the new words
2026-12-28 ba0016d5 The keepsake's one public picture, as a commit of its own
2026-12-28 1a465580 The keepsake's picture: a tracked record of it, and its reading
2026-12-28 6c3f6eab The keepsake's stand-in ledger as one of the rig's own processes
2026-12-28 9b9c1a6e Save as NFT: the host's offer in the guest list, and the proof in the saved view
2026-12-28 4be7ebd8 The keepsake contract's texts: what was made on Stellar Testnet on 28 December, and by what
2026-12-28 be65b3e2 Save as NFT on the stand-in: two sentences that promise no more than is true
2026-12-28 e13e6544 The rig's safety check, narrowed for one setting: the keepsake's base address under .invalid
2026-12-28 a2b9457b npm run demo -- --events: the event pages and the keepsake together, on the stand-in ledger
2026-12-28 7a406b40 The way to the simulated keepsake by clicks: a browser journey for a demo that is already up (not yet run)
2026-12-28 ef4d0c1b The keepsake's base address is exempt only as the exact generated value in a simulated copy with the keepsake on
2026-12-28 4c81dde4 The stand-in ledger: controls off unless a test asks, transactions only with the copy's token, a saved file that says what it is; reset proves the file is this copy's; the pages' switch follows the picture
2026-12-28 cf564bdb Save as NFT: the words on the stand-in, the offer only for a confirmed guest, withdrawal for the whole event always there
2026-12-28 dfb09ef0 The pilot's own rig: a first run in a checkout that holds the tracked picture, and no painting over it
2026-12-28 b3e2ca7b Running guide: what a start without --events really does, the shell settings that switch the same things on, and the path by clicks
2026-12-28 3238dc26 The server offers Save as NFT only to a guest who has accepted; the pilot's own journeys offer it after her answer
2026-12-28 76f5da5d Save as NFT: the host reads that it is a simulation before the offer; a row's withdrawal says what it does; no promise of a wallet request with the test wallet
2026-12-28 2482993a The stand-in ledger: the server knows it by its kind, and the program does not start open
2026-12-28 d77e6419 The launcher: no web address with a user part, the event line and the keepsake said to be off, the simulation named to the pages, and four smaller corrections
2026-12-28 3734b471 fix(web): the wizard and the event page say that "after the event only" is about saved spots, not tickets
2026-12-28 e68f7e0a test(rig): the plan of the judge's journey holds more, and its guard looks at every request that leaves the copy
2026-12-28 a1548579 test(rig): step 0, a look that only reads before the judge's journey spends on Stellar Testnet
2026-12-28 7a116035 test(rig): the judge's journey swaps both ways, follows a real invitation, and stops the copy when it does not pass
2026-12-28 6e540a32 Merge the saved-spot wording: "After the event only" is said of saved spots, not of tickets
2026-12-28 f97c7c56 The click journey: its browser behind a loopback gate, its evidence by the project's recorder, and only checked forms and fixed sentences kept
2026-12-28 3c8ae98d Running guide: the path by clicks names its script as what it is, and the door step as the script walks it
2026-12-28 01fdb105 The click journey: two of the browser's own names written so that the scripts' name check knows them
2026-12-28 19500da4 test(rig): the rehearsal of a failing faucet is refused by name before a journey on Stellar Testnet
2026-12-28 9dfb8901 test(rig): all looks of step 0 at one copy make at most twenty requests to Stellar Testnet
2026-12-28 96343bcd The keepsake contract's built program, as a commit of its own
2026-12-28 4bfff9c5 docs: the README's first walk can be followed in order
2026-12-28 b9dd7c49 fix(studio): Release spot is not cut off at the edge of the saved-spots table
2026-12-28 2167e39b fix(rig): the first lines of a start no longer report a mistyped name or the wrong network
2026-12-28 6e1fa910 test(rig): the recorder of a journey knows and hides the links of the event line
2026-12-28 1a4b61d6 test(rig): a stopped run of the judge's journey ends in that moment, and its plan says the worst case beside the plan
2026-12-28 52f2d221 test(rig): step 0 asks for the bound of the payout account, and again for the RPC's health
2026-12-28 689d3ef8 test(rig): the halt reaches the browsers and names the right copy, and nothing old is paid on top of a journey
2026-12-28 a1a1c968 Merge the README's first walk and three small display fixes (a walk through it as a judge, findings 1, 2, 3) (reworded)
2026-12-28 3fd08691 Merge the judge's journey for Stellar Testnet, with its limits, its first look and its stop
2026-12-28 47224687 The launch tests ask stand-ins for docker and tmux, and can find neither of the real ones
2026-12-28 a428263a rig:down signals only what is provably this copy's own run
2026-12-28 48187037 The rig's two tests with a real tmux and a real Docker run only when asked for
2026-12-28 721f5bf9 test(rig): the small rests of the second reading, and "Release spot" has to be whole on the screen
2026-12-28 34cf13ae Merge the small rests of the second reading of the Testnet journey's tools
2026-12-28 a119b272 rig:reset wipes everything that is this copy's, or nothing
2026-12-28 835d983e test(rig): "Release spot" is looked for at 1,280 as well, and a sideways cut cannot hide
2026-12-28 86f422b1 A run removes only the films that it made, and a caller may say how many there have to be
2026-12-28 1d5ef958 Merge the judge's journey's look at "Release spot" at two window widths
2026-12-28 65fdb2e4 The click journey: its browser in a network of its own, no evidence of the guest without a look, and a pass that says what it means
2026-12-28 7f878a28 Merge the corrections of rig:down and rig:reset after a second review (reworded)
2026-12-28 bda54db7 After the merge: what the rig's new rules ask of the keepsake's own files
2026-12-28 33241b12 Running guide: the click journey's script needs Linux with bubblewrap, a person's own clicks need neither
2026-12-28 8efd0711 test(rig): the judge's journey on Stellar Testnet as one command, and a look at the market before there is a copy
2026-12-28 98e8fc6d The click journey tells its pages that the browser is online, and asks each person's first page
2026-12-28 776d3fed test(rig): step 0 reads a price only from an answer to its own question
2026-12-28 75dbd375 rig:down: what is gone is gone, and what is left has a way out
2026-12-28 057de697 The tests with a real tmux run only when asked for, and the checks on GitHub ask for them
2026-12-28 689c1e47 A test for what the doctor says when Docker gives no answer
2026-12-28 3557c854 The chain tool: a second upload of the program by a word of its own, and keys inside the checkout in one named place
2026-12-28 0252a807 A judge's own keepsake collection on Stellar Testnet by one command: npm run keepsake:testnet
2026-12-28 4852bc2a The launcher: npm run demo:testnet -- --events offers the keepsake from a judge's own setup
2026-12-28 8444c64b Documents: how a judge saves a keepsake on Stellar Testnet, what it costs and what it does not show
2026-12-28 6f0afa92 rig:down asks tmux for its list only when the session is there
2026-12-28 95e76820 Merge the second round of corrections of rig:down (reworded)
2026-12-28 24c25cde test(rig): the one command stops the copy for certain, and says "nothing was sent" only when that is known
2026-12-28 d5fac387 Merge the keepsake for a judge on the simulation into its Testnet layer (reworded)
2026-12-28 625245de Merge the second round of corrections of rig:down into the keepsake's Testnet layer (reworded)
2026-12-28 280caa75 The judge's setup: an interruption cuts no send and begins no further step; verify ends with 1 unless issued and equal
2026-12-28 d6f88576 fix(server): an event can be paid from USDC when Horizon does not list the direct route
2026-12-28 6f0966bd test(rig): step 0 takes the conversion's price from the pool itself
2026-12-28 88e81f4b test(rig): the one command ends with its last line also when the copy's settings are not there yet
2026-12-28 34d6d4e6 The click journey for Stellar Testnet: --ledger testnet, a browser that reaches nothing outside this computer
2026-12-28 8d9e8d94 Save as NFT: the second click of a double click does not land on Cancel
2026-12-28 b613bf02 fix(server): a pool without room for the payment is no route, and an unreadable list is no "no route"
2026-12-28 7cd92173 Two tests the coordinator asked for: no keepsake setting survives a start without --events, and the launcher's line repeats nothing of state.json
2026-12-28 a8d19c58 Documents: what the host's guest list forgets, and what a keepsake may cost on Testnet
2026-12-28 75a46117 The journey's captions say what the picture shows and, apart from it, what is not in the picture; the record says what the ledger says
2026-12-28 9b4d771d Keepsake documents for a public copy: no reference that leads nowhere, no folder of this machine
2026-12-28 12c0e5d6 test(rig): the tools that call a run good: success only after the money check, and no look that nobody counts
2026-12-28 73d145ae fix(rig): the money check fails a USDC gift when nobody can say how much of it arrived
2026-12-28 078a8a40 test(rig): the recorder's made-up sign-in token is put together when the test runs
2026-12-28 8de6f896 docs: seven references that led to no file say what they mean
2026-12-28 b1a18fdf docs(web): six comments no longer name a reviewer, a tool's branch or a private commit (reworded)
2026-12-28 83c69851 feat(release): a check that every import in the export leads to a file
2026-12-28 fec6e925 Merge the judge's Testnet journey as one command, and the hidden direct route
2026-12-28 fb57c612 feat(release): a scan for private details, also in what pictures and films carry
2026-12-28 2d831a9b feat(release): write the list of commits since 14 December 2026
2026-12-28 c9e0d71b chore(release): leave the event-mode and pass-wallet proofs out of the public copy
2026-12-28 c3f7616d feat(release): the export writes the commit list and stops at private details
2026-12-28 088df241 docs: the notes on publishing name the export's new checks and what else stays out (reworded)
2026-12-28 fba8c95a fix(release): a private word of three letters counts only as it is written
2026-12-28 d573053b feat(release): the metadata check reads GIF, SVG and ImageMagick's PNG chunks too
2026-12-28 dee6ad33 test(rig): the judge's journey on the simulation with the direct route hidden, by a switch of its own
2026-12-28 41d8f13e Merge the judge's simulated journey with the direct route hidden, by a switch of its own
2026-12-28 95022beb Merge the tools and words for the public copy
2026-12-28 8ca3d1fc chore(release): the public list of commits names no branch of ours, and one slip in it is corrected
2026-12-28 9bf51d93 The click journey watches both windows at every painted frame and plays both films to their end
2026-12-28 c358e703 fix(release): the look for private details counts nothing as clean that it cannot read
2026-12-28 a44f98f7 fix(release): a file of the same name at the top no longer answers for a missing import
2026-12-28 4769c959 feat(release): the export stops when a check fails to run, and commits exactly what was looked at
2026-12-28 bee4e894 docs: the notes on publishing say how the export works now, and what of the old list is settled
2026-12-28 b7a173de fix(release): four letters among the bytes of a picture are no name, and made-up addresses of new tests pass
2026-12-28 8bd86494 The journey calls its films private evidence, and fails on a watch lost while closing or a film that ends early
2026-12-28 3aa8b0ee fix(rig): the look before the Testnet run asks what a place in a ledger costs, not what whole transactions paid
2026-12-28 9159926d Merge the corrected fee look of the Testnet journey (reworded)
2026-12-28 b3933507 The server holds everything it has signed against what the round may still spend
2026-12-28 bff6d5b2 The click journey counts the requests to save once more when everything is closed
2026-12-28 30331220 The keepsake on Testnet holds the round's budget, both records, the intended transaction and the keys' place
2026-12-28 0d644dda Documents: the budget at each start, the relay's checks, the setup's ceiling and its need of git
2026-12-28 b694206e Keepsake documents for a public copy: no reference that leads nowhere, no folder of this machine
2026-12-28 637837c2 The keepsake's README for a public copy: where the pilot's proofs start, and no name of a build that readers do not know
2026-12-28 078709ee The keepsake's README names no build that readers of a public copy do not know
2026-12-28 e45809d6 The journey measures how long a film must last with a clock that cannot be set back
2026-12-28 0be06d0f fix(release): a release needs the list of private words, and what nobody has looked through stops it
2026-12-28 a24556cf chore(release): public words for a newer merge
2026-12-28 4e07fc1c fix(rehearsal): a run's audit is found by what it holds, not by the name of its file
2026-12-28 178c8f6d docs: comments no longer name papers that are not in this repository
2026-12-28 937946c1 docs: the notes on publishing name the list of words, the colour profiles and what the link check leaves out
2026-12-28 31c47701 fix(release): a list of private words in another encoding is refused, not read as nonsense
2026-12-28 a6454752 chore(release): public words for two subjects that name a numbered build
2026-12-28 071ff89d Keepsake on Testnet: the setup's relay passes one step and no repeat, no key is handed on under Node's debugging output
2026-12-28 7fc74a0c Documents: what the setup's ceiling bounds, a save across a restart, and the new messages of setup and start
2026-12-28 ce460080 docs(running): the receipt of a gift received as USDC shows the amount
2026-12-28 b0aa7209 Inside tmux no Testnet window reads a secret while its own Node prints what started programs are given
2026-12-28 7bc10353 fix(web): the tab icon is a picture the repository has, and the tickets table shows "Claimed to" whole beside the poster
2026-12-28 420c2a8d test(swap): wait up to three seconds for the quote in the Swap panel's tests
2026-12-28 c3f0a74b fix(web): below about 1425 px of window the event poster stands below the tickets, so "Claimed to" is whole on a laptop too
2026-12-29 894814da Merge: a longer wait for the quote in the swap panel's tests
2026-12-29 5fcb5d57 Merge: the public copy's checks and words
2026-12-29 221ffc01 Merge: the tab's icon, and the ticket table beside its poster only on wider desks
2026-12-29 31bc7165 Merge: the keepsake for a judge on the simulation, by clicks
2026-12-29 cc6c19d0 The keepsake on Stellar Testnet joined with the click journey's films and watches
2026-12-29 12efd9df Merge: the keepsake for a judge on Stellar Testnet
2026-12-29 e1b96622 Documents: a keepsake's two prices on Stellar Testnet, from three measured keepsakes
2026-12-29 d3869bff Merge: a keepsake's two prices on Stellar Testnet, in the documents
2026-12-29 97b34d5d fix(wallet): the wallet list and the sign-in page call Freighter by its new name, Varial
2026-12-29 b174889a docs: the USDC event and one gift on Stellar Testnet, the two prices of USDC, and the limits of stopping a copy
2026-12-29 939dd88b chore(release): public words for two merges that name a branch
2026-12-29 b640f8dd docs: the keepsake saved on Stellar Testnet on 29 December, and two limits of it
2026-12-29 77ce104f fix(release): the check for private details knows the keepsake's program and two made-up strings of new tests
2026-12-29 d03f5f32 Merge: the wallet list and the sign-in page call Freighter by its new name, Varial
2026-12-29 d775a0d1 Merge: the export's public words for two merges, and three things its check for private details now knows
2026-12-29 00c25308 Merge: the README shows what was done on Stellar Testnet on 28 and 29 December, with public links
2026-12-29 399ad46f The contract's README: two collections on Stellar Testnet, not one
2026-12-29 674ff9ef docs: four public links at the top of the README, what is known of a Mac, and the evidence folder's words
2026-12-29 c5dda4a7 Merge: the keepsake contract's page says two collections on Stellar Testnet, not one
2026-12-29 15cdac0b docs(readme): the keepsake NFT and the ticket events in the list of what was built, and the keepsake contract under Contracts
2026-12-29 85921e33 Merge: the README's top names four payments seen on the public ledger, and the list of what was built names the keepsake
2026-12-29 861e30c5 docs(readme): the walk from USDC to the refund, also for Stellar Testnet
2026-12-29 9271e669 docs: what the independent reading covered, and the keepsake's contract in the contracts table
2026-12-29 0769b65b docs: say of the Testnet runs only what the readings of the ledger covered
2026-12-29 55a93277 docs(readme): the points an outside reading found in the Testnet parts
2026-12-29 25c69c9a fix(tests): a journey run fails when its last stop did not prove the rig stopped
2026-12-29 3854a70a docs(keepsake): the click journey's comment says one transaction for one save on Testnet
2026-12-29 775adb60 Merge: a journey run fails when its last stop did not prove the rig stopped
2026-12-29 7a7ba395 Merge: the README's walk from USDC to the refund also for Stellar Testnet, and words held against the ledger's readings
2026-12-29 868f3cdd ci: time limits that GitHub's own machine can keep, and two sentences of the READMEs
2026-12-29 754a7549 docs: what helps when no keepsake is left, and which amounts are the simulation's
2026-12-29 c6d242f8 fix(studio): the missing-wallet message and the Guide name Varial (formerly Freighter)
2026-12-29 58869b15 docs: the 90 seconds of a keepsake begin when its transaction is prepared
2026-12-29 ac26639f test, ci: a notice's test waits for its effect, and one run names everything that is wrong
2026-12-29 7de4d5e4 fix(wallet): a signature for the public network is named as the wrong network, not another account
2026-12-29 f5f5682c The Swap page keeps the terms of a swap from the press until its outcome is known
2026-12-29 6acb4801 docs: when a keepsake's save fails for good, in the reviewer's words
2026-12-29 da3fe144 Merge: the missing-wallet message and the Guide name Varial (formerly Freighter)
2026-12-29 08d648c9 Merge: time limits the checks can keep, one run that names everything wrong, and the READMEs' sentences on a keepsake's save
2026-12-29 728b3b46 The Swap page calls the newest quote a quote for a new swap beside a receipt or a failure
2026-12-29 a114a107 fix(wallet): the wrong-network sentence speaks of this signature only, and a failed look never changes the refusal
2026-12-29 7874b46a Funding from USDC: the card names a limit only for the conversion the wallet was asked for
2026-12-29 24ccb8d5 Merge: a wallet that signs for the public network is told so, and that signature is not sent
2026-12-29 d236f430 Prices and receipts say which market they come from and what was promised
2026-12-29 011cc46f Known limits: a gift that has arrived can still read as not confirmed
2026-12-29 612b43bc Merge: the Swap page keeps the terms of a swap until its outcome is known
2026-12-29 da45b6bc Merge: the funding card names a limit only for the conversion the wallet was asked for
2026-12-29 0b9a801b Two words that claimed too much: the Swap page's price may differ, and its network fee is not called small
2026-12-29 cadd9192 Merge: prices and receipts say which market they come from and what was promised
2026-12-29 32f05abf A late second "Try again" leaves a newer failure as it is
2026-12-29 01f83c1d docs: a README a judge can read in two minutes; the manuals move to docs/
2026-12-29 2a4aa610 docs: ten sentences of the README say no more than is shown; the record of six Testnet runs
2026-12-29 3a79cf6a test(rig): the addresses that GitHub's own runner sets are not settings of ours
2026-12-29 d8ebc35d docs: the last wording points on the README and on the record of the Testnet runs
2026-12-29 94461606 Small truths on receipts and balances: a record under its minimum, another conversion, another pair
2026-12-29 976285be Merge: the rig's environment test leaves out the names that GitHub's own runner sets
2026-12-29 b93f8856 test(rig): only GitHub's three known addresses are left out of the list
2026-12-29 c173a968 docs: the last wording points on the README and on the record of the Testnet runs
2026-12-29 7091b7db Merge: the rig's environment test leaves out only GitHub's three known addresses
2026-12-29 d73627ce docs: the live run of 21 December with 61 gifts from one deposit, and the pace it shows
2026-12-29 a8f17383 docs: the live run of 21 December with 61 gifts from one deposit, and the pace it shows
2026-12-29 6269bb5d docs: GitHub's check badge at the top of the README, and a link check that knows our workflows
2026-12-29 b6d72de5 test(release): a folder or a symbolic link is no workflow for the link check
2026-12-29 cea69648 docs: three pictures on the README's first screen
2026-12-29 04e23ae5 A late "Try again" that meets a newer failure says so
2026-12-29 546771fe Merge: a README a judge can read in two minutes, the record of the Testnet runs, and a link check that knows the workflows
2026-12-29 ff061cf0 The late "Try again" claims no more than it knows
2026-12-29 b9b06971 A server failure without a reason is read as "not confirmed" also when a spot is saved and when funds are taken back
2026-12-29 32c50810 The tests of the late "Try again" hold the whole sentence
2026-12-29 3143623b After an unclear refund the host is told to look for a new one
2026-12-29 994bee98 A receipt that waits long says why it can take a while
2026-12-29 0e148a80 Merge: a late second "Try again" for a failed payout leaves a newer failure as it is, and says so
2026-12-29 af3d0971 A test's name promises what it holds: one request to the page to read again
2026-12-29 c352b1ae The long wait is counted from the first answer that names the payment
2026-12-29 4b0b94a9 Merge the night's first closed version into the README's branch (reworded)
2026-12-29 1cd762e0 ci: the server's database tests run on GitHub too
2026-12-29 76f7a28f Merge: a server failure without a reason is read as "not confirmed" when a spot is saved and when funds are taken back
2026-12-29 04a783de Merge: a receipt whose payment has been queued for 30 seconds says that payments go out one after the other
2026-12-29 95ed9930 The note about another conversion names no network it is not on
2026-12-29 436fc57c docs: a clean installation on two computers, measured
2026-12-29 59c8ff4e Merge: a receipt under its recorded minimum says so, and three sentences about conversions and balances say only what is true
2026-12-29 4e0331d8 docs: the clean installation says what was skipped and what was not shown
2026-12-29 166a942f docs: the clean installation in the reviewer's words
2026-12-29 3e7c7d9c test(rig): every test file keeps the ports of its copy to itself
2026-12-29 b9088837 docs: three wordings of the clean installation page, as reviewed
2026-12-29 b6cf1292 Merge: the server's database tests run in the public check, and a clean installation measured on two computers
2026-12-29 dc606b23 A failed connection is reported by its outcome, never in the wallet's own words
2026-12-29 95c8923e Merge: three wordings in the page of the clean installation
2026-12-29 40da1390 test(rig): the tests' offsets stand in one plain list, and the simulator's drawn port stays below 32768
2026-12-29 fae5b208 Merge: a failed wallet connection is reported by its outcome, never in the wallet's own words
2026-12-29 8f90b4fa Merge: the rig's own test files keep the ports of their copies apart
2026-12-29 9b66774a Evidence: crowds of 10 to 1,000 guests at the same moment on the local simulation
2026-12-29 894e9bae Evidence: the volume record gives every refusal beside the corrected count, exact medians and what was not observed
2026-12-29 cb77c83e Evidence: the volume record no longer says what the tool's fault did to the run's length, which was not measured
2026-12-29 f9677c3a Merge: the record of the crowd runs, with the crowds of 500 and 1,000 and one more known limit
2026-12-29 caab078c chore(release): public words for one merge of the README's branch
2026-12-29 95003674 chore(release): the README's two pictures belong to the public copy
2026-12-29 7fdde79e docs: two extra commands need Linux or WSL2, the one-command walk with its offset, and a contact to send to
2026-12-29 b151d2e8 The Swap page compares the finished transaction with what it shows before a wallet is asked
2026-12-29 a141b0c1 The Swap page's last look: say what is left to the ledger, and whose the high fee is
2026-12-29 58b8aa97 ci(studio): run both GitHub actions by their exact commit
2026-12-29 2fce3527 The wallet that is asked to sign is the one the page names
2026-12-29 c4e51f4c Take out four functions that sign and send without a look at the signer
2026-12-29 0cbf332f Join the fix for the wallet that is asked to sign
2026-12-29 5801b98b Join the last look at a swap before the wallet is asked
2026-12-29 3e7ee875 Join the README's words for a Mac and the fixed versions of the check's two actions
2026-12-29 a4d2802b docs: the last full run is that of 29 December, and two messages that say too little are named
2026-12-29 83df5c0c ci: check the server's types, and walk the README's first walk
2026-12-29 e02d5652 docs: lead a judge straight through the first walk, and show activation before and now
2026-12-29 37f83235 docs(evidence): the ledger's own records of the 41 transactions, and a check of our tables
2026-12-29 c9677bc8 chore(web): the logo in the root folder moves to src/brand and gets a plain name
2026-12-29 8b463bb3 ci: check our page of the Testnet runs against the kept records
2026-12-29 b114977c docs(readme): name the check of our Testnet tables against the ledger's own records
2026-12-29 027f7a35 docs(readme): what the workflow runs, with the server's types, the evidence check and the first walk
2026-12-29 9dc3592b chore(scripts): six retired contract scripts are gone, and the documents no longer send anyone to them
2026-12-29 3ea6ebeb fix(evidence): the check names every line of a table that it cannot read
2026-12-29 60b264fa test(server): five files that no command ran are gone from server/tests
2026-12-29 2e838c10 Join the ledger's own records of the six Testnet runs, and the check of our tables against them
2026-12-29 d99c7639 Join three steps for GitHub's checks: the server's types, the evidence check and the README's first walk
2026-12-29 b0e818a5 Join the README's straight first walk, and opening an event before 14 December and now
2026-12-29 cd2b15e1 docs(running): the server's type check has a command of its own
2026-12-29 63d5a43c docs(qa): the page about the two rehearsals says first what each one checks, how long it takes and which command runs it
2026-12-29 5c60b040 chore: two files that nothing imports are gone, the old claim wrapper and a helper for naming tests
2026-12-29 f9d6bbfe docs(evidence): the crowd of 500 again, on the last full version
2026-12-29 4ff615e3 Join this morning's run of 500 guests on the page about crowds
2026-12-29 f365ec2f Join the tidying: files that nothing uses are gone, and the page about the two rehearsals starts in plain words
2026-12-29 1c705e8d chore: two files that are no programs are no longer marked as programs, and the publishing plan names the new deadline
2026-12-29 943634c2 docs: say what Horizon's answers prove, that the price can move until you approve, and where the saved spot shows
2026-12-29 e35d4cd3 docs(readme): the 90 seconds stand where the reader needs them
2026-12-29 052b14a8 fix(evidence): the check takes nothing on trust that the signed bytes can decide
2026-12-29 f626beab Join the stricter check of the Testnet tables: every field and every line is compared or named
2026-12-29 5ba0b614 docs: the saved records are called what they are, Horizon's
2026-12-29 05b45d00 docs: four sentences say no more than the files beside them show
2026-12-29 a6231e9f fix(evidence): the check works our notes out whole and drops no value
2026-12-29 5f603f52 Join the check that changes every cell and every value and sees each change named
2026-12-29 1063e492 ci: the comment says whose records the page is compared with
2026-12-29 14d706df docs: the notes of 28 December are named as brought into one form later, and two sentences are exact
2026-12-29 dc77f75e fix(evidence): a name twice, an empty notes file and an amount in another form are named
2026-12-29 9c4ca381 Join the check's last corrections: a role stands once, notes have their form, an amount has seven digits
2026-12-29 e2e25925 evidence: a line that gives the faucet's address to another account is named, with its trial
2026-12-29 8fb0ad80 test(nft): two save requests for one ticket at the same moment make one keepsake
2026-12-29 b7ae8942 Close 51 older server paths unused by production pages (reworded)
2026-12-29 199eafee Mount no older router in the function for Vercel
2026-12-29 599c43ba Take the three older gift tools out of the development pages
2026-12-29 76e7f441 Say "You declined" when a wallet connection is refused
2026-12-29 3e255e69 fix(web): a press on Convert in the very moment in which the quote appears is taken
2026-12-29 0de96452 Move the tests of the older routes to their own routers
2026-12-29 3baad7a2 Hold the list of the open server paths in a test
2026-12-29 d0d420ee Say in the documents which paths are closed
2026-12-29 d564f72c test(nft): the save-once test takes out its own rows and counts the transactions
2026-12-29 cb77db5b Running guide: the highest port offset, and that creating wallets needs the network
2026-12-29 386f0593 Running guide: the settings of the older test harness and swap API have no effect
2026-12-29 0c9286b5 fix(web): the press on Convert takes the quote that its own button shows
2026-12-29 b588d79f Join: a refused wallet connection is told as one
2026-12-29 ba18cb21 Join: the press on Convert takes the quote that its own button shows
2026-12-29 5479bced docs(web): say exactly when the hook writes its notes
2026-12-29 cc936cf2 test(nft): the save-once test stops when other simulated requests are there
2026-12-29 d3ec8888 Say more exactly who can ask for a replacement link and which paths are closed
2026-12-29 d8561b7d Join: a test for two save requests of one keepsake at the same moment
2026-12-29 d2d48200 Take only contacts of the project's owner for tickets and recipients
2026-12-29 3c66c847 Answer the health check with a fixed word when the database is down
2026-12-29 f42b7249 Limit the size of a page event
2026-12-29 71f851f6 Join: 51 older server paths unused by production pages are closed
2026-12-29 a67dcc07 Join: three lines for running a copy
2026-12-29 a3e52baa Leave out a foreign contact id for recipients, one word for each service in the health check
2026-12-29 4a52e7ca Join: contacts of the project's own host, and a health path that says less
2026-12-29 a9426a6b test(server): the health test does not look at the clock's digits
2026-12-29 963dc8a6 docs(five): two sentences that still sent a guest to the closed resend
2026-12-29 927a2538 docs(release): the list of commits says exactly who had used the closed paths
2026-12-29 26b270d3 docs: the README opens with the coordinator and says who holds the money before the pictures
2026-12-29 0c14890c test(server): four old files that tested closed or missing paths are gone from server/tests
2026-12-29 82ad866a test(server): with RUN_DB_TESTS=true the run stops unless its database is a throwaway one
2026-12-29 6433992a docs: say when Delete draft keeps a draft
2026-12-29 29cc0b23 Join: four old server test files gone, and the database tests ask which database they have
2026-12-29 bad684a3 docs: two public examples of organizers who already give guests small gifts
2026-12-29 b107320a docs: say precisely for whom NovaGift is, beside the two public examples
2026-12-29 f1052251 docs: the refused claim links to the table that has the limits
2026-12-29 38ceb0d4 docs: the reviewer's wording for the first screen, the two public examples and two limits
2026-12-29 46c3dbf2 test(server): only the commands that make a throwaway database can start the database tests
2026-12-29 26d407ec docs: the complete server file of 24 February beside the before-and-after page
2026-12-29 e3265157 Join: the database tests run only when one of our launchers gave them its database
2026-12-29 d2bfd884 docs: three sentences from the reviewer's second reading of the texts
2026-12-29 6de54aa0 test(server): one database command that works for everybody; the two old suites are gone
2026-12-29 8ba318c3 Join: one command for the database tests, and the two old suites are gone
2026-12-29 f2d18cc8 docs: the run guide names the one command for the database tests
2026-12-29 3d213047 test(rig): the browser journeys run in Firefox and in WebKit too
2026-12-29 b2e8b740 Join: the browser journeys run in Firefox and in WebKit too
2026-12-29 d3d3d8ae docs: the journeys in Firefox and in the engine of Safari
2026-12-29 737c41c2 docs: an independent check of every factual sentence, with its corrections
2026-12-29 ac32215c chore: remove .npmrc, whose one setting npm does not know
2026-12-29 afe04bb1 feat(rig): on Windows itself the doctor and every start say one sentence and end
2026-12-29 f5a266b8 Join: one plain sentence on Windows itself, and no .npmrc
2026-12-29 3a8e7939 docs(readme): on Windows itself, use a WSL2 shell
2026-12-29 a4b4eb0a feat(rig): on a Mac two commands say at once that they need Linux, and the welcome names Ctrl-C alone
2026-12-29 ab9ddc26 merge: on a Mac two commands say at once that they need Linux, and the welcome names Ctrl-C alone
2026-12-29 34d5bac1 docs(readme): what helps on a Mac after a start that was broken off by force
2026-12-29 e7e00bbf test: the tests run on Node 22, 24 and 26 too, and the doctor names the versions that were tried
2026-12-29 16dec8e1 merge: the tests run on Node 22, 24 and 26 too, and the doctor names the versions that were tried
2026-12-29 156cc825 ci: the Mac and the newer Nodes as two workflows that start by hand
2026-12-29 f45589ee merge: the runs on a Mac and on Node 22, 24 and 26 as two workflows that are started by hand
2026-12-29 440dd549 docs: where NovaGift was tried: Node 20 to 26, two Macs, and Windows itself
2026-12-29 e876dcd0 fix(web): the first Check again names the payment that is in the way of USDC
2026-12-29 a73bf571 fix(web): the name of an earlier payment does not come back beside something newer
2026-12-29 2d68c1eb test(web): page tests wait for what comes a moment later
2026-12-29 b2629954 fix(web): a name found by Check again goes with the reading it came with
2026-12-29 e7b7b237 merge: page tests wait for what comes a moment later
2026-12-29 36ad6114 fix(web): a name found by Check again needs a reading that says so itself
2026-12-29 58f7c572 docs: the README's proof table shows the run that the video shows
2026-12-29 99b30fe1 test(web): a name that a look found, a reading that says nothing is in the way, and something new in the same instant
2026-12-29 23ff91c4 merge: the first Check again names the payment that is in the way of USDC
2026-12-29 3471dc7e fix(web): a name found by Check again is said once, by the reading, where the card knew of nothing
2026-12-29 8c44257d merge: a name found by Check again is said once, by the reading, where the card knew of nothing
2026-12-29 ff925e00 docs(readme): what a Mac was tried with, and which warnings are expected on a fresh clone
2026-12-29 b5fd3c7a ci(mac): a look that could not be made is never a good report
2026-12-29 af77551e merge: in the Mac workflow a look that could not be made is never a good report
2026-12-29 0bb76c6d docs: what a saved spot was in February and what it is now, and a judge's sentences
2026-12-29 2e83a00b docs: what a saved spot was before, in one exact sentence
2026-12-29 9f3cdfae ci(mac): two header lines are no list of ports, and half a comparison is none
2026-12-29 4a87c715 test(usdc): the README's first walk, played word by word
2026-12-29 c9537dc8 merge: the README's first walk as a test of its own, and two more ways for the Mac's looks to fail closed
2026-12-29 4639a71e refactor(studio): the USDC card's types, answers and sentences in files of their own
2026-12-29 e9422aaa fix(web): every field of the project form is named by the words above it
2026-12-29 d7a8870b refactor(studio): the USDC card's options beside its other types, and three words about them
2026-12-29 4d8efc23 docs(contract): what the readings, the archive and the key really mean, and a command that ties both collections to this program
2026-12-29 a6d64df9 fix(web): a damaged gift link offers a button that does something to whoever is signed in
2026-12-29 8a756b19 merge: what the readings of the keepsake's transactions are, and that both collections come from this program
2026-12-29 6f941417 refactor(studio): the payment's sentences and the meanings of answers in files of their own
2026-12-29 b08bf925 Merge the project form's field names, a damaged gift link's button and the README's first walk as a test (reworded)
2026-12-29 033b632b docs(contract): the fee that each mint allowed, who may approve a move, and whose word the outcome is
2026-12-29 b8ef993e merge: the fee that each keepsake mint allowed, and who may approve a move
2026-12-29 253dd724 fix(web): a damaged gift link waits for the sign-in to be read before it offers one
2026-12-29 32b91959 Merge a damaged gift link that waits for the sign-in to be read (reworded)
2026-12-29 0b4875e2 Keep a newer run's record when an older run stops
2026-12-29 35803cfb Stop sending signals once a child has exited
2026-12-29 2f8c691f fix(spots): a saved spot stays when the host has replaced its link before the first email fails
2026-12-29 c9358f88 fix(spots): what a guest is told when the host has replaced a saved spot's link
2026-12-29 c173ac46 fix(spots): a second try with the same email is told what holds in every case
2026-12-29 da30119b fix(web): sentences that did not hold in every state of a project
2026-12-29 d75b95f6 End a process's log when its output has closed
2026-12-29 9bb1a2c2 Tell a group to stop even when its first process has ended
2026-12-29 04047943 test(web): the sentences with a time are expected as they are said, on a machine of any language
2026-12-29 aa3014fb docs(running): the last full run of 29 December, with the engines and Docker
2026-12-29 6681b94c test(contract): nine statements of the README that no test held
2026-12-29 f8fa69b4 docs(contract): how to build the program and compare it with the one on Testnet, and what the app and an approval do not do
2026-12-29 4085e292 fix(tickets): the check of a guest file fits a phone, and names the earlier line as the table does
2026-12-29 a6b05dd1 test(web): two tests take a number as this machine writes it
2026-12-29 daffb5f4 merge: the USDC parts, the labels, the deposit's parts and the sentences, on version six
2026-12-29 0bc12107 merge: the USDC card in smaller files, labels on every field, sentences that hold in every state
2026-12-29 1757dee2 merge: a second link for a saved spot works, and says so
2026-12-29 b0a62bb8 merge: stopping the demo ends only what it started
2026-12-29 dab64f83 merge: the check of a guest file fits a phone
2026-12-29 938cc18f merge: nine more tests of the keepsake contract, and what its guide says
2026-12-29 7ae8be93 fix(web): the closed poster speaks to those whose spot is still reserved, and the first ticket form keeps the warning
2026-12-29 0e07c037 test(web): the day of a fixed moment is named as this machine names it
2026-12-29 613e3864 test(contract): what a mint leaves behind where the network's minimum is seven days, and whom an approval serves
2026-12-29 376b6f0a docs: what a host sees before an event begins, and what the keepsake was not tried on
2026-12-29 ed4c9954 merge: six more tests of the keepsake contract, and what a host sees before an event begins
2026-12-29 32566126 merge: the closed poster and the first ticket form say what holds, and the page tests pass in every time zone
2026-12-29 f2cef287 Send a guest list only as it was checked
2026-12-29 9f0a6e56 fix(web): a pasted address is not replaced by a wallet that connects late
2026-12-29 cfe7e965 Keep the selected contacts when a guest list could not be sent
2026-12-29 56e93f55 Leave the receipt of a sent guest list as it was
2026-12-29 d7a0e384 docs(contract): the second collection's date is in UTC
2026-12-29 b3c9352f fix(web): an address the server does not name yet is not called another address
2026-12-29 8d7a4319 fix(web): a gift the server called collected is not offered again while the receipt cannot be read
2026-12-29 32d13d41 Offer only the guests found for the name in the box
2026-12-29 5f8240ad Say when the pairing code could not be drawn
2026-12-29 e265d00c Follow the newest state of a disputed entry while it is being settled
2026-12-29 202d8f26 fix(web): what a refused USDC claim said goes once the guest chooses again
2026-12-29 13081102 Show a guest the reply that was just given
2026-12-29 15c9b5cf fix(web): a saved spot opens on the page when its time comes
2026-12-29 f4b6a630 Keep the keyboard inside the door's sheets
2026-12-29 1df7726c Let the ticket pages' dialogs scroll on a small screen
2026-12-29 64611f20 fix(web): a reopened receipt looks again also before its payment is named
2026-12-29 be7279f4 fix(web): an older read does not undo a gift that was just collected
2026-12-29 d2657900 fix(web): after a lost answer a gift to a wallet can be looked at again, not only collected again
2026-12-29 f7c42cb5 fix(web): "held for you" ends when the saved spot does
2026-12-29 fb64f08e Name the withdrawal of a keepsake offer as what it is, for the event
2026-12-29 02c7a364 fix(web): an amount that was cleared in the wizard does not close the way back to it
2026-12-29 4e56a711 fix(web): while a project is being made, the wizard keeps showing what was sent
2026-12-29 0f6f43c1 fix(web): an event whose codes were not answered is no draft
2026-12-29 4cdd48ea fix(web): a confirmed invitation is sent for the ticket it was given for, or not at all
2026-12-29 4b1ef477 fix(web): a refused invitation says whether the tickets were read again
2026-12-29 6d2aca32 fix(web): the question about a saved spot takes the keyboard and gives it back
2026-12-29 4769014d fix(web): saving a gift's message leaves another tab's signature alone
2026-12-29 4ed42715 fix(web): a screen reader is told when the payment has arrived
2026-12-29 d5365343 fix(door): without a camera, "Back to camera" leads to the camera's page and stays there
2026-12-29 d822d717 fix(web): the notices after a payment call a gift project a project
2026-12-29 57d72a21 Close what was left open in checking and sending a guest list
2026-12-29 a4cfe879 Keep one event's page apart from another's, and through a failed read
2026-12-29 33265fbe Close what was left open in settling a disputed entry
2026-12-29 1b5c94dc Do not give one person two door phones from two tabs
2026-12-29 01c19630 Give up a guest's reply that gets no answer
2026-12-29 b82ff048 Keep the Tab key inside a dialog also while its answer is awaited
2026-12-29 0f6656e0 fix(studio): the ticket events have their name in the browser's tab
2026-12-29 2f65b9b7 Join the tab titles: the ticket events' pages have their name in the browser's tab (reworded)
2026-12-29 d917d17d fix(door): a camera that only flickers does not reopen the name search each time
2026-12-29 c94d0e24 Join the door's way back: "Back to camera" leads to the camera's page when the camera cannot be used (reworded)
2026-12-29 fe654664 test(rig): seven seconds of a good camera for the rule of five, so that a slow machine does not fail it by chance
2026-12-29 e3e8ee6f fix(web): the confirmation for an exported ticket is for that ticket only
2026-12-29 e3390db9 fix(web): a draft whose event exists is not offered again from memory
2026-12-29 acde7729 fix(web): a saved spot that is still closed can always be looked at again
2026-12-29 cc896ec4 Send only the guests that the check called ready
2026-12-29 d47bbf3f Do nothing to a guest from a list that may be out of date
2026-12-29 52892e0a Say that a reply had no answer, also when the replies have closed since
2026-12-29 69cf6c0a fix(web): a gift the server called collected no longer says what would be paid to the refused address
2026-12-29 99fbd0ca fix(web): what the last look saw is no longer said to be "just now" after a look that failed
2026-12-29 dbabeeeb Join the guest's pages: ten faults cured, each seen in a test first (reworded)
2026-12-29 cd08d9a2 fix(web): after a lost answer no second ticket goes to the same guest
2026-12-29 61b94840 Close an open question when the guest list turns out to be out of date
2026-12-29 b6ac9b30 Say that an event was not created only when the server refused it
2026-12-29 f77d10d6 fix(web): only a yes, the fresh list or "it went elsewhere" settles a lost invitation
2026-12-29 a9d9152c test(rehearsal): two waits on a gift project's page look for "this project"
2026-12-29 2f6777b4 Join the ticket pages: ticket events, the door's sheets and a guest's reply say only what is known (reworded)
2026-12-29 ff6aafb2 Join the organizer's pages: an invitation whose answer was lost keeps its ticket, and the pages name what they are (reworded)
2026-12-29 0a853e89 Bring the guides up to what the pages do since this afternoon
2026-12-29 54e88b83 fix(web): codes that may have been made are not called failed
2026-12-29 c4e71bff Close the event page as soon as its cancellation is confirmed
2026-12-29 f8d5430b fix(door): the tab is no longer named "Door" on the page after it
2026-12-29 90330d9a Name the page each step of the guides stands on
2026-12-29 97ac4ccc Join the door's tab title: the name is given back when the door is left
2026-12-29 dec32cae Join the cancelled event: a confirmed cancellation holds for the whole page at once
2026-12-29 065a66f3 test(web): a press left open by one example no longer frees a later one's lock
2026-12-29 fef36f4a Join the lock's test: an example ends its own press before the next one begins
2026-12-29 85f019cc Give seven joins their public titles
2026-12-29 db552391 Name the whole path in the API notes, and two joins by what they hold
2026-12-29 c3f9bff4 fix(web): a pasted amount with a comma is refused instead of cut short
2026-12-29 12191a8c Say no more about a save than the page knows
2026-12-29 1d09fc67 Take back "Nothing was saved" when the sheet is opened again
2026-12-29 2086c869 fix(web): an amount field shows how to write 2.5
2026-12-29 c06f1049 fix(web): the swap page says when there is no quote, not that an amount is missing
2026-12-29 682998de Join the amounts: a pasted "2,5" is refused instead of read as 2, and every amount field shows how to write 2.5
2026-12-29 0aa09c94 Join the keepsake's sheet: it says no more about a save than the page knows
2026-12-29 27c8d709 Test: a mixed guest list sent for good
2026-12-29 cb69c035 Join the Swap page: it says when there is no quote, not that an amount is missing
2026-12-29 e55932f7 docs: the transfer in İzmir was a live demonstration, as its organizers' page says
2026-12-29 8c97e14b Join a test: a mixed guest list sent for good adds and emails only its valid rows
2026-12-29 210d2ce7 Door: every button can be reached in a low window
2026-12-29 70493184 Join the door in a low window: every button can be reached on a phone held sideways
2026-12-29 a7e198f8 Email: wait and send again when the provider says "too fast"
2026-12-29 cbd6c0d3 Event page: say how many guests were not told of the cancellation
2026-12-29 58ceb344 docs(evidence): the run of 29 December on Stellar Testnet, with Horizon's records
2026-12-29 cb9fb6b1 Event page: speak of the last email, not of the cancellation email
2026-12-29 ab6a2de9 Join the mail cure: every guest is invited, and told of a cancellation, when the provider limits the pace
2026-12-29 b8102c3e docs(known-limits): how ticket events send their emails, and what the guest list can say about them
2026-12-29 e019b3a8 Gift emails: a provider that says "too fast" uses up no attempt
2026-12-29 3d953b31 Join the gift mail cure: a mail refused as too fast waits and uses none of its five tries
2026-12-29 4af192e1 docs(known-limits): a mail that comes too fast waits, and what the guest list's email column can say
2026-12-29 1c845fdf docs: keep the computer awake during an event, and what the run of 29 December does not show
2026-12-29 c54e4c0c fix(web): the ticket form says why an exported ticket cannot be sent yet
2026-12-29 905d7621 fix(web): the wizard says why an event cannot be created with more codes than gifts
2026-12-29 c3d3a85a Join wizard-codes-word: a new event says why its number of codes cannot stand
2026-12-29 213e1124 docs: three more things a host should know, from an event with 60 guests
2026-12-29 52fd1a1f docs: the record of the keepsake run of 29 December on Stellar Testnet
2026-12-29 1cbbb2db docs: a known limit, an amount with a comma beside an empty column
2026-12-29 bc1abe50 docs: a known limit, pages with 3D answer late without a graphics card
2026-12-29 c50cdd4f docs: the record of the saved-spot run of 30 December (UTC) on Stellar Testnet
2026-12-29 c4a95b02 docs: run 9, one sentence says the 3 XLM as plain arithmetic
2026-12-29 8ce3e261 A guest who has opened a ticket is counted by the ticket, so a full room behind one address is served
2026-12-29 f074b1a9 fix(web): a list line whose amount could be two amounts is refused
2026-12-29 4fcb6719 Join list-amount: a list line whose amount could be two amounts is refused
2026-12-29 94a3cf83 Join run 9: the record of the saved-spot run of 30 December (UTC) on Stellar Testnet
2026-12-29 82672244 Send invite says when an address was already asked to get a ticket of the event
2026-12-29 4650c588 ci: the check of the Testnet records covers 29 and 30 December too
2026-12-29 05c7e699 A ticket is one key however it is written, and an old proof is still counted by its own ticket
2026-12-29 6c522f26 Join studio-evidence: GitHub's check also compares the pages of 29 and 30 December with their records
2026-12-29 73977f81 The note on a second ticket says only what is always so
2026-12-29 4b413140 test: the limit tests use a hundred connections again and again
2026-12-29 782542ff A guest who waits is told that no claim is sent
2026-12-29 edeaf62a Join the note on a second ticket: a host is told when an address is already on another ticket
2026-12-29 f1243a54 test: the stand-ins for the request counters keep the rest of the real library
2026-12-29 dd4955d5 A full room no longer uses up what its host needs behind the same address
2026-12-29 cff38aff docs: the USDC run of 30 December (UTC) on Stellar Testnet
2026-12-29 a50601f0 evidence: the check of the Testnet records runs on either form of Stellar's library
2026-12-29 7b57bb95 A code of blanks beside a link is no code for the counters either
2026-12-29 9407bac7 Join run 10: USDC on version seven on Stellar Testnet, and an evidence check that runs on both libraries
2026-12-29 f8f1011b test: the rehearsal tools and their table know the new request limits
2026-12-29 16294e22 Join the crowd cure: guests behind one address no longer wait for each other
2026-12-29 b27cbc3d docs: the new request limits, what they still hold back, and how long a sign-in lasts
2026-12-29 c8e0ddf7 docs: 500 guests behind one address, before and after the new limits
2026-12-29 5c5484da Join the page of the 500: before and after the new limits, with a line for each guest and a check
2026-12-29 4e7c9ecb Add recipients refuses a list whose quotes do not fit or whose columns repeat
2026-12-29 9b0519a6 A guest who has to wait reads the cause only when it is known
2026-12-29 df7afd1a Two sentences about too many requests claim no cause the answer does not give
2026-12-29 d1eada51 The two evidence pages of 30 December say what their records can show
2026-12-29 6d8e68c8 A payment reported as failed is looked up a second time before a new one is signed
2026-12-29 8b6469dc Test the second look at a failed payment on PostgreSQL, with two workers at once
2026-12-29 283e2f19 Give the test of the closed paths a limiter with the function the server asks
2026-12-30 4f578597 Name the limits of the second look at a failed payment
2026-12-30 5d817be8 After a reported failure every final answer about a payment is read twice
2026-12-30 704db1a0 Test one wrong success after a failed payment on PostgreSQL, and refunds to the event's owner
2026-12-30 a402fe6a Say what a wrong answer from the ledger service can still do to a payment
2026-12-30 23c87806 A second press of Try again that comes late writes nothing over what the first one found
2026-12-30 d814a94d Test a late second press of Try again on PostgreSQL
2026-12-30 0858b8ac Add the crowd of 1,000 to the evidence, and say how long an open page looks for its payment
2026-12-30 a35379a2 Say which guests could not choose USDC, and name the larger crowd in the index
2026-12-30 b4f7ae9c Look twice before a payment that ran out of time is signed anew
2026-12-30 86d29dfc Test one wrong look at a payment past its time limit on PostgreSQL
2026-12-30 14986a33 Say what a second look now covers
2026-12-30 781109a5 Give the older payout tests the second look at an expired payment
2026-12-30 348509ac Name one more thing that counts at the first look
2026-12-30 f1f09985 Say what one wrong answer of the ledger service can still do
2026-12-30 07b624fd Begin the wait again when a kept ledger number was too high
2026-12-30 344867e7 Compare the delivered USDC amount with the transaction's own result
2026-12-30 ffe44af5 Look twice before another payment under the same number counts
2026-12-30 8bde7164 Count a deposit only when its own result says that it went through
2026-12-30 f8add820 Say how often a gift could be paid when the ledger service invents payments
2026-12-30 aa0983d0 Say how often a gift could be paid when the ledger service is wrong each time
2026-12-30 ee0363ea Say how to read the health address
2026-12-30 8503890b Look twice before a payment that was looked up counts as made
2026-12-30 cff4c101 Read only the code of a result when a deposit is checked
2026-12-30 eb3fd9d3 Let the QA rehearsal expect two looks before a payment is replaced
2026-12-30 5f449e8b Say to the linter that a value is left out on purpose
2026-12-30 42b0f4d8 The QA walk checks the limit of five saves for one ticket
2026-12-30 49f6105e Sign at most five payments for one gift, and ask for the earlier ones first
2026-12-30 ba8b033b Bring in the corrected limits and the QA walk
2026-12-30 1031a64b The QA walk looks twice at payments that went through, and a database test of five payments
2026-12-30 1b62dbf3 Count a payment that came back only once when Try again allows one more
2026-12-30 cd187f16 Say when a wrong USDC amount can be shown, and that the limit rests in an older version
2026-12-30 a53f0654 Ask for the earlier payments of a gift five at a time
2026-12-30 c2c86b89 Say that a payment is sent again when Stellar says it was not made
2026-12-30 86bce838 Let the event page's test run on Node 24
2026-12-30 19009114 Bring in the event page's test for Node 24
2026-12-30 3d4ecbf0 Read what a USDC gift delivered from the result that was already looked at
2026-12-30 064ceeb8 Keep the payouts list inside a phone, and tell the guest what the host reads
2026-12-30 c5f77aae Say not confirmed wherever a payment that was given up may have arrived
2026-12-30 7caa91ba Say how many payments one press can send, and what one wrong answer can do
2026-12-30 bcde5e98 Tell the recipient of a gift to a wallet of payments that were given up
2026-12-30 ae73b5b6 Say that deposits count towards the 1,000 transactions as well
2026-12-30 12c33f49 Keep the note on old lost payments to what was tried
2026-12-30 0e648952 Let the database tests look twice at a payment, as the worker does
2026-12-30 ea84b834 Let the QA walk's network name each result and sign every transaction
2026-12-30 6fd2a718 Say which payments count among the five, and how long the paying account stays open
2026-12-30 55688125 Say what to press after a decline, and what Try again can and cannot do
2026-12-30 e3f7058c Documents: bring thirteen places up to date with the app
2026-12-30 321d8ef7 Say what the money check does not notice
2026-12-30 3963870b Documents: the last full run is version nine's own
2026-12-30 05879a15 Documents: the ticket journeys have a row of their own
2026-12-30 a10310cb Join the corrected instructions and the test results of this version
2026-12-30 1af0bf25 docs: the third Testnet run of 30 December, on the version of that day
2026-12-30 8e6c78ab docs: say how the clone of the third run was made
2026-12-30 c692c130 Read a host's recipient list as it was meant, or not at all
2026-12-30 4068a0cd feat(tickets): the host's guest list reads itself again and says how old it is
2026-12-30 e49fa73c fix(tickets): the open guest list acts on the guest the host saw
2026-12-30 04edeafa fix(tickets): an invitation list is read one way or not at all
2026-12-30 560de72d fix(tickets): an empty last cell is no reason to refuse a guest list
2026-12-30 75aaca8c fix(tickets): a slow earlier email no longer hides that the last one failed
2026-12-30 f74e9461 fix(tickets): no "Reissue" beside a guest who is already in
2026-12-30 4548aab4 feat(tickets): the ticket shows what is useful now, with a calendar entry
2026-12-30 85285cf2 test(tickets): the ticket's day and the host's live list in real browsers
2026-12-30 f6d611e1 fix(payouts): a ledger that keeps an answer back no longer holds up the payouts for ever
2026-12-30 e094353e fix(tickets): the end of the event does not take the keepsake out of the guest's hands
2026-12-30 18be3223 fix(tickets): a ticket message that has been overtaken is not sent any more
2026-12-30 08730382 fix(tickets): three sentences that were not true for every guest
2026-12-30 8ebe642d fix(tickets): a dead link is not sent, a good one always is, and a link is used up only when its answer is whole
2026-12-30 33b33f2c fix(tickets): a replaced link reads as open until its mail is known, and a press on Forget is never dropped
2026-12-30 831c98c4 docs(evidence): the swaps in both directions and the ten guests of the morning of 30 December
2026-12-30 0faf940c test(tickets): the ticket on a phone 320 pixels wide, before, during and after the event
2026-12-30 b58bd1c1 docs(evidence): two tickets, a saved spot and three gifts of the morning of 30 December, and why that run stopped early
2026-12-30 92871573 docs: what was built on 30 December, and two steps as they are now
2026-12-30 48e3dc9b docs: the last full run, on the version of 30 December
2026-12-30 b66117d9 docs: sentences that a literal reader found too wide
2026-12-30 a820a369 docs(evidence): a keepsake of the morning, and the first two runs with this version
2026-12-30 df3c51d4 docs(limits): what ten guests at one moment measured on Stellar Testnet
2026-12-30 69159a9a docs(limits): a guest who waits longer sees the payment a minute or more after it
2026-12-30 782794c3 docs(evidence): two events, a gift list and ten guests in the same second, with this version
2026-12-30 3dffcac9 docs(evidence): the swap run of 30 December with this version, run 19
2026-12-30 bb5bf28c docs(evidence): four guests paid once while the payout program was killed four times, run 20
2026-12-30 35624704 docs: six sentences say more exactly what was run and what the lists show
2026-12-30 3d7e24a7 Say plainly what a page offers after a gift, a payment and an event's end
2026-12-30 21f09021 Keep the new sentences true in every state
2026-12-30 a96df9a3 Name the ticket forms in the known limits as well
2026-12-30 66e049f8 Say which version the runs of 30 December were played with
2026-12-30 d69d58fd Renew the checksums of five notes whose titles were reworded
2026-12-30 289cf9c2 fix(wallet): a "no" in Rabet or Albedo is told as a "no" at the sign-in and the payment too
2026-12-30 c38b290c fix(wallet): the page and the guide no longer send people to xBull at the demo's address
2026-12-30 ec6db5ba fix(guest): the receipt's title names the USDC that arrived, not the XLM it was paid from
2026-12-30 79824007 fix(guest): after a claim in a low window the result is brought into view
2026-12-30 7247fc1b fix(usdc): the way to pay stays on USDC when an open conversion comes to nothing after a reload
2026-12-30 0839c89c Leave room above the result a claim scrolls to
2026-12-30 ae63fd0e fix(guest): the advice for a guest without a wallet names one that can show the gift
2026-12-30 46dbe1f7 docs(guest): the steps to Testnet in Varial, in the words the wallet shows
2026-12-30 4e49a7d8 fix(wallet): LOBSTR is offered on the public network only
2026-12-30 6bafe6f4 docs: recommend Varial with the steps to Testnet, and say why LOBSTR is not offered there
2026-12-30 4a4f940d feat(guest): Save My Spot stands above the wallet field, and the demo's temporary wallet is explained
2026-12-30 b28e6dbb fix(guest): the gift, the receipt and the thank-you name what reached the wallet, or say that it is not known
2026-12-30 f039e22d test(guest): USDC asked for and XLM delivered: the title names the XLM
2026-12-30 c648b5c0 fix(funding): stop when the account, memo, network or amount to pay changes, before the wallet and after it
2026-12-30 bebd682e fix(lists): an amount such as 1.000 asks before anybody is added
2026-12-31 11fad739 fix(payouts): after a lost answer, the account's own history must agree before a payout is booked or replaced
2026-12-31 57f6d32a docs(payouts): five older sentences no longer promise that pressing Try again is always safe
2026-12-31 5c75363d feat(points): Solar Flare opens at 25, Lumen Beam at 50 and Obsidian at 100 delivered gifts
2026-12-31 5d67faf9 docs: say what changed since the Testnet runs and which version they were
2026-12-31 09f11054 fix(texts): on the local simulation, say that no wallet app shows the gift and that its emails stay in an inbox
2026-12-31 d1880859 fix(texts): beside Try again, say to look at the receiving wallet first
2026-12-31 19c752e8 docs: proof near the top, both endings of the walk, and documents that agree with each other
2026-12-31 f59849fa docs: a new keepsake link is sent only until the event ends or the host closes it
2026-12-31 523cb67e test: the screens test gives the refund words their look-first helper
2026-12-31 4b8f9f42 docs: how it uses Stellar, the five-minute demo button, the keepsake's limits and further known limits
2026-12-31 7d9c7ca9 docs: this version ran on Testnet once, on 31 December
```

## After this list: 1 January 2027

The opening paragraph describes this repository before 1 January 2027. The list and its counts end on 31 December 2026.

- `02a58ae0` is the new look. It added Welcome, Home and the preview-only Blend Collection, put tabs and a menu in place of the sidebar, moved Create to `/create`, and changed the look of Create, Gift Studio, Studio projects, the host's event pages, Contacts, Activity and the guest's ticket and Clover Passes.
- The commit after it, `62b8cdb6`, describes the new look in the documents.
- `5bfecd69` renames four labels to **Clover Passes**: the Home button, the menu entry, the top of the passes page with its browser title, and the link on a guest's ticket. It also changes the tests and the two journey programs that look for those words. Nothing else in the application changed.
- The next one records the Testnet run of 1 January in the documents, recommends the start with ticket events and names Clover Passes throughout. That run, and the simulation check of this version, were made on `62b8cdb6`, before the rename.
- `ca18fd4d` adds the page **Testnet records** (`/verify`) and the link **View Testnet records** on Welcome. The page is a fixed list of our own earlier runs on Stellar Testnet, and a test compares it with the documents in `docs/evidence`. It was added after the simulation check and the Testnet run of 1 January, so neither of them includes it.

The evening run of 31 December on Stellar Testnet used the application of `7493070e`. The version with the new look [ran on Stellar Testnet on 1 January 2027](evidence/TESTNET-RUNS-2027-01-01.md), with automated browsers. It has not met a real wallet extension, real email, a public server or Safari. Compared with `7493070e`, git shows no change in this version under `server/`, `prisma/`, `contracts/` and `docker/`, in `package.json` and `package-lock.json`, or in the three claim pages themselves (`BoundGiftPage.tsx`, `ClaimPassPage.tsx` and `QrClaimPage.tsx` in `src/pages/`), but the link **Create a gift of your own** under their receipts now leads to `/create`.
