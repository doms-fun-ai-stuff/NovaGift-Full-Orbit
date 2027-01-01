# NovaGift Studio

[![Our own checks on GitHub](../../actions/workflows/studio.yml/badge.svg)](../../actions/workflows/studio.yml)

**Give your guests a Stellar gift, even if they leave the event before setting up a wallet.**

A volunteer coordinator can fund 40 gifts of 3 XLM with one 120 XLM deposit before knowing any guest's wallet address. (An example, not a customer.) The host hands out QR tickets or emails invitations. A guest who has a wallet claims the gift now. A guest who has none chooses **Save My Spot**, leaves an email address and collects later, before the deadline, unless the host releases the spot. After the event the host can take back what is neither collected nor held.

**Who holds the money.** The operator of the app holds deposits in one account until payout or refund. No smart contract holds them. This entry runs on **Stellar Testnet or a local simulation** only. The coins have no real value. Use only disposable wallets and test addresses. It is not ready for real use: see [what a public network would need](docs/known-limits.md#a-public-network).

[Run the demo](#how-to-run) · [Try the saved gift](#what-to-try-first) · [See what is new since 14 December](#what-was-built-during-the-hackathon) · [Inspect the Testnet record](docs/evidence/TESTNET-RUNS-2026-12-30.md#run-18-two-events-and-a-gift-list-at-the-same-time-then-ten-guests-who-press-at-the-same-moment-with-the-version-of-midday)

In automated run 18 on Stellar Testnet, two guests saved spots at an event with four gifts of 3 XLM each. The host released one spot, ended the event and took back 6 XLM. Fifty-five seconds later, the other guest’s 3 XLM payment opened their Stellar account. The app recorded the reservations. Stellar recorded the payments. [That was an earlier version. This one ran on Testnet once, on 31 December.](#proof-on-stellar-testnet)

<p>
  <img src="docs/screenshots/studio-final.png" width="450" alt="The host's page of an event: 6 XLM for two gifts of 3 XLM, both opened">
  <img src="docs/screenshots/guest-ticket-phone.png" width="162" alt="A guest's ticket in a phone-sized browser window with the choice to claim 3 XLM or Save My Spot without a wallet">
  <img src="docs/screenshots/guest-receipt-usdc-phone.png" width="135" alt="A guest's receipt: 3 XLM delivered as 0.75 USDC, on the local simulation">
</p>

*The host's page, a guest's ticket and a guest's receipt, all on the local simulation. The host's page was pictured with this version, the two guest pages with an earlier one. Some words on those two have changed since.*

[Stellar Builder Day İzmir](https://risein.com/blog/stellar-builder-day-izmir-bringing-stellar-to-local-developers) collected wallet addresses. [Meridian](https://stellar.org/blog/ecosystem/building-meridian-pay-smart-wallet-on-stellar) started with registration emails. Neither used NovaGift. We designed it for volunteer coordinators who want to fund gifts before they have either list. We have no documented trial with an organizer yet.

**Save My Spot** existed before the hackathon. Since 14 December, each saved spot ties one ticket to its share of a [verified deposit](docs/BEFORE-AND-AFTER.md#a-saved-spot-then-and-now). Even after the host ends the event, that money stays reserved until collection, release or expiry.

## How it uses Stellar

- **Payments with a memo** tie each deposit to its event, pay the gifts in XLM and send the rest back. A payout can open the guest's account.
- **Path payments** turn USDC into exactly the XLM that is due, for at most the amount the host approved, and deliver a guest's gift as USDC with a minimum that the guest saw.
- **Soroswap on Soroban** swaps XLM and USDC on the Swap page, on Testnet.
- **A Soroban contract of our own** issues the [keepsake NFT](contracts/novapass-keepsake/README.md). It is written in Rust on OpenZeppelin's Stellar library and never holds gift money.
- **After a crash** the payout worker looks for the signed payment on the ledger before it signs another ([the code and its tests](#where-to-look-in-the-code)).

## How to run

<a id="quick-start"></a>

**What you need.** Git, `ps`, Node 20.19 or newer, npm and a running Docker engine on Linux, WSL2 or a Mac. On Windows use WSL2. On a Mac stop with Ctrl-C. `nvm use` selects the pinned version. If that version is missing, run `nvm install` first. Docker runs the PostgreSQL database. Everything else runs directly on your computer. The first setup needs internet access, and the browser must not be offline, even for the simulation ([why](docs/known-limits.md#trying-the-demo)). You do not have to set any environment variable. The launcher writes its own private settings.

**Once per clone.**

```sh
npm ci --ignore-scripts --no-audit --no-fund
npx prisma generate
```

### The one command, for the simulation

```sh
npm run demo
```

<details>
<summary>Platform checks</summary>

- **Linux and WSL2:** where we run it, with Node 20. On 29 December the start, the first walk and the frontend and server tests also passed on Node 22, 24 and 26, on GitHub's machines ([what was run](.github/workflows/node.yml)).
- **Mac:** tried on 29 December on two that GitHub lends ([what was run](.github/workflows/mac.yml)). With an Intel processor, the installation, the start, one Ctrl-C and `demo:verify` in WebKit, the engine of Safari, passed. With an Apple processor, the installation, the build and the frontend tests passed. We did not start the demo there, because Docker is not available on that machine. On a Mac the start warns that it cannot check which network addresses the services listen on. Stop it with Ctrl-C. `npm run rig:down` cannot tell which processes are its own on a Mac. `npm run demo:usdc` and `npm run test:usdc:judge`, named further down, need Linux or WSL2. Make the same walk by hand, as described below.
- **Windows itself:** it says so and does not start. Use a WSL2 shell.

On 29 December [installing the packages](docs/evidence/clean-install-2026-12-29.md) took 14 seconds on our computer and 24 seconds on GitHub's.

</details>

The launcher checks this computer first and stops if a check fails. `npm run doctor` lists every check. On a fresh clone, warnings about missing settings, the PostgreSQL image or Playwright's Chromium are expected. Fix every FAIL before you start again. The first start also downloads the `postgres:16-alpine` image if you do not have it.

**It worked when** the terminal says `NovaGift Studio rig is up (sim mode)`. Leave the terminal open. Its list of addresses soon scrolls away as it prints each request. The ledger and mail now run on this computer. As the host, open `http://127.0.0.1:25173/studio/projects` in a fresh browser profile. The local inbox is at `http://127.0.0.1:24025/`. For busy ports see [offsets](docs/RUNNING.md#start-it). These addresses assume offset zero. Go on with [the first walk](#what-to-try-first). Stellar Testnet comes after it.

## What to try first

**Choose your ending before step 6.** For a refund, finish the seven steps below. To see the guest collect later, pause in step 6 when the host sees 3 XLM reserved. Leave that spot held and skip step 7 below. In simulation, follow steps 6 and 7 of [Volunteer Night by hand](docs/RUNNING.md#walk-through-volunteer-night-by-hand), including the clock reset.

On [Stellar Testnet](#the-same-walk-on-stellar-testnet), the clock shortcut is unavailable. With reminders enabled, look in the local inbox after the scheduled end and grace period, about 75 minutes from the default start. Ending the event early does not bring the reminder forward.

For the walk below, do not use the button **Start the Volunteer Night demo**: its event ends after five minutes. Steps 1 and 2 make one that lasts an hour.

### An event paid from USDC, from deposit to refund

Leave the simulation running. Use a fresh browser profile for the host and a **second browser profile** for the guest. Each makes its own throwaway wallet, which signs by itself. In a new profile the notice **We respect your privacy** stands at the end of the page until you answer it. **Necessary Only** is enough here. The money in this walk is simulated.

1. As the host, open `http://127.0.0.1:25173/studio/projects`. The page signs in by itself. If disconnected, choose **Connect wallet**. Choose **Create your first project**, then **QR Event**. Enter `Volunteer Night` as **Project Name** and `6` as **Total Budget (XLM)**, and press **Next**.
2. The event starts now and ends in an hour. Check that **Pool Size** is 2 and **Amount per Claim** is 3, and press **Next**. **Number of Codes to Generate Now** is 2 as well. Press **Create Event**.
3. Under **Pay from** choose **USDC on Stellar**, then **Get a USDC quote**. In the simulation the 6 XLM cost about 1.5 USDC. The quote holds for up to 90 seconds. Choose **Convert in my wallet** before it runs out. This buys the 6 XLM into the host's own wallet. The price can still move meanwhile, but you never pay more than the maximum shown. If the time runs out, choose **Get a new quote**. Then choose **Fund event**. This second payment deposits the XLM for the event. If the page says that it is looking once more, leave it open. Wait for **Funded**, or do what the page then says. The card keeps a record, **Paid from USDC**, with both transactions. To pay in XLM instead, choose **Fund with wallet**.
4. Choose **Activate event**. Under **Tickets** copy one **Code**. As the guest, in the second profile, open `http://127.0.0.1:25173/open`, enter the code and press **Open Now**. At an event the guest would scan the ticket's QR code or open an emailed invitation. Choose **Use my connected wallet**.
5. Under **Receive as** choose **USDC** and press **Claim 3 XLM as USDC**. Wait for **Payment confirmed**. The receipt shows the transaction hash and, in the simulation, about 0.75 USDC. XLM is the default and works too.
6. The second ticket shows how a gift is held. You can skip this step. As the guest, open the other code, choose **Save My Spot**, enter `guest@example.test` and press **Send me the link**. As the host, press **Refresh**: the page shows 3 XLM as reserved. Choose **Release spot** and confirm. That frees them for step 7, and the guest's link stops working; the page where the spot was saved shows the ticket again when you return to it. Reload that page if it does not. To see the guest collect from the reminder instead, do not release the spot, leave out step 7 and go on with step 6 of [Volunteer Night by hand](docs/RUNNING.md#walk-through-volunteer-night-by-hand).
7. As the host, press **Refresh** and find the payment under **Payouts**. Choose **End event** and confirm, then **Take back 3 XLM** and **Send 3 XLM back**. The gift nobody collected goes back to the host's wallet. It has arrived when the row **Refund to you** under **Payouts** says **Confirmed**. Until then it can still be queued.

Then try [one gift by email with a design and a note](docs/MORE-TO-TRY.md#send-one-gift), [Volunteer Night with a reminder](docs/RUNNING.md#walk-through-volunteer-night-by-hand) or [a ticket event with the keepsake](docs/RUNNING.md#ticket-events-and-the-keepsake) (`npm run demo -- --events`).

Stop with Ctrl-C. The inbox keeps mail across sessions and profiles. If a start was broken off by force, run `npm run rig:down` before you start again. On a Mac that command cannot stop what is left: restart the Mac first, then run it. If the next start then asks for a wipe, run `npm run rig:reset -- --yes`, which deletes this copy's simulation. See [stop and reset](docs/RUNNING.md#stop-and-reset).

### The same walk on Stellar Testnet

Stop the simulation first, and use fresh browser profiles, because both use the same address. For [later collection](#what-to-try-first), leave the spot held and skip both clock commands.

```sh
npm run wallets -- create
npm run wallets -- fund
npm run demo:testnet
```

The first line makes a file of throwaway wallets, once per clone. The second asks the public faucet to fund the ones that need it. You supply no key and no account. It worked when the terminal says `NovaGift Studio rig is up (testnet mode)`. Payments are then public transactions with links to Stellar Expert ([what each line prints](docs/MORE-TO-TRY.md#the-same-app-on-stellar-testnet)). The amounts come from the network's own market: on 28 December 2026 the 6 XLM cost about 9.4 USDC, and the guest's 3 XLM arrived as about 4.7 USDC ([the transactions](docs/evidence/TESTNET-RUNS-2026-12.md)). On 30 December the 6 XLM cost about 8.5 USDC in one run and about 4.8 in the next, and the 3 XLM arrived as about 4.2 USDC in both ([the transactions](docs/evidence/TESTNET-RUNS-2026-12-30.md)). Two steps are added:

- **Before step 3** the host's browser wallet needs USDC. In the host's browser open **Swap**, choose **Add USDC to my wallet**, enter `100`, wait for the quote and choose **Swap XLM for USDC**.
- **In step 4** the guest's new wallet cannot hold USDC yet. After **Use my connected wallet** choose **Let this wallet hold USDC**.

## Proof on Stellar Testnet

In the night of 28 to 29 December 2026 an automated browser walked the app's own pages on Stellar's public test network, with throwaway wallets. The rows that begin with a date are other runs:

| What | Transactions to open |
| --- | --- |
| An event of 6 XLM paid from USDC: the conversion (9.42 USDC), then the deposit | [6d9e2a4f…cf25](https://stellar.expert/explorer/testnet/tx/6d9e2a4f3b27f90afbbe85f033151a2204a5fa931545b51d67801a7ce0eecf25) and [0d11cae5…d2dc](https://stellar.expert/explorer/testnet/tx/0d11cae547973feb2c7a2c2844c7aff787daaa232f644869d26d10f842b8d2dc) |
| A guest's gift of 3 XLM, delivered as 4.68 USDC | [5b373cc3…e1d4](https://stellar.expert/explorer/testnet/tx/5b373cc32f41a6aa12a478ec7c74c13f7f853e7c1ba8f9274c6bd25aa18ce1d4) |
| The gift nobody collected, 3 XLM sent back to the wallet that had paid the event | [dcae7cb4…4438](https://stellar.expert/explorer/testnet/tx/dcae7cb4c4ee841e43225f7ffb85f3722aa38bcdc708adf2cbd330bf7fc94438) |
| A keepsake NFT, minted to its owner's wallet through the app's pages | [bd048bd6…8f29](https://stellar.expert/explorer/testnet/tx/bd048bd658340ed2ca444125df8b164cc2f84fa84a3b746f1772b9d815668f29) |
| On 31 December, in the evening, Toronto time, with this version and automated browsers: two paying events, both whole, nine transactions, each once. One host paid in 12 XLM for four gifts: one guest got 3 XLM, another got the gift of 3 XLM as 6.03 USDC (the page had promised at least 5.97). A second host paid in 6 XLM for two gifts and invited three guests: two were paid, the third was told that no gift is free. After the first event had ended, its host took back the 3 XLM nobody had claimed, and a guest who had saved a spot was paid after that, into an account that the payout opened. A third event, with tickets and no money, was open beside them, but its door journey was not played, because of our own timing: we let the guests in after replies had closed. A stand-in for our usual reader compared the payments with the ledger. Stellar Expert may show these times in UTC, as 1 January. This run is not in the evidence files | the deposits [1edf4f6d…ad33](https://stellar.expert/explorer/testnet/tx/1edf4f6d36cd3237671c04ee2b55404382ada33ffd332587b293bee42fdfad33) and [0c327a60…aa75](https://stellar.expert/explorer/testnet/tx/0c327a6044cc8740998277c00ccb0b70f2c057673a43ceb2100245f276b8aa75), the gifts [93bd77b4…8a25](https://stellar.expert/explorer/testnet/tx/93bd77b4d9df59efc343ec0b76e8cb264aa7aad1cd8e4f7b385eb5ce781a8a25), [4cb213f3…4e92](https://stellar.expert/explorer/testnet/tx/4cb213f306036a9245a95a50845f8dfe90d637c0a197bd04f12d7675e4854e92), [b46daf74…ac43](https://stellar.expert/explorer/testnet/tx/b46daf74d109d308f7579522598ce615ae3f1c78b950e5ee6964c84e0b28ac43) and [518de9c9…419b](https://stellar.expert/explorer/testnet/tx/518de9c965efccb7ab39470aa75d2b597e7796b180d9fb40e1dc4c6fdf38419b), the second guest's USDC line [90d95191…b05c](https://stellar.expert/explorer/testnet/tx/90d951919a7901105bc7e5a9b6ab26d75306ba48bd4602ae1b8758446c7cb05c), the money back [309cfa3c…572d](https://stellar.expert/explorer/testnet/tx/309cfa3c715f32ee5117c71bb5c9e582a949928dcf278887516ae83265fb572d), the saved gift [d73d5141…99b6](https://stellar.expert/explorer/testnet/tx/d73d5141aa20c93eb6e2e849ef1254b79a39907fb8fc9f3183728cd0e26399b6) |
| On 31 December, in the morning, with the version before this one, which has the same server, and an automated browser: the next row's run again. Four guests collect, and the payout program is killed four times and started again. Twice it was killed right after a payment had reached the ledger, before it knew the answer. It then found those two payments on Stellar and did not pay again. Each guest was paid exactly once, one of them in USDC (3 XLM delivered as 3.96 USDC), and the 3 XLM of the fifth gift went back to the host. This run is not in the evidence files | the four gifts [71df2e3d…2a06](https://stellar.expert/explorer/testnet/tx/71df2e3d07a400de8ccf3f7d2b1e0cd185da7026683b710adecb7bc379162a06), [20822cdc…9461](https://stellar.expert/explorer/testnet/tx/20822cdc348cad0a364a4e4bb356ff1127b685727030d954c618012f19889461), [4bb0782d…3a83](https://stellar.expert/explorer/testnet/tx/4bb0782d041b142c0e8d4e5ae7cfd48f8ad2089e549fbe5296a6a3b237c53a83) and [98b0cd6a…9439](https://stellar.expert/explorer/testnet/tx/98b0cd6ac7e38a3867306dc04a5862d3e7b123adcc039517aeb98e0aaad59439), the money back [32403345…2cfd](https://stellar.expert/explorer/testnet/tx/324033457a08c7d400ee00cfd4bbbe1f1df8c6304d0f62b49eadda579f952cfd) |
| On 30 December, with our version of midday: four guests collect, and the payout program is killed four times without warning and started again, twice before a payment and twice right after one. Each guest was paid exactly once, one of them in USDC (3 XLM delivered as 4.15 USDC), and the 3 XLM of the fifth gift went back to the host. All payments are [on the page](docs/evidence/TESTNET-RUNS-2026-12-30.md) | the four gifts [3b37f937…2bd1](https://stellar.expert/explorer/testnet/tx/3b37f9372eeb99e21d63965c55acdf1edcad3e8a9d43e34892b3f9aa77382bd1), [aafde07b…a81b](https://stellar.expert/explorer/testnet/tx/aafde07b4c3e08492f76df8ac58ed452d8d77c4a44639918695efec01456a81b), [59f00db0…5e11](https://stellar.expert/explorer/testnet/tx/59f00db0a6a29c194bb3809ef9639f6ebb8a1508d0b714ad2524e13d664b5e11) and [345357c9…c048](https://stellar.expert/explorer/testnet/tx/345357c9495de3d272ca149c171ee65a7a32a454d161ba61753d8828900cc048), the money back [9652e5b5…344c](https://stellar.expert/explorer/testnet/tx/9652e5b5f4ee29e71b1662fe06f98f763be030a8d81998beb32980125d94344c) |
| On 30 December, with our version of midday and an automated browser: swaps in both directions on the app's Swap page, 100 XLM into 36.65 USDC and 5 USDC into 13.56 XLM. Then an event of 6 XLM paid from USDC: 1.01 USDC, where the page had estimated 8.35, because Testnet's order book held offers that are not market prices. 3 XLM delivered to a guest as 4.15 USDC, and 3 XLM sent back to the host | [62579370…6380](https://stellar.expert/explorer/testnet/tx/62579370e4cdc27b50f3d297def86084228494c3964384086da69fe86fcc6380), [8b5b5ed3…777c](https://stellar.expert/explorer/testnet/tx/8b5b5ed3c378df49b760ff6ed6acfa62ced45689c0e108e4c4d210ebddb8777c), [dee0fc55…0f3c](https://stellar.expert/explorer/testnet/tx/dee0fc55a0514acdc600e1db5a4667ce2eb63cd64162053fbb7893030d4f0f3c), [a6ca4c68…dc55](https://stellar.expert/explorer/testnet/tx/a6ca4c685b3a187f893a958ae5f1412749575fbf3e7e500a21f773d6c3dfdc55), [c7852da6…ab59](https://stellar.expert/explorer/testnet/tx/c7852da648c778ba90eb5f760ad98f7f7c08a5b9008cefcbf69a963be922ab59) and [b9b0ea3e…de4b](https://stellar.expert/explorer/testnet/tx/b9b0ea3e5239c023559fea4bb8faabcc5fa668fc5af9dd7a91836b2b01c4de4b) |
| On 30 December, with our version of midday and automated browsers: one host with two events and a list of emailed gifts at the same time, seven guests paid and 6 XLM sent back to the host; then ten guests who pressed within a second of each other, each paid 3 XLM, the first after 7 seconds and the last after 52. All payments are [on the page](docs/evidence/TESTNET-RUNS-2026-12-30.md) | the first of the ten [58684d39…c3c1](https://stellar.expert/explorer/testnet/tx/58684d397c40dc0b2c6d53943146d6aa9af6d9e1fc89f1e238755533aaaec3c1), the last [920fbd31…184e](https://stellar.expert/explorer/testnet/tx/920fbd3164082303f8931f6e5cb922fc3c05699482fede5e9255ba2150ca184e), the money back [110fe284…1d92](https://stellar.expert/explorer/testnet/tx/110fe284d7fe55b9b2476b8535b50d49aafa55d07be531171700e85b6b401d92) |
| On 30 December, with our version of midday and the repository's own command for a live rehearsal: events, and gifts to a wallet and by email, paid to five guests, one of them in USDC (3 XLM delivered as 4.15 USDC). 3 XLM of a gift that ran out went back to the host, and a gift of 5 XLM whose button was pressed twice was paid for once. All payments are [on the page](docs/evidence/TESTNET-RUNS-2026-12-30.md) | the gift in USDC [f94b855a…60d6](https://stellar.expert/explorer/testnet/tx/f94b855a3e834a239b5666a1bbd41afe664e927a927b4d221819074cc6e360d6), the money back [932fe6e9…c12f](https://stellar.expert/explorer/testnet/tx/932fe6e98430f13b80288a3a5a4b398d7cd95430e808f3d871963ea4d8ccc12f), the button pressed twice [96d53d4d…048c](https://stellar.expert/explorer/testnet/tx/96d53d4d0550b957ca5b68e19da15ad79c696b186cfb549665e766c0a012048c) |
| On 30 December, with our version of midday and an automated browser: a keepsake collection made with `npm run keepsake:testnet -- setup`, and the first keepsake of it, saved by a guest whom the host had checked in at the door page | [b55cae9d…0c78](https://stellar.expert/explorer/testnet/tx/b55cae9d6ed6114699ed0f3e8a4af289c09ac5e6b34bd79fae66ce6f6eeb0c78) and [9480960d…3950](https://stellar.expert/explorer/testnet/tx/9480960df823c7a1e7a32ceed106c98066f8e5f8c53c2e207d02881780f03950) |
| On 30 December, again with an automated browser, with our version of the morning of 30 December: a keepsake collection made with `npm run keepsake:testnet -- setup`, and the first keepsake of it, saved by a guest whom the host had checked in at the door page | [7111c303…9c46](https://stellar.expert/explorer/testnet/tx/7111c3039919fdf89e8fd1a58baef199b5d6d4197297e92102296b83810a9c46) and [9c25e994…b360](https://stellar.expert/explorer/testnet/tx/9c25e994be8c835051a1562e223204b4c771164fd3ed2cc39e4dc6f00802b360) |
| On 30 December, with the repository's own command for a live rehearsal and our version of the morning of 30 December: an evening of two tickets, one of them a saved spot, then two guests who give each other gifts, and two gifts of 3 XLM by email, one claimed by a new wallet and one that ran out, with its 3 XLM sent back to the host. All payments are [on the page](docs/evidence/TESTNET-RUNS-2026-12-30.md) | the gift by email [76795fd4…941e](https://stellar.expert/explorer/testnet/tx/76795fd450fc3b6eef9d6a8b8a71c1c4f533e19833d6dd1d82988c56e208941e), the money back [3c442da2…3d16](https://stellar.expert/explorer/testnet/tx/3c442da2289570e6f0a4f5130f996167e2d9f82ff53deea081fecc79e5d93d16) |
| On 30 December, with our version of the morning of 30 December and tools of ours that played the guests: one deposit of 33 XLM, then ten guests one after the other, seven paid in XLM and three in USDC, and 3 XLM sent back to the host. All payments are [on the page](docs/evidence/TESTNET-RUNS-2026-12-30.md) | [e39cb3f9…41fc](https://stellar.expert/explorer/testnet/tx/e39cb3f9adf28ddeb8ceb63b45b9b269b3c690bc93e747ece8dba98388af41fc), the first gift [6e02a0b6…5ea4](https://stellar.expert/explorer/testnet/tx/6e02a0b625bc678486ab954fd708f139998f8ad3ab38b9423b035fe044a35ea4), the last [05c01765…de17](https://stellar.expert/explorer/testnet/tx/05c0176530799f9d1f41b5ece3b0e10b33a568b39ac06672c5791abc1106de17) |
| On 30 December, again with an automated browser, with our version of the morning of 30 December: swaps in both directions on the app's Swap page, 100 XLM into 36.76 USDC and 5 USDC into 13.52 XLM. Then an event of 6 XLM paid from USDC, 3 XLM delivered to a guest as 4.19 USDC, and 3 XLM sent back to the host | [84f6dbcc…0843](https://stellar.expert/explorer/testnet/tx/84f6dbccbf3c224cb9ca706f8064126f25d08c736ffa6deab43626f2c37c0843), [4324854a…fe6e](https://stellar.expert/explorer/testnet/tx/4324854aa59df84b30020100dc328ef19a443fcc3e4543ab09ef5d952aa8fe6e), [77a6ccf6…df0c](https://stellar.expert/explorer/testnet/tx/77a6ccf644df8324bfb9a0e82b11c111a0d01d31b7bdce7587d9e5c5ade3df0c), [bba80bdd…ab5f](https://stellar.expert/explorer/testnet/tx/bba80bddcc12686203ff0f89e90669e61791e98db9068e977b4601f572c8ab5f) and [858848bc…f859](https://stellar.expert/explorer/testnet/tx/858848bc4e7722a7cbaa68c802aae97642043da516ba7328289c33f78290f859) |
| On 30 December, again with an automated browser, in a separate clone of our version of the morning of 30 December, an earlier version than this one, started with adjusted setup commands, with throwaway wallets made for this run: the first walk without its step 6. 6 XLM bought for 4.79 USDC, where the page had estimated 8.44, and paid in, 3 XLM delivered to the guest as 4.20 USDC, and 3 XLM sent back to the host | [3c0341d9…8283](https://stellar.expert/explorer/testnet/tx/3c0341d9fbcb3fe3c9e856fce8e5c9b89efbd2f2e70ee24f1ae07fc9b8898283), [0c9604c1…ca54](https://stellar.expert/explorer/testnet/tx/0c9604c1f0d7bbda7f23c0c43a0693a87371bc457a4541e238dcdf2c454cca54), [31d0171c…5b11](https://stellar.expert/explorer/testnet/tx/31d0171c54423c4494760667b45222a1e8c1e0e841f14cec5c5311d8f0cc5b11) and [58283b19…60d3](https://stellar.expert/explorer/testnet/tx/58283b192c0a32f4703e470a2a527efbf7e3652599832eb1620a2f954dfe60d3) |
| On 30 December, again with an automated browser, in a clone, made for this run, of our version of 29 December, started with adjusted setup commands: the first walk without its step 6. 6 XLM bought for 8.47 USDC and paid in, 3 XLM delivered to the guest as 4.21 USDC, and 3 XLM sent back to the host | [8c1c2576…c2a7](https://stellar.expert/explorer/testnet/tx/8c1c2576d94a45d9ed2c01eb742416c8732b70d19bfb11a937a4bbf4b432c2a7), [c14bc4bf…3dcb](https://stellar.expert/explorer/testnet/tx/c14bc4bfdcc2b547c0834ec568e0affd4f4c53a988c4e73052d0f29e7a883dcb), [e5529ca3…c1fc](https://stellar.expert/explorer/testnet/tx/e5529ca399314185caea0b4115bfa38bd9415618e94bf1778025facf4fd2c1fc) and [41fab0aa…b151](https://stellar.expert/explorer/testnet/tx/41fab0aab72a6ad6cf2565e217dc29cd26391b7c2e0d3fef14fa0bcde068b151) |
| On 30 December, again with an automated browser, a saved spot: 9 XLM paid in for three gifts, 3 XLM collected by the first guest, 3 XLM taken back by the host while the app's page said that 3 XLM were still held, and then those 3 XLM collected by the guest who had saved the spot | [380b5b15…0d7f](https://stellar.expert/explorer/testnet/tx/380b5b15ab953a8a1dc72832047967ed426fb1d142204f0cb0d75a285c2c0d7f), [ae4ee4d8…f6d9](https://stellar.expert/explorer/testnet/tx/ae4ee4d813748a27152316a93a7a3b25cfb0fe07a192131d222e6e3ce2bcf6d9), [ca4859e2…aadc](https://stellar.expert/explorer/testnet/tx/ca4859e2b22680434a01d51a2dc9658722991c911572de81b0730dc17b7aaadc) and [9e57523d…bc2a](https://stellar.expert/explorer/testnet/tx/9e57523de3a6bdd3c24f82c7a0370d0aadf5362b47ff4994ea04e3c14f19bc2a) |
| On 29 December, again with an automated browser, in a clone, made for this run, of our version of 29 December, started with adjusted setup commands: the first walk without its step 6. 6 XLM bought for 8.60 USDC and paid in, 3 XLM delivered to the guest as 4.27 USDC, and 3 XLM sent back to the host | [d0ebe97c…d4cb](https://stellar.expert/explorer/testnet/tx/d0ebe97c21206aea748bc9294a72c08e05470fd8e4e8fa8e84c6102d43abd4cb), [c7fe2658…2f81](https://stellar.expert/explorer/testnet/tx/c7fe26586e9b750864641af52e7c489cd9573d5f3f76394b52337a8cd4532f81), [764e51e7…ddac](https://stellar.expert/explorer/testnet/tx/764e51e74f5db5a33a2563c5a2c4cb2ac461c7f6df7033f2bda0773b7607ddac) and [1d644005…65e7](https://stellar.expert/explorer/testnet/tx/1d6440059da86f959e2c75e1ff4a36ab3b72c727be4222bd18061f8aef4665e7) |
| On 29 December, in the same clone: a keepsake collection made with `npm run keepsake:testnet -- setup`, and the first keepsake of it, saved by the guest | [34c65975…922f](https://stellar.expert/explorer/testnet/tx/34c6597575f2531e44f88a360605f730961843d2c311a676693baef900f4922f) and [c9eaf284…dcda](https://stellar.expert/explorer/testnet/tx/c9eaf284d0f85e433a6b6af3d6e609a9e6aeedccc3effb1c4d1f1522c9e3dcda) |
| On 24 December: a gift collected later from the reminder email, into an account that the payout created | [952e892c…bc8d](https://stellar.expert/explorer/testnet/tx/952e892ce9ebad25f47626efccc23caa7ed322e5bcde716bd4226db8f207bc8d) |
| On 21 December, with an earlier build: one deposit of 183 XLM that then paid [61 gifts to 61 new wallets](docs/evidence/archive/2026-12-21-c2-183xlm-at-8e725d8/README.md), in about five minutes from the first payout to the last | [ac0a728c…970f](https://stellar.expert/explorer/testnet/tx/ac0a728c14718b03d1246fe912e6f10898e73e9bfda53af39de9ad736b17970f) |

[Six runs of 28 and 29 December](docs/evidence/TESTNET-RUNS-2026-12.md), one of which stopped itself early. The tables list 41 transactions, 11 of them by the public faucet, with each amount, fee, ledger and time as text. After `npm ci`, `node docs/evidence/archive/2026-12-28/check.mjs` compares them with the records that Horizon, Stellar's public server, gave for each one, and checks the signatures in them, without a network. The page also says what the runs do not show. [Two runs of 29 December](docs/evidence/TESTNET-RUNS-2026-12-29.md), checked in the same way. [Twelve runs of 30 December](docs/evidence/TESTNET-RUNS-2026-12-30.md), checked in the same way. [The three journeys of 24 December](docs/evidence/TESTNET-2026-12-24.md). [All evidence files](docs/evidence/README.md), with Horizon's records of the runs up to 30 December, which stay readable when Stellar resets Testnet.

Our version of midday on 30 December ran on Testnet five times, between 11:50 AM and 3:10 PM, Toronto time: the first five rows above that begin with that date. This version is later. It ran on Testnet once, in the evening of 31 December, Toronto time: the first row that begins with that date. Both paying events went through whole, the door journey of a third event was not played because of our timing, and a stand-in for our usual reader read the payments. Since then only documents and pictures were changed. The version before it has the same server and differs in the look of the host's pages and of the introduction, and in two sentences of the event wizard. It ran on Testnet three times that day: the second row that begins with that date, a run of two paying events that our own payment guard stopped after six transactions, because of a fault in our test program, and the same plan from the start, which went through whole ([its first deposit](https://stellar.expert/explorer/testnet/tx/6c46f5adfa1df9a29888e529e9f09d6cf0fea43a5f7696bd7adcf40e2e3a1671)). We did not repeat the other runs with this version. Since the runs of 30 December we changed how a payment is checked when its answer was lost, a check just before a deposit, the amounts shown on receipts, a question about amounts such as `1.000` in a pasted list, the place of **Save My Spot**, the wallets that are offered, the number of gifts that the three rarest designs need, the look of the host's pages and of the introduction, and words on the pages. The database and the contract are the same. All other runs in the table were made with versions before midday on 30 December.

**Why not use what exists?** A [claimable balance](https://developers.stellar.org/docs/build/guides/transactions/claimable-balances) names the accounts that may claim it when it is made. Here the host need not know them. In the flow that its documentation describes, the [Stellar Disbursement Platform](https://developers.stellar.org/docs/platforms/stellar-disbursement-platform/admin-guide/overview) starts from a list that an organization uploads, and checks first-time recipients against it. NovaGift starts from a ticket that can be handed to whoever comes, with a fixed number of gifts, and a guest can hold one for later.

**Organizers already offer guests XLM.** At Stellar Builder Day İzmir in November 2026, 39 people attended. The organizers helped participants set up wallets, collected addresses and, as a live demonstration, funded 23 new accounts with 5 XLM each in one transaction. At Meridian 2025 attendees could claim 500 XLM by phone. The Stellar Disbursement Platform had automatically created over 1,000 wallets from registration emails, and a contract allowed unclaimed funds to be recovered after a waiting period. Neither event used NovaGift.

## What was built during the hackathon

NovaGift is older than the hackathon. Submissions opened on 14 December 2026, and this is the line between the two.

**Already there** (21 August 2025 to 24 February 2026): a prototype with gift envelopes, invitation emails, wallet sign-in, contacts, a skin catalogue, a payout queue and a first Studio with QR events, tickets and Save My Spot. An event could become active without any check that it had been paid for ([the code before and now](docs/BEFORE-AND-AFTER.md)).

| New since 14 December 2026 | Where you can see it |
| --- | --- |
| No gift can be collected before the event's deposit is checked on the ledger. A partial deposit or another event's payment does not open it | [The code before and now](docs/BEFORE-AND-AFTER.md), and [steps 3 and 4](#what-to-try-first) |
| A saved spot takes its ticket out of use, and its gift is held out of the checked deposit. The host cannot take that money back while the spot is held. Before, a spot reserved a place in the pool, without tying it to a ticket or checking the deposit | [Then and now](docs/BEFORE-AND-AFTER.md#a-saved-spot-then-and-now), [step 6](#what-to-try-first), and [on Stellar Testnet](#proof-on-stellar-testnet) |
| A host can buy the event's XLM with USDC, and a guest whose wallet can hold USDC can ask for the gift in USDC when a quote is available | [Steps 3 and 5](#what-to-try-first), and [on Stellar Testnet](#proof-on-stellar-testnet) |
| The host can take back the part of the deposit that is not collected or held | [Step 7](#what-to-try-first), and [on Stellar Testnet](#proof-on-stellar-testnet) |
| Before a signed payout or refund is tried again, after a crash for example, the worker looks for that very transaction on the ledger | [The code and its tests](#where-to-look-in-the-code) |
| A keepsake NFT for a checked-in guest, from a Soroban contract of our own | [The contract](contracts/novapass-keepsake/README.md), [a check that our first two collections on Testnet came from this program](contracts/novapass-keepsake/README.md#is-this-the-program-on-testnet), and [a mint there](#proof-on-stellar-testnet) |
| After the setup, one command starts the app with a simulated ledger that checks signed payments. `-- --events` adds ticket events and a simulated keepsake | [How to run](#how-to-run) |

**Built from 14 December 2026:**

- **By 19 December:** deposits checked on the ledger for each event, refunds, a payout worker that asks the ledger before it sends a signed payment again, emailed gifts to a list from one checked deposit, receiving USDC, the Swap page, the local simulation behind `npm run demo` and the balance check.
- **20 to 24 December:** gifts to a wallet, usernames, private thank-yous, emailed receipts, one payment at a time for each project and wallet, Run it again, ticket events with a Pass Wallet for the guest and a door that checks guests in, and paying an event from USDC in the simulation.
- **27 December:** a guest's USDC claim is refused when the quote has dropped below the minimum shown. The keepsake NFT: a contract of our own on Soroban, built on OpenZeppelin's Stellar library, and the page where a checked-in guest saves the keepsake to a wallet.
- **28 and 29 December:** a guest can let a wallet hold USDC on the claim page, and `npm run demo` and `npm run demo:testnet` offer paying an event from USDC. For the keepsake, the host's offer in the guest list and one command that makes a collection of your own on Stellar Testnet (`npm run keepsake:testnet -- setup`). On Stellar Testnet an event was paid from USDC through the app's pages for the first time, and the first keepsakes were saved there ([the transactions](docs/evidence/TESTNET-RUNS-2026-12.md)). 51 older server paths unused by production pages are closed, and [a test](server/src/__tests__/open-routes.test.ts) holds the list of the open ones.
- **30 December:** a payment that Stellar's server reports as failed is looked up a second time, on a newer ledger, before it is sent again. At a ticket event the host's guest list reads itself again every ten seconds, and the guest's ticket offers a calendar entry before the event and directions on the day.

Counted on 31 December 2026, merges included, our working repository holds 125 commits from before 14 December and more than 1,900 since. See [the list of commits since 14 December](docs/hackathon-commits.md).

## What is real, and what is simulated

The local ledger checks signed payments. A fresh simulation values 1 XLM at USD 0.25 and quotes 0.25 USDC. The [guided USDC walkthrough](docs/RUNNING.md#fund-an-event-from-usdc) (`RIG_PORT_OFFSET=3000 npm run demo:usdc`, on Linux or WSL2 with tmux) changes that market. Simulated payments have no public explorer link.

[Stellar Testnet](docs/RUNNING.md#run-against-stellar-testnet-with-disposable-wallets) uses public transactions, real time and local mail for judging. In both modes NovaGift is custodial: deposits sit in one distribution account that the operator controls, and no smart contract holds them. PostgreSQL tracks each project's deposits, commitments, payouts and refunds.

## Known limitations

- **One payment after the other.** The app pays from one Stellar account. In our simulation, with a ledger every five seconds, that was about 12 payments a minute: when 100 guests claimed at the same moment, the last was paid after eight and a half minutes. Stellar Testnet showed the same pace: on 21 December, with an earlier build, [one deposit paid 61 gifts](docs/evidence/archive/2026-12-21-c2-183xlm-at-8e725d8/README.md), in about five minutes from the first payout to the last.
- **Wallets.** The demo makes a throwaway wallet by itself. Our only documented test of a wallet that people bring used Varial 5.54.0 (formerly Freighter) on Testnet, on 20 December 2026 with an earlier build. The app offers other wallets too.
- **Paying an event from USDC** works only with the throwaway wallet, not with your own, and on Stellar Testnet only in this computer's own browser. A wallet has one conversion at a time. We have done it on Testnet only in our own runs since 28 December 2026 ([the transactions](docs/evidence/TESTNET-RUNS-2026-12.md)).
- **Not shown in our Testnet runs:** a person's own clicks, a phone, or an email that leaves the computer. By default mail stays in a local inbox. Testnet is reset from time to time, and then the links above lead nowhere.
- **A ticket from an event's shared pool, or an ordinary emailed gift link, is like cash.** Whoever has it can choose the wallet that gets the gift.
- **Never expose the demo to the internet.** Its inbox shows every gift link. See the [operating precautions](docs/RUNNING.md#before-any-public-demonstration).
- **Words that can be read as more than they say.** **Gift on its way** and **Your gift is secured.** mean that the amount is set aside, not that it was paid. Wait for **Payment confirmed**. An invitation says that a gift is waiting, also when more guests are invited than there are gifts. A sentence about a USDC trustline can stand beside a gift in XLM, which needs none ([receiving](docs/known-limits.md#receiving), [USDC](docs/known-limits.md#receiving-as-usdc), [tickets](docs/known-limits.md#handing-out-and-claiming-tickets)).
- **Unclaimed money does not return by itself.** Take it back in **Projects**. For QR events choose **End event** first. Saved spots keep their own deadlines. To choose the receiving wallet yourself for a new gift, switch on [wallet gifts](docs/MORE-TO-TRY.md#gifts-to-a-wallet-and-usernames). It changes nothing about tickets and email links that you have already sent.
- **The keepsake** is a souvenir: no entry, no payment, no perk. Its picture shows in the app and not in outside wallets. One server offers it to one guest of one event at a time. The setup on Testnet works only while Testnet runs protocol 30, and otherwise it stops. The simulation (`npm run demo -- --events`) still shows the keepsake then.

Read [all known limits](docs/known-limits.md). **If a payment is taking time:** a guest chooses **Check payment status** on the ticket's page, or opens the emailed link again later. A host who waits for a deposit chooses **Check again** when offered and follows [payment recovery](docs/RUNNING.md#funding-and-checking-a-payment). **Try again** on a payout or refund can send a payment, so look on the ledger first. **Funded** means the prepared gifts are covered. Check **Projects** (`/studio/projects`) before replacing a gift. Never pay by hand while a wallet payment is pending.

## Where to look in the code

| What | Code | Tests |
| --- | --- | --- |
| Payouts and refunds, one payment at a time | [outbox.ts](server/src/jobs/outbox.ts) | [outbox-payout-queue.test.ts](server/src/__tests__/outbox-payout-queue.test.ts) |
| Asking the ledger what became of an unclear payment | [payout-reconcile.ts](server/src/lib/payout-reconcile.ts) | [payout-reconcile-history.test.ts](server/src/__tests__/payout-reconcile-history.test.ts) |
| Checking a deposit, and one prepared deposit per project and wallet | [funding.ts](server/src/lib/funding.ts), [deposit-attempt.ts](server/src/lib/deposit-attempt.ts) | [deposit-attempt.db.test.ts](server/src/__tests__/deposit-attempt.db.test.ts) |
| USDC into exactly the XLM that is due | [studio-conversion.ts](server/src/lib/studio-conversion.ts) | [studio-conversion.test.ts](server/src/__tests__/studio-conversion.test.ts) |
| The keepsake contract, in Rust | [contracts/novapass-keepsake](contracts/novapass-keepsake) | [its README](contracts/novapass-keepsake/README.md) |
| The simulated ledger, and the balance check that compares the database with the ledger | [sim-horizon.mjs](scripts/rig/sim-horizon.mjs), [ledger-check.mjs](scripts/rig/ledger-check.mjs) | [ledger-check.test.mjs](scripts/rig/ledger-check.test.mjs) |
| The browser journeys | [tests/rig](tests/rig) | `npm run demo:verify` |

## Checks

Stop the demo first, then run the automated browser check.

```sh
npx playwright install chromium
npm run demo:verify
```

Look for `demo:verify (sim) passed every journey and the money-balance check.` It runs [three other journeys](docs/MORE-TO-TRY.md#the-three-journeys-of-demoverify), not the first walk above. See [all checks and reports](docs/RUNNING.md#run-the-checks), [Docker verification](docs/RUNNING.md#run-it-in-docker), [the full rehearsal](docs/RUNNING.md#run-every-browser-journey) and [six simulated people over two simulated days](docs/RUNNING.md#rehearse-six-people-over-two-days).

The first walk, from USDC to the refund, has a test of its own: `RIG_PORT_OFFSET=3000 npm run test:usdc:judge`, on Linux or WSL2 with tmux. It plays the seven steps above in the README's own words, without what they name for another case, and then a longer journey along the same way. It wipes the simulation at that offset before and after ([what it needs](docs/RUNNING.md#record-the-usdc-journey)). A [GitHub workflow](.github/workflows/studio.yml) is set to run on every push: type checks of the app and the server, lint, frontend, server and rig tests, our Testnet tables against Horizon's records, the server's `*.db.test.ts` suites on a real PostgreSQL database, a simulated run of its routes, `demo:verify` and this first walk. A [second one](.github/workflows/browsers.yml) plays `demo:verify` and this first walk in Firefox and in WebKit, the engine of Safari. Two more are started by hand: [on a Mac](.github/workflows/mac.yml) and [with a newer Node](.github/workflows/node.yml).

## Contracts

The [Soroban escrow](contracts/README.md) is a separate, unaudited one-to-one gift preview with its own Testnet evidence. Studio pays gifts and refunds directly from the distribution account. No contract is part of a gift. The [keepsake contract](contracts/novapass-keepsake/README.md) mints the optional NFT of a checked-in guest. It is unaudited and holds no money.

## More

- [More to try](docs/MORE-TO-TRY.md): one gift by email, gifts to a wallet, usernames, thank-yous, Aura Points, other assets.
- [Save a keepsake on Stellar Testnet](docs/KEEPSAKE-ON-TESTNET.md), with a collection of your own.
- [Running and checking Studio](docs/RUNNING.md) · [Browser API](docs/api.md) · [Repository instructions](AGENTS.md) · [Studio QA](docs/STUDIO_QA.md) · [Attributions](docs/Attributions.md)

## License

NovaGift's own code is under the MIT licence, see [LICENSE](LICENSE). Material from others keeps its own licence, see [Attributions](docs/Attributions.md).
