# More to try in NovaGift Studio

Start with [how to run](../README.md#quick-start) and [the first walk](../README.md#what-to-try-first). Everything here works in the simulation of `npm run demo` unless it says otherwise.

## The same app on Stellar Testnet

The version with the new look [ran on Stellar Testnet on 1 January 2027](evidence/TESTNET-RUNS-2027-01-01.md), with automated browsers. It has not met a real wallet extension, real email, a public server or Safari. The other [Testnet runs](evidence/README.md), including those of ticket events and the keepsake, were played with earlier versions. Compared with `7493070e`, git shows no change in this version under `server/`, `prisma/`, `contracts/` and `docker/`, in `package.json` and `package-lock.json`, or in the three claim pages themselves (`BoundGiftPage.tsx`, `ClaimPassPage.tsx` and `QrClaimPage.tsx` in `src/pages/`), but the link **Create a gift of your own** under their receipts now leads to `/create`.

Stop the simulation first. Both modes use the same address, so open Testnet in a fresh browser profile.

```sh
npm run wallets -- create
npm run wallets -- fund
npm run demo:testnet
```

| Line | It worked when |
| --- | --- |
| `npm run wallets -- create` (once per clone) | It ends with `Next: npm run wallets -- fund`. The keys are disposable and stay in a private file on this computer. |
| `npm run wallets -- fund` | The host, distribution account and guest A read `funded by Friendbot`. Guest B and the sign-in key are skipped on purpose: a payout creates guest B's account. These accounts belong to the server and to the automated run. Your browser makes a throwaway wallet of its own and asks the public faucet for its test XLM. |
| `npm run demo:testnet` | The terminal says `NovaGift Studio rig is up (testnet mode)`. |

Payments are now public transactions on Stellar Testnet, with links to Stellar Expert. Time is real and mail still stays in the local inbox. To pay an event from USDC here, the host's wallet needs some USDC first. Open the **Studio** address the launcher prints. After sign-in choose **Open navigation** → **Swap**. Choose **Add USDC to my wallet**, enter `100`, wait for the quote and choose **Swap XLM for USDC**. **Swap** can also change USDC back into XLM. To return to Projects choose **Open navigation** → **Studio Projects**. On 28 December 2026 those 100 test XLM gave about 37 test USDC, and an event of 6 XLM then cost about 9.4. **Swap** takes its price from Soroswap's pools, while paying an event from USDC and receiving a gift as USDC take theirs from the ledger's own market. The two prices can be very different, so the USDC you get for 6 XLM may not pay for a 6 XLM event. This works only with the throwaway wallet in this computer's own browser. It is off with `--real-wallet` or a public address. See [the full Testnet steps](RUNNING.md#run-against-stellar-testnet-with-disposable-wallets), with an online check and the automated run.

## Send one gift

1. Open **Welcome** at `http://127.0.0.1:25173/welcome` and choose **Create a gift** (`/create`). Wait for **Local simulation** (on Testnet the page says **Stellar Testnet**). Each browser profile gets a disposable wallet. If disconnected, choose **Connect your wallet to send** on the form.
2. Keep 5 XLM. Enter `guest@example.test` in **Recipient email** and a test signature in **Your name**. Choose an unlocked **Skin**. Try **Preview recipient experience**, then **Back to design**.
3. Press **Send gift** once. The demo signs automatically. **Gift emailed** appears as soon as the email is queued. It can take a few seconds to arrive. If the wallet lacks XLM, use **Change the amount** when offered.
4. In a **second browser profile** (this is the recipient), open the local inbox at `http://127.0.0.1:24025/`. Find the newest gift for that address, check the deadline and follow **Collect your gift**. Anyone with the link can choose the receiving wallet.
5. The gift normally opens by itself once in this browser. Choose **Use my connected wallet**, check the address, keep XLM and press **Claim 5 XLM**. Wait for **Gift received**. **View receipt** shows the transaction hash. The inbox should soon get a receipt with the same hash. On the gift page choose **Send a thank-you**, pick a note and press **Send**.
6. The receipt has no tabs. As recipient, choose **Create a gift of your own** to get back to the app, then **Activity** → **Received** → **View**. As sender, use **Activity** → **Sent** → **Open** for the project. Open the bell to read the reply, or choose **All thank-yous**.

## Gifts to a wallet and usernames

In **Contacts** (`/contacts`), choose **Add Contact** and save a name and an email address. Then choose **Send a gift** for that contact. Check the filled address in Create. With wallet gifts enabled, a wallet-only contact works too.

[Enable wallet gifts and usernames](RUNNING.md#demo-settings) to try both. They start off. Only the designated wallet can open and collect a wallet gift, even if someone else gets the link. With usernames on, a checked wallet can sign in only if its own key alone can approve a payment. A name identifies one wallet on one network. [Check the full address](RUNNING.md#send-to-a-wallet-or-username).

## Run it again

Choose **Run it again** on a configured project to start an unpaid draft. [Review what carries over](RUNNING.md#design-a-gift-and-run-a-project-again) before adding new recipients or dates.

## The private thank-you

After confirmation, a personal gift or event ticket allows one private reply. Emailed gifts and saved spots also get an emailed receipt. Direct ticket claims, wallet gifts and refunds get no receipt email. The host can see the email used for **Save My Spot**. For a wallet gift, keep the link to reply later. See **Activity** → **Thank-yous**, [reply rules](RUNNING.md#the-private-thank-you-and-the-notifications-bell) and [exchange checks](RUNNING.md#rehearse-the-gift-exchange-and-the-double-payment-guard).

*The first picture shows the former sidebar. On the recipient's receipt the button now says **Create a gift of your own**. The last picture shows just the reply.*

| Gift emailed | Thank-you sent | Reply opened from the bell |
| --- | --- | --- |
| <img src="screenshots/exchange-gift-emailed.png" width="300" alt="The sender sees Gift emailed"> | <img src="screenshots/exchange-receipt-thank-you.png" width="150" alt="The recipient has sent a thank-you after collection"> | <img src="screenshots/exchange-bell.png" width="260" alt="The sender opens the reply from the bell"> |

## Finding your way around

On the optional introduction at `/landing`, **Enter NovaGift** opens Welcome at `/`. On Welcome, choose **Explore NovaGift** for **Home** (`/home`) or **View Testnet records** (`/verify`) for our own earlier runs on Stellar Testnet. Under **Who’s it for?** choose **Create a gift** or **Open a gift**. When signed in you can also choose from up to three of your own contacts. Check the address on the form. **All contacts** opens your address book.

The tabs in the header lead to **Home**, **Gift Studio**, **Contacts**, **Activity** and **Studio**. With ticket events on, **Clover Passes** appears after **Contacts**. Home and the menu lead to the same page under the same name. Clover Passes opens as a guest page, without the header and the menu. The arrow and the NovaGift signature at the top lead back to Home. **Studio** takes you to **Projects**.

On a computer or a phone, use the three-line button named **Open navigation** for **Create**, **Open**, **Guide**, **Settings** and **Overview** (`/overview`), where you can see designs and recent projects. The menu's **Studio** group has **Projects** and **Gift Studio**, with **Events** between them when ticket events are on. Once signed in, type part of a name in **Search projects**. Check the selected name before pressing Enter. With a wallet connected, the button named **Balance** opens **My wallet**. It shows a wallet icon in place of the word when the header is short of room. **Disconnect wallet** disconnects immediately.

**My profile** sets a display name and photo for this wallet in this browser only. On a phone, choose **Open navigation** → **My profile**. In the privacy notice, **Keep my choices too** saves them across visits along with the default expiry. **Necessary Only** still keeps theme, motion, sign-in and started gifts. The [server can log wallet events](api.md#sign-in-and-public-requests).

## Aura Points

Once you sign in, press the clover in the header to see the points your wallet has earned for delivering gifts to others. The number and the word **Rewards** stand beside it only when the header has room. In **Gift Studio** (`/skins`), try **Original designs** or browse the collection. **Use for this gift** opens Create. **Customize** → **Set as default** saves an unlocked design for new gifts and projects in this browser. See [how designs unlock](RUNNING.md#design-a-gift-and-run-a-project-again).

In Gift Studio, **Blend Collection · Preview only** opens `/blends`. Green Blend opens first. Rose Pop and Lava Pop are the other two. Use **Previous design** and **Next design** to change the bottle and **Preview opening** to open it. Drag or use the arrow keys to turn it. The bottles are a preview only. None can be chosen for a gift, sent, priced or claimed. **All designs** returns to Gift Studio.

## Other assets

Every project's balance and refunds are in XLM. USDC comes in at the two ends.

- **A host pays a QR event from USDC.** The host's wallet converts USDC into exactly the XLM due, then deposits that XLM. On by default in `npm run demo` and `npm run demo:testnet`. On Testnet only for the throwaway wallet in this computer's own browser.
- **A guest receives a ticket, saved spot or emailed gift as USDC.** The wallet must be able to hold that USDC. In `npm run demo` every new throwaway wallet in a browser on this computer can. A new wallet on Testnet cannot yet, and the claim page then offers **Let this wallet hold USDC** for the connected wallet. If the conversion fails, the guest can be paid in XLM instead. Gifts to a wallet are paid in XLM only.
- **Swap** (`/swap`) is a separate page. It runs on Testnet only and swaps test XLM, Circle's test USDC and XTAR through Soroswap.

See [settings and steps](RUNNING.md#other-assets).

## The three journeys of `demo:verify`

1. **Volunteer Night.** The host sets up two QR tickets worth 3 XLM each. A partial deposit leaves activation locked. Another event's payment cannot fill the gap. The host pays the balance and activates the event. One guest claims. Another chooses **Save My Spot**, then claims from a reminder. The payout creates that guest's account. A guest of the other event, whose wallet can hold USDC, takes that 3 XLM ticket as 0.75 simulated USDC.
2. **Standard gifts.** The host pastes two rows from [the sample CSV](../samples/standard-3.csv), adds one recipient by hand and deposits 9 XLM. Two people collect 3 XLM each. The third link expires. The host takes back 3 XLM.
3. **One gift from Create.** A double click sends a single 5 XLM gift. The recipient sees the design and note and collects once. A second gift tests a reload during payment. Its expiry and refund run only in simulation because the shortest expiry on Create is one hour.

[The first walk of the README](../README.md#what-to-try-first), an event paid from USDC, is none of the three. For that walk, follow [Checks in the README](../README.md#checks) on Linux or WSL2 with tmux and a [disposable, nonzero offset](RUNNING.md#record-the-usdc-journey). The test wipes the simulation at that offset before and after it runs.

These pictures come from earlier versions on the local simulation. The pages look different now. The picture of **Create** shows the former sidebar. Today look for a seal beside **Create a gift**. The other three pictures were taken on 24 December 2026. The funding panel has since changed. The ticket receipt now offers **Create a gift of your own**. Before collection the gift shows the time and time zone as well as the date of expiry.

| Two verified deposits | Ticket receipt | Create | Before collection |
| --- | --- | --- | --- |
| <img src="screenshots/studio-funding-after.png" width="260" alt="Volunteer Night funding panel after the second deposit"> | <img src="screenshots/guest-receipt-phone.png" width="150" alt="Confirmed 3 XLM ticket payout in a phone-sized browser window"> | <img src="screenshots/front-door-form.png" width="300" alt="Create with the form filled and a live preview"> | <img src="screenshots/front-door-recipient-phone.png" width="150" alt="The emailed gift before collection in a phone-sized browser window"> |
