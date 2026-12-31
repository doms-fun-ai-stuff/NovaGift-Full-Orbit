# NovaGift on Stellar Testnet: six live runs of 28 and 29 December 2026

- What this is: a record of six live runs of the NovaGift app, with what Stellar's public server says about each transaction written out as text. Five of them did what they set out to do, and run 2 stopped itself early. The tables list 41 transactions, 11 of them by the public faucet.
- Two earlier runs of 28 December are not in the tables below: one gift in USDC (3:19 AM Toronto) and one event paid out of USDC whose guest was paid in XLM (1:16 to 1:18 PM Toronto).
- Dates: 28 and 29 December 2026.
- Network: Stellar Testnet, passphrase "Test SDF Network ; September 2015". Nothing on this page is about the main network.
- To check a hash while the network remembers it: open `https://stellar.expert/explorer/testnet/tx/<hash>` with the hash from the table.
- Stellar Testnet is reset from time to time, and after a reset those links stop working. So Horizon's records of all 41 transactions are kept in [archive/2026-12-28](archive/2026-12-28/). `node docs/evidence/archive/2026-12-28/check.mjs` checks every row and every balance of the tables below against them, without a network.

## How to read the tables

- A separate reading program of this project asked the public Testnet services for these facts after each run. It is a separate program of ours, not an outside audit.
- "From" and "To" use role names. The full public address of each role stands above the table.
- Amounts are in XLM or USDC with seven decimals. Fees are in stroops: 10000000 stroops are 1 XLM.
- "Fee bid" is the most the transaction offered to pay. "Fee charged" is what the ledger took.
- The faucet is the public Testnet service that gives free test XLM. The faucet's side paid the fees of its own transactions, so they are not in our fee totals.
- A "trial call" asks a contract what it would answer. It is never signed and never sent, so it is not a transaction.

## Run 1. An earlier keepsake collection and two keepsakes

Toronto time: 28 December 2026, 1:46:51 PM to 3:17:51 PM. UTC: 2026-12-28T18:46:51Z to 2026-12-28T20:17:51Z.

A collection, which is a Soroban contract, was set up. Then two keepsakes were minted in it through the app's pages: an automated browser clicked them, and the app's own server sent each mint.

| Role | Public address |
|---|---|
| collection (contract) | `CCJL37OB2XFJXSISD4ENOEN6GDCCBFAMIRBOHV7S5FPXH22W4AJNLZJW` |
| issuer | `GA4OCLI5FJD3RGUAPXBKSRG7BWVLBQPF4RKY5WJP7ZJUNTDC7CXJQJCK` |
| keepsake owner | `GD7DR7VGZ3PDIZX564AGSTBJ42OVHGM23ZYD43B7ZCXUMTRTFGVGDYYG` |
| funding account | `GCATZ5BZ6DKYJDBDXZ56KGLMLIJUYWYDD6K2U6CK4SIYWSLEJVNUZLPR` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The funding account opens the issuer account and the keepsake owner's account | funding | issuer, keepsake owner | 11.0000000 XLM to the issuer, 1.0000000 XLM to the keepsake owner | 200 | 200 | 6491990 | 2026-12-28T18:46:51Z | `96de45431d9a8e0be77438c3f1523f9cd6846b83fae87e74459258d9d191cf9a` |
| 2 | The issuer uploads the contract's program | issuer | the ledger | none | 16590219 | 14426035 | 6492004 | 2026-12-28T18:48:01Z | `d53e707533030aa7245e4adef8384313c952d8860789fcd2d70cf7a0518b9982` |
| 3 | The issuer creates the collection from that program | issuer | collection | none | 93340 | 77577 | 6492019 | 2026-12-28T18:49:16Z | `1acff233ca3ea16b5fb6b340315ce7887f30347055e57d5d57519b96a80a5cc2` |
| 4 | The issuer mints keepsake number 1 of the collection to the owner | issuer | keepsake owner | token 1 | 51832568 | 45068583 | 6492807 | 2026-12-28T19:54:56Z | `1febd8302d6bbe3e639e74f90c5cc29c4a53c6fd1bf9f97cf0e096d8b0693848` |
| 5 | The issuer mints keepsake number 2 of the collection to the owner | issuer | keepsake owner | token 2 | 195766 | 166905 | 6493082 | 2026-12-28T20:17:51Z | `4d6017c7f76ae30e1c92985aa275693ce5317ad4d9b32af731f24eb204e15f25` |

