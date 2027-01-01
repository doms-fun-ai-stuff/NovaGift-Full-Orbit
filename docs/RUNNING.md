# Running and checking NovaGift Studio

Start with [how to run](../README.md#quick-start) and [what to try first](../README.md#what-to-try-first). This guide covers events, optional features, checks and recovery. [AGENTS.md](../AGENTS.md) has the short checklist for the repository.

The version with the new look [ran on Stellar Testnet on 1 January 2027](evidence/TESTNET-RUNS-2027-01-01.md), with automated browsers. It has not met a real wallet extension, real email, a public server or Safari. The other [Testnet runs](evidence/README.md), including those of ticket events and the keepsake, were played with earlier versions. Compared with `7493070e`, git shows no change in this version under `server/`, `prisma/`, `contracts/` and `docker/`, in `package.json` and `package-lock.json`, or in the three claim pages themselves (`BoundGiftPage.tsx`, `ClaimPassPage.tsx` and `QrClaimPage.tsx` in `src/pages/`), but the link **Create a gift of your own** under their receipts now leads to `/create`.

## How to run

### Prerequisites

Use a Linux or WSL2 shell, Git, `ps`, Node.js 20.19 or newer (20, 22, 24 and 26 were tried), npm and a running Docker engine. The rig runs PostgreSQL in Docker and the other processes locally. Install tmux for `--tmux` and the six-person rehearsal. The automated browser checks need Playwright's Chromium. The README says [what was tried on a Mac](../README.md#how-to-run). There the start leaves out its check of the listening addresses and says so, and you stop it with Ctrl-C because `npm run rig:down` cannot tell which processes are its own.

Allow network access for packages, Prisma engines, Chromium, the first pull of `postgres:16-alpine` and any Docker build. Testnet needs a network connection. For local judging use the simulation. Its Horizon, Friendbot, mail and clock run locally. The browser must not be offline all the same: see [the known limits](known-limits.md#trying-the-demo). The rig points the contract client at an unused local port.

### Start it

Use the [quick start](../README.md#quick-start) for installation and launch. For browser checks, [install Chromium](../README.md#checks).

If browser libraries are missing, use `npx playwright install --with-deps chromium`. To use an installed Chromium, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to its executable.

The launcher runs the offline checks and stops on a FAIL. It generates private settings in `.rig/sim.env`, starts or reuses PostgreSQL, prepares `novagift_sim` and deploys missing migrations. It pairs the simulated ledger with that database, starts the [local processes](#how-the-local-rig-fits-together), prepares the distribution account and checks the listeners. Keep this terminal open.

For a second copy, use `export RIG_PORT_OFFSET=1000` in every terminal for it. Add the offset to every [rig port](#how-the-local-rig-fits-together). Choose 7335 or less: above that, PostgreSQL's port falls into the range from which Linux by default takes ports for outgoing connections (32768 and up), and while something busy runs a start can find its port taken (`… is used by another program` or `EADDRINUSE`). This copy has separate settings, run state, database container, mail, logs, clock, simulated ledger and Vite cache. Testnet copies share the disposable wallet file. Use `unset RIG_PORT_OFFSET` to go back to the default copy. The [Docker stack](#run-it-in-docker) has its own port settings.

### What you will see

The launcher prints the addresses of **Welcome** and **Studio**. **Studio** goes straight to **Projects**. Start there for [the first walk](../README.md#what-to-try-first). Use the same origin throughout so the wallet and its saved work stay together.

| Address at offset zero | What to try |
| --- | --- |
| `http://127.0.0.1:25173/welcome` | **Welcome** says “Open a little joy.” Choose **Explore NovaGift** for Home, **Create a gift** for Create, **Open a gift** to use a link or code or **View Testnet records** for the list below. |
| `http://127.0.0.1:25173/` | The same Welcome page, on a first visit and on return. |
| `http://127.0.0.1:25173/landing` | The optional introduction. **Enter NovaGift** leads to Welcome at `/`. |
| `http://127.0.0.1:25173/home` | **Home** asks **Who’s it for?** Choose **Create a gift**, **Open a gift** or, when signed in, a contact. |
| `http://127.0.0.1:25173/verify` | **Testnet records**: a fixed list of our own earlier runs on Stellar Testnet. Nothing you do in your copy appears there. The links open Stellar Expert, a public website, and stop working after a Testnet reset. |
| `http://127.0.0.1:25173/create` | Go straight to **Create** and make one gift with a disposable browser wallet. |
| `http://127.0.0.1:25173/open` | Paste a gift link or enter a ticket code and press **Open Now**. |
| `http://127.0.0.1:25173/overview` | Open **Overview** to browse designs and see **Your projects**. |
| `http://127.0.0.1:25173/studio/projects` | Use **Projects** to manage deposits, tickets and payouts. |
| `http://127.0.0.1:25173/guide` | Search the **Guide** or open a topic. |
| `http://127.0.0.1:24025/` | Read the local mail for all the test recipients of this copy. |
| `http://127.0.0.1:24000/api/health` | Check the API. |
| `http://127.0.0.1:24080/health` | Check the simulator. |

Use a separate browser profile per person. The sender's project can include the full recipient email address. Use test addresses even on screen recordings.

**Welcome.** Enable JavaScript. Wait for **Local simulation** in the demo. Welcome itself neither creates a wallet nor signs you in. Use **Pause motion** or **Play motion** for the lights over the skyline. This choice lasts for this visit. In a fresh browser profile the demo connects a throwaway wallet when you go on to Home.

**Home.** If you are signed out, choose **someone you know** to open **Contacts**. When signed in, you see up to three of your own contacts with an email address or, with wallet gifts on, a wallet address. **All contacts** opens your address book. Home checks a contact again when you choose a name. If the details still match, Create fills in the recipient. A gift you already started sending comes first. Check the address before sending. Under **Featured designs**, choose a picture to see the design in Gift Studio.

**Navigation.** Every page with the app's header has tabs for **Home**, **Gift Studio**, **Contacts**, **Clover Passes** (only with ticket events on), **Activity** and **Studio**. On a narrow screen slide the row sideways if necessary. The **Studio** tab opens **Projects**. The logo takes you to Home.

**Menu.** On a computer or a phone, press the three-line button named **Open navigation**. The menu has **Search projects**, **Overview**, **Open**, **Contacts**, **Activity**, **Guide**, **Settings** and **Create**. In the Testnet demo it also has **Swap**. The **Studio** group starts open, with **Projects** and **Gift Studio**. With ticket events on, **Events** appears between them, and **Clover Passes** in the header leads to `/passes`. The menu and Home lead there under the same name. Clover Passes opens as a guest page, without the header and the menu. The arrow and the NovaGift signature at the top lead back to Home. A link closes the menu. To leave it without changing pages, use **Close navigation**. **Skip to content** takes you past the header.

Welcome and guest links open without this menu. On a guest's receipt, **Go to NovaGift** opens Welcome. Once payment is confirmed and the receipt has its transaction hash, **Create a gift of your own** opens Create instead.

**My wallet.** If disconnected, use the button at the end of the header. The button is named **Connect wallet** and shows the word **Connect** and an arrow. Once connected, the button becomes **Disconnect wallet** and disconnects in one press. **Balance** (a wallet icon when the header is short of room) opens **My wallet** for balances and reference prices. Use **Copy wallet address**, **Recent activity** or **Disconnect** there. A connection and a signed-in session are separate. The browser retries an unanswered sign-in request once before asking for a signature. Sign in again when prompted.

**My profile.** Once the wallet confirms its address, choose **My profile**. On a phone, choose **Open navigation** → **My profile**. Enter a **Display name** or choose **Add a photo**. Changes apply immediately, only for this wallet in this browser. Neither goes to the server or sets your signature or username. Theme and motion are shared with **Settings**.

**We respect your privacy** leaves the form usable. **Necessary Only** keeps sign-in and work in progress. **Keep my choices too** also saves the profile and default expiry when storage is available. Without it these choices last until reload or close. Under **Settings** in the menu, turning off **Keep my default expiry in this browser** also removes stored profiles. Theme and motion persist either way.

**Open navigation** → **Overview** shows project totals, the time they were read and up to three recent projects. Choose **Go to Projects** to sign in or see the full list. Select a design and **View in Gift Studio** to inspect it.

**Search projects** in the menu matches part of a project name. Use the arrow keys and Enter to open the selected result. With results open, Escape clears the search and a second Escape closes the menu. Overview, the menu, Activity and Projects share the signed-in list. It includes drafts and can expose email addresses in names. In **Projects**, use **Filter by name** or **Filter projects by status** to narrow the table. Where **Delete draft** appears, press once to review and again to confirm.

**Activity** (`/activity`) shows **Sent** and **Received** together under **All**. A sent group or event has one row. Event counts stop at the gift pool even with extra tickets. The amount covers confirmed and pending gifts, including saved spots, and drops unused places after claims close. **Open** shows the project and its payouts. A deposit alone leaves a draft out of Activity. **View** on a received gift shows what arrived, the sender name or title when available, confirmation time and hash. See [which records appear](api.md#activity-and-the-bell).

**Starting a project.** Open the **Studio** tab. If you see **No projects yet** under the picture of a gift, choose **Create your first project**. With projects in the list, choose **+ New Project**. The wizard keeps its controls visible as you scroll. Use **Next** to advance, **Back** to review and **Cancel** to leave. A new project starts from this browser's unlocked [Gift Studio default](#design-a-gift-and-run-a-project-again) when available. A project made with **Run it again** starts with the earlier suggestion instead. Check the design before finishing.

To run in tmux instead, stop the foreground demo, run `npm run rig:up -- --tmux` and attach with `tmux attach -t ng-orbit-sim` at offset zero. Add `--no-reload` to the launch command to disable automatic reloads on source edits.

### Walk through Volunteer Night by hand

The clock commands in steps 6 and 7 work only in simulation. On Testnet, skip both. With reminders enabled, wait for the reminder in the local inbox after the scheduled end and grace period.

1. Open the **Studio** address the launcher prints and choose **Start the Volunteer Night demo**. This shortcut goes straight to review with two 3 XLM gifts and a five-minute event. Check **Ticket design** and press **Create Event**. For more time, use the regular wizard described below instead.
2. Review the 6 XLM due. Choose **Fund with wallet**. Check **Funded**, then choose **Activate event**. Funding and activation are separate.
3. Choose an unused **Ticket**, enter a **Guest email** and press **Send invite**. Repeat with another ticket and test address. Emailing a ticket reserves no gift. Choose **View your ticket** in each invitation in a different guest profile.
4. Have one guest choose **Use my connected wallet** and **Claim 3 XLM**. **Gift on its way** means payment is pending. Look for **Payment confirmed**, the destination and the hash. On the receipt, try **Send a thank-you** or **Skip**. A direct claim gets no emailed receipt.
5. During the event, have the second guest choose **Save My Spot**, enter a test address under **Email address** and press **Send me the link**. The event host can see this address. **Spot saved!** gives the deadline and, when collection opens later, the opening time. The hold reserves a gift. The link in the email collects it.
6. In another terminal on the same offset, run `npm run rig:clock -- +2h`. Wait for the reminder in the inbox. Choose **Collect your gift** there, check the wallet and claim. (If you have opened the earlier email **Your spot is saved** and its page is still open, **Check again** there leads to the same claim: it goes by this computer's clock, which the command does not move.) Check that address for an [emailed receipt](#emailed-receipts). This guest can also [thank the host](#the-private-thank-you-and-the-notifications-bell). Return to the project, press **Refresh** and check both hashes under **Payouts**.
7. Choose **End event**. With both gifts paid from exactly 6 XLM there is nothing left to take back. Run `npm run rig:clock -- reset` to restore real time.

**Regular wizard.** Start a **QR Event**, name it and leave **Total Budget (XLM)** empty to have it follow the gifts. **Next** starts a one-hour schedule in the device's time zone with a pool of ten gifts at 3 XLM each. A typed budget can reduce the suggested count. For this walkthrough set **Pool Size** to 2 and keep **Amount per Claim** at 3. Check the dates, **Grace Period (minutes)** (15 by default) and, under **Saved spots can be collected**, **After the event only** (five days to collect by default). Choose **Next**. **Number of Codes to Generate Now** starts at the pool size and cannot be higher. To invite more people, create the event first and then add tickets as described below. Review the design and press **Create Event**.

**Extra tickets.** Choose **Generate More** to open **More tickets**. Enter 1 to 2,000 under **How many new tickets?** The dialog compares unused tickets with available gifts and warns if the tickets outnumber them. The confirmation names the count, for example **Generate 2 tickets**. Existing ticket numbers stay the same. Extra tickets add no money. The first guests to claim or save a spot get the available gifts.

**Handing out files.** **PNG**, **Download all PNGs** and **Export CSV** request a handout. Each ticket picture has the QR, event name and code in letters and digits. The server marks exported tickets and excludes emailed, held or used ones. To email an exported ticket, first confirm nobody has it. Studio cannot track photographs or copies made outside its export controls. The poster has no personal ticket.

**Opening a ticket.** Scan the QR code. To type the code instead, choose **Open navigation** → **Open** (`/open`), enter it in upper or lower case and press **Open Now**. **Try again** lets you correct an unknown code. An early or late guest can see the event name and its start or end time. If every gift is collected or held, **No gift is free right now** appears before you enter an address. Choose **Look again** in case a hold has been released. Only a successful claim or hold secures a gift.

**When the clock runs out.** After the scheduled end no more tickets can be made or invitations requested, even during grace. **Save My Spot** also closes. Guests can claim with existing tickets through grace unless the host ends the event. After grace the page stops offering funding and activation. With **After the event only**, saved spots open just after grace, or just after the scheduled end with zero grace. A project can read **Closed** in the list while its money waits for **End event**. Use that action to settle the event.

**Trying a phone.** A phone interprets `127.0.0.1` as itself. On a private network, replace the example address with the reachable LAN address and run `RIG_PUBLIC_ORIGIN=http://192.168.1.20:25173 npm run demo`. Use that origin in Studio and make new tickets there. Links and QR codes now point to it. Vite listens on all interfaces and proxies API requests. Anyone who can reach it can use the demo. Stop it afterwards. Keep the [public demonstration precautions](#before-any-public-demonstration) in mind.

### Send a Standard Gift

1. On the **Studio** tab, choose **Create your first project** or **+ New Project**, then **Standard Gift**. Enter a project name and **Total Budget (XLM)**. Choose **Next**, **Add Now**, then **Gift design** and **Create Project**. With **Add Later**, use **Add recipients** on the project.
2. Use **CSV** with [the sample list](../samples/standard-3.csv), **By hand** or **From contacts**. For the sample choose a budget of 9 XLM. **XLM for each person** applies to each selected email contact. Check the sum against the remaining budget before adding them. Ordinary email recipients can have different amounts and share one design, message and signature.
3. Check the list and **Gift total**. Read the sender name shown under **Signed (optional)**. Without a signature an email gift normally uses the project name, unless that would reveal an address. A wallet gift without a signature says the sender gave no name.
4. Choose **Prepare funding** and **Fund with wallet**. The payment covers the recipients' total. One project sends up to 500 gifts, and a longer list is refused here, before you pay. If the total changes, use **Prepare funding again**. After an edit, wait for the updated list to load before sending.
5. Review the expiry and press the button that names the number of gifts, for example **Send 3 gifts**. **Sent** can precede email delivery. Follow the recipients and **Payouts** on this project. A group recipient's receipt explains why there is no private thank-you.

**Project states.** A draft reads **Funded** in Projects when verified deposits less refunds cover the prepared gifts and, for Standard, the current recipient total still matches. Sending or activating makes it **Active**. A Standard project with no gifts pending and at least one collected or expired reads **Ended**. See [event status exceptions](known-limits.md#events-and-tickets).

### Demo settings

Stop the rig between demonstrations. The launcher reads these switches on each start. Use `1` for on and `0` for off. Unset means the default, which is off unless the text says otherwise. Other nonempty values stop the launch. After you turn a switch off, an open browser can still offer the feature for up to a minute, and the server refuses it.

| Try this in the shell | Server setting | What changes |
| --- | --- | --- |
| `RIG_BOUND_GIFTS=1 npm run demo` | `BOUND_GIFTS=true` | Adds **To a wallet** to Create and to the recipients of a Standard project. Only that wallet can collect. Off by default. Ordinary email links still let the holder choose the payout address. |
| `RIG_VERIFIED_NAMES=1 npm run demo` | `VERIFIED_NAMES=true` | Requests a signer check at sign-in. Adds usernames, lookup and contact labels. Off by default. Contacts still work without the labels. |
| `RIG_BOUND_GIFTS=1 RIG_VERIFIED_NAMES=1 npm run demo` | Both true | Try a wallet gift by username. |

For a separately configured API, `BOUND_GIFTS`, `VERIFIED_NAMES`, `USDC_PAYOUTS` and `STUDIO_USDC_FUNDING` accept exactly `true` or `false` and default to false. The rig writes its own settings on each start. Leave the corresponding server variables unset in the launching shell. Editing `.env.example` does not configure it.

| Other setting | How to see the difference |
| --- | --- |
| `VITE_DEV_WALLET` | `npm run demo` and `npm run demo:testnet` enable the throwaway wallet. With it off, the host connects a wallet. The shortcut requires a development build on the test network. The human Testnet run uses `--real-wallet` to switch it off. |
| `VITE_DEMO_SHORTCUT` | The rig and Docker launchers enable the Volunteer Night shortcut and expiry in minutes on Standard gifts. A web app without it uses the regular wizard and day choices. |
| `VITE_GIFT_3D` | On by default. Start with `VITE_GIFT_3D=false npm run demo` for the static presentation. |
| `ENABLE_REFLECTOR` | On by default. The simulation uses fixed prices. The Testnet API can use Reflector for reference prices. With `ENABLE_REFLECTOR=false npm run demo:testnet` the XLM reference price is unavailable. |
| `RIG_DEV_WALLET_PROMPT=1` | In simulation, show **Approve** and **Decline** for transactions. Sign-in remains automatic. |
| `RIG_STUDIO_USDC_FUNDING` | On by default in `npm run demo` and `npm run demo:testnet`. `RIG_STUDIO_USDC_FUNDING=0 npm run demo` starts without it. `npm run demo:usdc` and the `npm run test:usdc` suites switch it on themselves. Every other start leaves it off. See [Fund an event from USDC](#fund-an-event-from-usdc). |
| `RIG_USDC_PAYOUTS` and `VITE_SOROSWAP_SWAP` | See [Other assets](#other-assets) for when the choice and Swap page appear. |
| `RIG_SIM_IDLE_CLOSES` | The simulator normally closes an empty ledger every five seconds while idle. `RIG_SIM_IDLE_CLOSES=0 npm run demo` closes only on transactions. Check `idleCloseMs`, `latestLedger` and `ledger` at `/health` on the simulator. This can delay proof that a declined payment expired. |
| `RIG_SCREENSHOTS` | Off by default. `RIG_SCREENSHOTS=1 npm run demo:verify` writes simulation pictures to `docs/screenshots/`. Review them before sharing. |
| `RIG_PUBLISH_EVIDENCE` | Off by default. The [Testnet instructions](#run-against-stellar-testnet-with-disposable-wallets) explain how to request copies. |

**Development settings.** `VITE_ENABLE_DEBUG=true npm run demo` exposes development diagnostics under `/debug`. Without it the debug routes are absent. `ENABLE_TEST_HARNESS` and `DISABLE_TRANSACT` belong to an older test harness whose paths are closed. Neither has an effect, and neither can stop Studio payments. The passkey routes are unmounted even with `ENABLE_PASSKEYS` or `VITE_ENABLE_PASSKEYS`. `ENABLE_AMM` belongs to the older swap API, which is closed too. The rig sets `ENABLE_FAKE_MODE`, `POOLING` and `VITE_DEMO_MODE` to false. None turns on a Studio page.

### Send to a wallet or username

Use disposable wallets with one signer. With usernames on, sign-in checks whether the wallet’s own key alone can approve a payment. A checked account that fails is refused, including for collection of wallet gifts and refunds. A wallet whose own key can pay despite other signers can sign in, collect, cancel and take money back. It cannot reserve, look up or send to a username. With usernames off there is no signer check. See [unchecked sessions and cached checks](known-limits.md#usernames-and-contacts) before funding.

1. With both features enabled, sign in as the recipient in a second profile. Choose **Open navigation** → **Settings** (`/settings`) → **Your username**. Reservation needs an active account with its own key as the only signer, able to meet every threshold. If the account was unchecked, choose **Check wallet again**.
2. Use 2–24 ASCII letters, digits or underscores. There is one name per wallet per network. Availability ignores case, treats 0 as o and treats 1 and i as l. Some names are reserved. Check the acknowledgement and choose **Reserve name**. You cannot rename, release, transfer or recover the name in this build.
3. The switch reads **Full name lookup off**. Turn it on to let eligible signed-in users look up the exact name without regard to case. They see the name, wallet and network. Similar-looking characters must match for lookup.
4. In the sender's profile, open **Contacts** (`/contacts`). Add a name and an email or wallet. Choose **Add by name** for a visible username. In a CSV import, separate several tags with a vertical bar or a semicolon. A search with no matches says so. The total and the VIP and Team counts stay those of the whole book. A typed name is your label. A **verified** contact needs a visible name pointing at the same wallet and a recent check that met the signer rules for names. Check the full address even when a name is verified.
5. **Send a gift** fills Create from a contact. Email comes first if both addresses are saved. For a wallet gift choose **To a wallet** under **How it reaches them**. The minimum gift is 1 XLM. In the rig, a new account needs at least 3 XLM (`MIN_XLM_ACTIVATION`). Paste the public address or choose **Use a username**, enter the **Exact username** and choose **Look up username**. Press **Send gift**, review the network, full address, amount and expiry, then **Confirm and send**. If the name fails, repeat the lookup or choose **Review wallet address** when offered. Confirm the full address again to proceed without the name.
6. **Invitation created** shows the amount paid and who it is held for. Choose **Copy link** and share it with the recipient. At `/gift/:locator` another wallet, a signed-out visitor and a visitor with an unknown locator all see **A gift is waiting.** The page explains NovaGift and offers **Get a wallet**. The link alone gives no access to the details. Only the stored wallet on the stored network can collect, in XLM. That wallet can return from another browser. Check the full address and choose **Collect 5 XLM** for a 5 XLM gift. Keep the link to thank the sender later, even after the collection deadline.
7. If the recipient loses the wallet, nobody else can collect. The sender can choose **Cancel this gift** in Projects for a waiting gift, or wait for expiry, then take back available funds. Turning off new wallet gifts leaves existing ones protected and collectible.

**Mail.** NovaGift produces branded HTML and plain text for ticket invitations, saved spots, reminders and gifts. A personal email can show the sender's name, the note separated from the payment details, the amount, deadline, time zone and a collection link. Create gives you a wallet invitation link to share yourself. If a wallet recipient also has an email address in a Standard project, the notice gives the link and deadline and hides the names, note, amount and design.

### Emailed receipts

After confirmation NovaGift queues a receipt for each ordinary emailed gift (including each member of a group) and each redeemed saved spot. It goes to the address on the gift or spot, even if someone else used the link. Direct ticket claims, wallet gifts even with an email invitation, deposits and refunds get none.

Compare **Delivered**, **Sent to** (shortened wallet), **Confirmed**, time zone and **Transaction hash** with the payment. The receipt can name the sender or event, gives the original XLM amount for a conversion and explains a fallback. It omits the personal message and has no collection or reply link. On Testnet **View on Stellar Expert** opens the transaction. The simulation has no explorer link.

The scheduler looks every five seconds, independently of expiry and reminders, over the previous 24 hours of real time. It queues one mail job per payout. The worker sends receipts alongside payouts without waiting for mail delivery to make a payment. Mail usually arrives within ten seconds when one person collects. The worker takes two receipts every two seconds, so the last of 200 people waits about three and a half minutes. It may arrive late, twice or never. Use the original link or **Activity** to check payment and see [mail limits](known-limits.md#emails).

### Design a gift and run a project again

Open the **Gift Studio** tab (`/skins`). The banner counts the unlocked designs in the family you are looking at or in **Original designs**. Choose **Blue Seal**, **Heirloom**, **Present**, **Postcard / Card** or **Original designs**. The originals appear under their own names. Use the deck or grid and the **All**, **Unlocked**, **Locked** and **Favourites** filters. Preview even a locked design. To save an unlocked one use **Customize** → **Set as default**. **Use for this gift** takes it to Create. Each sent gift keeps its own presentation.

**Opening the gift.** The browser remembers up to 50 openings using a short hash of each link. Without local storage the animation can play again on reload. Slow connections and devices without 3D support can show a still picture. **Replay animation**, when available, has no effect on collection.

Once you sign in, press the clover in the header to see your Aura Points. The number and the word **Rewards** stand beside it only when the header has room. Each confirmed ticket, saved spot or gift payout to a different wallet earns the project owner 10 points. Amounts do not change the reward. The server counts confirmed jobs and can cache the count for 15 seconds. It checks again before refusing a locked design. The bell adds a missing alert once per wallet and unlocked finish, dated to the payment that earned it. Open the alert for Gift Studio. See the [thresholds](../server/src/config/skins.ts) and [current design names](../src/components/gift/editions.ts).

An owner can choose **Run it again** after setting up a QR event or preparing Standard funding. Name the new **unpaid draft** and choose **Create draft**. Review these fields before funding.

- The project kind, asset and reusable design carry over. The draft suggests a count, a budget based on the gifts and a per-gift amount when it is common to the group.
- For a Standard project with several recipients, the message and signature are checked separately. Words matching a recipient's name or containing private details such as digits, links or payment references are left behind. Review what remains.
- A one-person gift leaves its message, signature and ribbon initial behind.
- Recipients, contacts, schedule, tickets, links, deposits, payouts and history never carry over. Add recipients and prepare funding, or set dates and create fresh tickets. No payment or invitation goes out when you make the draft.

### Ticket events and the keepsake

`npm run demo -- --events` adds two things to the simulation for that start: ticket events, which carry no money (**Studio** → **Event Mode** for the host, **Clover Passes** for guests), and the keepsake, **Save as NFT**. In an event's guest list a host can offer the keepsake to one guest at a time. After check-in that guest finds it under **View keepsake**, with the Midnight Vinyl design. The keepsake's ledger is a simulated stand-in: one more process on this computer, `nft-sim`, on port 24090 at offset zero. Nothing of it is on a blockchain, neither on Stellar Testnet nor anywhere else. The keepsake needs its picture, `public/pass-nft/after-hours-midnight-vinyl.png`, in the checkout. Without the picture the launcher says so in one line, does not offer the keepsake (neither the host's guest list nor a guest's ticket shows it) and starts the rest as usual. The option does not work together with `RIG_PUBLIC_ORIGIN`: the launcher then stops before it starts anything. With `npm run demo:testnet` it uses another ledger, see [The keepsake on Stellar Testnet](#the-keepsake-on-stellar-testnet). In a start with the option the pages do not reload by themselves when a source file changes.

The option lasts for one start. The next start without it writes the copy's settings without both things and does not start `nft-sim`, unless its shell asks for them: `TICKET_EVENTS=1` in the shell of `npm run demo` or `npm run rig:up` switches ticket events on, and `PASS_NFT=1` switches on the keepsake's settings and `nft-sim`. Each does so without the option and without the other. A host can offer the keepsake only with both. For a plain demo unset both. In Testnet mode these two in the shell switch nothing on: there only `--events` does. `npm run doctor` and `npm run rig:down` go by the settings that the last start wrote and not by the shell: after a start with the keepsake they also look at the port of `nft-sim` (on Stellar Testnet `nft-relay` has that port), until a start without it. Ticket events already made and the stand-in ledger's saved state stay until `npm run rig:reset -- --yes` wipes them.

The path by clicks (`node --import tsx scripts/pass-nft/demo-clicks.mjs` walks it against a running `npm run demo -- --events`, finding the guest by name instead of scanning, and keeps a picture of each step, a video of each of the two people and a record of what it found in a new folder under `test-results/pass-nft/demo-clicks/`; the script itself runs on Linux with bubblewrap only, because it puts its browser into a network of its own, and a person's own clicks need neither). It needs two browser windows that share nothing, for example an ordinary one for the host and a private one for the guest:

1. **Host.** Open Studio at the address the launcher prints. On the Projects page press the **Event Mode** card (also under **Events** in the menu's **Studio** group), then **New event**. Fill in the name and the venue and set **Starts** to now or a few minutes ago: the form proposes a time about a day ahead, and the door opens only for an event that has begun. Leave the design **Midnight Vinyl** and press **Create event**.
2. **Host.** Under **Add guests** fill in a name and an email address and press **Send invitation**. No email leaves this computer.
3. **Guest.** Open the mail inbox at the address the launcher prints as `Mail inbox`, open the invitation and press **Open your invitation**, then **Open my invitation** and **Accept invitation**. Keep this tab open. **Show ticket** brings up the code in the wallet or focuses the printable ticket on the classic page. **More details** has directions and the ID reminder when the host requires ID.
4. **Host.** Within about ten seconds the list shows the guest as **Confirmed**, or press **Refresh**. Press **Offer Save as NFT** in the guest's row.
5. **Host.** Press **Open Event Mode**, then **Scan Ticket**. Press **Find guest by name** (without a camera the search opens by itself), choose the guest and confirm the check-in; with a camera, the guest's QR code can be scanned instead. The page says **ADMIT**.
6. **Guest.** The ticket now says that the guest was admitted. Press **View keepsake**, then **Save as NFT**, tick the box, press **Choose wallet** (the demo makes a test wallet for this browser by itself; none has to be installed) and **Save to this wallet**. The sheet then shows the edition number, the simulated collection and the simulated transaction, and says that the transaction is not on any blockchain.
7. **Host.** Press **Back to Event Mode** (after the search by name, **Back to camera** comes first), then **Guest List**. **Withdraw Save as NFT for this event** above the list frees the offer for another guest.

For a future event, try **Add to calendar**. Choose Google Calendar or download `NovaGift.ics` for Apple or Outlook. You decide whether to save it. The entry won't update if the host cancels the event. On the event's date at the venue or 12 hours before the start, whichever comes first, **Get directions** moves up beside **Show ticket**. **Add to calendar** stays in **More details** until check-in or the end of entry.

After check-in, **Entry status** shows the recorded time and gate when available. Open **Re-entry instructions** before leaving and ask door staff whether you can come back. Once the host closes the event both buttons go, and the time and gate stay under **More details**. After the event ends, a guest who missed check-in sees that no check-in was recorded, as soon as the page has asked the server again.

The host's guest list knows only the offer that was made on it since the page was opened. When the host leaves the page, for example for the door in step 5, or loads it again in the browser, the green box is gone and **Offer Save as NFT** stands beside the guest again, although the guest still holds the offer. Pressing it for that guest changes nothing on the server and brings the green box back; for any other guest it is refused until the offer is withdrawn. The list never says that a guest has saved the keepsake. After a withdrawal the button is there for that guest too, and pressing it makes a new offer, which takes the one place again but gives no second keepsake. The guest's own ticket is where both show after check-in, under **View keepsake**: the offer as **Save as NFT**, and the save as **View NFT status**, also after the offer was withdrawn.

### The keepsake on Stellar Testnet

[Save a keepsake on Stellar Testnet](KEEPSAKE-ON-TESTNET.md) has the short way. This section is the reference: what each command does, what it can refuse, which files it leaves, and what becomes of a save.

`npm run demo:testnet -- --events` switches the event pages on for that start, as the option does in the simulation. With a finished setup of this checkout it also switches the keepsake on, and its ledger is Stellar Testnet. Without one it says so in one line and starts the rest. The option lasts for one start, and `TICKET_EVENTS=1` or `PASS_NFT=1` in the shell do not stand in for it. Every Testnet start, this one too, needs the file of [the Testnet run's wallets](#run-against-stellar-testnet-with-disposable-wallets): without `.rig/wallets.testnet.json` it stops and names the commands. For the keepsake `npm run wallets -- create` is enough. It reads the newest ledger from Horizon, asks no faucet and prints public addresses only. `npm run wallets -- fund` asks the faucet for three accounts that only gifts need. Without it the start prints `WARNING: distribution account … does not exist on Testnet; run npm run wallets -- fund` and goes on. The keepsake uses none of these wallets: the setup makes keys of its own.

**The setup.** `npm run keepsake:testnet -- <command>` knows four commands:

| Command | What it does |
| --- | --- |
| `setup [--yes]` | Makes the collection, or goes on where it stopped. A finished setup is only shown again. It says what it is going to send and asks you to type `testnet`. `--yes` answers the question beforehand. |
| `status` | Prints what the setup's own record says so far. It asks no network. |
| `show` | Prints a finished setup's collection, issuer, transactions with links to Stellar Expert and counted fees. It asks no network. |
| `verify <number>` | Reads one keepsake from the ledger and sends nothing. The number is the page's edition number. |

What `setup` sends, each once: one request to the faucet (Friendbot), which creates a bank account for this setup alone. Transaction 1 creates the issuer account with a budget of 10 test XLM and the 1 test XLM that stays locked as its minimum, and one more account with only that minimum. Transaction 2 uploads the contract's program, and transaction 3 creates the collection. The issuer pays for transactions 2 and 3, at most 3 test XLM each, and later for each keepsake. To hold all three of the setup's transactions to one sum, name it in front of the command, in stroops: `KEEPSAKE_SETUP_MOST_STROOPS=34000000 npm run keepsake:testnet -- setup` (a whole number from 1 to 60000200). It bounds what the three transactions are charged together: before each step the setup takes what the earlier ones were charged (or the most they could cost, where no charge is recorded yet), adds what this one bids, and refuses the step before anything is signed if that passes the sum. It is written into the setup's record with the first step. If you name it when you go on with a setup that was begun before, it is recorded as soon as you say yes, before anything else is done. From then it holds for every later start, named again or not: a later run can lower it and never raise it. The program is `contracts/novapass-keepsake/program/novapass_keepsake.wasm`, and the setup takes it only if it is the build that `contracts/novapass-keepsake/build-record.json` records. If somebody uploaded the same program before, `setup` says so and still uploads it, because it needs an upload of its own on record. The collection's name (`NovaPass: After Hours`), its symbol (`NPASS`) and its address text can never be changed. The address text is `https://keepsake.invalid/after-hours/sha256-<the picture's SHA-256>/<number>`. That host does not exist, so wallets and explorers get no picture from it.

Ctrl-C before you have said yes ends `setup` at once, with nothing made or sent by that start. After the yes it cuts no step short. The step that is under way ends by itself, within about six minutes at most, and `setup` then stops before the next one with exit code 1. Start `setup` again to go on. If it was the last step, the setup is finished.

| Exit code | Meaning |
| --- | --- |
| 0 | Done. For `verify`: the keepsake was issued, and its picture is the one in this clone. |
| 1 | Stopped. The last lines say why. For `verify` also: the number was never issued, something on the ledger is not equal to what this clone holds or could not be compared, or the ledger could not be read. |
| 2 | Refused. The step or the check that the last lines name sent nothing itself. |
| 3 | What became of a transaction is not known yet. Nothing is sent a second time. Wait a minute and start `setup` again: it looks once more, and goes on only if the transaction succeeded. |

No exit code says how much was sent. With 1 and with 2 as well, an earlier step of the same start may have sent its transaction. The count is in `.rig/keepsake-testnet/sends.json`, which takes in each transaction just before it leaves.

| What the setup command says | What to do |
| --- | --- |
| `The commands are setup [--yes], status, verify <number> and show.` or `A keepsake's number is a whole number from 1.` | Correct the command line. |
| `Git does not ignore <folder>. Nothing is written there.` | Use a clone made with Git, with this repository's own `.gitignore`. |
| `… is no real folder of this user's own with mode 700 …` | Look at the folder it names. Run the command as the user who made it, and close it to others with `chmod 700` if it was opened. |
| `This shell sets <names>, and a proxy would stand between the setup and its relay on this computer. Start it again without that.` | Unset the variables that it names. Setup and relay go to Testnet directly and know no proxy. |
| `The setup tool could not be loaded …` | Run `npm ci` first. `NETWORK_PASSPHRASE`, `HORIZON_URL` and `SOROBAN_RPC_URL` must not name another network in this shell. |
| `The collection's address text holds the picture's SHA-256 for good, and …` or `The contract's program, …` | A tracked file is missing or changed. Restore the one that the sentence names from Git. |
| `Nothing that answers as Stellar Testnet could be read just now. …` | Try again in a few minutes. |
| `The network does not report protocol 30, …` | Stop here. The setup was reviewed for that protocol only. |
| `There is no terminal to ask on. …` or `Not confirmed. Nothing was made or sent.` | Start it in a terminal and type `testnet`, or use `--yes`. |
| `<file> counts what an earlier setup sent, and that setup's keys are not in <folder>. …` | The folder of the keys was deleted or renamed. Begin again as described below. |
| `This setup was begun with other permanent values …` or `This setup cannot go on: the last line above says why. …` | Begin again as described below. |
| `The step <name> did not end as planned, and the tool's own line above says why. …` | Read the line above it. `setup` can be started again: it goes on only where the record allows it. |
| `The setup was interrupted, so nothing more is sent. …` | Start `setup` again. It goes on where it stopped. |
| `Making the keys was cut short: … holds no state.json, and nothing is recorded as sent. To begin again, …` | The setup ended while it made its keys. Do what the line says: stop this copy, rename the folder or folders it names by hand (never delete them), and run the setup again. It says so only when nothing is recorded as sent. |
| `Node's own debugging output about started programs is on (NODE_DEBUG). …` | Unset `NODE_DEBUG` and start again. While it names `child_process`, Node prints everything that a started program is given, keys included, so no command of the setup goes on. |
| `The ceiling could not be written into the record of this setup (…): … Nothing was sent by this start.` | You named `KEEPSAKE_SETUP_MOST_STROOPS` for a setup begun before, and its record could not be written; with `locked`, another run of the setup holds it, and the line names the lock file. Wait for that run to end and start `setup` again: the sum is recorded before anything else is done. |
| `The file it means is <path>/lock.` | Another start of the command is still at work, or one was ended from outside. Delete that file only after you have seen that none runs. |
| `There is no setup of this checkout yet.` | Run `setup`. |

**What a start reads from its shell.** Each value counts for that start only. Unset or empty means the default. A value out of form stops the start with `<name> has to be …. Nothing was started.`

| Setting | Default | Meaning |
| --- | --- | --- |
| `KEEPSAKE_MOST_MINTS` | 5 | How many keepsake transactions may be sent on this collection, over all starts together: a whole number from 1 to 20. |
| `KEEPSAKE_MAX_FEE_STROOPS` | 65000000 | The most that one keepsake transaction may cost, in stroops: a whole number from 1 to 1000000000. The default is 6.5 test XLM. What is compared is the highest fee that the transaction allows, which is above what the ledger then charges. A start lowers it to what is left of the budget. A keepsake above the limit is not sent, and that guest's save is blocked for good. A keepsake that also pays for keeping the contract's program on the ledger for about 30 days needs far more than one that finds them paid; the paragraph below has the figures. |
| `KEEPSAKE_APPROVAL` | `a person's own run with throwaway keys (npm run demo:testnet -- --events)` | The reference under which this copy uses Testnet: one line of at most 200 characters, without a double quote or a backslash. It is written into the copy's settings, and it is no key. |

So a start that asks for nothing may send up to 5 keepsake transactions of up to 65,000,000 stroops (6.5 test XLM) each. These are limits and not prices. A keepsake has two prices. By the contract's code, a keepsake extends the life of its collection and of the contract's program to about 30 days whenever either has less than about 29 days left, and the program is one entry on the ledger for every collection that was made from this repository's build. Four keepsakes were measured, each by an independent reading of the ledger. On 28 December 2026 the first keepsake of the first collection paid for the program's 30 days and cost 45,068,583 stroops (about 4.5 test XLM), and the next one in that collection cost 166,905 stroops (less than 0.02 test XLM). Nine hours later the first keepsake of a second collection cost 353,950 stroops (less than 0.04 test XLM), with a highest fee of 410,868: the program still had more than 29 days, so that keepsake paid for its own entries alone. On 29 December, 27 hours after the dear one, the first keepsake of a third collection cost 2,836,466 stroops (about 0.28 test XLM). The first keepsakes of the first two collections extended them by nearly the same length, so the difference between them, 44,714,633 stroops, belongs to the program; that is read from the two side by side and not from the fee's own parts. So what a keepsake costs depends on when anybody last saved one with this program, and not only on your own collection. Once the program has less than about 29 days left, which is about a day after the last keepsake that paid for it, the next keepsake of any collection pays for the days that have passed: by the same reader's estimate from the first three figures, about 0.2 test XLM when it comes soon after (the fourth, above, cost about 0.28), and, not measured, up to about 5.8 test XLM after weeks without a keepsake. A keepsake that is saved days after the last one of its own collection pays for that collection's days as well; a whole 30 days of a collection's own entries were inside the 353,950 stroops above. All of it comes from the setup's budget of 10 test XLM, which has also paid for the setup's transactions 2 and 3, so five keepsakes at the dear price could never be paid.

Set either limit lower or higher in front of the command: `KEEPSAKE_MOST_MINTS=2 npm run demo:testnet -- --events` stops at two keepsakes for the collection, and `KEEPSAKE_MAX_FEE_STROOPS=5000000 npm run demo:testnet -- --events` allows 0.5 test XLM for each. A limit that low is too low for a keepsake that has to pay for the program's 30 days, and can be too low for one that is saved days after the last. You cannot see beforehand which price a keepsake meets. That keepsake is then not sent, and its guest cannot try again. A higher limit adds nothing to the budget.

Each start also counts what is left of the setup's budget: 10 test XLM, less what the setup's three transactions were charged (or the most they could cost, where no charge is recorded), less the most that each keepsake sent before could cost. It prints that amount, and no keepsake may cost more than it, whatever `KEEPSAKE_MAX_FEE_STROOPS` says. While the app runs, its server holds the fees of everything it has signed against that amount before each signature, and the relay refuses a transaction that would pass it before anything leaves this computer. Two things follow. The limit for one keepsake is the same for the first keepsake of a collection and for the later ones: the app does not lower it by itself after the first, although a keepsake that follows soon after another costs far less. Name a lower one only for a start whose keepsakes follow within the day. And after the app is started again, a keepsake whose transaction was signed before and is not yet found on the ledger can be refused when the server would send it again, because its fee is then counted twice. The same signed transaction may be sent again while it is valid; it can enter the ledger only once. A restart alone settles nothing: to see how such a save ended, open that guest's keepsake again (with **Email me a new link** if the page is gone) and press **Check again** when it is offered. If the transaction arrived, the page shows the keepsake. If it did not, the save has failed for good for that check-in, and another guest can be offered one. Resetting the database is no way out: the ledger keeps what was sent.

| What the start says | What to do |
| --- | --- |
| `--events does not work with RIG_PUBLIC_ORIGIN: …`, `… with --real-wallet: …` or `… with --real-mail: …` | Leave one of the two out. Nothing was started. The keepsake on Testnet is for this computer's own browser, the throwaway test wallet and the local inbox only. |
| `This shell sets <names>, and a proxy would stand between the app and its relay on this computer. …` | Unset `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` or `NODE_USE_ENV_PROXY`, as the sentence names them. Nothing was started. |
| `The key that signs the keepsakes of this checkout's collection on Stellar Testnet cannot be read. …` | Nothing was started. Look at the folder of the keys, or start without `--events` to run the rest. |
| `Save as NFT is not offered in this start: this checkout has no keepsake collection on Stellar Testnet yet. …`, or another reason with the same advice | Run `npm run keepsake:testnet -- setup` to make the collection or to finish it, and start again. The rest starts as usual. |
| `Save as NFT is not offered in this start: the records of this checkout's keepsakes cannot be read. …` | Look at `.rig/keepsake-testnet` in this checkout. The rest starts as usual. |
| `Save as NFT is not offered in this start: this checkout's keepsake collection belongs to its copy at RIG_PORT_OFFSET=<n>, …` | Start that copy, or begin again as described below. The rest starts as usual. |
| `Save as NFT is not offered in this start: the keepsake's programs (scripts/pass-nft) cannot be loaded. …` | They are part of a whole clone with its packages installed: run `npm ci`. The rest starts as usual. |
| `Save as NFT is not offered in this start:` and a reason about the picture | Restore `public/pass-nft/after-hours-midnight-vinyl.png` from Git. The rest starts as usual. |
| `Save as NFT is not offered in this start: nothing is left of the budget of this checkout's keepsake collection, …` | Begin again as described below. The rest starts as usual. |
| `Save as NFT is not offered in this start: the setup of this checkout's keepsake collection was not finished. Making the keys was cut short: …` | The setup ended while it made its keys. Stop this copy, rename the folder or folders that the line names by hand (never delete them), run `npm run keepsake:testnet -- setup`, then start again. The line names that way only when nothing is recorded as sent. |
| `Node's own debugging output about started programs is on (NODE_DEBUG). …` | Unset `NODE_DEBUG` and start again; for a start inside tmux also run `tmux set-environment -gu NODE_DEBUG`. No key is handed to any program while it is on: a start with the keepsake on Testnet is refused, and with `--tmux` every window of any Testnet start is. The windows go by the tmux server's environment, which can be older than your shell. If every process of a `--tmux` start is FAILED at once and its log says nothing, this can be the reason. A Testnet start without tmux and without the keepsake is not refused. |
| `Another start took this checkout's keepsake collection just now: …` | Nothing was started. Start again: it then says which copy has the collection and what can be done. |
| `The note that says which copy this checkout's keepsake collection belongs to cannot be written or read …` | Nothing was started. Look at `offset-<collection>.json` in `.rig/keepsake-testnet`, and start again. |
| `This copy has sent all <n> keepsake transactions that it may send, so a Save as NFT begun now would fail for good. …` | Start again with a higher `KEEPSAKE_MOST_MINTS`, as the line says, or begin again when 20 are used. |

**The clicks** are those of the simulation above, and the host's guest list forgets an offer in the same way. The event has to have begun: the form proposes tomorrow, until the start **Event Mode** says **Scheduled** and its **Scan Ticket** cannot be pressed, and Testnet mode has no clock that can be moved. So set **Starts** to today, a few minutes ago, and leave the end and the replies as they are. At offset zero, `http://127.0.0.1:25173/studio/events?new=1&demo=toronto` opens the form already filled in, with a start ten minutes ago, an end in four hours and the photo ID check on, so the door asks for that as well. Nothing is created before you press **Create event**.

What differs from the simulation: nothing says "simulation", the save asks you to agree to a public and permanent record, and the finished save shows `Collection` and `Transaction` with two links to Stellar Expert.

The throwaway test wallet that the page makes in each browser asks the public faucet for test XLM by itself, when it is made and again on a later visit if Testnet has no account for it. The keepsake does not need that, because the issuer pays. By their code, neither the server nor the contract asks that the guest's wallet has an account on the ledger. The host's pages also read balances from Horizon and from the Soroban RPC. All of this goes from the browser directly, as in every Testnet demo. It does not pass `nft-relay` and is not in its count. `node --import tsx scripts/pass-nft/demo-clicks.mjs --ledger testnet` walks the same clicks against a running `npm run demo:testnet -- --events`. Each run of it saves one more keepsake on the public ledger. If a step of it fails, look at what became of the save before you start it again.

**Read a keepsake back** with `npm run keepsake:testnet -- verify <number>`, from another terminal while the demo runs or after it. It prints whether the number was issued, its owner and its address text as the ledger gives them, then whether the SHA-256 in that text is the one of the picture in this clone, then links to Stellar Expert. The last line says in one sentence whether the keepsake was issued with this clone's picture, and only then does the command end with 0. For a number that was never issued it says so and ends with 1. Read a keepsake back within a few days: the contract keeps the record that a number was issued for longer, but the ledger's entry that names the owner lives for about a week. After that the entry is archived, not lost: somebody would have to pay to restore it, which nothing here does, and `verify` can stop with `the ledger could not be read`.

**The files.** Both folders are ignored by Git, belong to you alone (mode 700, files 600) and are made by the setup. The setup needs a clone made with git. In a downloaded archive, run `git init` in the folder once first: without git's word that the keys are ignored, no key is made or used, and the setup, `status`, `show` and `verify` end with 2 and say so.

| Place in this checkout | What it holds |
| --- | --- |
| `.rig/keepsake-testnet-keys/` | The setup's throwaway keys, and its own record of the three transactions. |
| `.rig/keepsake-testnet/sends.json` | What the setup sent: whether the faucet was asked, and for each transaction the SHA-256 of what was sent, when it was first sent, how often, and the most it could cost. |
| `.rig/keepsake-testnet/mints-<collection>.json` | The same for the keepsakes of one collection, with the collection's address in small letters. The setup makes it, empty, before the collection exists, and no start makes it again. `KEEPSAKE_MOST_MINTS` and what is left of the budget are held against it. |
| `.rig/keepsake-testnet/offset-<collection>.json` | Which copy (`RIG_PORT_OFFSET`) the collection belongs to. The first start with the keepsake writes it. |

None of the files in `.rig/keepsake-testnet` holds a key. Do not edit or delete them while you use the collection: they are the count of what may still be sent. A finished setup has both `sends.json` and the collection's count. When either is missing, a start with `--events` starts nothing, says `The count of what was sent on this checkout's keepsake collection on Stellar Testnet is missing from .rig/keepsake-testnet, …` and names the ways on. The issuer's key goes from the folder of the keys to the API process alone. The key that signs the wallet challenge is made new at each start and goes to the API process alone too, so a challenge that was open when the app is started again has to be asked for anew. No settings file of the copy holds either key, and `nft-relay` is given its own settings and none of the copy's keys or passwords.

At its end, `setup` prints where the keys are and the line that deletes them, and so do `status` and `show`:

```text
The keys of this setup are in a folder inside this checkout: /path/to/your/clone/.rig/keepsake-testnet-keys
It holds the throwaway Stellar Testnet keys of this checkout's keepsake setup, with the record of that setup's transactions, and nothing else.
Git ignores that folder. Deleting it, or the whole clone, removes the keys for good.
This command removes nothing. When you are done with the keepsake, this line deletes the folder:
  rm -r -- '/path/to/your/clone/.rig/keepsake-testnet-keys'
```

Copy the last line from your own terminal, where it names your own folder. For a path that the command cannot write safely for a shell, the last two lines are one other sentence instead: `This command removes nothing, and gives no line for it here: the path is not one that it can write safely for a shell. Delete the folder by hand.` `git clean -fdx` deletes the folder as well. Without the keys nobody can add a keepsake to that collection. The collection and its keepsakes stay on the ledger.

**Stop, start again, reset, begin again.**

- Ctrl-C and `npm run rig:down` stop `nft-relay` with the other processes. They leave the database, both folders and the count as they are.
- A second start goes on with the same collection and the same count. It says how many keepsakes this copy may still send. It mints nothing and looks for nothing by itself.
- `npm run rig:reset -- --yes --mode testnet` wipes the Testnet copy's database and its captured mail. That database also knows which keepsake numbers were issued. If a keepsake was saved before, the new database begins at number 1 again, which the ledger already has. The app finds that out at the next save, refuses it and takes the collection out of use for good. The reset says so before it wipes. The next start does not know it and still says that Save as NFT is on. Both folders stay as they are.
- To begin again, first rename both folders of this checkout by hand, for example with `.old` at the end: `.rig/keepsake-testnet-keys` and `.rig/keepsake-testnet`. Then run `npm run keepsake:testnet -- setup`. That is one more request to the faucet, three new transactions and a new collection. If only one of the two folders is still there, rename that one.
- Stellar Testnet itself is reset from time to time. Everything on it is gone then. Begin again after it.

**The relay.** The app's server does not speak to Testnet itself. It speaks to `nft-relay` (`scripts/pass-nft/judge-relay.mjs`), a process on this computer at port 24090 plus the offset. The relay passes a fixed list of calls to Stellar's two fixed Testnet hosts, writes down each keepsake transaction before it leaves, and passes no more of them than `KEEPSAKE_MOST_MINTS` allows. It passes a transaction only when it is one call of the collection's `mint` that the issuer's key has signed for Testnet. In a start with `--tmux`, the relay's own window reads only the relay's settings and never opens the wallets file. The setup has a relay of the same kind for itself: it is opened for one step at a time (the creation of the accounts, the upload of the program, the creation of the collection), passes only a transaction of that step's kind, and passes nothing that is already in its record a second time, because the setup sends each transaction once. To see the count while the demo runs:

```sh
curl http://127.0.0.1:24090/health
```

```json
{"ok":true,"kind":"novapass-keepsake-testnet-relay","sends":{"used":1,"most":5},"bids":{"used":45100000,"most":85000000}}
```

`used` in `sends` is the number of different transactions, and `bids` is the most that the transactions sent so far could cost and the most that all of them together may, in stroops (the numbers above are examples). The app may send the very same signed transaction again while it waits for its outcome. That cannot make a second keepsake and uses no further place, and only `times` in the count's file goes up, to 21 at most. The answer comes from that file and not from the ledger, so it does not say whether a transaction succeeded. Use `127.0.0.1` in the address: with `localhost` the relay answers `not_a_program_of_this_computer`. Other answers: `another_protocol` (HTTP 503) means that Testnet has changed to a protocol other than 30, and nothing passes any more. `send_record_failed` (HTTP 500) means that the count's file cannot be read, and nothing is sent. `send_record_changed` (HTTP 500) means that the count's file is gone or says less than before, and nothing is sent. `send_record_locked` means that a file `<count>.lock` lies beside the count: a relay is counting at this moment, or one was ended in the middle; when no relay runs, remove that file by hand. The relay has no password, but it passes only calls of `mint` on your collection that the issuer's key has signed, and it holds no key itself. Another program on this computer can read Testnet through it and can send a transaction again that is recorded already, which makes no second keepsake; it cannot use up the count or the budget.

**What becomes of a save.** A guest has one keepsake request for each check-in, and the server makes one transaction for it, ever. The transaction is valid for 90 seconds.

- The server works on a save while it answers the guest who pressed **Save to this wallet**, and each time that guest's own signed-in page asks for the status. The page asks once when the keepsake is opened. With the save on the screen (**View NFT status**) and the tab in view it asks about every four seconds, for three minutes at most, and then when **Check again** is pressed. There is no other look: this copy's background sweep is off, and a restart does not start one.
- While the 90 seconds last, each such look may send the same signed transaction again. A transaction that landed is found at the next look, however late, as long as Testnet's server still remembers it. One that did not land in time fails for good: `We could not save it as an NFT. Your stub and souvenir are safe in NovaPass.` That guest cannot save again, and the number is not used again. Offer the keepsake to another guest.
- If the app is stopped after the transaction was stored and before it was sent, and nobody opens the keepsake again within the 90 seconds, that save fails in the same way, although nothing was ever sent. Stop the app only when no save is open.
- `Saving is paused. …` means that nothing is being sent now. Either the offer was withdrawn before the save was sent (offer it to the same guest again), or the guest's entry is on hold, or the collection's settings changed, or the save is blocked, for example by a fee above the limit. A blocked save stays blocked, also after a start with a higher limit, and that guest cannot try again.
- `Saving is paused because our records and the ledger do not agree. …` means that the collection was taken out of use while this save was open. Begin again.
- `Save as NFT is not available right now. …` instead of a save means that no request was made. Either Testnet could not be read, and a later try can go through, or the collection is out of use, for example after a reset. Then begin again. If you had saved before, the page may only have failed to load: open **View keepsake** again and look for **View NFT status** first.
- While the outcome of one save is not known, other guests' saves wait for it. Open the first guest's keepsake again to let them go on.
- After a reload, press **View keepsake** again: the guest stays signed in in that tab, if the browser lets the page store anything. A closed tab needs a new link, and the used invitation offers it with **Email me a new link**, until the event ends or the host closes it.

**Systems.** Linux or WSL2. The demo itself has also started on a Mac ([what was tried](../README.md#how-to-run)). This setup has not been tried there. The setup, the relay and the start ask that their folders and files belong to you and are closed to others (modes 700 and 600). Windows itself does not give a program that answer, so they do not run there. In WSL2 keep the clone in the Linux file system: a Windows drive under `/mnt/c` normally does not keep these modes, and the commands then stop with the sentence about the folder.

### Funding and checking a payment

Open **Details** under **GIFT BUDGET** for the accounting rules and operator reserve when available. An event budget is the number of gifts times the amount per gift. A partial deposit reduces what is due. Only the event's own verified deposits count.

**Fund with wallet** is the direct payment. For a transfer by hand, first check that no wallet payment is pending on any device. Keep the project unchanged until the transfer is recorded. Without the project NovaGift cannot credit or return the transfer. Paste the transaction hash into **Paid from another app? Paste the transaction hash.** and press **Verify**. A deposit must be a single native payment from the project owner's wallet to the distribution account with that project's text memo.

1. **Before approval** the server reads the owner's account, checks outstanding attempts and reads payment history to the present. It records matching payments once by transaction hash and recalculates the balance. A changed amount needs review. If the history cannot be read to the end, no button can skip that check. Continue with **Check again** when offered. If the history is unavailable, check the transaction hash in Studio.
2. **One payment at a time.** The server reserves a specific transaction in PostgreSQL before sending it to the wallet. Only one prepared deposit can exist for a project and only one for a paying wallet, across browsers, devices and API restarts. Another browser on that project reports a payment in progress, gives its deadline and offers **Check again**. The same wallet's other projects must wait too.
3. **After a decline** the reservation remains. The preparing tab can request the same transaction again, even after reload if it kept its key. A different payment normally waits two minutes plus a ledger close. The server needs ledger evidence, such as an unused sequence at a close more than five seconds past the transaction limit. A clock or a missing hash alone cannot release the hold.
4. **After an interrupted approval** return to the same project. While this tab's payment could still arrive, the funding panel normally hides manual transfer details, even after a reload. Other tabs can still show them. **Check again** looks for the payment without opening a wallet. The browser can remember a pending hash. The server also checks what happened to the reservation.
5. **If still unresolved**, check your wallet history. Choose **Pay again** only if the payment never left. The server still has to clear the earlier attempt. Studio can check a replaced payment by hash with **Check this payment**. **Look for a missing payment** scans recent payments to the distribution account. It has a shorter view than a full wallet history check.
6. **After closure.** Once you choose **End event** or grace has passed, the page shows **Funding closed**. Use **Check again** for an outstanding attempt, **Look for a missing payment** for a recent transfer or paste its hash and press **Verify**, even after closure. A refund does not wait for it. If it arrives later, record it once and request a second refund for the newly available money. A Standard project also stops offering deposits once all gifts are sent.

**Sending after payment.** If the recipients, design or words changed since review, the [send checks](api.md#projects-and-gifts) can stop delivery after a deposit succeeds. Review the paid draft before sending again.

**Taking money back.** A Standard project can return available funds and excess before or after sending. For a QR event choose **End event** first. Money held for live gifts or saved spots stays reserved. For example, if 3 XLM is available, choose **Take back 3 XLM**, check the owner's wallet and confirm with **Send 3 XLM back**. A change at confirmation needs another review. Check **Payouts** for confirmation.

**What a page reads by itself.** While its tab is in view, an open project page reads its figures and payouts every 10 seconds while a payment is on its way or an event that has not ended holds money, and every 30 seconds while something else can still change. The header says **updates by itself** beside **Updated … ago**. The page stops on final figures. On an event page the box **Keep checking the event's details (30s)** starts unticked. Tick it to read the event itself, such as its name and tickets, every 30 seconds as well. **Refresh** reads everything at once. The list in **Projects** has a box of its own, **Auto-refresh (60s)**, which starts ticked.

### Run the checks

Run one command at a time. Browser checks share report paths. Fix each doctor FAIL first. The times below are planning estimates, excluding setup. See the [last full run](#last-full-run) for measured results.

| Command | What it checks |
| --- | --- |
| `npm run doctor` | Node, packages, generated client, settings, Docker, ports, listener addresses and database checks where available. `npm run doctor -- --json` writes `test-results/doctor.json`. Look for zero failures and review skips. |
| `npm run doctor -- --mode testnet --online` | Also checks the public Testnet, Friendbot and disposable accounts. |
| `npm run demo:verify` | Volunteer Night, Standard gifts and a gift from Create in Chromium, then `ledger:check`. Allow about 3 minutes. |
| `RIG_BROWSER=firefox npm run demo:verify` | The same journeys in Firefox, or with `webkit` in the engine of Safari. On the simulation only. `test:usdc:judge` takes the setting too. First install the engine: `npx playwright install --with-deps firefox`. |
| `npm run demo:verify:testnet` | The Testnet version, including real waits for deadlines. Allow about 10 minutes. |
| `npm run ledger:check` | Reconcile simulated balances. Use `npm run ledger:check:testnet` for Testnet. |
| `npm run typecheck` and `npm run typecheck:server` | Check frontend and server types. |
| `npm run lint` and `npm run build` | Lint source files and build the web app. |
| `npm test` and `npm run test:server` | Run frontend and server Vitest suites. Read the skipped counts separately. |
| `npm run test:rig` | Check the rig scripts. Some checks use PostgreSQL in Docker. |
| `npm run test:studio:db` | Run the server tests that need a database, `server/src/__tests__/*.db.test.ts`, on throwaway PostgreSQL (`scripts/rehearsal/db-suites.mjs`). It requires the local `postgres:16-alpine` image. The offset defaults to 2000 and cannot be zero. |
| `npm run qa:studio:unit` and `npm run qa:studio` | Check the [Studio QA harness](STUDIO_QA.md) and exercise the routes. |
| `npm run test:contracts` | Run the [escrow tests](../contracts/README.md) in Docker. |
| `npm run docker:verify` | Test the [Docker stack](#run-it-in-docker) in simulation. |
| `RIG_PORT_OFFSET=3000 npm run rehearsal:all` | [Judging and rehearsal specs](#run-every-browser-journey). Allow about 80 minutes. This erases the selected copy repeatedly. |
| `CLOCK_AHEAD_DAYS=30 NODE_OPTIONS="--require $PWD/scripts/rehearsal/clock-ahead.cjs" npm test` | The same tests as if it were 30 days later, to find a made-up date that will break one (also before `npm run test:server`, `npm run test:rig` and the tests of `scripts/rehearsal`). It moves what Node calls now. The machine's clock, a database and a browser stay as they are. |
| `npm run test:optc` and `npm run test:usdc:support` | Unit checks of the USDC demo, evidence tools and journey helpers. |
| `RIG_PORT_OFFSET=3000 npm run test:usdc` | Separate browser suite for [paying from USDC](#other-assets): 14 journeys with 112 tests, each journey on a freshly wiped copy and followed by a money check. The judge's journey plays the README's first walk before it, on the same copy. It took 77 minutes on 29 December. Add names to run single files, such as `-- two-tabs`. This erases the selected copy repeatedly. |
| `RIG_PORT_OFFSET=3000 npm run test:usdc:judge` | Two browser tests on the simulation, then the money check: the [first walk of the README](../README.md#what-to-try-first) and a longer journey along the same way. Can keep pictures and video of the journey. This erases the selected copy. See [Record the USDC journey](#record-the-usdc-journey). |
| `npm run test:usdc:judge:testnet` | That journey once on Stellar Testnet. It spends test XLM and starts only when it is asked for by name. See [Record the USDC journey](#record-the-usdc-journey). |
| `RIG_PORT_OFFSET=4000 node scripts/rehearsal/six-people.mjs` | [Six simulated people over two simulated days](#rehearse-six-people-over-two-days). About 3 minutes by request or 7 with `--browser`, plus observer waits and about a minute on a fresh copy. Use `--no-wait` for a trial on your own. |

**Reading the results.** Start `demo:verify` with the rig stopped. If it starts the rig, it restarts the API between journeys and stops its processes afterwards. An existing rig stays running and shares its request limits between journeys. Each journey must run and pass on its first try. Look for `passed every journey and the money-balance check`. On failure, start with the step named after `FAILED in`. Check `test-results/rig-e2e-<journey>.json`, the failure context under `test-results/rig/<journey>/` and the process logs. Keep them private.

**Reading the money check.** Keep the database up. Let payouts and refunds settle. Add `-- --json` for `test-results/ledger-check.json` or `-- --rate 2` to space Horizon requests at two per second. Each recorded deposit must match the owner, destination, amount and memo on the ledger. The check matches spending to jobs and checks for one payout per used ticket, redeemed pass or claimed gift. It takes the receiver of each payment from the app's own payout record. If that record names the wrong wallet, such as another one than the owner's for a refund, or two guests' wallets the wrong way round, the check does not notice it. It compares the distribution account to the ledger and checks the following identity for each event.

```text
funded = paid + reserved + available + excess + refunded
```

Exit 0 allows warnings. Exit 1 means a failure. Exit 3 means the account kept moving and there is no stable result. Run it again when the money has settled. Look for `credited to no project: 0`. Each unmatched incoming payment has a WARN with its sender, amount and hash and appears under `account.unmatched`. The account creator's contributions and transfers from public accounts in `LEDGER_CHECK_OPERATORS` (comma separated, empty by default) count as operator funds outside project memos.

**Skipped coverage.** Server tests gated on `RUN_DB_TESTS` skip by default. The database command, `npm run test:studio:db`, runs the files named `*.db.test.ts`. The escrow integration and legacy swap suites declare skips. The funding and ledger probes require `RUN_BACKEND_PROBES=1`. With it, eight tests fail. They mark known weaknesses: D1 and D3 in deposits, E2 in expiry, L4 in the balance shown, and L1, L2, L3 and L5 in the money check. A green default run says nothing about those cases. The [CI workflow](../.github/workflows/studio.yml) runs the database command as a step of its own, and `demo:verify`. The longer rehearsals are not in it. A [second workflow](../.github/workflows/browsers.yml) runs `demo:verify` and the first walk of the README in Firefox and in WebKit, on the simulation. WebKit is the engine of Safari, not a real iPhone or Mac. The longer rehearsals run in Chromium only.

#### Last full run

The version with the new look is commit `02a58ae0`. We checked it on the local simulation in Chromium on 1 January 2027. The same morning it ran on Stellar Testnet, 16 transactions, each once ([the run](evidence/TESTNET-RUNS-2027-01-01.md)). Later that morning commit `5bfecd69` renamed four labels to **Clover Passes**: the Home button, the menu entry, the top of the passes page with its browser title, and the link on a guest's ticket. It changed nothing else in the application. The simulation check and the Testnet run were both made before that rename. This page gives no figures for that version.

The figures below are for earlier versions, before the new look.

In the night of 31 December 2026 to 1 January 2027, on the application of commit `7493070e`, the second of this repository:

- **On GitHub** both workflows passed on that commit: [Studio](../.github/workflows/studio.yml) (run 53085196840) and [Browsers](../.github/workflows/browsers.yml) (run 53085196994).
- **Browser journeys on the simulation**, on our computer, with a copy that has the same files except documents and pictures: 427 in four parts. `npm run test:usdc`, in two parts: 98 of 98 and 14 of 14. `npm run rehearsal:all`: 277 of 277, of which 4 are known defects that the tests themselves declare; 35 cases were skipped in one group and ran in another. Its group `tickets`, with another copy's number in the test files: 37 of 38.
- **The one that failed** is a search in the host's guest list. It failed once in its group and passed alone on a fresh copy. The test searches for "ad", and the random address that it gives a guest contains these two letters about once in ten plays. That is arithmetic from the form of these addresses, not a count of plays. With such an address it fails again, without one it passes. The address of the failed play was not recorded.
- **In a fresh clone of that commit:** `npm test` 5,776 passed, `npm run test:server` 3,579 passed and 386 skipped, `npm run test:studio:db` 340 passed and 1 skipped. None failed.

The rest of this section is an older run: 30 December 2026, Linux, Node 20.20 and Chromium, on one computer with WSL2. Browser journeys ran on the simulation.

| Command | Passed | Failed | Skipped | Revision |
| --- | ---: | ---: | --- | --- |
| The journeys of `npm run rehearsal:all`, in four parts | 276 | 0 in the end, see below | 35 cases that need the other switch setting. Each ran in the group that has it. | `831c98c4` |
| Its group `tickets`, which a plain run leaves out, in two parts | 38 | 0 | None | `831c98c4` and `3ab0da5e`, with another copy's number in the test files |
| The reliability journeys: races, a crash after a payment, restarts | 40 | 0 | None | `831c98c4` |
| The journeys of `npm run test:usdc`, in three parts | 112 | 0 | None | `831c98c4` |
| `npm test` | 5,711 | 0 | None | `3ab0da5e` |
| `npm run test:server` | 3,533 | 0 | 384, see Skipped coverage | `831c98c4` |
| `npm run test:studio:db`, server tests with a database | 338 | 0 | 1 | `831c98c4` |
| `npm run test:rig` with `RIG_TEST_REAL_TMUX=1` and `RIG_TEST_REAL_DOCKER=1`; without them it skips 3 | 533 | 0 | None | `831c98c4` |
| `npm run qa:studio:unit`, `npm run test:optc`, `npm run test:usdc:support` | 87, 247 and 269 | 0 | None | `831c98c4` |
| The three journeys of `npm run demo:verify` | 3 journeys | 0 | None | `831c98c4` |
| The [first walk of the README](../README.md#what-to-try-first) | 1 | 0 | None | `3ab0da5e` |

`831c98c4` is a revision of our private working repository, `3ab0da5e` one of an earlier copy for publishing. Neither is in the history of this repository. Between the two only documents and two files of browser tests changed: the app, the server, the rig and the packages are the same. After them the app changed, also in how it checks a payment whose answer was lost, so this table does not show this version.

One of the 276 cases failed at first, a gift to a username. The page had not reached the server, said that it had not checked the name, and kept **Send** closed. We then ran its whole file again, alone on a fresh copy, and all 16 cases passed. These 16 are a repeat and are not added to the 276.

**Not run on the version in the table:** `npm run docker:verify`, and `demo:verify` and the first walk in Firefox and in WebKit. They passed on 29 December, on an earlier version. The large crowds came to earlier versions too: see [their page](evidence/volume-2026-12-30.md).

Three browser tests of the first row [expect a known defect](#rehearse-the-gift-exchange-and-the-double-payment-guard), and a fourth allows for one if it appears. The journeys ran with gifts to a wallet and usernames on, with both off, and with usernames alone off. The [Testnet records](evidence/README.md) cover the live network.

Follow the [repository exclusions](../AGENTS.md#where-things-are) for browser tests outside the rig.

### Rehearse the gift exchange and the double-payment guard

The following runs each start and stop a simulation. Pick an **unused, disposable offset**. Neither script guards against using the main demo copy if the variable is missing. Each reset erases the selected simulation.

```sh
export RIG_PORT_OFFSET=3000
npm run rig:reset -- --yes && node scripts/rehearsal/first-exchange.mjs
npm run rig:reset -- --yes && node scripts/rehearsal/gift-recipient.mjs
unset RIG_PORT_OFFSET
```

- **First exchange** follows the gift, reply and bell across reloads, tabs and lost responses. Allow about 10 minutes. The full run also audits who was paid and checks the money. Look for `passed` per part and exit 0. To select parts, append whole names from `A B C D E F M1 M2 M3 M4 P R W`. Unknown names exit 2.
- **Gift recipient** checks the recipient's view and how another browser finds a payment. Look for `gift-recipient: passed` and `ledger:check: passed`.

The [exchange spec](../tests/rig/rehearsal/first-exchange.spec.ts) contains **four expected-failure markers**. E9 and E14 cover slow recovery of the bell, E13 an edited reply after an uncertain send and M3 the optional wallet on an ordinary email gift. M3 sets its marker only when it observes the problem. An expected failure can leave the run green. Count observed outcomes separately from markers.

For the exchange pictures alone, use the same unused offset throughout. The screenshot command replaces the three exchange images under `docs/screenshots/`.

```sh
export RIG_PORT_OFFSET=3000
npm run rig:up -- --tmux --no-reload
RIG_SCREENSHOTS=1 npx playwright test --config playwright.rehearsal.config.ts exchange-screenshots.spec
npm run rig:down
unset RIG_PORT_OFFSET
```

The rehearsal configuration disables retries, traces, videos and automatic screenshots. Keep failure text private.

### Run every browser journey

```sh
RIG_PORT_OFFSET=3000 npm run rehearsal:all
RIG_PORT_OFFSET=3000 npm run rehearsal:all -- --only open-and-track,controls
RIG_PORT_OFFSET=3000 npm run rehearsal:all -- --from thanks
```

These are alternatives. The first covers the three judging specs and every spec in `tests/rig/rehearsal/`, including `entrance`, `rail`, `profile`, `overview`, `mail-layout` and `event-thanks`. Run `test:usdc` separately for `tests/rig/usdc/`. The next two select specs or start at a group. Use a stopped, disposable copy. The command rejects offsets 0 and 2000 and checks for 300 MB of free space.

The five ticket journeys of the event line (`tests/rig/ticket-*.spec.ts`) are the group `tickets`. A run leaves it out and says so: those specs name the addresses of the copy at offset 6370 and need the event line on. Ask for it by name on that copy, which is erased like any other: `RIG_PORT_OFFSET=6370 npm run rehearsal:all -- --from tickets`. The command switches the event line on for that group itself, and drops any `TICKET_EVENTS` or `PASS_NFT` left in the shell before it starts.

The [plan](../scripts/rehearsal/lib/all-journeys-plan.mjs) lists each group, its feature switches and any previous state it needs. A missing spec stops the run before startup. The runner resets copies, restarts the API between ordinary specs and checks money by group. A failed spec gets a separate retry for diagnosis. Passing only on that retry leaves the original failure in place.

Look for `ALL PASSED` and exit 0. The table in `.rig/all-journeys-<offset>-<time>.txt` gives results, times and skips. The passed count includes declared known defects. Read the notes below the table for those cases and the reasons for skips. A test skipped everywhere fails the run. Failure logs in `.rig/all-journeys-<offset>/` last until the next start.

### Record the USDC journey

`npm run test:usdc:judge` plays two browser tests, one after the other on the same fresh copy. The first is the [first walk of the README](../README.md#what-to-try-first), steps 1 to 7, in two new browser profiles with the wallets as `npm run demo` gives them. It looks up the buttons, fields and values that it uses in the README's own step, so it fails when the README and a page no longer agree. It leaves out what the steps name for another case: a wallet that is not connected, a quote that ran out, and paying in XLM. The second is the journey that the rest of this section is about.

The journey plays an event paid from USDC from beginning to end, by clicks and typing alone. An organizer creates an event of two 3 XLM gifts, pays its 6 XLM from USDC, activates it and emails the first ticket. For a first guest, the browser finds that email in the copy's own inbox, opens its link in a phone-sized window, lets the wallet hold USDC and collects 3 XLM as USDC. A second guest saves a spot, and the organizer releases it. The organizer ends the event and takes 3 XLM back. Then the page is loaded again and must still say the same. The test compares what the pages said with the ledger.

**On the simulation.** Spends nothing, because every coin is simulated.

```sh
RIG_PORT_OFFSET=3000 npm run test:usdc:judge
RIG_PORT_OFFSET=3000 RIG_CAPTURE_DIR=/path/to/a/new/folder npm run test:usdc:judge
```

- **Needs** a disposable offset from 1 to 20000, tmux, Docker and Playwright's Chromium. It refuses an offset it cannot prove free or its own, as [the suite](#fund-an-event-from-usdc) does.
- **Starts** by stopping and wiping the simulation of that offset. Then it starts the copy with `npm run demo`, checks that the copy offers paying from USDC, guests' USDC and the 250 simulated USDC, and plays the README's walk. For the journey it opens a browser for each person. There the guests' wallets are not given the 250 USDC, so that the first guest meets **Let this wallet hold USDC**.
- **Leaves** `runs.json`, `ledger-check-judge-journey.json` and `outcome.json` in `test-results/usdc/`. At the end it stops and wipes the copy and stops its database container. Exit 0 means that the walk, the journey, the money check and the final wipe all succeeded.
- **With `RIG_CAPTURE_DIR`** it keeps numbered pictures of the journey, one video for each person and an `index.html` to open in that folder, and `outcome.json` goes there too. The folder must be new and outside the repository. Ticket codes and links are hidden in the pictures. `node tests/rig/support/capture-folder.mjs <folder>` checks a finished folder again.

**On Stellar Testnet.** This spends test XLM on a public ledger, so nothing starts it by accident. Start `npm run demo:testnet` in a terminal of its own, without `--real-wallet`, `--real-mail` or `RIG_PUBLIC_ORIGIN`. In a second terminal, with the same `RIG_PORT_OFFSET` if you set one, run

```sh
RIG_JUDGE_TESTNET_STEP0=1 RIG_JUDGE_MOST_DISTRIBUTION_XLM=10000 node tests/rig/judge-testnet/step0.mjs
RIG_JUDGE_TESTNET=1 RIG_CAPTURE_DIR=/path/to/a/new/folder npm run test:usdc:judge:testnet
```

The first command only reads. It asks Horizon, the Soroban RPC and your copy whether the journey can succeed now, sends and signs nothing, and ends with `STEP 0: GO` or `STEP 0: STOP` and the reasons. A GO counts for five minutes, and the second command takes its numbers from it. All looks at one copy with one set of wallets make at most 20 requests to Testnet, counted in its `.rig` folder: a whole look makes 11, or 12 when Horizon does not list the direct route from USDC to XLM. After a STOP that took 11 you can look once more with 9; if that one would need a tenth it stops. After 12 the command refuses. `RIG_JUDGE_MOST_DISTRIBUTION_XLM` is the most XLM that the copy's payout account may hold, and the command wants it, because nothing else bounds what the copy's own worker could pay. 10000 is what the public faucet gives, so for an account made that way it limits almost nothing. For a real bound, give the payout account a few XLM and name that number.

In the automated journey the host chooses **Open navigation** → **Swap** and buys test USDC. For the return swap the host presses **Switch tokens**, enters `5` and chooses **Swap USDC for XLM**. Then **Open navigation** → **Studio Projects** leads back to the list to create the event.

One command does all of it, the copy included: `npm run test:usdc:judge:testnet:whole`, with `RIG_JUDGE_TESTNET=1`, `RIG_JUDGE_MOST_DISTRIBUTION_XLM` and `RIG_CAPTURE_DIR` as above and with no copy running. It sets `RIG_JUDGE_TESTNET_STEP0` itself. It starts the copy, looks (once more after a STOP, a minute and a half later, when the 20 requests allow it), plays, checks every event's money against the ledger and stops the copy, whatever happened before. If the copy cannot be stopped it says so, names the command that stops it, and ends with 1. It plays once in a folder. Exit 0 means that all of it succeeded; 3 that it ended before the journey and the copy's database holds no payment job, so nothing was signed or sent; 2 that it started nothing; 1 anything else, and then something may have been sent. After a 0 the last line counts the money check's WARN lines, which are no failure and want a look, or says that it could not read their report. Before you make any wallet, `RIG_JUDGE_TESTNET_STEP0=1 node tests/rig/judge-testnet/step0.mjs --market` asks with three or four requests whether the public markets would give the journey what it needs. That is an estimate and no permission to start: exit 0 means enough, 1 that a price came and does not do or that nobody sells directly, 4 that at least one answer did not come or could not be read, 2 that nothing was asked. It refuses in a folder from which a look was made already. Those requests belong to the 20 of the journey that follows, so name their number, for example with `RIG_JUDGE_READS_BEFORE=4`.

- **Needs** both settings and a GO. Without `RIG_JUDGE_TESTNET=1`, without a new folder outside the repository or without a fresh GO it refuses before a browser opens. It also refuses a copy that is not on Testnet, that others can reach, that forwards mail or that does not offer USDC. It also refuses a copy whose payout account has changed since the look, whose database still holds unpaid payments, or that was stopped before.
- **Starts** only its browsers, which can find this machine, Horizon Testnet, the Soroban RPC and the faucet by name, and no other place. It is one run: nothing that spends is tried twice, and a second start is refused.
- **Spends**, as planned, in eight transactions, besides two requests to the public faucet: a USDC line for the organizer's wallet, a swap of exactly 100 XLM for test USDC on the **Swap** page and one of exactly 5 USDC back into XLM, a conversion into exactly 6 XLM for at most 12 USDC, the 6 XLM deposit, a USDC line for the guest's wallet, the gift of 3 XLM paid as USDC, and 3 XLM back to the organizer. The browsers can send the first six in this order and nothing else. It does not swap when the page promises less than 18.2 USDC for the 100 XLM. When the faucet's answer fails, the page is loaded once more and may ask once more. The plan leaves room for 19 transactions, four requests and 1.017 XLM in fees. The app needs at most 16 of them: the six of the browsers, and up to five each for the gift and the refund, because one that fails on the ledger costs its fee and is signed anew by the copy's worker. The money moves once at most, as long as Horizon reports each payment rightly.
- **Stops the copy** when the journey had begun and did not pass, or when you interrupt it, so that its worker pays nothing more, and lets nothing more leave the browsers from that moment. It wipes nothing. `.rig/judge-testnet-halted.json` lists the payments that the database still holds: they are made when you start the copy again.
- **Leaves** the pictures, the videos, `outcome.json` with each transaction's link and every account's balance before and after, and `index.html` in the folder; `.rig/judge-testnet-sent.jsonl`, what the browsers sent, each line written before it left; and the event and its transactions on your copy and on Testnet.

### Rehearse six people over two days

Use a separate, stopped copy with tmux installed and the clock at real time. The command refuses offset zero. The people and the days are simulated. It enables wallet gifts and usernames, preserves the database and adds earlier payments when the history is short. The story covers gifts, a decline, cancellation, thank-yous, drafts, two campaigns including **Run it again**, and a return the next day.

```sh
RIG_PORT_OFFSET=4000 node scripts/rehearsal/six-people.mjs --no-wait
RIG_PORT_OFFSET=4000 node scripts/rehearsal/six-people.mjs --browser --no-wait
RIG_PORT_OFFSET=4000 RIG_STUDIO_USDC_FUNDING=1 node scripts/rehearsal/six-people.mjs --campaign-a usdc --no-wait
```

The third pays for the first campaign from USDC. Add `--browser` for the browser version. It converts USDC into exactly the XLM due, waits about 15 seconds for the server's next look at the ledger and makes the ordinary payment. The USDC choice requires `RIG_STUDIO_USDC_FUNDING=1` before launch.

Choose one. The first uses API requests. The second uses six browser profiles. To isolate a stage, add `--only 1`, `--only 3` or `--only 4`. Without `--no-wait`, the full rehearsal requires a separate observer. It waits up to 30 minutes per stage for `observer/<stage>.ok` in the run directory. A refusal ends the run.

Read `.rig/six-people/<run>/stages.json` for expected and observed actions, the ledger check per stage, uncredited payments, ledger requests and waits. **Read each money result even if the script finishes.** It records the check's outcome. The separate observer gives the verdict on the stage. Keep the entire directory private, including profiles and failure pictures.

On normal completion the script stops the rig and removes the profiles. An interrupted or failed stage can leave the rig running for inspection. Use `RIG_PORT_OFFSET=4000 npm run rig:down` then. The script tries to restore the clock on exit. If it reports a clock problem, use `RIG_PORT_OFFSET=4000 npm run rig:clock -- reset`.

### Run against Stellar Testnet with disposable wallets

Stop the simulation. Both modes use the same browser address, so a fresh browser profile is the cleanest start for each. Use only disposable Testnet keys. Create the file once per clone. Skip creation if you already have it. Creating it needs the network, because it asks Horizon for the newest ledger: offline it ends with `wallets create failed: fetch failed`.

```sh
npm run wallets -- create
npm run wallets -- fund
npm run wallets -- balances
npm run doctor -- --mode testnet --online
npm run demo:testnet
```

The wallet file supplies the distribution and web-auth keys. Friendbot funds the host, distribution account and guest A. Leave guest B unfunded. When you click through yourself the host is the browser's disposable wallet. The journeys of `npm run demo:verify:testnet` use the host from the file. The [USDC journey](#record-the-usdc-journey) starts with a fresh browser wallet. Both modes capture mail locally. Real time applies to Testnet.

**Pay an event from USDC.** `npm run demo:testnet` offers it to the throwaway wallet in this computer's own browser. Open the **Studio** address the launcher prints. After sign-in, choose **Open navigation** → [**Swap**](#swap) and buy test USDC with test XLM, then follow [Fund an event from USDC](#fund-an-event-from-usdc). It stays off with `--real-wallet` or `RIG_PUBLIC_ORIGIN`. The journeys of `npm run demo:verify:testnet` pay in XLM. `RIG_STUDIO_USDC_FUNDING=1 npm run demo:verify:testnet` runs them on a copy that offers both. A journey that pays from USDC on Testnet is a [command of its own](#record-the-usdc-journey).

Stop the interactive run with Ctrl-C. Run `npm run demo:verify:testnet`. The online checks must pass and guest B must have no account. The reminder and Standard expiry take real time. Only the simulator waits out the expiry of the gift from Create using its clock. For a repeat after guest B has been paid, run `npm run wallets -- rotate-guest-b` and repeat the online doctor. If `testnet-reset` fails, stop using that disposable set and follow the doctor's recreation instructions.

Check `test-results/rig-testnet.json`, `rig-testnet-standard.json`, `rig-testnet-front-door.json` and `ledger-check.json` in the same directory. To request sanitised repository copies, use `RIG_PUBLISH_EVIDENCE=1 npm run demo:verify:testnet` or `npm run evidence:publish -- test-results/rig-testnet.json`. Review every copy before sharing. The [evidence index](evidence/README.md) lists the committed records.

### Run it for real: your wallet, your inbox

This optional path is for a human using a disposable **Testnet** account in a wallet extension. Keep the normal demo on local mail. Before running, check whether a relay was configured. `npm run demo:real` automatically enables a saved relay.

1. Prepare the [Testnet wallets](#run-against-stellar-testnet-with-disposable-wallets). Then set up a wallet of your own. We recommend [Varial](https://varialwallet.com) (formerly Freighter):
   - Install the browser extension and create a new wallet that you use for nothing else. Never put real money into it.
   - Open **Settings**, then **Network**. Under **Current Network** choose **Test Net**.
   - If the account does not exist on Testnet yet, Varial offers **Fund with Friendbot**. That is free test XLM. [Stellar Lab](https://lab.stellar.org/account/create) can fund it too.

   Stellar describes [the same steps](https://developers.stellar.org/docs/build/guides/freighter/connect-testnet). Two other wallets have [limits here](known-limits.md#which-wallets-can-sign-in): xBull's extension is not there at the demo's address, and LOBSTR is not offered.
2. Run `npm run demo:real`. Open the printed Studio address for **Projects** and connect. For shifted ports use the inbox address from the launcher, as the guest checklist can show the default port. Approve sign-in, review the Volunteer Night shortcut, create the event, approve its 6 XLM deposit and activate it.
3. Follow the guest prompts. Type `g` and press Enter to use disposable guests, or start with `npm run demo:real -- --auto-guests`. When forwarding mail, the second guest's redemption is left to the person reading it.
4. Ctrl-C stops the rig and writes `test-results/rig-real.json`.

`npm run mail:setup` configures an optional Resend relay with an allowlist in `.rig/mail-relay.json`. Only the mail process needs the relay credentials. On Testnet, `--real-mail` requests forwarding to approved addresses. Leave this unconfigured for judging. The local inbox is enough.

### Stop and reset

- Ctrl-C stops the foreground demo. `npm run rig:down` stops recorded rig processes on this offset across modes. Use `npm run rig:down -- --mode sim` for just the simulation. PostgreSQL remains up unless you add `--db`. Stop only a container you started. The stopped container and its volume with the simulation's database stay, and no command of ours removes them. When you no longer need this copy's simulation, run `npm run rig:down -- --db`, then `docker rm novagift-orbit-db-3000` and `docker volume rm novagift-orbit-pgdata-3000`, with your own `RIG_PORT_OFFSET` in place of 3000. Without an offset the names end at `db` and `pgdata`: an older copy on the same machine may be using those. The simulation and Testnet mode of a copy share this container and volume, so removing them also deletes the copy's Testnet database, with its record of any deposit that was not taken back. `rig:down` stops only what it can prove to be this copy's own. It names anything else with the reason, leaves it running and ends with exit code 1. If that is your demo, stop it with Ctrl-C in its own terminal and run the command again. See [the limits of stopping and resetting](known-limits.md#stopping-resetting-and-starting-a-copy).
- `npm run rig:clock -- show` prints business time. Changes such as `npm run rig:clock -- +2h` accumulate. `npm run rig:clock -- reset` clears the offset. This clock is for simulation only.
- **Destructive** — `npm run rig:reset -- --yes` wipes the stopped simulation's database, captured mail, clock offset and paired ledger. It keeps the settings. Use it only for a disposable copy, for instance if the doctor reports missing ledger data. A local reset cannot undo a Testnet transaction. The reset looks first and refuses, with nothing wiped, while the demo runs, while Docker gives no answer, and when the database or a file is not provably this copy's own (another checkout's, from an older version, or behind a link). Then it drops the database and removes the files. If a file cannot be removed, it names that file and ends with an error: the rest is wiped already. Move that file elsewhere before the next start.

## Run it in Docker

This separate stack runs the app processes in containers. Install the npm dependencies on the host as in [Start it](#start-it). Keep the same stack settings for all its commands.

```sh
npm run docker:up -- --sim
npm run doctor -- --docker
npm run docker:clock -- +2h
npm run docker:clock -- reset
npm run docker:ledger
npm run docker:down
```

Wait for `NovaGift is up in Docker`. The printed addresses include **Welcome** (`http://localhost:5182/welcome`), **Studio** (`http://localhost:5182/studio/projects`) and **Mail inbox** (`http://localhost:5183/`) at the default ports. Use `localhost` for this stack. For Testnet use `npm run docker:up` without `--sim` and `npm run doctor -- --docker --online`. Only a simulated stack uses the test clock.

| Setting | Default | With `--test` |
| --- | --- | --- |
| `COMPOSE_PROJECT_NAME` | `novagift` | `novagift-orbit` |
| `NOVAGIFT_IMAGE` | `novagift-dev:local` | `novagift-dev:orbit` |
| `NOVAGIFT_ENV_FILE` | `.env.docker` | `.rig/docker/novagift-orbit/stack.env` |
| `NOVAGIFT_WEB_PORT` | 5182 | 5282 |
| `NOVAGIFT_API_PORT` | 4100 | 4200 |
| `NOVAGIFT_MAIL_PORT` | 5183 | 5283 |
| `NOVAGIFT_SIM_PORT` | 5184 | 5284 |

`npm run docker:up -- --sim --test` starts the separate test stack by hand. Do not keep anything in it: `npm run docker:verify` uses the same stack and removes its volumes. Include `--test` on later commands, for example `npm run doctor -- --docker --test`, `npm run docker:clock -- --test show`, `npm run docker:ledger -- --test` and `npm run docker:down -- --test`. Normal shutdown preserves volumes. Adding `--volumes` erases them.

Startup prepares the settings file, builds or reuses the image and waits for health checks. Use `--rebuild` on startup to force a build. The API deploys migrations. The worker, scheduler, inbox and simulator share the API's network. The web service runs Vite. The nginx gateway proxies `/api`, `/auth` and `/hooks` to the API. Host ports bind to loopback.

**Reserve the test stack for verification.** `npm run docker:verify` uses the test project and removes its containers and volumes on cleanup. It runs the three simulated journeys with service restarts, checks rate-limit errors, the simulator issuer and request logs, then runs the balance check inside the API container. Look for `docker:verify passed every journey`.

## What is real on Stellar, and what is simulated

| | Local simulation | Testnet |
| --- | --- | --- |
| Ledger | Local Horizon checks signatures, sequence numbers, time bounds and balances. Signed envelopes and hashes stay local. | Public Testnet Horizon and public transactions. |
| Accounts | Simulated Friendbot funds a new test account with 10,000 XLM. In `npm run demo` it also holds 250 simulated USDC. | Public Testnet Friendbot. |
| Gifts | The service records deposits, reserves gifts and queues payouts in PostgreSQL. | Same accounting, with Testnet payments. |
| Time | Movable business deadlines. The ledger still has its own clock. | Real time. |
| Mail | Local capture. | Local capture unless a relay is explicitly configured and used. |
| Reference prices | Fixed simulated reference prices match the [default market](#other-assets). | Reflector when available. USDC can show a labelled peg. Missing prices can be unavailable. |

The operator controls one shared distribution account. Event balances in PostgreSQL limit what each event can spend. The [Soroban preview](../contracts/README.md) holds none of these gifts.

### Database migrations

There are 21 migration directories under [prisma/migrations](../prisma/migrations). The rig and Docker API run `prisma migrate deploy` at startup. Apply migrations in order. Schema generation alone omits database safeguards such as the reservation indexes and trigger.

 - `20260128142917_init_pg`
 - `20261219170000_event_funding`
 - `20261219190000_standard_projects`
 - `20261220010000_shared_replay_keys`
 - `20261220120000_ticket_events`
 - `20261220180000_ticket_door`
 - `20261221000000_ticket_exported_at`
 - `20261222190000_pass_wallet`
 - `20261222200000_pass_style`
 - `20261222231000_gift_thank_you`
 - `20261223003000_gift_reply_key`
 - `20261223004000_unique_payout_hash`
 - `20261224100000_bound_gift`
 - `20261224110000_event_deposit_attempt`
 - `20261224111000_event_deposit_attempt_slot_cursor`
 - `20261224120000_studio_usdc_funding`
 - `20261224130000_verified_names`
 - `20261224131000_verified_names_reserved`
 - `20261224140000_project_starts_from`
 - `20261224150000_event_thank_you`
 - `20261227210000_pass_nft`

## Other assets

All project balances and refunds are in XLM. A fresh simulator quotes 0.25 USDC per XLM. Its fixed USD references are 0.25 for XLM and 1 for USDC. A walkthrough or test can change the market without changing those references.

### Receive as USDC

The standalone API defaults to XLM only. The rig and Docker enable `USDC_PAYOUTS` by default. Use `RIG_USDC_PAYOUTS=0` in the simulated rig to disable guest conversion independently of funding. For a ticket, saved spot or ordinary email gift, the wallet needs an authorised trustline for the right USDC issuer, a USDC line. In `npm run demo` every new throwaway wallet in a browser on this computer has one. XLM starts selected. The USDC option shows an estimate and a minimum. A strict-send path payment spends the gift's XLM. If conversion fails, the worker can fall back to XLM. A new account needs XLM first. Wallet gifts pay XLM only.

**A wallet that cannot hold USDC yet.** The claim page says that the wallet could receive USDC after adding a trustline. Under it, **Let this wallet hold USDC** appears only while the address is the one that **Use my connected wallet** filled in. With a typed, pasted or changed address there is only the sentence. One press and one signature make a small change to the wallet's own account. Stellar locks 0.5 XLM of its balance as a reserve, and the network fee is at most 0.0001 XLM. The step names its ledger, the local simulation or Stellar Testnet. It claims nothing. Afterwards the page asks for a quote again and leaves XLM selected. If Stellar's answer is unclear, the page looks for the change and does not send it again.

Where a guest meets the button:

- **Stellar Testnet.** With any new wallet.
- **`npm run demo`.** Normally not, because each new throwaway wallet already has a USDC line. `RIG_STUDIO_USDC_DEMO=0 npm run demo` starts a copy whose new wallets have none. The host then has no USDC either and pays in XLM. We have not walked that copy by hand.
- **Docker simulation.** Not at all. The page shows only the sentence, because that build is set to Circle's USDC and not to the simulator's.

**The receipt** says **3 XLM delivered as … USDC**, the least that was promised, where it was sent and the transaction hash. On Testnet it also says that this is test money. When the gift went to the connected wallet it adds what that wallet holds now, followed by **(simulated)** or **on Stellar Testnet**. **View on Stellar Expert** appears on Testnet only.

The [earlier USDC run](evidence/studio-testnet-usdc.json) records Testnet payouts. The picture shows the default conversion on an earlier version in the local simulation. Today the receipt says **Paid: 0.75 USDC** and the button is **Create a gift of your own**.

<img src="screenshots/guest-receipt-usdc-phone.png" width="200" alt="Phone receipt for a 3 XLM ticket delivered as 0.75 simulated USDC">

### Fund an event from USDC

**On in `npm run demo` and `npm run demo:testnet`.** The owner of a QR event with money still due can pay it from USDC. Create and Standard Gift still take XLM. Where the USDC comes from:

- **Simulation.** Every new throwaway wallet in a browser on this computer starts with 250 simulated USDC. An account that already exists is not topped up. 1 XLM costs 0.25 USDC.
- **Stellar Testnet.** Choose **Open navigation** → **Swap** and buy test USDC with test XLM. The price is what the public test market asks at that moment. Without an offer there is no quote. Only the throwaway wallet in this computer's own browser can pay this way, so it stays off with `--real-wallet` or `RIG_PUBLIC_ORIGIN`.

**Two prices on Testnet.** **Swap** takes its price from Soroswap's pools. Paying an event from USDC and [receiving a gift as USDC](#receive-as-usdc) take theirs from the ledger's own market, which is its order book and its liquidity pools. These are separate markets, so the same coin can have two very different prices, and the quote on the funding card says so. The USDC that **Swap** gives for 6 XLM may not be enough to pay for a 6 XLM event.

1. Create [Volunteer Night](#walk-through-volunteer-night-by-hand) and stop before funding. Under **Pay from** choose **USDC on Stellar**, then **Get a USDC quote**. You need enough XLM for both fees before you can get a quote. In the simulation the estimate for 6 XLM is 1.5 USDC. Check the maximum spend, expiry and both XLM fees. The quote holds 90 seconds. If it expires, choose **Get a new quote**.
2. Choose **Convert in my wallet**. The first transaction buys exactly the XLM due in your own wallet, up to the quoted maximum. The event is still unpaid. **Finish later** leaves the XLM with you. Use **Resume funding** to return.
3. Choose **Fund event** and check what is due now. This separate XLM deposit carries the event memo. Wait for verification before activating. After an interruption choose **Check again** when offered. Converting again spends more USDC.

**What the funding card shows.** A line names the event's wallet and what it holds in XLM and USDC, followed by **(simulated)** or **on Stellar Testnet**. It is read when the card opens, at once and again six seconds after each confirmed conversion, deposit or refund, and when you press **Refresh** or come back to the tab. A wallet without a line for the right USDC reads **no USDC line for the USDC NovaGift accepts**. On Testnet **Get test USDC** then leads to **Swap**. With the throwaway wallet the card says that no wallet window opens.

**Paid from USDC.** Once the deposit is confirmed, the card keeps a record for the owner: the USDC spent, the XLM bought and deposited, the time and both transactions. It is still there after a reload and after the event has ended. It lists the latest five such payments of the event. On Testnet the transactions link to Stellar Expert.

The throwaway wallet signs both transactions without asking. In the simulation `RIG_DEV_WALLET_PROMPT=1 npm run demo` makes it ask.

**If you decline in the wallet,** nothing is sent. To convert after all, press **Ask my wallet again** in the same tab before the time limit: it is the same transaction, so it can happen only once. If you declined the deposit after a conversion, press **Fund event** again. If you declined a direct payment in XLM, press **Fund with wallet** again. A box about an earlier payment can appear, also on a new event of the same wallet, and USDC is not offered while it stands. Wait until about ten seconds after the time limit in the box, which is at most two minutes after the payment was prepared. Then press **Check again**. The box goes once a later ledger shows that the payment was never made. If it is still there, wait 15 seconds and press again.

**Guided walkthrough.** `npm run demo:usdc` is the same journey with a wallet that asks before each transaction and a market of **0.20 USDC per XLM**, where 6 XLM are estimated at 1.2 USDC. Its new wallets hold 250 simulated USDC as well. Use a fresh disposable offset, tmux, Linux `ss`, readable process information and the local `postgres:16-alpine` image. Open the printed Projects address in a fresh private browser window. The second command stops it.

```sh
RIG_PORT_OFFSET=3000 npm run demo:usdc
RIG_PORT_OFFSET=3000 npm run rig:down -- --mode sim
```

**Settings.** Besides the two demo commands, `npm run demo:usdc` and the `npm run test:usdc` suites switch funding from USDC on, whatever the shell says. Every other start leaves it off. `RIG_STUDIO_USDC_FUNDING=1` switches it on for `npm run rig:up`, `npm run demo:verify` and `npm run demo:verify:testnet`, without the 250 USDC. `RIG_STUDIO_USDC_FUNDING=0` switches it off everywhere except in `npm run demo:usdc` and those suites. `STUDIO_USDC_QUOTE_SECONDS` accepts 10 to 300 seconds. It defaults to 90 in `npm run demo`, the walkthrough and on Testnet, and to 30 elsewhere. `STUDIO_USDC_TOLERANCE_BPS` accepts 0 to 10000 basis points and defaults to 50. See [conversion requests and recovery](api.md#funding-a-qr-event-from-usdc).

**Offset checks.** `npm run demo:usdc` and `npm run test:usdc` refuse an unset or zero offset and one they cannot prove free or owned by this checkout. If the database container or volume lacks the checkout label, or an older simulated ledger has a different issuer, choose an unused offset. Keep the walkthrough separate from the judging copy. See [the walkthrough prerequisites](../scripts/optc/README.md#hands-on-walkthrough).

**Browser checks.** Choose a separate disposable offset for the suite. Replace `3000` in both examples if you used it for the walkthrough. `RIG_PORT_OFFSET=3000 npm run test:usdc -- --claim` checks ownership only. The [full command](#run-the-checks) resets the copy for each spec. Exit 2 means refusal before starting. Success requires every journey and its money check to pass, a final wipe and exit 0. The default report is `test-results/usdc/runs.json`.

### Swap

The Testnet rig and Docker Testnet stack set `VITE_SOROSWAP_SWAP=true`. Choose **Open navigation** → **Swap** (`/swap`) for XLM, Circle Testnet USDC and XTAR through Soroswap. The connected wallet signs. The page needs a Soroban RPC. With the flag off, as in simulation, the route is absent.

1. A wallet that has never held the token it buys needs a line for it first. Choose **Add USDC to my wallet**. This is a transaction of its own, and Stellar keeps 0.5 XLM of the balance in reserve.
2. Enter an amount. The page shows what you receive, about, and the **Guaranteed minimum**, with 1% slippage allowed. Your wallet also pays a network fee in XLM, at most 0.5 XLM. Press **Swap XLM for USDC**. Before your wallet is asked, the page compares the finished transaction with what it shows: one call of the configured Soroswap router with this amount, minimum, route, receiver and time limit, and permission for one transfer of exactly this amount. If anything differs, or the fee is higher, your wallet is not asked. From then until the outcome is known the page keeps the amount and the guaranteed minimum of that swap, whatever the price does meanwhile. Once your wallet has signed, a reload of the same tab keeps them too, if the browser could store them. Beside the receipt or a failure, **Quote for a new swap** marks the newest quote.
3. The receipt names what was swapped, the transaction and a link to Stellar Expert. After buying USDC, choose **Back to Projects**, then the event's row if you have already made it.

**When the outcome is not known.** If Stellar's answer is lost, the page says **It is not known yet whether this transaction went through.** It shows the transaction with its link and sends nothing again. It looks for the answer every 10 seconds while it is open, and **Check again** looks at once. Until Stellar has answered or the transaction's time limit of three minutes has passed, nothing more can be swapped or added there. Then it shows the receipt, or that the transaction was refused, or that it can no longer go through. See [the limits of the Swap page](known-limits.md#the-swap-page).

## The private thank-you and the notifications bell

A personal gift means one Standard project with exactly one recipient, including a gift from **Create** (`/create`). After the recipient collects and the full payment is confirmed, they can send one private thank-you. A guest at an event can send one too, to the host, for each paid ticket, whether they scanned it or came from a saved spot. A Standard project with several recipients has no reply.

**As the recipient**, press **Send a thank-you**. Pick a prepared note or write up to 240 characters. The first saved note stands. A retry cannot replace it or create another reply.

- For a personal email gift, the collection response gives the browser a private reply key. After confirmation a reload with that proof reads **You collected this gift**. Use the same profile, origin and link. Browser storage lets the page find the key again. Clearing that key can cost you the reply. The emailed link alone cannot send or read a thank-you. Send before the gift's expiry.
- For a ticket or saved spot, the browser gets a private reply key when you collect. Once payment is confirmed, choose **Send a thank-you** or **Skip** on the receipt. Return with the same browser, origin and ticket code or saved-spot link used to collect. Without the saved proof there is no offer. The event end does not close replies. **Skip** makes no server request and hides the offer on later visits in that browser.
- For a wallet gift, sign in with the recipient wallet on the same network. You can reply on another device and after expiry if you collected in time. The recipient's status response gives the time of a saved reply and leaves out the text.

**As sender or host**, sign in with the wallet that sent the gift. Open the bell’s alert to read the note and mark it read. Choose **All thank-yous** in the bell or **Activity** → **Thank-yous** for replies, newest first, ten at a time. **Show more** loads the next page. For a personal gift, **View gift** opens its project. Once opened, the reply is available there in that tab until reload. A wallet gift’s sender can also read it in the invitation record.

A guest’s reply shows the event and ticket number. For an emailed ticket it can show the invitation address, which can differ from the saved-spot address. Anyone can forward a ticket, so the host cannot infer who wrote the note. **View event** opens the project. Its page does not list replies.

The bell reads `GET /api/notifications`. It shows up to five recent items and says how many more are unread. The badge stops at **9+**. **Mark all read** clears the unread count. It normally checks every four seconds in the focused tab and every 30 seconds elsewhere. A failed check slows the next read. A rate-limit response can extend the wait across reloads. The default sign-in lasts 15 minutes (`JWT_EXPIRES_IN=900s`). Sign in again when asked.

The database stores the reply as text in `GiftThankYou`, or in `EventThankYou` for an event. Saving it and creating its notification happen together. Access to the database itself can reveal private notes. See [operating precautions](#before-any-public-demonstration).

## Known limitations

Read the [complete list of known limits and what to do](known-limits.md). Before the first payment, keep these in mind.

- <a name="trying-the-demo"></a>The [demo wallet](known-limits.md#trying-the-demo) signs automatically. Mail goes to the shared local inbox. Use a separate browser profile per person.
- <a name="choosing-a-recipient-and-sending"></a>Anyone with an ordinary email link or pool ticket can choose the receiving wallet. Check [who can collect](known-limits.md#receiving).
- Use a disposable single-signer wallet. [Signer checks](known-limits.md#usernames-and-contacts) can be skipped or cached.
- **Gift emailed** can mean queued. Check the payment hash if a receipt arrives twice or never comes.
- <a name="choosing-a-design-or-reading-a-reply"></a>Check the [design](known-limits.md#aura-points-and-designs) before sending. Keep the original link and browser to [reply](known-limits.md#thanking-the-sender-or-host).
- A deposit can succeed even if [sending](known-limits.md#sending) fails. Check **Projects** and **Payouts** before replacing a gift.
- <a name="checking-payments-and-refunds"></a>Never pay manually while wallet approval is pending or delete a project while money is in transit. Follow [payment recovery](#funding-and-checking-a-payment).
- <a name="running-events-and-retrieving-links"></a>The host sees [saved-spot](known-limits.md#saved-spots) addresses. Choose **End event** before taking money back. Spots can still hold funds. For a late deposit use **Look for a missing payment**.

## Sharing a network

Limits are per API process and reset on restart. A venue can share a single client address, so whoever has opened a ticket is counted by that ticket when reading and claiming it, and 1,000 guests behind one address do not use up each other's allowance there. Payout options and thank-yous also have an allowance for the whole address. The signed ticket proof from opening a ticket carries this. It only assigns an allowance and never replaces the ticket. Limits below can overlap.

| Action | Allowance |
| --- | --- |
| General API requests, including the bell | 100 per minute per address, raised to 1,000 with a rig mode in development or test |
| Signed-in project, funding, saved-spot, payout and received-gift reads | 100 per minute per address and per wallet |
| Project and event creation together | 10 per minute per address |
| Ticket generation and draft deletion | Separate limits of 20 per minute per address |
| Deposit scan or pre-deletion ledger check | One every 15 seconds per project |
| Public settings | 3,000 per minute per address |
| Opening a ticket | 3,000 per minute per address |
| Wrong ticket codes, and requests to claim, save a spot or see payout options with a code but without ticket proof | 100 per minute per address together, raised to 1,000 like the general limit |
| Payout options without ticket proof | 30 per minute per address |
| Payout options for a saved spot | 30 per minute per link, within the 600 per network below |
| Save My Spot with proof | Five per five minutes per ticket and 10,000 per address |
| Save My Spot without proof | 10 per minute per address and five per five minutes per ticket |
| Ticket reads with proof | 30 per minute per ticket, 60,000 per address and per project |
| Ticket payout options with proof | 600 per minute per network, 800 per project and 30 per ticket |
| Claim with proof | 20,000 per five minutes per address and per project |
| Direct ticket claim without proof | 60 per five minutes per network |
| Same ticket across both claim paths | 10 per five minutes per network |
| Claim Pass status and redemption | 30 status requests and 10 redemption attempts per five minutes per link from one address, 60,000 and 20,000 per address |
| Claim Pass links that do not exist | 100 per minute per address, raised to 1,000 like the general limit |
| Guest thank-yous with valid event reply proof | 10 per minute per claim and 600 per minute per address |
| Sign-in verification with usernames enabled | 10 per minute per wallet |
| Username lookup, including contact saves and recipient additions with a name to resolve | 30 per minute per session and per wallet |
| Explicit contact checks with usernames enabled | 10 per hour per wallet |
| Username reservations | Five attempts per hour per wallet |

Wait for the displayed retry time. A request limit is separate from the database checks that prevent reusing a sign-in challenge or duplicating a project on retry.

## Before any public demonstration

**Keep the rig private.** Review the [conditions for a public network](known-limits.md#a-public-network). The simulator, test wallets, movable clock and captured inbox are demonstration facilities. Anyone with the inbox can see ordinary claim links. Use test addresses. Protect the local settings, database, simulated ledger, browser profiles, test results and logs. Never publish claim links, ticket codes, keys or private messages. Keep signed transactions private, including all pending ones. The [archive](evidence/archive/2026-12-28/README.md) preserves signed envelopes only for completed, public Testnet transactions.

**Use a gateway.** Keep the direct API port, `/metrics`, `/health`, `/api/health`, worker and scheduler ports, database, mail, simulator and development services off the public network. The metrics endpoint is rate limited and has no sign-in check. It exposes process and service measurements. Restrict monitoring to operators. The Docker gateway forwards `/api`, `/auth` and `/hooks`, so restrict administrative and health paths explicitly before exposing it.

The rig sets `LISTEN_HOST=127.0.0.1` for the API and worker. An unset or empty value allows all interfaces. Where `/proc` is available the launcher checks the listeners and stops its processes on unexpected exposure. Without it the launcher warns and continues. `RIG_PUBLIC_ORIGIN` allows the web app to listen publicly. `TRUST_PROXY` defaults to ignoring forwarded addresses. The phone configuration and Docker trust one proxy hop. Restrict direct access to the API and configure only proxies you control. A blanket `true` is refused.

**Know who can read what.** Wallets listed in `ADMIN_WALLETS` can manage other owners' projects. Project records include recipient details, wallet addresses, ticket codes, gift metadata including the sender's message and signature, wallet gift usernames, saved-spot email addresses and payout records. Administrators can also see contacts with no owner on their network. Other owners' personal contact lists remain separate. The administrator role alone grants no access to another wallet's notifications, private thank-you text or sender-only wallet invitation records. A database operator can read stored text and pending or failed email bodies, including links. Delivery removes the body and link from the outbox job. Captured mail is a separate copy.

**Protect the funds.** Run one payout worker per distribution account. Keep enough operator XLM for the reserve and fees. They share the account with the hosts' funds. A database balance alone cannot establish what landed on Stellar.

**Never serve an old database backup while money is outstanding.** The app can pay again, miss a claim or return the wrong amount. Startup deploys migrations without reconciling old records to the chain. Keep the API, worker and scheduler stopped. Run `npm run ledger:check` or `npm run ledger:check:testnet` against the relevant database and ledger. Resolve every discrepancy before resuming. The check is read-only. It shows payments that landed after the backup, but not a claim, cancellation, saved spot or refund request that was accepted after it and never paid. Read the WARN lines too, because a deposit missing from the database is only a warning and the check still ends in PASS. Compare with the hosts' and guests' records before resuming. This advice is for Testnet. In simulation start with a new database, because `npm run rig:down` also stops the ledger that the check reads.

## How the local rig fits together

| Process | Default port | Entry point |
| --- | --- | --- |
| Web | 25173 | Vite, proxying `/api`, `/auth` and `/hooks` |
| API | 24000 | `server/src/server.ts` |
| Payout and mail worker | 24002 | `server/src/jobs/outbox.ts` |
| Reminder and receipt scheduler | 24003 | `server/src/jobs/scheduler.ts` |
| Local mail inbox | 24025 | `scripts/rig/mail-sink.mjs` |
| Simulated Horizon | 24080 | `scripts/rig/sim-horizon.mjs` |
| PostgreSQL 16 | 25432 | `novagift-orbit-db` with volume `novagift-orbit-pgdata` |

In simulation `scripts/rig/with-sim-usdc.mjs` reads the simulator's issuer before launching the API, worker and scheduler. Logs are under `.rig/logs/<mode>/` or `.rig/logs/<mode>-<offset>/`. Use the [checklist](../AGENTS.md#when-something-fails) for startup and browser failures.
