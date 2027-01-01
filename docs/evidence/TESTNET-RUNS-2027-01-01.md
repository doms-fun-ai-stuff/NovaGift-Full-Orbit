# NovaGift on Stellar Testnet: the run of 1 January 2027, with the new look

- What this is: a written record of one live run of the NovaGift app, the first with the new look on Stellar Testnet. The table lists 16 transactions. Each was sent once, and all succeeded.
- This page is not part of the checked archive: Horizon's own records of these transactions are not kept in this repository, and no check command reads the page.
- The run used commit `62b8cdb6` of this repository. Its application is that of `02a58ae0`, the commit that brought the new look. Between the two only documents changed.
- Network: Stellar Testnet, passphrase "Test SDF Network ; September 2015". Nothing on this page is about the main network.
- The links open Stellar Expert. Stellar Testnet is reset from time to time, and after a reset they stop working.
- After the run its payments were compared with the public ledger in a separate reading of the records of Horizon, Stellar's public server. Whoever made this check had not sent the payments. The whole history of every account below, failed transactions included, held these 16 transactions, the five faucet fundings and nothing else. It is our own check, not an outside audit.
- The runs before: [four runs of 31 December 2026](TESTNET-RUNS-2026-12-31.md).

## How it was run

The run lasted from 8:04 to 8:20 AM, Toronto time. First and last transaction: 8:05:23 AM to 8:19:43 AM. UTC: 2027-01-01T13:05:23Z to 2027-01-01T13:19:43Z.

Automated browsers played all parts, with throwaway wallets made for this run. There were two steps:

1. **The repository's own command**, `npm run demo:verify:testnet`. Its three journeys passed: Volunteer Night with a second event beside it, where a gift was delivered as USDC (rows 1 to 7), the standard gifts with a refund (rows 8 to 11), and the journey that starts at Welcome and pays from Create (rows 12 to 14). Its money check passed too.
2. **One added walk** through Welcome, Home, the header's tabs and Create: one gift of 3 XLM by email, collected into a new wallet (rows 15 and 16). It was played with `npm run demo:testnet` by a script of ours that is not in this repository.

After the walk the money check ran again and passed.

## The accounts

Each address is shortened to its first and last four characters. All of them are throwaway wallets.

| Name on this page | Account | Part in the run |
|---|---|---|
| host | `GBO6…OA4S` | Pays for the events and gifts of the three journeys |
| distribution | `GBLL…6FFP` | The app's account: takes the deposits, pays the gifts |
| guest A | `GD4L…RO3D` | A guest with an account; also the first recipient of the standard gifts |
| guest B | `GA2I…WUQV` | A guest without an account until the gift came |
| new wallet 1 | `GA52…27RA` | The second recipient of the standard gifts |
| new wallet 2 | `GAKI…NOWE` | The recipient of the first gift from Create |
| walk host | `GBUA…67AS` | The sender of the added walk |
| walk recipient | `GAPH…UJOI` | The recipient of the added walk |
| USDC guest | `GACX…VUVY` | The guest who took the gift as USDC |

## The 16 transactions

- "Operation" is Stellar's name for what the transaction does. `change_trust` lets a wallet hold an asset. It moves no money.
- Only deposits carry a memo. It names the event or the gift's project. Gifts and money sent back have none.
- USDC is Circle's on Testnet, issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`. The amount comes from the network's own market for test coins and says nothing about a real price.
- "What it did" is our account of the run. The ledger shows the accounts and the amounts, not the events and the guests.

