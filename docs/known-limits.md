# Known limits in NovaGift Studio

Use the [local simulation or Stellar Testnet](RUNNING.md#what-is-real-on-stellar-and-what-is-simulated) with disposable wallets and test addresses. If a payment seems missing, [check the existing project](RUNNING.md#funding-and-checking-a-payment) before paying again.

[Demo](#trying-the-demo) · [Stopping](#stopping-resetting-and-starting-a-copy) · [Sending](#sending) · [Receiving](#receiving) · [Events](#events-and-tickets) · [Payments](#payments-and-taking-money-back) · [Designs](#aura-points-and-designs) · [Usernames](#usernames-and-contacts) · [Emails](#emails) · [Navigation](#the-navigation) · [Operators](#operators) · [Public network](#a-public-network)

The version with the new look [ran on Stellar Testnet on 1 January 2027](evidence/TESTNET-RUNS-2027-01-01.md), with automated browsers. The other [Testnet runs](evidence/README.md), including those of ticket events and the keepsake, were played with earlier versions. Compared with `7493070e`, git shows no change in this version under `server/`, `prisma/`, `contracts/` and `docker/`, in `package.json` and `package-lock.json`, or in the three claim pages themselves (`BoundGiftPage.tsx`, `ClaimPassPage.tsx` and `QrClaimPage.tsx` in `src/pages/`), but the link **Create a gift of your own** under their receipts now leads to `/create`.

With the new look we have not tried a real wallet extension, real email or a deployment on a public server, nor ticket events and the keepsake on Stellar Testnet. Our own tests of it ran in Chromium. Two workflows on GitHub are set to play the three journeys of `npm run demo:verify` and the README's first walk on every push, on the local simulation: [one](../.github/workflows/studio.yml) in Chromium and [one](../.github/workflows/browsers.yml) in Firefox and in WebKit, the engine of Safari. We have tried the new look in no other browser, and not in Safari itself.

## Trying the demo

- The introduction at `/landing` has an **Enter NovaGift** link even with JavaScript off. Enable JavaScript to use Welcome and the rest of the app.
- Welcome and the header leave the network name blank until the server answers. While settings load, the gift form can briefly read **Stellar Testnet** and the **Guide** can describe optional features as off. Wait for **Local simulation** in the demo and reopen the topic if needed.
- The demo wallet signs in and approves payments automatically, even where the Guide describes an approval. For transaction prompts, start the simulation with `RIG_DEV_WALLET_PROMPT=1 npm run demo`.
- A demo wallet that an earlier version of NovaGift made in this browser gets no test XLM by itself after you change between the simulation and Testnet or reset the simulation. Open a project that still needs money and choose **Get test XLM**, then **Check again**.
- The browser must not be offline. The page of a ticket reads only while its tab is in view and the browser does not say that it is offline. On a computer with no network connection at all it can wait with **Checks resume when you’re back online.**, even on the local simulation, which needs no network itself.
- A copy whose simulated ledger was made by an older version of NovaGift can stop `npm run demo`. The message names both ways out: wipe that simulation, or start with `RIG_STUDIO_USDC_FUNDING=0`.
- The app does not give the inbox address. Open `http://127.0.0.1:24025/` plus the [port offset](RUNNING.md#start-it) for this copy and use test addresses because everyone with access sees the mail.
- The privacy notice can move under your finger while the page loads. If it stays open, press your choice again.
- Welcome has the same skyline in either theme. With no theme saved, Home opens in the light theme even on a dark system. Choose a theme under **Open navigation** → **Settings**.
- Expected refusals can appear in red in the browser console. Check the message on the page and the project state before treating one as a failed run.
- On a computer without a graphics card, or with graphics acceleration off in the browser, the processor may have to draw the 3D cards, and a page can then answer a press late. With four gift pages sharing one processor core, our test browser needed about 2 seconds for a press and 4.5 at most, against 0.2 seconds with 3D switched off. Give the page a moment before you press again.

## Stopping, resetting and starting a copy

- No lock keeps two commands apart that are typed at the same moment on one copy. A start, `npm run rig:down` and `npm run rig:reset` can then work against each other. Let one finish before you type the next.
- On a computer without `/proc`, a Mac for example, `npm run rig:down` cannot prove which processes are its own. It leaves the demo running, says so and ends with exit code 1. Press Ctrl-C in the demo's own terminal. We run NovaGift on Linux and WSL2. On 29 December a Mac with an Intel processor started and stopped the demo once, on GitHub's machine. We did not start it on GitHub's Mac with an Apple processor, because Docker is not available there.
- A demo that was started by an older version of the code keeps running after a newer `npm run rig:down`, which names what it left alone. Press Ctrl-C in the demo's own terminal.
- A start that was broken off by force, with `kill -9` for example, can leave processes and its record behind. The next start or a reset can then say that the copy is running. Run `npm run rig:down` by hand first.
- Deleting `.rig/`, or the whole clone, does not delete the database, which is kept in Docker. If that database holds payments, `npm run demo` in the same folder then refuses to start, because their simulated ledger is gone. Run `npm run rig:down`, then `npm run rig:reset -- --yes`, which wipes the old database. A new clone in another folder is told to choose another `RIG_PORT_OFFSET`.
- `npm run rig:reset -- --yes` removes this copy's whole local inbox folder, `.rig/mail/sim` at offset zero, with anything else that lies in it. Keep no file of your own there.
- The simulation and Testnet mode of one copy share one database container. `npm run rig:down -- --db` stops it for both, also with `--mode testnet`. The data stays, and the next start brings the container up again.

## Sending

### Starting or resuming a gift

- A gift you have not started to send is not kept: a refresh, or leaving **Create**, clears the form. That includes the **Gift Studio** tab and its **Use for this gift**: your design is kept, but the amount is 5 XLM again, delivery is by email, the expiry is the default and the note is empty. **Browse Gift Studio** inside the form keeps what you typed. Read the amount and the recipient again before you approve. Once sending has started, this browser keeps it and **Create** offers to continue.
- **Create** uses the email in the project name, so an address longer than about 90 characters can fail when the project is created. Use **Start over** with a shorter test address or choose **To a wallet** if available.
- Gifts made with **To a wallet** share the project name **Gift to a wallet**. Open the project and compare the full recipient address.
- When payment details cannot be read, the first step leaves open whether the gift is paid. Choose **Try again** so NovaGift checks before requesting money.
- If the amount due changes while a gift is being paid, the page goes back to **Continue sending** without saying why. Nothing is sent with the old approval. Seen in simulation.
- **Continue with the Studio version** can restore a draft’s earlier message, signature and design along with the updated recipient. Finish in the tab where you last edited it and review all four details.
- If **Start over** loses its answer, it can say it kept an unpaid draft that was removed. Reload and check **Projects**.
- An old tab can restart a discarded gift when you continue there. Reload before continuing because a fresh payment can follow, automatically in the demo.
- After an upgrade, **Your last gift** can show the original recipient and design from an older browser record. Follow its link to check the project before sending another.
- On a phone held sideways, two taps on **Send gift** can open and close the wallet review without confirming it. Tap once and check the full address before **Confirm and send**.
- Moving the test clock can put the estimated expiry on the wallet review out of step with the server. Use the deadline on the invitation.

### Working in Projects

- A Standard project sends up to 500 gifts. **Prepare funding** refuses a longer list before you pay. Keep up to 500 and start another project for the others.
- Leaving **Run it again** before **Create draft** answers and starting again can leave two unpaid drafts. Use **Delete draft** on an unwanted event draft. A Standard draft made this way has no such button, so leave it unfunded.
- A failure of **Save message** or **Prepare funding** can go unreported if you leave before the answer. Check the saved words, design and amount due when you return.
- Reopening **Add recipients** can restore an earlier list or wallet, and going back then forward during a save can reopen the form. Reselect the entry method and check the list before adding anyone again.
- In **Add recipients**, **CSV**, write an amount with a point and nothing between the thousands, such as `2.5` or `1000`. `2,5` and `1,000` are refused with the reason, also when another column stands behind the amount. `1.000` is 1 XLM; for such an amount the list asks before anybody is added. Behind an amount without decimals, anything that begins with a digit, such as a table or phone number or a date, is refused too: put it in quotes or move the amount column to the end. Compare the amounts in the table with your list before you add the recipients.
- A save that never answers can keep sending disabled. Reload and read the recipient list.
- An unconfirmed address edit can leave sending available for the listed address, including in another tab while the save is pending. Let the edit finish, then press **Refresh** and verify the address before sending.
- A tab following another window can show a new **Sent** status beside the old address. Reload the project and check who received the gift before sending a replacement.
- A lost send response can leave a general error or show unsent gifts, even on a quick return to the project. Press **Refresh** and read the list before retrying the same send, which cannot issue a gift twice.
- A send result can disappear if the gifts were collected while you were away. Read each recipient’s state and **Payouts**.
- A second tab on a paid gift can still report it unsent, and an old confirmation can outlast a collection or cancellation. Reload and check the project’s recipients, payments and balance.
- If another window sent, cancelled and took back a gift, **Create** can say nothing was sent. Open the project to see the history.
- If the first send is still pending and the wallet then becomes unable to receive, a refused retry can hide the first send’s success. Check that project before making another gift.
- A deposit can succeed even when a change to the recipients, message or design stops the send. Review the paid draft and finish it or take back the available money.

## Receiving

- Anyone with an ordinary email link can choose the payout wallet, even when the sender recorded a Stellar address. Keep the link private and use a wallet gift when the destination must be fixed.
- After a claim the page is headed **Gift on its way** until the payment is confirmed or reported as failed, however long that takes, also when the page has stopped checking. On a ticket it adds **Your gift is secured.** Both mean that the amount is set aside for the guest, not that it was paid. Only **Payment confirmed**, with a transaction hash, means paid. The host sees the payment under **Payouts**.
- If a page has shown **Payment failed** and its next reading finds no record of the payment, it says **Gift on its way** again. We have seen this only in a test that took the record away. In the app, the optional [archive job](#operators) removes such records. No second payment follows from it. Check the wallet.
- The app has no button to cancel an emailed gift. With a mistyped address its money is held until the link expires, and whoever gets the mail can collect. Check the address before you send.
- Opening the gift leaves no separate record for the sender. Check collection and payment in **Projects**.
- A different spelling of the same link or a browser that keeps no data can replay the opening. You can use the form during it.
- Changing motion settings mid-animation can shift the form slightly as the controls change. Check the selected field before continuing.
- An unknown wallet gift link and a link opened with the wrong wallet both say **A gift is waiting.** Check the link with the sender and sign in with the intended wallet on the same network.
- Losing access to that wallet prevents collection. The sender can choose **Cancel this gift** while it waits, or let it expire. Either way the money returns to the project, so take back the available funds there as well.
- A reopened group gift says **This gift was collected** once payment is confirmed. It does not say who collected it. Check the destination and hash on the receipt. Group gifts have no personal reply.
- **Activity** → **Received** shows only the newest 50 confirmed Studio payments, dated when NovaGift recorded confirmation. Use the wallet history for older payments or exact ledger times.
- On an upgraded installation, older envelopes can appear under **Sent** for the receiver too, and returned ones can be absent from both filters. Check **All** and the wallet history.

### Receiving as USDC

- USDC is offered only to a wallet that can hold it and only while the market gives a quote. XLM always stays the default. [Which wallets see the button **Let this wallet hold USDC**](RUNNING.md#receive-as-usdc) depends on how the address was entered.
- The ticket's page does not say beforehand that USDC is possible. The choice, or a sentence about a USDC trustline, appears only after a wallet address was entered. That sentence can stand beside a gift in XLM too: XLM needs no trustline. **Use my connected wallet** is also shown when no wallet is connected, and then connects one first.
- A new throwaway wallet can need a moment before Stellar shows it. The page looks again about every three seconds, ten times at most. Reload if USDC is still not offered.
- If Stellar's answer to that small change is unclear, the page looks for it ten times, which can take about two minutes with a slow service. It is not sent again meanwhile, and the gift can still be taken as XLM. If nothing is found, the page shows the transaction hash. Pressing the button again reads the wallet first.
- A phone let into the simulation with `RIG_PUBLIC_ORIGIN` cannot reach the simulated ledger. Its throwaway wallet starts without an account and cannot be made to hold USDC there, so take the gift as XLM.
- If the quote drops below the minimum shown before the claim arrives, the claim is refused. It counts toward the [request limits](RUNNING.md#sharing-a-network) but consumes neither the ticket nor project funds. In a shared pool, another guest can still take the last available gift. Check the new minimum and press again. The quote behind that minimum can be up to 15 seconds old. If the market falls in those seconds, the claim is accepted and the ticket is used. The payout then tries USDC three times and after that pays the gift in XLM. It never pays less USDC than the minimum shown.

### Thanking the sender or host

- On a personal email gift, a lost claim response or missing browser storage can leave a reload showing **This gift was collected** with no way to reply. Send before expiry in the collecting browser while the offer is available.
- After you collect through the invitation, the reminder’s link offers no reply, and after the deadline it says the link has expired. Open the link you collected with. It shows the receipt and, until expiry, the reply.
- For an event, only the browser that kept the claim response offers a reply, using the very ticket or saved-spot link used to collect. Keep that link and browser data because another link or the emailed receipt cannot restore the offer.
- **You collected this gift** reflects what the browser remembers, and a later user of the same profile and ticket can be offered the first guest’s reply. Use separate profiles and never infer authorship from that wording.
- A guest’s reply controls can shift the receipt slightly on a tall screen. Let the receipt settle before tapping and use **Skip** only if you want the offer dismissed in this browser.
- A second tab can leave the editor open after a reply was saved, and an incomplete confirmation can report failure after success. Reopen the receipt in the collecting browser before trying again.
- If you edit a note after an uncertain send, the original may already be saved and the edit may never go out. Only the first saved note stands, so do not depend on a retry to correct it.
- **Opened** can mean someone used **Mark all read**. Open the item itself to read it.
- Replies from the same minute can look identical, and **Show more** can miss one when the list changes. Reopen **Activity** → **Thank-yous** and check the gift or ticket inside each reply.
- Reloading a personal gift’s project loses its match to the opened reply, and event pages have no reply list. Reopen the note from **Thank-yous**.

## Events and tickets

### Planning and closing

- Once an event is created, the app has no way to change its dates, the number of gifts or their amount, and **End event** cannot be undone. Check them before you pay.
- A Standard project needs a budget: **Next** stays grey until you enter one, and the page does not say why. An event's budget can stay empty and follows its gifts.
- The wizard budget can be a ceiling while the project shows the cost of the gifts. Check the amount due before paying, for example 30 XLM for ten gifts of 3 XLM even with a ceiling of 100 XLM.
- The wizard accepts 5,000 gifts but a request by count creates at most 2,000 tickets. If the event has no tickets, use **Generate Codes** with a smaller number and then **Generate More**, before the scheduled end.
- The wizard offers **Pool (First-come, first-served)** and **Check-in (Event registration)**. A Check-in ticket pays the gift like a Pool ticket and is not an entry pass, so give it only to people who should receive the money. For API-only Assigned events, check every assignment because tickets generated by count can be unbound and a contact’s wallet can change.
- The wizard does not say which of the two suits a few guests whom you know by name. Keep **Pool** and send each of them a ticket with **Send invite**.
- The wizard takes no more codes than gifts. To invite more people, create the event first and choose **Generate More** on its page.
- With ticket events switched on, **Events** lists only those, which pay nothing. An event with gifts stands under **Projects**.
- If the end passes while the wizard is open, the event can be created without tickets. Leave it unfunded, choose **End event** and create one with later dates.
- A paid event can read **Funded** in **Projects** and **Draft** on its timeline until activation. Check the funding panel and choose **Activate event** while there is still time to claim.
- A ticket for an event that never opened can still read **Active** after its dates pass. Check the event window with the host because nobody can claim it.
- A device clock that is minutes off can hide a button or offer it too long. Correct the clock and reload because the server decides what is open.
- After grace the page hides activation, but the API can still activate a fully funded event until explicit closure. No new ticket claim can succeed then, so use **End event** and take back available funds.
- **Closed** in the list can coexist with **Active** on the timeline until **End event**, and a Standard project can remain active in storage after settlement. Check the current holds and payouts before requesting a refund.

### Handing out and claiming tickets

- A ticket downloaded before export tracking may have no export record. Check nobody has a copy before emailing it.
- **Download all PNGs** saves one file for each ticket that is still open and marks them as exported when you press it, before the files are saved. It leaves out tickets that are already assigned to an email address, even if that email failed. If your browser asks whether the page may save several files, allow it.
- **Send invite** warns when an address is already listed on another ticket of the event, but it does not stop you. If you send, that guest can collect both gifts. Look at **Invited** in the list of tickets first.
- After the scheduled end, ticket creation, new invitations and **Save My Spot** stop, even during grace. The host can still hand out existing tickets for use through grace while claims remain open.
- A ticket left open when the event closes can give a general refusal, or after an early **End event** wrongly say that the host has not activated it yet. No gift is used up. Reload to see that the event has ended.
- Keep the computer that runs NovaGift awake during an event. A guest who presses while it sleeps is only heard after it wakes, and is refused if the event has ended by then.
- A ticket or invitation reserves no gift, so the last gift can go while the form is open. An unsuccessful claim leaves the ticket unused, so try **Look again** if a hold may be released.
- The invitation email says that the event has a thank-you gift waiting and names the amount, also when the host has invited more guests than there are gifts. Who comes too late reads **No gift is free right now** on the ticket's page and is paid nothing. If you invite more guests than you have gifts for, tell them.
- In the host's list the ticket of a guest who found no free gift still reads **Active**, because it was not used. Once claims are closed, every unused ticket reads **Closed** there, and the list does not say whether its gift went back to the host: see **Refund to you** under **Payouts**. Under **Claimed** the list gives the day, not the time. The CSV file gives the time too.
- Guests are accepted within seconds, but paid one after the other, about 12 a minute. On Stellar Testnet, on 30 December, ten guests pressed within the same second: the first was paid after 7 seconds and the tenth after 52. The page can show a payment up to half a minute after it was made, and a minute or more after for a guest who has waited longer than two minutes. In a [simulated crowd of 500 behind one address](evidence/volume-2026-12-30.md) nobody was told to wait, and the last of 438 guests was paid after 37 minutes. Of 1,000 guests 880 were paid, the last after 75 minutes and 526 of them after more than 30. We ended that run by hand when all of these were paid, so how so large a crowd ends was not played. An open page looks for the payment by itself for 30 minutes (10 for a saved spot or an emailed gift), then asks the guest to open the link again later. The payment does not need the open page.
- Someone who sends about a hundred wrong ticket codes, or about a hundred made-up links of saved spots, within a minute keeps new guests, or guests with a saved spot, on the same network address waiting until the minute ends. With a rig mode in development or test, each limit rises to 1,000 per minute per address. Guests who have already opened their ticket go on.
- The choice of USDC is asked for at most 630 times a minute from one network address (600 with an opened ticket or a link, 30 without), because each question also asks Stellar. A guest over that sees only XLM and can claim it. After the minute, open the page again and enter the address: the app asks anew. For one gift it asks about at most five different addresses in five minutes.
- Anyone with a used ticket code can open the receipt and follow a public transaction to the full receiving address. Keep used tickets private too.
- An address shown with a ticket number on a thank-you is where the host directed the invitation, even if delivery failed. Treat it as neither the author’s identity nor evidence that the invitation arrived.

### Saved spots

- The host sees the email entered for **Save My Spot** and, after collection, the receiving wallet beside it. Use a test address you are willing to share with the host.
- A failed email or a timeout after 15 seconds triggers an attempt to undo the hold. A late link may be unusable, so check with the host. If the host has replaced the link meanwhile, which only the API can do, the spot stays under the newer link and the page says so.
- A crash before sending or a failed undo can leave money held without mail. Check the spot and use **Release spot** if it should be freed.
- A mistyped address holds the ticket for the wrong mailbox until the host uses **Release spot** or the hold expires. Check the address before **Send me the link**, and ask the host if no mail comes.
- Guests who lose their saved-spot link should contact the host.
- After release or expiry the same email cannot hold a second spot at that event. Ask the host about claiming directly while tickets are still open.
- With **After the event only**, collection starts just after the last second of grace, or of the event if grace is zero. A saved-spot page that is open then shows the claim by itself about a second later, by this device's clock, or when you come back to its tab. If that clock is wrong, press **Check again**: it looks at once and collects nothing.
- **End event** can leave saved spots collectible on their original schedule and does not bring reminders forward. Check each hold before counting the available money.
- **Released** means a spot ended before its recorded deadline. Check its current status and the available balance before reusing the ticket.

### Guest tickets and calendars

- An open ticket can still display its code offline. It hides the code when the last server time plus elapsed time reaches the scheduled end. A sleeping device can pause that timer. Reconnect to check for admission, cancellation, replacement or early closure. Door staff verify entry.
- Calendar exports are a one-time copy with no alarms or later updates. Remove the entry yourself if the event is cancelled. Keep private details out of event names and venues. The export blocks recognizable links, credentials and email addresses, but cannot recognize every private detail.
- Google Calendar links over 2,048 encoded bytes are unavailable. Download the complete `.ics` file instead. Two events with identical names, venues, times and zones can share a calendar identifier.

### The keepsake on Stellar Testnet

- One server offers the keepsake to one guest of one event at a time. The host has to withdraw that offer before another guest can get one.
- The setup on Testnet works only while Testnet runs protocol 30, the one it was reviewed for. On another protocol it stops.
- A keepsake on Testnet can cost more than the two we saved on 29 December 2026, which cost about 0.04 and 0.28 test XLM. The ledger keeps the uploaded program for a limited time, and when less than about 29 days of it are left, the next mint also pays to extend it, as the second of the two did. We estimate up to about 5.8 test XLM for a mint after weeks without one. The limit for both was 6.5 test XLM. It covers all but the top of the estimate, because the app compares it with the highest fee allowed, about 15 percent above the charge.
- The ledger keeps the entry that names a keepsake's owner for about seven days, unless something extends it. After that the entry is archived, not lost: a transaction that somebody pays for can restore it. The app does not do that.

## Payments and taking money back

### Before sending money

- **Activity** → **Sent** shows what the gifts cost, which can differ from what you paid in. Open the project to check deposits and refunds.
- A payment on another project can block this wallet without naming that project. Check recent projects and finish the outstanding payment first.
- **Create** can still offer approval without a configured funding account. If the wallet never opens and the page reports missing funding settings, ask the operator to check the setup.
- Another tab or device can show transfer details while the wallet is waiting for approval or a payment is in transit, even after a partial deposit appears. Finish or decline in the original wallet and check the project before using those details.
- A second tab of the same browser can keep the sentence that a payment is in progress in another tab, and the **Approve** button, after that payment was made and the gift sent from the first tab. The sentence is then out of date. Pressing the button there asks no wallet and pays nothing, because the server finds nothing due, and the tab then shows the gift as sent. A reload shows it as sent too.
- Paying by hand with copied details after approving in the wallet can pay twice. Taking money back returns everything that is not paid out or held for a guest, not only the excess. Send the gifts first. For an event, wait until the guests have collected and you can choose **End event**. Network fees are not returned.
- A missing or obsolete memo can leave a transfer in the distribution account with no project or refund button. Check the memo and ask the operator to review unmatched payments in `npm run ledger:check`.
- A deposit from any wallet but the project owner's is neither credited nor returnable in the app, even with the right memo. Pay from the wallet that made the project.
- A reservation or a payment record prevents draft deletion, but a manual transfer in transit can go unnoticed. Keep the project until the money arrives.
- After a decline, **Create** can require a reload to return to the form and **Start over** can be refused for a few minutes. Check the wallet and wait for the reservation to clear.
- Changing the amount can leave the old reservation in force for about two minutes. Wait for the time that **Check again** names and for a ledger close before retrying.

### When the result is uncertain

- After a reload, an unused approval and its **Check again** button can disappear, and blocked storage can hide a pending payment. Check the wallet and reopen the same project because the server still checks before preparing a new payment.
- A fast device clock can offer **Pay again** too soon. Use **Check again** first and check the wallet history before requesting another payment.
- A host whose computer clock is more than about 14 minutes fast is asked to sign in again and again. Set the clock.
- If the session ends during confirmation, **Create** may keep waiting. Press **Check again**, then **Sign in again** when prompted.
- A sign-in lasts 15 minutes. The page treats one with less than 30 seconds left as expired. A project, a ticket event or a guest's name that is only half filled in when it ends has to be typed again. Nothing that was created or paid is lost.
- A lagging ledger service can miss a recent transfer, incomplete history can block a new deposit indefinitely and an unmatched payment can leave **Create** waiting. Check the transaction hash with **Verify** on the project and ask the operator for help if it remains unresolved.
- **Look for a missing payment** reads the newest 200 transactions of the funding account. For an older payment use **Verify** with its hash.
- **Delete draft** checks up to 200 recent transactions of the funding account for an unfunded draft with a deposit memo. If all 200 fall within the period starting ten minutes before the draft was made, the draft is kept.
- After a Testnet reset, a kept database refuses deposits from wallets it already knows. Start with a new database.
- Testnet can delay or refuse requests. Check the wallet and ledger before treating a failed verification as a failed transfer.
- Two windows and a delayed ledger read can result in a request with an already used transaction number. If Stellar refuses it, check the earlier payment and retry only what remains due.
- A failed Stellar payment can still cost a network fee even if the page reports that nothing left the wallet. Check the fee in the wallet history.
- Clearing the transaction hash after a failed check can leave a message referring to the empty field. Paste the hash again before choosing **Verify**.
- If the first deposit is found just as you choose **Pay again**, the confirmation can still suggest looking for extra money. Count the verified deposits before requesting a refund.
- A refresh during a payment or claim can leave totals under reconciliation. Wait for the figures and payouts to agree before paying or taking money back.

### Refunds and late payments

- After a cancellation, a failed read can leave a freed amount in **Reserved**. Press **Refresh** before requesting it back.
- A late deposit during a refund and wallet gift send can leave **Create** saying the gift is covered. Check the project’s balance because sending still requires the full amount.
- A refund can read **Queued** for about 15 seconds. Check **Payouts** for confirmation before counting it as received.
- A gift can reach the wallet while the guest still reads **Payment not confirmed yet**. Finding the payment does not always let NovaGift record it. **Try again** can lead to another payment if Stellar’s service is wrong. Check the guest’s wallet first. If the gift arrived or you are unsure, do not retry.
- One worker takes mail and payments in the order they arrive, so a large send holds up every later payment and refund, also those of other hosts. It takes 20 jobs every two seconds, so a refund waits about 50 seconds behind 500 gift emails and about two and a half minutes behind 1,500, which several hosts together can still reach. The refund remains recorded against the project while it waits. Wait before asking for help.
- Visible projects usually update every 10 or 30 seconds while money can change, then stop on final figures. **Projects** updates every minute while its tab is in view and **Auto-refresh (60s)** is ticked. If it is refused for too many requests, it reads once more by itself at the time the server named and then goes on. Refused again, it waits for **Retry**. **Overview** updates every 30 seconds while its tab is in view, does the same after a refusal and waits for **Try again** after a second one in a row. After the first refusal it says **Try again after** a time although it then reads by itself, so you need not press anything. **Activity** is read when it opens and not again by a timer. Press **Refresh** for saved spots. For a late payment choose **Look for a missing payment** or **Verify** its hash, because neither **Refresh** nor a background job searches the ledger.
- A payment approved before closure can arrive after a refund. Use **Look for a missing payment** or verify its hash, then request the newly available amount separately.

### Funding an event from USDC

[This way of paying](RUNNING.md#fund-an-event-from-usdc) is on in `npm run demo` and `npm run demo:testnet`. Conversion leaves XLM in the owner’s wallet until a separate deposit pays the event.

- Only the throwaway wallet can pay from USDC. On Stellar Testnet that is for this computer's own browser only, so `--real-wallet` or a public address switches it off. With your own wallet pay in XLM.
- We paid for events from USDC through this page on Stellar Testnet only in our own runs on earlier versions, starting on 28 December 2026, always with an automated browser and throwaway wallets ([the transactions](evidence/TESTNET-RUNS-2026-12.md)). The price there is what the ledger's own test market asks, which can be far from the price on [Swap](RUNNING.md#fund-an-event-from-usdc). Only the direct route from USDC into XLM is taken, and when nobody sells directly, neither in the order book nor through the pool of the two, there is no quote. Horizon can leave the direct route out of its list when other people's test assets offer five cheaper detours; NovaGift then takes the price from the pool itself. The ledger can find cheaper offers: on 30 December 2026 the page estimated 8.44 USDC for 6 XLM, and the ledger took 4.79 ([run 11](evidence/TESTNET-RUNS-2026-12-30.md)). The price can move until the ledger carries the conversion out, and the ledger never takes more USDC than the maximum that you approved.
- A quote runs out after 90 seconds in the two demo commands and after 30 where nothing sets it. An approval that comes later is thrown away and no USDC is spent. Choose **Get a new quote**. The price can have changed.
- A decline can leave a warning about an earlier payment or conversion, even on a new event for this wallet. USDC is not offered while it stands. If you declined a direct payment in XLM, try **Fund with wallet** again. If you declined the conversion, use **Ask my wallet again** in the tab that prepared it. Or wait until about ten seconds after the time limit and choose **Check again**. The warning goes only when a later ledger shows that the payment was never made. The server looks at most every 15 seconds, so you may have to press again.
- A second tab may describe a conversion as a payment in progress. Finish or decline it in the first tab.
- A refusal caused by another window can linger while money is still due. Reload or check again after the first window finishes.
- After one conversion expires and another succeeds, a second device can show the earlier failure beside a fully funded event. Check wallet history for the successful USDC spend and leave the funded event alone.
- A wallet has one conversion at a time. An open quote or approval for one event holds back this wallet’s other events: a quote until it runs out, an approval for about two minutes. Finish it, or wait and choose **Check again** on the other event.
- If another payment funds the event after a conversion, the page may not say that the converted XLM is still in your own wallet. Check the wallet; nothing more is due.
- A deposit approval that is open in the wallet still pays the event if you edit the event meanwhile and its total stays the same. Decline it first if you want to change something. A changed total or an ended event is refused.
- After a reload, the page can offer to ask the wallet again for a conversion that was already sent. It is the same transaction, and the ledger takes it only once.
- With the keyboard alone, focus is lost once the event is funded. Tab forward to **Activate event**.
- The line that says what the event’s wallet holds is read at once and again six seconds after each confirmed change. If the ledger service is slower than that, it shows the older amounts. Press **Refresh** half a minute later.
- An event that was never paid from USDC no longer shows that line once it has ended and the page is loaded again.
- The record **Paid from USDC** lists the latest five such payments of an event, for its owner only.

### The Swap page

[Swap](RUNNING.md#swap) runs on Stellar Testnet only. Its prices are those of a test market.

- While the outcome of a swap or of a new USDC line is not known, nothing more can be sent from that page with that account. This holds for one browser tab. Another tab, browser or device does not know of it, so finish where you started.
- A reload keeps a transaction whose outcome is not known, if the browser lets the page store anything. It loses the receipt of a swap that Stellar has already answered, and the amount you typed. Check your balances and the wallet’s history before you swap again.
- The network service keeps only the last days. For an older transaction the page can say that it can no longer go through now, but that it is too old for the service to say whether it did before. Check the explorer link and your balances before you try again.
- A balance of XTAR that cannot be read shows **unknown**. XLM and USDC can still be swapped.

## Aura Points and designs

- Before **Prepare funding**, only the browser that created a Standard project knows its design. Check the preview there because another browser can use Silver.
- Using the browser’s Back button after **Browse Gift Studio** can lose form entries. Use **Back to gift**.
- Following an unlock alert before starting a send can discard typed fields, and **Use for this gift** from the clover can restore an older draft’s design. Choose the design on **Create** and check all fields and the preview before sending.
- A design that is no longer issued can block an old draft. Choose a current one or start over with an unpaid gift.
- If points cannot be read after reload, a paid gift with an earned design can ask for an unlocked one and refuse to continue. Reload or finish the paid gift in **Projects**.
- The clover can show a stale total without warning or a retry button, and different server processes can briefly disagree about a new unlock. Keep the tab visible and reload if the total or lock still looks wrong.
- Removing a favourite or unlocking a design while filtering can leave the preview on the previous design. Choose **All**, select the design again and check the preview.
- Two tabs of **Gift Studio** can both announce one unlock. Check the collection for what actually unlocked.
- The bell shows only five recent alerts, so an unread unlock can be missing. Check **Gift Studio** and use **Mark all read** only if you want to clear every unread alert.
- The three rarest designs need more gifts in this build than in older ones. A sender whose history comes from an older build can keep an alert that says such a design is unlocked while it is locked again, and gets no second alert at the new level. Go by the lock in **Gift Studio**.

## Usernames and contacts

### Which wallets can sign in

- With usernames off, sign-in verifies the wallet’s own key without checking its current authority. Even a retired key or one signer of a shared account can get control of deposited, unsent funds, so use only disposable single-signer wallets.
- With usernames on, a checked wallet whose own key cannot approve a payment alone is refused and cannot sign in to collect wallet gifts or take money back. Check eligibility before funding or sending to that wallet.
- A wallet whose own key can pay but has other signers or cannot authorize every operation can still use ordinary wallet features. Use the address because the stricter [username rules](api.md#sign-in-and-public-requests) prevent reservation, lookup and sending by name.
- Sign-in can still grant an owner session when checks are busy or unavailable, and may reuse a passing check for 15 minutes. This gap can be triggered deliberately and an unchecked session can control unsent funds, so never rely on the username switch to protect shared money.
- Adding a signer may leave an existing session able to look up and send by name until the next strict check, potentially about 30 minutes with cached checks and default sessions. Sign out and have the new signer arrangement checked before continuing.
- Shared signing has not been demonstrated with a wallet application on a live ledger or a deposit signed by two people. Keep these cases out of the demo.
- If you take longer than a minute to choose a wallet, the page stops waiting. A wallet picked after that is not connected and not asked for anything. Close the list if it is still open, then start again with the same button.
- For a wallet of your own we recommend Varial (formerly Freighter), switched to Testnet: [the steps](RUNNING.md#run-it-for-real-your-wallet-your-inbox). On another network it does not show the test money.
- LOBSTR is not in the list on Testnet or in the simulation, because we know of no Testnet setting in it. It stays in the code for the public network. A browser that connected with LOBSTR before is asked to connect a wallet again.
- xBull's browser extension (version 1.40.0) declares that it runs only on `https` pages and on `http://localhost`. This demo opens at `http://127.0.0.1`, where the extension is not there for the page: choosing xBull opens a window of xBull's website instead, a way that we have not tried. Rabet and Albedo connected at that address in our local simulation on 30 December 2026.
- One message says too little. **Projects** shows **Session expired** when a sign-in could not be verified, for example because another account signed it. No money moves. Choose the account you mean in the wallet and try again.

### Checking a name or contact

- A name preview can still point to a wallet whose signers changed. If adding the recipient is refused, check the address with the recipient before using it directly.
- If sign-in expires at **Confirm and send**, the form can ask for an address without explaining why, before creation or payment. Sign in, choose **Use a username** and repeat the lookup, checking the address even if confirmation reopens immediately.
- A refused username can leave the next step disabled while the page waits for a matching lookup. Sign in again and repeat the lookup, or choose **Review wallet address** when offered.
- After a reload **Create** can still be checking a recorded payment and hide the address option for a failed name check. Find the paid project in **Projects** and verify the full address there.
- Replacing a username with the same address in **Projects** can let **Create** accept payment before reporting a recipient change. Open the paid project and check the wallet and network before sending.
- A gift to a username on **Create** gives the recipient no advance alert. Use **Copy link** and give it to them privately.
- Home looks only at the 20 contacts changed most recently. It shows up to three with an email address or, if wallet gifts are on, a wallet address. Someone missing there can still be in **All contacts**. Choose **Try again** if Home says “Your contacts could not be read.”
- A contact with both email and wallet opens in email mode. Choose **To a wallet** for wallet-only collection and review the address.
- Starting over on an earlier gift can restore its details while a selected contact waits to fill the form. Check the actual recipient before sending.
- A contact save with no answer can leave the form open. Reload and check **Contacts** before adding the same person again.

## Emails

### Invitations and reminders

- An emailed gift includes the full personal message even though the field does not warn you. Leave private details out.
- **Gift emailed** and **Sent** can mean queued, and invitation mail can wait behind payouts. The worker tries five times within about half a minute. When the provider refuses a mail only because mails come too fast, it waits and is sent again for up to an hour, without using one of the five tries. If all five fail, the page still says **Gift emailed** and the money stays held until the link expires, when the sender can take it back. Check that the mail arrived and ask an administrator to requeue a failed one.
- A "You have a gift" mail that was held up can arrive after the gift has expired or was refunded. Its link then says that the gift expired, and nothing is paid twice.
- There is no resend button for ordinary gift email. With reminders enabled, a still-open email gift originally lasting more than 24 hours can get a last-day reminder.
- Saved-spot reminders wait for the scheduled end and grace when enabled. If at most 24 hours remain, look only for the last-day reminder.
- A signed-in project owner or administrator can request a replacement link for a saved spot. Rotation precedes delivery and never extends the deadline. Use the newest link before the earlier of the original expiry and the current collection deadline.
- The app has no button for that replacement, only the API. Without one the guest needs the original email or a later reminder, which has its own link.
- Failed ordinary mail is listed nowhere in the app. An administrator needs the job's number, from the worker's log or the database, to requeue it.
- Ticket events email each guest from the open page. With a provider that takes few messages a second a long list needs time: 120 guests took 75 seconds at two a second in our test. Keep the page open until it answers.
- The host's guest list reads itself again every ten seconds while the page is in view and online, and once a minute after the event. The time beside the heading says how old the list is. A slow reply or a request limit can delay the next update. A cancel or reissue of a guest whose reply or entry changed meanwhile is refused. A code that was only reissued in another window does not count as such a change.
- In the one hour a year that a device's own clock skips in spring, an event at exactly that hour in another time zone is shown one hour late on that device. The calendar entry is right.
- The guest list shows the last email result that was saved, but not for a guest who was cancelled one by one. While the event is open, **Email failed** has **Resend**; a cancellation is never sent again, so tell those guests another way. If the server stops while cancellations go out, guests who were not told can still read **Email sent**, which was an earlier message.

### Receipts

- Only confirmed ordinary emailed gifts and saved spots qualify for [emailed receipts](RUNNING.md#emailed-receipts). For a direct ticket claim, wallet gift or refund, check the payment on screen or in the wallet.
- The scheduler looks back 24 hours in real time, including on the first start after an upgrade. Expect mail for qualifying recent payments, even from before the upgrade, and use the ledger for older ones.
- A crowd can delay receipts. The same worker pays gifts and sends receipts. While no payout is slow it takes two receipts every two seconds, so the last of 200 people waits about three and a half minutes. A payout that waits for the ledger service delays them further. A long outage or backlog can push an unqueued receipt outside that day. Check the original receipt page or **Activity** without waiting for email.
- Refused receipt mail is retried at increasing intervals for about a day after it was queued. If it never arrives, use the transaction hash on the gift page.
- A crash or lost delivery response can cause duplicate mail, including another receipt after restart. Compare hashes because repeating a receipt does not repeat the payment.
- A link entered as a sender name appears as plain text in the gift email and receipt, but many mail programs make addresses clickable by themselves. Treat it as a label and use the transaction hash to check the payment.
- **Confirmed** gives the minute NovaGift recorded confirmation, which can be later than the ledger time. Look up the transaction for its exact time.

## The navigation

- After an account change inside a wallet app, previous project names can stay visible until reload even though payments check the account again. Reload and check the connected address.
- A restored address can reveal the last gift’s amount and recipient on **Create** before the wallet confirms it. Choose **Disconnect wallet** before handing over a browser or use a different browser profile per person.
- **Your projects** on **Overview** and the navigation search show unmasked project names, which can contain recipient email addresses. Use test data for screen sharing and check **Create** for earlier gift details too.
- An administrator’s **Your projects** can include every host’s work. Use a regular wallet for a personal view as in the default rig.
- **Search projects** under **Open navigation** can change the selection if the list updates while you type. Check the highlighted name before pressing Enter.
- A search term stays in the field when the sign-in runs out while the wallet is still connected, even though the results disappear. **Disconnect wallet** clears it. Use it before handing over the browser.
- A refused project list can blame the internet address when the wallet hit its own allowance. Wait until the displayed time before trying again and check the [request limits](RUNNING.md#sharing-a-network).
- If the server refuses the project list for too many requests, reopening the menu during the wait will not fetch a new list. **Try again after** can stay on the screen past the time it names. Then open **Overview**, **Projects** or **Activity**, or reload.
- A price panel can keep an older quote without warning after a failed refresh. Use a fresh quote for a conversion because the displayed price is only a reference.
- With **Your last gift** present, browser Back can return slightly above the previous position on **Create**. Scroll down to find it.
- A default expiry changed in another window applies after reload. Check the expiry on the current form because that is what will be used.
- **Necessary Only** still keeps theme and motion. **Keep my default expiry in this browser** also controls the local profile. Check **Settings** before leaving a shared browser.
- A large profile photo can slow the tab even within the 8 MB limit. Choose a smaller JPG, PNG or WebP file.
- The bell reports thank-yous and design unlocks but gives no Studio collection or expiry alerts. Check **Activity** or **Projects**.
- **Open Now**, **Look up**, **Send invite** and **Delete** stay grey until you enter or select something, and the page does not say so. On an open event the ticket chart takes the keyboard focus without a name for a screen reader.
- The large headings of most pages use Georgia, a font that is not part of this repository. A device without it shows its own serif, so a heading can look different and break at another place.
- **Clover Passes** (`/passes`) appears in the header, on Home and in the menu only with ticket events on. Clover Passes opens as a guest page, without the header and the menu. The arrow and the NovaGift signature at the top lead back to Home.
- Before 1 January 2027 the gift form stood at `/`. An old bookmark or a browser history entry for `/` now shows Welcome. Choose **Create a gift** there, or open `/create`.
- In Clover Passes the picture of a pass cuts a long name with “…”. The event's name stands in full beside the picture. Open the pass to read the holder's name in full there.
- In **Blend Collection** (`/blends`) the bottles are for looking only. None can be chosen for a gift, sent, priced or claimed. Without WebGL 2 the page shows still pictures.
- If the server's answer to **Activity** is cut off on the way, the page can show a technical sentence from the browser. Choose **Try again** there or reload the page.
- The new look did not change how a wallet is restored or how a change of account is noticed. The two limits at the top of this section apply as before.
- After a failed read the bell can wait 30 seconds even if the connection returns immediately. Wait for the next check or open **Thank-yous**.
- Signing in from **Thank-yous** on **Activity** without a connected wallet can ask your wallet to sign twice. Approve both sign-in messages. Neither is a payment.

## Operators

- The server program itself (`server/src/server.ts`) answers only the API and serves no pages. In the demo and in the Docker stack, Vite serves the pages and answers a reload of `/create` or any other address of the app. If you host a built copy, set its web host to answer those addresses with `index.html`. Otherwise a reload there finds no page.
- One frontend test, `routes /swap only when on` in `src/pages/Swap.test.tsx`, can run out of time on a heavily loaded computer. It passes when it is run alone: `npx vitest run src/pages/Swap.test.tsx`.
- Never go back to an old database backup while money is outstanding. The app can pay again, forget a gift it had promised or return the wrong amount. Follow the [operating precautions](RUNNING.md#before-any-public-demonstration).
- All events on one server pay from one account, which also pays the network fees. If it holds less than all promised gifts and their fees, the gift that waits can belong to another event than the one that caused the gap. The guest reads "Payment not confirmed yet", the host "Not confirmed". Add XLM to the account, then retry the payment.
- One unresolved signed payout holds up later payments from the same account. If the ledger service never answers the last look at the recipient's account, the app signs that gift anew up to three times, each time only after the earlier signature has run out, and then marks it as failed. Measured on the simulator, six gifts behind it waited 14 minutes and were then all paid. A guest can cause a similar wait: if they set their wallet to require a memo after claiming and before the gift is sent, payouts behind theirs wait about 13 minutes, and their own gift is marked as failed. Several such gifts can add up. Retry the failed one when the service answers again, or once the guest has turned that setting off. A failed account read before signing can also leave a job waiting indefinitely. Check the ledger and restore account reads before retrying.
- A payout that can no longer arrive, because its time is over or another payment took its number, is signed anew up to three times in a row. The count is kept when the worker restarts. One that failed on the ledger is signed anew under rules of its own. All of them count among the five payments described below. If the server's clock runs behind the network's, a payout can use up its five payments without one going through. Keep the clock synchronized. Investigate the failed job and its ledger history before requesting another attempt.
- After a lost answer, NovaGift normally needs two matching readings at least ten seconds apart, the second on a newer ledger. Other payouts may wait. **Try again** can use a reading already made. For a payment already given up, one further hash lookup can allow another payment. A successful answer to a submission can be enough to record the gift, for USDC once delivery is verified. A false success can mark an unpaid gift as paid or credit a deposit that never arrived.
- After a lost answer, NovaGift checks a payment found by its hash against account history, first at the indicated position and then, if needed, among the newest 1,000 entries, fewer on a slow network. While that result cannot be verified, the payment remains unresolved. A paid guest may be waiting only for the booking. A refused payment leaves the guest waiting for money. The payout usually reaches **Not confirmed** after about five minutes, but checking can continue longer. **Try again** requests another check and may queue a replacement. If the hash lookup finds nothing, separate ledger checks can establish that the original payment can no longer arrive.
- Before replacing a payment previously given up, NovaGift checks its hash. If the original payment was mistakenly given up and that lookup still reports failure or cannot find it, a second payment is possible, even automatically. This includes payments from older versions. Before pressing **Try again**, check the recipient's wallet for the original payment. If it arrived or you are unsure, do not retry.
- If the service is wrong twice in the same way about a payment that went through, the gift can still be paid again, and once more for each payment it is wrong about. A gift can also be recorded as paid when it was not.
- NovaGift sends at most five different payments per gift by itself, even across restarts. Before signing another it checks earlier payments by hash. A reported success leads to further checks. A lookup error can delay signing. A wrong answer of “failed” or “not found” can let the guest be paid twice.
- After an outage, check each guest’s wallet promptly, before a large send. Press **Try again** only if you are sure the gift has not arrived. Deposits count among the newest 1,000 transactions. Missing history can leave the XLM held even when the hash is found. A gap alone does not allow a new payment.
- A payout that stopped after given-up payments reads **Not confirmed** and says how many were reported as failed and how many never arrived in time, but not while the last signed payment is still being checked. An expired payment counts as well, and so does a conversion to USDC that failed after it was signed, so a gift asked for in USDC can need a press before it is paid in XLM. A price that is refused before anything is signed does not count. Until five are used up, one **Try again** can send all that are left; after that each press allows one more payment. Before you press it, check the ledger for payments to that guest: if the service is still wrong, the guest is paid once more. After a return to an older version of NovaGift this limit rests.
- A gift whose payout failed can be tried again but not cancelled; its money stays reserved.
- While the service stands still at one ledger, or names another failure at every look, a payout waiting for its second look keeps reading **Signed, being sent**. If the service once names a ledger far ahead of the real one, the wait begins again at the next real one.
- Keep the distribution account open until every payment that was sent has been recorded, also those of payouts that read **Not confirmed**. If it is merged into another account before a payment is recorded, NovaGift cannot record that payment any more.
- NovaGift compares the USDC amounts in the list of operations and the payment result. If they differ, the payout can reach **Not confirmed** although the guest was paid. Agreement alone does not guarantee recording. NovaGift must also verify the payment and its minimum amount. If only one amount is given, a wrong one can appear in the receipt, mail and Activity. If the guest was paid or you are unsure, do not retry.
- The worker sets no time limit for the database's answers. If the database stops answering without closing its connections, payouts can stand still until the worker is restarted.
- `/api/health` answers with HTTP 200 also when the database or Stellar cannot be reached. Read the `ok` field in its text, not only the status.
- After a crash, locked jobs can take about a minute to become available and older payments can go first. Let the backlog drain and check payment hashes before assuming a new payout failed.
- A mail server that accepts ordinary mail without answering can delay subsequent payments for about five minutes. No setting limits this, because only receipts have their own 15-second limit. Restore the mail server first.
- Multiple schedulers can open more receipt jobs than intended despite one job per payout. Run one scheduler.
- Scheduler health reflects expiry and reminders even if receipt processing fails. Inspect the separate `receipts` status and its last result.
- `npm run ledger:check` gives no result for an account with 5,000 or more transactions.
- After a refund on Testnet, the setup check can ask for more XLM in the distribution wallet than is owed. `npm run ledger:check` gives the right figure.
- A database fault while a gift expires can leave the guest marked as issued although the gift has expired, and reloading does not mend that. The balance can show money as available for one reading while a guest collects it. Reload the project then. The money check also does not notice a collected gift that belongs to no event.
- The search for missing receipts can read old rows too and its cost on a large PostgreSQL database is unknown. Measure it and index the lookup before scaling up.
- A database error can put a row value in a server log. This was seen with an injected failure, so keep logs private and inspect them before sharing.
- Project administrators can see the message and username of a wallet gift, and database access can reveal private replies and pending mail. Restrict access using the [operating precautions](RUNNING.md#before-any-public-demonstration).
- The optional archive job removes finished and failed payout records after 30 days by default. A failed payout or refund can then no longer be retried and its money stays held. The totals of an ended event no longer match the payouts that are left, so its open page keeps reading every 10 seconds and says that the figures are being reconciled. Aura Points, event replies and open receipts can also be wrong. Leave the job off, and check the ledger and host records if it ran.

## A public network

These are conditions for any future public deployment. Keep this build private and use test money only.

- A server started without `CLAIM_SHORT_DOMAIN`, `EMAIL_FROM` or `CORS_ALLOWED_ORIGINS` falls back to built-in example addresses that may not belong to you. An older invitation email would then carry its gift link to one of them. Set all three to addresses you own before using a real mail key. The demo and Docker set a local link address and send their mail to an inbox on this computer.
- An old database backup is dangerous while money is outstanding. The app can pay again, forget a gift it had promised or return the wrong amount, and `npm run ledger:check` cannot show a claim, saved spot, cancellation or refund request that was accepted after the backup and never paid. Never restore one without comparing it with the ledger and the records of hosts and guests.
- Deleting a project can strand a later transfer. Retain the memo and its owner so even a delayed withdrawal can be credited and returned.
- A finished project can receive more money after the last visit. Run a job that searches for and reconciles late deposits.
- A sign-in signature alone may fall short of the account’s required authority. Require the signatures needed to meet the account threshold at sign-in.
- A session can outlive a signer change. With usernames on or off, read the wallet afresh before sending a funded project, changing or removing recipients, revealing ticket codes, cancelling or refunding, and stop unless the read succeeds and the wallet’s own key alone can authorize payment.
- `POST /api/qr/passes/issue` shows whether an email holds or has collected a spot. Check the ticket before the email and give one answer for both cases.
- The server no longer has the paths of the first personal gifts (envelopes), from before Studio. An older installation that still holds such gifts can show them under **Activity** and in the bell, but nobody can open, cancel or return them through this server. Look for open ones before you update such an installation.
- The server logs the internet address and browser with every request, and the privacy notice names only the browser, and only for wallet events. Name both there and set how long logs are kept.
- Sending wallet gifts reads every recipient’s wallet on the ledger, one after another. We expect a long list to take a minute or more on a public network and to use much of the ledger service’s allowance. Nothing is sent when a read fails. Measure it and read the wallets together under the shared limit below.
- Concurrent requests can exhaust the network service’s capacity. Enforce a shared limit on ledger reads across all callers before opening public access.