- All 5 transactions succeeded (result code 0), and the ledger's mint event was found for both mints. This record holds no list of planned transactions and no faucet request.
- Fees in all, as the record counts them: 59739300 stroops. That is the two mints and 14503812 stroops for the set-up, which are the fees of rows 1 to 3 together (200, 14426035 and 77577). The funding account paid the fee of row 1, and the issuer paid the others.
- The first mint was charged much more than the second. Before it, the ledger was to keep the collection's data until ledger 6612978; after it, until ledger 7011207.
- The issuer's balance after the first mint: expected 50427805 stroops, on the ledger 50427805 (5.0427805 XLM). After the second: expected 50260900, on the ledger 50260900 (5.0260900 XLM). Both agree.
- Read back from the ledger's entries, without asking the contract: name `NovaPass: After Hours`, symbol `NPASS`, owner of tokens 1 and 2 as above, 2 tokens held by that owner.
- The program of the contract: 16262 bytes, SHA-256 `a0b38c2b42585d129d25c0a709cfefc31a1a1325e3731c4c12bb7ebebab69bbd`.
- Last ledger read: 6493098.

## Run 2. The first attempt with USDC at both ends, which stopped itself

Toronto time: 28 December 2026, 10:40:06 PM to 10:40:11 PM. UTC: 2026-12-29T03:40:06Z to 2026-12-29T03:40:11Z.

This run stopped itself before the journey began. The host's account and one small payout account were opened. There was no gift, no swap and no USDC.

| Role | Public address |
|---|---|
| host | `GDSARP5UGXVKSC4QMKHQ77SPLV7AU7EZT5WCTMBSXRROHO7Q7SUNJICG` |
| payout account | `GD7HB2EL5RLFM57F5ACHRSQKVQ5HA2R74AJONQMGTTAG4NOHRFRU3IRB` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the host account | faucet | host | 10000.0000000 XLM | 1000000 | 100 | 6498389 | 2026-12-29T03:40:06Z | `8f523ceddf212247ad910872925661b2088808b9c3e0aba794c7813962777eaa` |
| 2 | The host opens the payout account | host | payout | 1.1000000 XLM | 100 | 100 | 6498390 | 2026-12-29T03:40:11Z | `9bd76b0c44df8f2c9f7035408205fc794fb5c67e98581b3ff6b7485ab7edd7a6` |

- Planned: 1. Found on the ledger: 1. Failed: 0.
- The complete histories of these accounts hold 2 transactions: the 1 planned and 1 by the faucet. All 2 succeeded (result code 0).
- Fees charged for the 1 planned: 100 stroops. Requests to the faucet: 1.
- Last ledger of the closing check: 6498500.

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | Agree |
|---|---|---|---|
| host | 9998.8999900 | 9998.8999900 | yes |
| payout | 1.1000000 | 1.1000000 | yes |

## Run 3. A whole USDC journey

Toronto time: 28 December 2026, 11:15:11 PM to 11:19:21 PM. UTC: 2026-12-29T04:15:11Z to 2026-12-29T04:19:21Z.

For the first time the organizer funded the event from USDC and the guest received USDC. An organizer gets USDC, pays the deposit for an event, one guest is paid in USDC, and XLM goes back to the organizer.