| No. | What it did | Operation | Amount | From and to | Memo | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|
| 1 | Volunteer Night: the host pays a part of the deposit | payment | 2.0000000 XLM | host to distribution | NG-9AMD7JLSTP | 6557012 | 2027-01-01T13:05:23Z | [`dd6e75fb783a5c26a31978ba35101ea23b946eab08237d55771a81ad7a0fe4fa`](https://stellar.expert/explorer/testnet/tx/dd6e75fb783a5c26a31978ba35101ea23b946eab08237d55771a81ad7a0fe4fa) |
| 2 | The host pays for a second event. This payment was also offered to Volunteer Night, which refused it | payment | 4.0000000 XLM | host to distribution | NG-KE67JTXMQA | 6557013 | 2027-01-01T13:05:28Z | [`58eb0315f2ba3dd17e14db96b8f5d5415c01e31a7c3edbb4f8a78be80ac93fd7`](https://stellar.expert/explorer/testnet/tx/58eb0315f2ba3dd17e14db96b8f5d5415c01e31a7c3edbb4f8a78be80ac93fd7) |
| 3 | Volunteer Night: the host pays the rest | payment | 4.0000000 XLM | host to distribution | NG-9AMD7JLSTP | 6557014 | 2027-01-01T13:05:33Z | [`178dd9af2588b06ab0be8d4184ec8eb9814c6854b9d503323213258658e26d8c`](https://stellar.expert/explorer/testnet/tx/178dd9af2588b06ab0be8d4184ec8eb9814c6854b9d503323213258658e26d8c) |
| 4 | Volunteer Night: guest A's gift | payment | 3.0000000 XLM | distribution to guest A | none | 6557016 | 2027-01-01T13:05:43Z | [`9eb9c08b7817a264804c9ffa0e224dab1ddac06d92486b530c6a9d5b5240d3b2`](https://stellar.expert/explorer/testnet/tx/9eb9c08b7817a264804c9ffa0e224dab1ddac06d92486b530c6a9d5b5240d3b2) |
| 5 | The USDC guest's wallet begins to hold USDC | change_trust | None, line for USDC | USDC guest, own wallet | none | 6557021 | 2027-01-01T13:06:08Z | [`86bbb519c80a6fefc6ea1f1abe1659688eb1c49c8dd25749c2688fdadfdc16b6`](https://stellar.expert/explorer/testnet/tx/86bbb519c80a6fefc6ea1f1abe1659688eb1c49c8dd25749c2688fdadfdc16b6) |
| 6 | The second event: the USDC guest's gift, delivered as USDC | path_payment_strict_send | 3.0000000 XLM, arrived as 3.8249561 USDC, signed minimum 3.7867126 | distribution to USDC guest | none | 6557023 | 2027-01-01T13:06:18Z | [`e9839cd47472e9577a1cdc0c32defcdfbb49867538fba564e4623b9912b407ed`](https://stellar.expert/explorer/testnet/tx/e9839cd47472e9577a1cdc0c32defcdfbb49867538fba564e4623b9912b407ed) |
| 7 | Volunteer Night: guest B's gift; the payment opens that guest's account | create_account | 3.0000000 XLM | distribution to guest B | none | 6557096 | 2027-01-01T13:12:23Z | [`c3263e53a685b265061683097ad461dc81e84158722ebc547af6be8a30bc1d20`](https://stellar.expert/explorer/testnet/tx/c3263e53a685b265061683097ad461dc81e84158722ebc547af6be8a30bc1d20) |
| 8 | Standard gifts: the host pays for three gifts | payment | 9.0000000 XLM | host to distribution | NG-6M64WQLH6P | 6557099 | 2027-01-01T13:12:38Z | [`675947629fd53108b57a36a38940f80d9b1a86b50e6fdeb14bdc88e44b313253`](https://stellar.expert/explorer/testnet/tx/675947629fd53108b57a36a38940f80d9b1a86b50e6fdeb14bdc88e44b313253) |
| 9 | Standard gifts: the first gift, to the wallet of guest A | payment | 3.0000000 XLM | distribution to guest A | none | 6557100 | 2027-01-01T13:12:43Z | [`159d36dfb197bbfe2776e55eb68446875216f2e6e046f48f39464eaf65831931`](https://stellar.expert/explorer/testnet/tx/159d36dfb197bbfe2776e55eb68446875216f2e6e046f48f39464eaf65831931) |
| 10 | Standard gifts: the second gift; the payment opens the recipient's account | create_account | 3.0000000 XLM | distribution to new wallet 1 | none | 6557101 | 2027-01-01T13:12:48Z | [`f52661362e1ec14bec6618028f484f96b8460a7c74ff95509b5a514d101e3680`](https://stellar.expert/explorer/testnet/tx/f52661362e1ec14bec6618028f484f96b8460a7c74ff95509b5a514d101e3680) |
| 11 | Standard gifts: the third gift expired, and its money goes back to the host | payment | 3.0000000 XLM | distribution to host | none | 6557160 | 2027-01-01T13:17:43Z | [`51a551d3aec326f166dd417289a0c0eacceddec76e92d4d34e6800ff283fc047`](https://stellar.expert/explorer/testnet/tx/51a551d3aec326f166dd417289a0c0eacceddec76e92d4d34e6800ff283fc047) |
| 12 | From Welcome to Create: the first gift, paid once after a double click | payment | 5.0000000 XLM | host to distribution | NG-QRB2DJ665L | 6557166 | 2027-01-01T13:18:13Z | [`097ef529b53fa697fc0982e86dd4113449df291d3773c3c2385618ad0f358620`](https://stellar.expert/explorer/testnet/tx/097ef529b53fa697fc0982e86dd4113449df291d3773c3c2385618ad0f358620) |
| 13 | The first gift from Create is collected; the payment opens the recipient's account | create_account | 5.0000000 XLM | distribution to new wallet 2 | none | 6557167 | 2027-01-01T13:18:18Z | [`52bfb9d7b22f619b825133fbbf0bb54a5996fdf848024973b7d79a927100d263`](https://stellar.expert/explorer/testnet/tx/52bfb9d7b22f619b825133fbbf0bb54a5996fdf848024973b7d79a927100d263) |
| 14 | From Create: the second gift, paid once although the page was reloaded | payment | 3.0000000 XLM | host to distribution | NG-2TGKFZ9CLF | 6557170 | 2027-01-01T13:18:33Z | [`d241e70d0fa8317e01fd5692953eb2d509c5d04c91ba5e132f0c192039ea6755`](https://stellar.expert/explorer/testnet/tx/d241e70d0fa8317e01fd5692953eb2d509c5d04c91ba5e132f0c192039ea6755) |
| 15 | The added walk: the sender pays for a gift by email | payment | 3.0000000 XLM | walk host to distribution | NG-M89CZW5C46 | 6557181 | 2027-01-01T13:19:28Z | [`329556d5ec9d5e80a68cf21ca7dab970d5c25842cd653d60412c9cfc119b0a23`](https://stellar.expert/explorer/testnet/tx/329556d5ec9d5e80a68cf21ca7dab970d5c25842cd653d60412c9cfc119b0a23) |
| 16 | The added walk: the gift is collected; the payment opens the recipient's account | create_account | 3.0000000 XLM | distribution to walk recipient | none | 6557184 | 2027-01-01T13:19:43Z | [`042c2e467c6c38a8525552ce0606b3056aee50a5a89f52c3f1fa4996783f3864`](https://stellar.expert/explorer/testnet/tx/042c2e467c6c38a8525552ce0606b3056aee50a5a89f52c3f1fa4996783f3864) |

## The five faucet fundings

The public faucet opened five of the accounts with free test XLM. These transactions are not among the 16. The other four accounts were opened by the gifts.

| Account | Amount | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|
| host | 10000 XLM | 6557000 | 2027-01-01T13:04:23Z | [`bce796572dee6da3ac31ada6ff6f465b4a645800292083bdb145fd14f02d439d`](https://stellar.expert/explorer/testnet/tx/bce796572dee6da3ac31ada6ff6f465b4a645800292083bdb145fd14f02d439d) |
| distribution | 10000 XLM | 6557001 | 2027-01-01T13:04:28Z | [`83a7d78e02c83bb8e3a85bfa8cdb07846fd5270cd52b4d28a67868e6e1a43def`](https://stellar.expert/explorer/testnet/tx/83a7d78e02c83bb8e3a85bfa8cdb07846fd5270cd52b4d28a67868e6e1a43def) |
| guest A | 10000 XLM | 6557002 | 2027-01-01T13:04:33Z | [`ac74c0cbcf3badaeb185f3a19e31563a07ad1e44875eebf5c7a4bbd1e045e646`](https://stellar.expert/explorer/testnet/tx/ac74c0cbcf3badaeb185f3a19e31563a07ad1e44875eebf5c7a4bbd1e045e646) |
| USDC guest | 10000 XLM | 6557020 | 2027-01-01T13:06:03Z | [`28f8d808c87247b0ce96201b8a56c54d719053bffa80d29e126704f18faf5ddf`](https://stellar.expert/explorer/testnet/tx/28f8d808c87247b0ce96201b8a56c54d719053bffa80d29e126704f18faf5ddf) |
| walk host | 10000 XLM | 6557179 | 2027-01-01T13:19:18Z | [`09dd3f7935273aee9bf32b4d53b646080e43d713145d7413bb423d3c5867809f`](https://stellar.expert/explorer/testnet/tx/09dd3f7935273aee9bf32b4d53b646080e43d713145d7413bb423d3c5867809f) |

## The sums

| The app's account | XLM |
|---|---:|
| From the faucet | 10000 |
| Paid in by the two senders (rows 1, 2, 3, 8, 12, 14 and 15) | 30 |
| Paid out as seven gifts (rows 4, 6, 7, 9, 10, 13 and 16) | 23 |
| Sent back to the host (row 11) | 3 |
| Fees of its eight transactions | 0.00008 |
| Balance on the ledger after the run | 10003.99992 |

The balance is exactly what the other figures give.

## What stays on Testnet

4 XLM of the deposits were still in the app's account after the run:

- 3 XLM of the second gift from Create (row 14), which nobody collected and the sender did not take back.
- 1 XLM left over from the second event, which got 4 XLM and gave one gift of 3 XLM.

## What this run does not show

- No person played it, and no real money was used.
- A real wallet extension, real email, a public server, Safari and a phone in the hand were not tried.
- Ticket events and the keepsake were not part of it. On Testnet they were last run with earlier versions: [ticket events on 31 December](TESTNET-RUNS-2026-12-31.md), [the keepsake on 30 December](TESTNET-RUNS-2026-12-30.md).
- No event was paid from USDC. All deposits were in XLM.
