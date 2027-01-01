# NovaGift Studio browser API

These are the calls behind [the demo](../README.md#quick-start). Paths are relative to the web origin. The [browser clients](../src/api) exchange JSON with the [mounted routes](../server/src/server.ts). They also talk to the selected Horizon for accounts and transaction submission. Use the simulator or Stellar Testnet only.

Amounts ending in `Atomic` are integer strings in ten-millionths of the named asset. Form amounts and budgets are decimal XLM. A successful claim reserves a payout. Look for `confirmed` and its transaction hash before counting it as paid. Keep sessions, signed transactions, links, ticket codes, reply credentials and private records out of logs.

The optional introduction at `/landing` links to Welcome at `/`. Welcome (`/welcome`) reads the network name from `GET /api/qr/settings`. Its links open Home (`/home`), Create (`/create`), Open (`/open`) and Testnet records (`/verify`), a fixed list that reads only the same network name. **My profile** stores the display name and photo per wallet in the browser. Neither field goes to the API. **My wallet** uses the balance and price reads below.

## Sign-in and public requests

| Request | What the browser uses |
| --- | --- |
| `POST /auth/sep10/challenge` | Send `account`. The browser retries once after a network failure before asking the wallet to sign. |
| `POST /auth/sep10/verify` | Verify the signed challenge and receive a session for that wallet. A used or expired challenge triggers one fresh sign-in attempt. |
| `GET /api/qr/settings` | Public for 60 seconds in cache. Returns `network`, `minGiftAtomic`, `newWalletMinAtomic`, `pointsPerGift`, `boundGifts`, `verifiedNames`, `usdcPayouts`, `usdc` and `studioUsdcFunding`. The last flag controls host conversion independently of guest payouts. `usdc` describes the payout asset or is null. |
| `GET /api/prices?symbols=XLM,USDC` | USD reference prices, including the source. See [the simulator rates](RUNNING.md#other-assets) before comparing a conversion quote. |
| `GET /api/wallet/balances/:account` | Classic asset balances for the displayed address. |
| `POST /api/events` | Wallet events such as connection or disconnection. The server can log an address prefix, browser, IP address, event metadata and time. |

Project, contact, name, Activity, notification and reward calls use the signed-in wallet's bearer session. A session can expire while the wallet stays connected. For a rate refusal (`429`), observe `Retry-After` or `retryAfterSeconds` when supplied. See [limits](RUNNING.md#sharing-a-network).

**Signer checks.** With usernames off, verification checks the signature without consulting the ledger for signer weights. With usernames on, [verification](../server/src/routes/auth.ts) returns `403 unsupported_signers` when a checked account’s own key has zero weight or falls short of the payment threshold. A successful response includes `token`, `sub`, `server` and, with usernames enabled, `accountStatus`. The [signer rules](../server/src/lib/signer-policy.ts) distinguish these cases.

| `accountStatus` | What the session permits |
| --- | --- |
| `active` | The account’s own key is its only signer and meets every threshold. Reservation also requires a fresh check. |
| `pending activation` | No account yet. Lookup is available, but reservation must wait for activation and a fresh sign-in. |
| `unsupported signers` | The account’s own key can pay alone but the stricter name rules fail. Ordinary wallet actions still work. Lookup, making a name visible and adding a recipient by name return `403 sole_signer_required`. |
| `not checked` | An unavailable, incomplete or rate-limited check can still yield a session. Lookup, showing a name publicly and adding by name require a checked session (`403 checked_session_required`). |

Sign-in may reuse an active check for up to 15 minutes. Owner actions on funded projects can rely on the session without a fresh check. Read the [signer limits](known-limits.md#usernames-and-contacts) before paying.

## Activity and the bell

**Received.** [GET /api/activity/received](../server/src/routes/activity/received.ts) takes the wallet from the session alone and returns `{ gifts }` with private, uncached results. It takes the newest 50 confirmed ticket, saved-spot and Standard gift payouts to that address, ordered by confirmation time then job ID descending. There is no next page. Refunds and pending payments are excluded.

Each item contains `amountAtomic` and `assetCode` for what arrived (including USDC), `confirmedAt`, `txHash`, nullable `explorerUrl`, nullable `senderName`, nullable `title` and `presentation`. Wallet gifts have no title here. The response omits the private message, recipient email field, claim link, code, row IDs and sender address.

**Sent.** [Activity](../src/components/activity/ActivityView.tsx) shares `GET /api/qr/projects` with Projects, Overview and navigation search. Activity filters to the session owner even for administrators, skips stored drafts and masks email addresses in displayed project titles. Overview and search show the original names. The separate `GET /api/activity` supplies older envelope records.

Each Standard row uses the prepared budget, including expired gifts. For events, [progress](../src/lib/projectProgress.ts) counts up to the smaller of the ticket count and pool size. The amount covers confirmed and pending gifts, including valid holds, at the event’s XLM rate per gift. After claims close unused places drop out of that amount. Rows with nothing sent disappear. Use funding and payout reads for actual deposits and payments.

| Request | Result |
| --- | --- |
| `GET /api/aura` | Points and design unlocks for this wallet. |
| `GET /api/notifications` | `data.recentNotifications` and `data.totalUnread`. Reading also checks for missing unlock alerts. Activity requests `type=thank_you` with `limit` and `offset`. Alerts omit reply text. |
| `POST /api/notifications/:notificationId/read` or `POST /api/notifications/mark-all-read` | Mark one or all read. |
| `POST /api/thanks/notifications/:notificationId/open` | Return the private reply to the sending wallet or event host and mark the alert read. An event has `event.name`, `event.ticketNumber` and nullable `event.emailedTo` in place of `recipientLabel`. The address is for the ticket invitation, never proof of who replied. |

## Contacts and usernames

- `GET /api/contacts` takes `q`, `tag`, `page` and `pageSize`. The result has `items`, filtered `total`, `page`, `pageSize` and `book`. The counts `book.total`, `book.vip` and `book.team` cover the whole visible book. A checked contact can have `nameMoved: true` if the saved username now resolves to another wallet. The new address is withheld.
  - Home reads no contacts until sign-in. It reads the first page of the wallet's address book, most recently changed first, and reads it again when you choose a contact. The ID, display name, email and wallet address must still match. The contact goes to Create in the router's state, outside the URL. An administrator's book can also include older contacts without an owner.
- `POST /api/contacts` adds a contact, `PUT /api/contacts/:id` edits it and `DELETE /api/contacts?id=…` accepts comma-separated IDs. `POST /api/contacts/import` takes `csv` and reports row results. Separate tags with a vertical bar or semicolon. `POST /api/contacts/:id/check` refreshes a contact check.
- With usernames enabled, `GET /api/names/me` reads the reservation, `POST /api/names/me` reserves `name`, `PUT /api/names/visibility` sets `discoverable` and `POST /api/names/lookup` looks up an exact visible `name` on this network. A holder can hide an existing name even when the session cannot publish it. A lookup can still show a wallet whose signers have changed.
- A gift by username needs both wallet and network. Adding a named recipient checks the destination’s signers (`409 username_not_verified` for incompatible signers). Sending checks that the name is still visible and matches the stored address and network (`409 username_changed`). Proceeding without that name requires explicit review of the same wallet.

## Projects and gifts

The [project routes](../server/src/routes/qr.ts) normally scope reads to the owner. Administrators can see other projects. See [access limits](RUNNING.md#before-any-public-demonstration).

| Request | Behaviour |
| --- | --- |
| `GET /api/qr/projects` | Returns `projects` newest first and `newWalletMinAtomic`. Includes counts, `paidGifts` and `expiredGifts` for Standard, or `savedSpots` and a `windowStatus` string for configured QR events. |
| `GET /api/qr/projects/:id` | Returns `project` with recipient rows and, where set up, event details and codes in ascending ID order. Also returns `claimPassStats`, `windowStatus` (an object when available), `funding` and `newWalletMinAtomic`. |
| `POST /api/qr/projects` | Takes `name`, `assetCode` (XLM) and `budget`. Creates a Standard draft. Creating the event changes the kind to QR. An optional `Idempotency-Key` header or `idempotencyKey` body field lets the same wallet recover the project for its lifetime. Changing those details with the same key gives `409 idempotency_key_reused`. |
| `PATCH /api/qr/projects/:id` or `DELETE /api/qr/projects/:id` | Edit or discard an eligible draft. Outstanding reservations and money history can block deletion. |
| `POST /api/qr/projects/:id/run-again` | Send a new name and `Idempotency-Key` to start a separate unpaid draft. On that draft, `PATCH /api/qr/projects/:id/run-again` edits reusable words and `DELETE /api/qr/projects/:id/run-again` clears suggestions. |

**Funded in the list.** Only stored `DRAFT` and `FUNDED` rows get the boolean `paidFor`. It is true when the prepared gift total is positive and verified deposits less refunds cover it. For Standard the current recipient sum must still equal that prepared total. This field changes the displayed label without changing stored status. The detail read has no `paidFor` field.

**Standard Gift and Create** use the same [sending routes](../server/src/routes/standard.ts).

1. `POST /api/recipients/bulk` adds `recipients` to `projectId`. An ordinary email row can carry a wallet for reference. A wallet restriction requires the wallet and network binding. One request can add up to ten wallet recipients, including at most two by username. `GET /api/recipients/:projectId` reads the list. `PATCH /api/recipients/:id` and `DELETE /api/recipients/:id` address a recipient.
2. `POST /api/qr/projects/:id/standard/prepare` totals the list and prepares funding. It accepts `presentation`, `note`, `senderName` and `timeZone`. More than 500 recipients get `400 too_many_recipients` before anything can be paid. Review the returned design and total before paying.
3. `POST /api/qr/projects/:id/standard/send` takes `expiresInMinutes` and requires `expected`, the reviewed email addresses and atomic amounts plus wallet bindings and username information where applicable. Both forms also send `expectedDesign` for the presentation and words. The API allows that field to be omitted. A mismatch stops sending with `409 recipients_changed` or `409 design_changed`. Any earlier deposit remains credited.

## Ticket event guests

The guest endpoints under `/api/tickets/guest/` use POST. Successful `open`, `view`, `rsvp` and `wallet` responses include top-level `serverTime`, sampled from the server's event clock after any admission wait. Guest records include `checkedInAt`, the actual admission `gate` when recorded, and `hasKeepsake`. An admission can exist without a keepsake. The advertised entrance is separate.

For a wallet list, send the displayed `edition` to identify the selection. When an authorized, unadmitted selection has ended or been cancelled, `terminal` can carry its edition, status and event details separately from `passes`. It grants no entry, styling or device storage rights. A missing selection never authorizes a different ticket.

## QR events and tickets

| Request | Behaviour |
| --- | --- |
| `POST /api/qr/events` | Set the project's schedule, time zone, event type, pool size, amount per gift, grace, redemption rules and ticket presentation. |
| `POST /api/qr/events/:id/codes` | Generate tickets by `count` (up to 2,000 per request), or for an Assigned event by `assignedContactIds`, contacts of the project’s owner. After the scheduled end this returns **`409 event_over`**, even during grace. `409 project_ended` takes precedence over `409 event_over`. |
| `POST /api/qr/events/:id/invites` | Queue an invitation with `codeId` and `email`. After the scheduled end this also returns **`409 event_over`**. The first invitation for an exported ticket requires `allowExported` after the host confirms nobody has it. |
| `POST /api/qr/events/:id/handouts` | Mark eligible tickets exported and return their codes. Supply `codeIds` for a selection or an empty object for all eligible tickets. |
| `POST /api/qr/projects/:id/activate` | Requires full funding (`409 funding_required` otherwise). Checks project status, without checking the scheduled cutoff. |
| `POST /api/qr/projects/:id/end` | End new claims and funding. Already issued spots retain their collection rules. |

The ticket routes take the event ID. Activation and ending take the project ID. Explicitly ended events give `409 project_ended` on generation and invitation. The scheduled cutoff does not cancel queued mail or block saved-spot reminders.

## Deposits and refunds

See [payment recovery](RUNNING.md#funding-and-checking-a-payment).

| Request | Behaviour |
| --- | --- |
| `GET /api/qr/projects/:id/funding` | Returns `funding` with verified deposits, instructions when configured, required amount, shortfall, commitments, refunds and `isFullyFunded`. |
| `POST /api/qr/projects/:id/deposits/prepare` | Send `expectedDueAtomic` and the window's `Idempotency-Key`. Checks prior payments and reserves the transaction before approval. Watch for `funding_in_progress`, `funding_changed`, `nothing_due` or `history_incomplete`. After the host ends an event, or sends all Standard gifts, preparation returns `409 not_eligible` with reason `event_ended` or `gifts_sent` respectively. |
| `POST /api/qr/projects/:id/deposits/reconcile` | Check the earlier attempt without a signature. The window key identifies its own attempt. A reservation can have `kind: CONVERSION`. |
| `POST /api/qr/projects/:id/deposits` or `POST /api/qr/projects/:id/deposits/scan` | Check one `txHash` or scan recent incoming payments respectively. A matching deposit counts once. |
| `GET /api/qr/projects/:id/claim-passes` or `POST /api/qr/projects/:id/claim-passes/:passId/revoke` | List saved spots including their email addresses or release a spot. Revocation also serves cancellation of a waiting wallet gift. |
| `POST /api/qr/projects/:id/refund` | Send `expectedRefundAtomic`. A changed amount gives `409 refund_amount_changed`. A queued refund counts against available money immediately. |

`GET /api/outbox/projects/:projectId/payouts` lists payouts and refunds. `POST /api/outbox/:id/retry` requests a retry for a failed job. `409 payout_changed` means that it was retried meanwhile and is marked failed again: this request did not requeue it, and it can be retried once more. Check its status before assuming money arrived.

### Funding a QR event from USDC

Off by default. `STUDIO_USDC_FUNDING` switches it on for the simulated ledger. Stellar Testnet needs `STUDIO_USDC_FUNDING_TESTNET` as well. See [who can use it](RUNNING.md#fund-an-event-from-usdc). On the owner's project and funding reads, optional `funding.conversion` reports `enabled`, `eligible`, `reason`, `simulated`, `network`, `ownerWallet`, `sourceAsset`, `policy`, `serverNow` and `attempt`. These responses are private and uncached. An outstanding conversion can still appear after switch-off.

The [conversion routes](../server/src/routes/studio-conversions.ts) are separate from deposits.

1. `POST /api/qr/projects/:id/funding/conversions/quote` takes `expectedDueAtomic`, `sourceAsset` (USDC code and issuer) and its own `Idempotency-Key`. A deliberate further conversion can include `acknowledgeConversionId`. The response includes the attempt, funding and server time. The owner needs XLM for both fees before a quote. Review the estimated spend, maximum, fees and expiry.
2. `POST /api/qr/projects/:id/funding/conversions/:attemptId/prepare` takes an empty object and a separate window key in `Idempotency-Key`. It reserves a strict-receive conversion back to the owner's account. The browser checks the proposed transaction before requesting approval.
3. `POST /api/qr/projects/:id/funding/conversions/:attemptId/confirm` takes an empty object and an optional window key. It checks ledger settlement even after switch-off. A converted balance still belongs to the owner. Only a separate XLM deposit pays the event.

Once a conversion has paid the event, the owner's project and funding reads also carry `funding.usdcHistory`, beside `funding.conversion`: for the owner only, and also after the event has ended or the feature is switched off. It lists the latest five such payments, newest first, each with `id`, `simulated`, `actualSourceAtomic` (USDC spent), `destAtomic` (XLM bought), `txHash`, `deposit` (`amountAtomic` and `txHash` of the verified deposit) and `completedAt`. Without one there is no such field.

## Guest calls

Guest claims need no host session. Treat ticket codes and ordinary email links as private. Wallet gifts require a recipient session.

- `GET /api/qr/:code` returns event name, amount, design, ticket and window state. It includes `startsAt` before the start and `endedAt` after the scheduled end, including grace. For an active non-direct ticket, `giftFree` says whether one more gift fits after spending and holds. This snapshot reserves nothing. Used tickets include `payout`. The browser can return `ticketProof` in `X-Ticket-Proof` on reads, option checks and claims.
- `GET /api/qr/payout-options` takes `address` and either `code` or `token`. It quotes the gift's amount. `POST /api/qr/claim` takes `code` and `wallet`. Both ticket claim and pass redemption default to XLM and accept `receiveAsset: USDC` when eligible. With USDC they also accept `shownMinReceiveAtomic`, the minimum the page showed, and `shownUsdcIssuer`, the issuer of the USDC it quoted: when another issuer is pinned now (`reason: issuer_changed`), or when the quote now promises less (`reason: quote_changed`), the answer is `409 usdc_quote_changed`. Only the numeric refusal (`quote_changed`) carries the new `estimateAtomic` and `minReceiveAtomic`; after `issuer_changed` ask for the options again to learn the issuer and the figures. The ticket or pass, the event's funds and the payout queue are untouched. Like every refused claim it counts toward the claim rate limits (10 per ticket or pass from one address in five minutes, and the shared allowances), so repeated refusals can make the next confirmation, also one for XLM, wait.
- `POST /api/qr/passes/issue` takes `projectId`, `code` and `email` during the event. The success response includes `expiresAt` and nullable `opensAt`. After-event collection starts strictly after the scheduled end plus grace. The host can see the address. With `POST /api/qr/projects/:id/claim-passes/:passId/resend` a signed-in project owner or administrator can request a replacement link. Rotation precedes delivery and never extends the deadline. If the first email then fails while the spot is still held, `POST /api/qr/passes/issue` answers 502 `email_not_sent` and the spot stays held under the newer link.
- `GET /api/qr/passes/:token` reads a saved spot or emailed gift. An issued spot can include `opensAt` while the opening is still ahead. A redeemed receipt includes `sentToSeveral: true` only for a project with several recipients and no reply key on the pass. The field is absent for a personal gift.
- `POST /api/qr/passes/:token/redeem` takes `wallet`. For a one-recipient email gift the successful response supplies `replyKey` once. Subsequent reads show the receipt without reissuing it. `GET /api/thanks/gifts/:payoutId` reads reply status and `POST` to the same path submits the note using the `GiftReply` authorization scheme. Send a new reply before expiry.
- [Wallet gifts](../server/src/routes/bound-gift.ts) use the recipient wallet session. `GET /api/bound-gifts/:locator` gives the same generic response for an unknown locator or the wrong wallet. `POST /api/bound-gifts/:locator/collect` pays only the bound wallet in XLM. `GET` and `POST /api/bound-gifts/:locator/reply` read status and send a private reply for a personal gift. A timely collection allows a later reply even after expiry. Only the sender can read `GET /api/bound-gifts/sent/:projectId`.

### Event replies

A successful `POST /api/qr/claim` or saved-spot redemption can return `eventReplyKey` once. The [guest client](../src/api/eventThanks.api.ts) keeps it locally against the ticket code or specific pass link. Reopening the ticket cannot issue a replacement. A ticket proof cannot authorize a reply.

`POST /api/thanks/event` uses the `EventReply` authorization scheme and JSON field `text` (up to 240 characters). The [server](../server/src/lib/event-thanks.ts) finds the host and confirms the payout from the claim. It saves one note per ticket together with its alert. Success returns `reply.createdAt` and `created`, false on a repeat. There is no guest read endpoint. A missing or invalid credential gives `401 invalid_credential`, an invalid note gives `400 invalid_note` and an unsettled payment gives `409 payment_not_confirmed`. Other `409` reasons are `not_collected`, `payment_failed` and `gift_unavailable`. See [request limits](RUNNING.md#sharing-a-network).

### Receipt mail

No browser call sends a receipt. The [scheduler](../server/src/jobs/gift-receipts.ts) finds confirmed payouts for ordinary emailed gifts and saved spots in the past 24 hours of real time. The outbox uses a unique key per payout and the worker sends these emails alongside payments. Delivery can repeat independently of the payment. See [receipt contents and exclusions](RUNNING.md#emailed-receipts) and [delivery limits](known-limits.md#emails).