| Role | Public address |
|---|---|
| host | `GBGEXDQUCMOU5FXBCJNNHO6TOK2IVS2MYRCUTNIJXEJG2XMFLQ5BIRC3` |
| organizer | `GDOEFDBG6Q6IHDMNTGCXWSP6NY3TLGRHF7O3QIZ635QUNLFUCK4HO7BM` |
| guest | `GDNAWB2KZOEMW6FCVOIEMIW535SVVC4NGKFXL4MKQUOA5HMTY3BMK5YC` |
| payout account | `GCYW37WH5XHXBAOUNUMUCGABNCEO2DLS4WEIP53GFKU5VDY3MDGU3KRM` |
| issuer of the Testnet USDC | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| swap contract (its own events call it `SoroswapRouter`) | `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the host account | faucet | host | 10000.0000000 XLM | 1000000 | 100 | 6498810 | 2026-12-29T04:15:11Z | `7512848244ea7339be41d042eaab869a97c1e050ee303ad017e3629177199173` |
| 2 | The host opens the payout account | host | payout | 1.1000000 XLM | 100 | 100 | 6498811 | 2026-12-29T04:15:16Z | `a098804eefef1e303f58f4b43e17a97f1d8d6a9f8acdf757c038f829a544b9ec` |
| 3 | The faucet opens the organizer account | faucet | organizer | 10000.0000000 XLM | 1000000 | 100 | 6498839 | 2026-12-29T04:17:36Z | `176d3e9839135c27baa1cbf4293a0e599acb689a2ed19ceed72365904f6cc339` |
| 4 | The organizer allows its account to hold USDC | organizer | organizer | none | 1000 | 100 | 6498840 | 2026-12-29T04:17:41Z | `d3dbdef8e1365b5fb76dc1a25f1e14b3e411c0ccc854f3ed2bfc1b3dae0fcbc3` |
| 5 | The organizer swaps XLM for USDC through the swap contract | organizer | organizer | 100.0000000 XLM in, 37.2978632 USDC out (signed minimum 36.9248845) | 44022 | 16328 | 6498842 | 2026-12-29T04:17:51Z | `851edaa2859bf660d4c0c2ea528c1d4991b347b300b8abf8a99f4c53a0a19722` |
| 6 | The organizer swaps USDC for XLM through the swap contract | organizer | organizer | 5.0000000 USDC in, 13.3258288 XLM out (signed minimum 13.1925705) | 44024 | 16329 | 6498844 | 2026-12-29T04:18:01Z | `c4c0571f790200f6a4f517d4aad121e6241f791c763cbb7a18c5531e9defeb29` |
| 7 | The organizer changes USDC into an exact amount of XLM through a liquidity pool of the ledger | organizer | organizer | 9.4337037 USDC in, 6.0000000 XLM out (signed maximum 9.4808723 USDC) | 100 | 100 | 6498847 | 2026-12-29T04:18:16Z | `c0719296c34ad877a4cdacccd1ea22c86b0a2a2a118deec8db9a5f563f837b3b` |
| 8 | The organizer pays the deposit for the event, with a memo that carries the event's reference | organizer | payout | 6.0000000 XLM | 100 | 100 | 6498849 | 2026-12-29T04:18:26Z | `44d303a1bbff4751d1a2a4f33e1f3a1a15b2851dcf82d88b38a4a4ddbb89eff9` |
| 9 | The faucet opens the guest account | faucet | guest | 10000.0000000 XLM | 1000000 | 100 | 6498852 | 2026-12-29T04:18:41Z | `d51d4a848fcf2aebf8d6a5568c976a3360ec647474cb75291c4e68771664f503` |
| 10 | The guest allows its account to hold USDC | guest | guest | none | 1000 | 100 | 6498853 | 2026-12-29T04:18:46Z | `6dce9da896198ea52df4ef340e98d2e5861600af36e4f7f42ce7fc008f6723af` |
| 11 | The payout account pays the guest: it sends XLM, and the ledger delivers USDC | payout | guest | 3.0000000 XLM sent, 4.6885933 USDC delivered (signed minimum 4.6417073) | 10000 | 100 | 6498855 | 2026-12-29T04:18:56Z | `3253cf98331def6402d245aaeace79db3175fd2de43cea2f98f3d170ce4bde82` |
| 12 | The payout account pays XLM back to the organizer | payout | organizer | 3.0000000 XLM | 10000 | 100 | 6498860 | 2026-12-29T04:19:21Z | `2f4ac6d91752c0e6d5f106023dd1f7c636b7b9af77504f8eea885e894b5a01cc` |

- Planned: 9. Found on the ledger: 9. Failed: 0.
- The complete histories of the four test wallets (host, organizer, guest and payout account) hold 12 transactions: the 9 planned and 3 by the faucet. All 12 succeeded (result code 0).
- Fees charged for the 9 planned: 33357 stroops. Requests to the faucet: 3.
- Last ledger of the closing check: 6498949. The guest's balance was read one ledger later, at 6498950.

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | USDC worked out | USDC on the ledger | Agree |
|---|---|---|---|---|---|
| host | 9998.8999900 | 9998.8999900 | not set up for USDC | not set up for USDC | yes |
| payout | 1.0999800 | 1.0999800 | not set up for USDC | not set up for USDC | yes |
| organizer | 9916.3225331 | 9916.3225331 | 22.8641595 | 22.8641595 | yes |
| guest | 9999.9999900 | 9999.9999900 | 4.6885933 | 4.6885933 | yes |

## Run 4. One ordinary gift in XLM

Toronto time: 28 December 2026, 11:35:21 PM to 11:38:41 PM. UTC: 2026-12-29T04:35:21Z to 2026-12-29T04:38:41Z.

One ordinary gift of 5 XLM from a sender to a recipient: a deposit and a payout.

| Role | Public address |
|---|---|
| sender | `GAIP5FOLXZQWVRFCRGK7C7IYT2MRQWUQE5TZ33EJGMNE2KTDULVNHKQX` |
| recipient | `GBIRYMHFLQ2R6W5OZMKYHOSZB45DZEKVAX5ZS4PZPZQC555LBMHIRHXP` |
| payout account | `GBLD52GMY2CCRDWCNQGKLQVHTVCO3TQLPGYRYBVQMNPJBFYY3USZLISL` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the payout account | faucet | payout | 10000.0000000 XLM | 1000000 | 100 | 6499052 | 2026-12-29T04:35:21Z | `9e1e6bb4daed2e77bc8afaf5a367c5b475047d569efec31a7baff0372d722720` |
| 2 | The faucet opens the sender account | faucet | sender | 10000.0000000 XLM | 1000000 | 100 | 6499068 | 2026-12-29T04:36:41Z | `2355afe433ec23560243aa401e070c8082775931ed6afbc99082bdbb71c9846d` |
| 3 | The sender pays the gift's deposit, with a memo that carries the gift's reference | sender | payout | 5.0000000 XLM | 100 | 100 | 6499077 | 2026-12-29T04:37:26Z | `e73c38b4e3701c5d5a450a137b7c51256f0d96930cf98e6a568dceb75502d2dc` |
| 4 | The faucet opens the recipient account | faucet | recipient | 10000.0000000 XLM | 1000000 | 100 | 6499082 | 2026-12-29T04:37:51Z | `b1f651b2231b4cbe33f74868587e9f8563038f27cd6f288d96afd3e3a91c2010` |
| 5 | The payout account pays the gift out | payout | recipient | 5.0000000 XLM | 10000 | 100 | 6499092 | 2026-12-29T04:38:41Z | `806420b243acea89173e553855524747f925912ce56109e9d74b5560cbd55ef3` |

- Planned: 2. Found on the ledger: 2. Failed: 0.
- The complete histories of these accounts hold 5 transactions: the 2 planned and 3 by the faucet. All 5 succeeded (result code 0).
- Fees charged for the 2 planned: 200 stroops. Requests to the faucet: 5, by the run's own count, 3 of them for this gift.
- The other two requests opened two more accounts of the same copy, a host and a second guest, which took no part in this gift and are not in these histories.
- Last ledger of the closing check: 6499174.

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | Agree |
|---|---|---|---|
| payout | 9999.9999900 | 9999.9999900 | yes |
| sender | 9994.9999900 | 9994.9999900 | yes |
| recipient | 10005.0000000 | 10005.0000000 | yes |

## Run 5. A new keepsake collection and one keepsake

Toronto time: 28 December 2026, 11:54:51 PM to 29 December 2026, 12:01:36 AM. UTC: 2026-12-29T04:54:51Z to 2026-12-29T05:01:36Z.

A new collection, which is a Soroban contract, was set up. Then one keepsake was minted through the app's pages.

| Role | Public address |
|---|---|
| collection (contract) | `CBZOCX24WQMKT2TQK42UG53YVL4T52UEWL7ECAE6NO6B5UOL25Q4X2NT` |
| issuer | `GDEIWM3A7OB2VQ3JXSR33WPQ7LRKCY5TCZVTWBRNL4FLFGFIZJHXOSLJ` |
| keepsake owner | `GALQ2PLCPEF7DNYBKVTYW6JW4J5QW2JDUSTHHKUYNYRZEKGLREPG7TT6` |
| funding account | `GAPMEMODEXIIABNTDUNNTX4PFX5OL7BXNHXOOTFGIAF5E7I6RLR2OY3S` |
| spare account | `GCJNFHQR3VYZTWFZJTYW4YMQYULK5UVD6BQHBW5LPQTZRNIGUPYJV5MZ` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the funding account | faucet | funding | 10000.0000000 XLM | 1000000 | 100 | 6499286 | 2026-12-29T04:54:51Z | `07e5693b44809fd2cbbdbee42913901210a095172cd4fc72bda87600409fbd66` |
| 2 | The funding account opens the issuer account and a spare account | funding | issuer, spare | 11.0000000 XLM to the issuer, 1.0000000 XLM to the spare | 200 | 200 | 6499287 | 2026-12-29T04:54:56Z | `55c8c2a581f3aaa64de60faae94a8872d926eb23820d41f73ff45966d7695e97` |
| 3 | The issuer uploads the contract's program | issuer | the ledger | none | 49089 | 41392 | 6499288 | 2026-12-29T04:55:01Z | `e35978e81dee6ce10f7001f4d9755e1589d8ee5592bb632e04830808aa83d342` |
| 4 | The issuer creates the collection from that program | issuer | collection | none | 91263 | 75771 | 6499289 | 2026-12-29T04:55:06Z | `7e103e1b7075abed09b116aebaac1842af40bea8d38fdfdda2ce260c99563b32` |
| 5 | The issuer mints keepsake number 1 of the collection to the owner | issuer | keepsake owner | token 1 | 410868 | 353950 | 6499367 | 2026-12-29T05:01:36Z | `bd048bd658340ed2ca444125df8b164cc2f84fa84a3b746f1772b9d815668f29` |

- All 5 transactions succeeded (result code 0), and the ledger's mint event was found. The complete histories of the funding, issuer and spare accounts hold these 5 and no failed one. This record holds no list of planned transactions. Requests to the faucet: 1.
- Fees charged to the issuer in all: 471113 stroops. Fees charged to the funding account: 200 stroops.
- The issuer's final balance: expected 109528887 stroops, on the ledger 109528887 (10.9528887 XLM). They agree. On the ledger, with no worked-out figure in the record: funding account 9987.9999800 XLM, spare account 1.0000000 XLM.
- The owner's address had no opened account of its own on the ledger. The ledger's entry of the collection names it as the owner of token 1, and it holds 1 token.
- The contract's answers to trial calls: name `NovaPass: After Hours`, symbol `NPASS`, owner of token 1 as above, address text of token 1 `https://keepsake.invalid/after-hours/sha256-f992073ebc0461ac5fb0b53d44c4592a554d33209f8b10bbb16440a3f0e55aee/1`.
- The program of the contract: 16262 bytes, SHA-256 `a0b38c2b42585d129d25c0a709cfefc31a1a1325e3731c4c12bb7ebebab69bbd`. It is the same program as in run 1.
- After the mint, the reading program made a trial call for a second mint. It was a trial call that the contract refused, with `HostError: Error(Contract, #1)`. Nothing was signed or sent.
- Token 2 did not exist when it was looked for, at ledger 6499452. Last ledger read: 6499453.

## Run 6. The whole USDC journey again, on a later version of the app

Toronto time: 29 December 2026, 1:26:01 AM to 1:30:16 AM. UTC: 2026-12-29T06:26:01Z to 2026-12-29T06:30:16Z.

The same journey as run 3, made again with new accounts on a later version of the app.

| Role | Public address |
|---|---|
| host | `GDCTHVUVKXJFHNEGESPNWIIDH6TYSN444CJXR2SKJ5WSUMAUU7U7UYPY` |
| organizer | `GC546TUDRELU2IUPTRI6QG2TSHMCZEW5FDT6H34NARP2GVJECZLBGXFX` |
| guest | `GB5SQWIURBULLLRC47LJO2IAERCOSTQM7UA53GXL5PDSFCMA4L3JZDC4` |
| payout account | `GDAKSA3XYV4GE4NBQSPSO3UR266THUEGVQUI7VTLHVJWPLHYEH4BPL7X` |
| issuer of the Testnet USDC | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| swap contract (its own events call it `SoroswapRouter`) | `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the host account | faucet | host | 10000.0000000 XLM | 1000000 | 100 | 6500380 | 2026-12-29T06:26:01Z | `0bfcbdfdb5b65d432e7f6a4efe095e9a7eb7f884d6ba1322105f5a468ff4e292` |
| 2 | The host opens the payout account | host | payout | 1.1000000 XLM | 100 | 100 | 6500381 | 2026-12-29T06:26:06Z | `c0b451a7703efdff550b237a31e1e05ea1a54af4e3b7da2b11882bbf9423ce72` |
| 3 | The faucet opens the organizer account | faucet | organizer | 10000.0000000 XLM | 1000000 | 100 | 6500410 | 2026-12-29T06:28:31Z | `a129d6904beb418b872eab185b7f55ff7589af83951de2d518a70654d4a9cd79` |
| 4 | The organizer allows its account to hold USDC | organizer | organizer | none | 1000 | 100 | 6500411 | 2026-12-29T06:28:36Z | `2046a980e718c21fe0200f4d26e65df7f19385865cf21f633428c279e4b2f2dd` |
| 5 | The organizer swaps XLM for USDC through the swap contract | organizer | organizer | 100.0000000 XLM in, 37.2417981 USDC out (signed minimum 36.8693801) | 44022 | 16328 | 6500413 | 2026-12-29T06:28:46Z | `3122f2d42a59121d2019d2581023cb8e8b22d2e5b2d0e01e8c7dff07510f2ad1` |
| 6 | The organizer swaps USDC for XLM through the swap contract | organizer | organizer | 5.0000000 USDC in, 13.3458891 XLM out (signed minimum 13.2124302) | 44024 | 16329 | 6500415 | 2026-12-29T06:28:56Z | `ac6e683aa9f0fc03daad6144ef3faf10ed3f02e9d25284dbf09493446622b7bd` |
| 7 | The organizer changes USDC into an exact amount of XLM through a liquidity pool of the ledger | organizer | organizer | 9.4225971 USDC in, 6.0000000 XLM out (signed maximum 9.4697101 USDC) | 100 | 100 | 6500418 | 2026-12-29T06:29:11Z | `6d9e2a4f3b27f90afbbe85f033151a2204a5fa931545b51d67801a7ce0eecf25` |
| 8 | The organizer pays the deposit for the event, with a memo that carries the event's reference | organizer | payout | 6.0000000 XLM | 100 | 100 | 6500420 | 2026-12-29T06:29:21Z | `0d11cae547973feb2c7a2c2844c7aff787daaa232f644869d26d10f842b8d2dc` |
| 9 | The faucet opens the guest account | faucet | guest | 10000.0000000 XLM | 1000000 | 100 | 6500423 | 2026-12-29T06:29:36Z | `b0a96a77b5c393d05a7901cd417856153faf852f6f285fca00ab436c7a82fb64` |
| 10 | The guest allows its account to hold USDC | guest | guest | none | 1000 | 100 | 6500424 | 2026-12-29T06:29:41Z | `17d4e65dbb9cbbc96bb17a600e0a5706c242fa5a89395b3cdba58e2eb32fafc1` |
| 11 | The payout account pays the guest: it sends XLM, and the ledger delivers USDC | payout | guest | 3.0000000 XLM sent, 4.6830719 USDC delivered (signed minimum 4.6362411) | 10000 | 100 | 6500426 | 2026-12-29T06:29:51Z | `5b373cc32f41a6aa12a478ec7c74c13f7f853e7c1ba8f9274c6bd25aa18ce1d4` |
| 12 | The payout account pays XLM back to the organizer | payout | organizer | 3.0000000 XLM | 10000 | 100 | 6500431 | 2026-12-29T06:30:16Z | `dcae7cb4c4ee841e43225f7ffb85f3722aa38bcdc708adf2cbd330bf7fc94438` |

- Planned: 9. Found on the ledger: 9. Failed: 0.
- The complete histories of the four test wallets (host, organizer, guest and payout account) hold 12 transactions: the 9 planned and 3 by the faucet. All 12 succeeded (result code 0).
- Fees charged for the 9 planned: 33357 stroops. Requests to the faucet: 3.
- Last ledger of the closing check: 6500530.

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | USDC worked out | USDC on the ledger | Agree |
|---|---|---|---|---|---|
| host | 9998.8999900 | 9998.8999900 | not set up for USDC | not set up for USDC | yes |
| payout | 1.0999800 | 1.0999800 | not set up for USDC | not set up for USDC | yes |
| organizer | 9916.3425934 | 9916.3425934 | 22.8192010 | 22.8192010 | yes |
| guest | 9999.9999900 | 9999.9999900 | 4.6830719 | 4.6830719 | yes |

## What these runs do not show

- No person clicked through these runs, and no wallet extension was used. Where a run went through the app's pages, an automated browser clicked them with the app's own throwaway test wallet.
- Testnet money has no value. Test XLM is given away by a faucet, and the USDC here is Testnet USDC.
- Testnet quotes are not market prices. The swap amounts above say nothing about real rates.
- Each finished USDC journey had one guest who was paid. The runs do not show many people at the same time.
- The address text of the keepsakes begins with `https://keepsake.invalid/`. Names that end in `.invalid` never open, so the contract does not lead to a picture that can be opened.
- A trial call that the contract refused is not a refused transaction.
- These facts were read by a separate program of ours. That is not an outside audit.
