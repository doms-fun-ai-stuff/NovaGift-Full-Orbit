# NovaGift on Stellar Testnet: two live runs of 29 December 2026

- What this is: a record of two live runs of the NovaGift app, with what Stellar's public server says about each transaction written out as text. The tables list 19 transactions, 6 of them by the public faucet.
- Runs 7 and 8 were played by an automated browser in one clone, made for these runs, of our version of the afternoon of 29 December, an earlier version than the one that you are reading. What changed after it is not in the runs.
- Run 7 is the first walk of the README without its step 6, the saved spot. Run 8 is the keepsake that the README offers after it.
- The runs before: [six runs of 28 and 29 December 2026](TESTNET-RUNS-2026-12.md). The numbers of the runs go on from there.
- Network: Stellar Testnet, passphrase "Test SDF Network ; September 2015". Nothing on this page is about the main network.
- To check a hash while the network remembers it: open `https://stellar.expert/explorer/testnet/tx/<hash>` with the hash from the table.
- Stellar Testnet is reset from time to time, and after a reset those links stop working. So Horizon's records of all 19 transactions are kept in [archive/2026-12-29](archive/2026-12-29/). `node docs/evidence/archive/2026-12-29/check.mjs` compares every row of the tables below with them and adds the balances up, without a network.

## How to read the tables

- A separate reading program of this project asked the public Testnet services for these facts after each run. It is a separate program of ours, not an outside audit.
- "From" and "To" use role names. The full public address of each role stands above the table.
- Amounts are in XLM or USDC with seven decimals. Fees are in stroops: 10000000 stroops are 1 XLM.
- "Fee bid" is the most the transaction offered to pay. "Fee charged" is what the ledger took.
- The faucet is the public Testnet service that gives free test XLM. The faucet's side paid the fees of its own transactions, so they are not in our fee totals.
- A "trial call" asks a contract what it would answer. It is never signed and never sent, so it is not a transaction.

## Run 7. The judge's journey: a gift, then an event paid from USDC and a guest paid in USDC

Toronto time: 29 December 2026, 4:17:11 PM to 4:25:16 PM. UTC: 2026-12-29T21:17:11Z to 2026-12-29T21:25:16Z.

The journey that we describe for a judge, on Testnet. The host sends a gift of 5 XLM and the guest claims it. Then the host swaps 100 XLM for USDC, changes USDC into the 6 XLM of an event and pays the deposit. One guest receives a ticket of 3 XLM as USDC, and the host ends the event and gets the other 3 XLM back.

| Role | Public address |
|---|---|
| host | `GCEQZ53MVIPDTBVWH6W63LDG3OJN3RHUVFNE2TC2JYWLQ5YAMS62RKZ3` |
| guest | `GCZRFBQB4FQPRZUK4OLZW4JHQ22ZHJUEL372IJ5MQHN2SHAMW26PHM6N` |
| payout account | `GDW56GWV657ILJLFWNISR7J7NAPJKKQMANDS6EZASDRVHIGLCYEN3RGJ` |
| first spare wallet | `GBA62A322PSZLO32WFLSJPCDLE2FGCWXWNTFJWOPJMB5T43XTYGBA7WX` |
| second spare wallet | `GDWZOB6WMA5D4JAAJQH6MGUJQYACLR2CHANY2QL33IYWBEQK6VRRFRLW` |
| issuer of the Testnet USDC | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| swap contract (its own events call it `SoroswapRouter`) | `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the first spare wallet account | faucet | first spare wallet | 10000.0000000 XLM | 1000000 | 100 | 6511074 | 2026-12-29T21:17:11Z | `4d3aac4f2da5c9dc63bc6cd23de07fa2eb7d6fab2ef020a6296171069d34087b` |
| 2 | The faucet opens the payout account | faucet | payout | 10000.0000000 XLM | 1000000 | 100 | 6511075 | 2026-12-29T21:17:16Z | `cafed7b47bd65210854b27a79ea993dd917ba0a014ab7e9c0462fa6e20ef63c5` |
| 3 | The faucet opens the second spare wallet account | faucet | second spare wallet | 10000.0000000 XLM | 1000000 | 100 | 6511076 | 2026-12-29T21:17:21Z | `9f798375dfd18e5f474ace0fa109bf20b7a91277c3f7eec090b74ea06531fd1f` |
| 4 | The faucet opens the host account | faucet | host | 10000.0000000 XLM | 1000000 | 100 | 6511090 | 2026-12-29T21:18:31Z | `7f68deecbb366c407f49840d33271a927eb1407ad204a62b8f1f295192e450bf` |
| 5 | The host pays the gift's deposit, with a memo that carries the gift's reference | host | payout | 5.0000000 XLM | 100 | 100 | 6511099 | 2026-12-29T21:19:16Z | `288d07fb6ddfa51957f1da74b0915821216894e8da48a40fdba94fc92e178ee3` |
| 6 | The faucet opens the guest account | faucet | guest | 10000.0000000 XLM | 1000000 | 100 | 6511101 | 2026-12-29T21:19:26Z | `cc84ff32a24caee1752b73979ff0ace18a6f61f4538c45bda4f19a4bf10f8e58` |
| 7 | The payout account pays the guest in XLM | payout | guest | 5.0000000 XLM | 10000 | 100 | 6511109 | 2026-12-29T21:20:06Z | `3508c19fffac9a6038b4cd00149794f14cac1901f5d5199df8a08b5065037e65` |
| 8 | The host allows its account to hold USDC | host | host | none | 1000 | 100 | 6511125 | 2026-12-29T21:21:26Z | `f45949fdf228f53f36b9721577c57d0e3f08a658d6c9aec15d782d76f39ee374` |
| 9 | The host swaps XLM for USDC through the swap contract | host | host | 100.0000000 XLM in, 37.0144324 USDC out (signed minimum 36.6442880) | 44022 | 16328 | 6511128 | 2026-12-29T21:21:41Z | `abe269dc54057599433d454a08c6638d8c41f421f294706863b77e75a09579c4` |
| 10 | The host changes USDC into an exact amount of XLM through a liquidity pool of the ledger | host | host | 8.6003203 USDC in, 6.0000000 XLM out (signed maximum 8.6433220 USDC) | 100 | 100 | 6511135 | 2026-12-29T21:22:16Z | `d0ebe97c21206aea748bc9294a72c08e05470fd8e4e8fa8e84c6102d43abd4cb` |
| 11 | The host pays the deposit for the event, with a memo that carries the event's reference | host | payout | 6.0000000 XLM | 100 | 100 | 6511138 | 2026-12-29T21:22:31Z | `c7fe26586e9b750864641af52e7c489cd9573d5f3f76394b52337a8cd4532f81` |
| 12 | The guest allows its account to hold USDC | guest | guest | none | 1000 | 100 | 6511154 | 2026-12-29T21:23:51Z | `34b8b539ebc0740e577a76be74fbf1555d8a7fc6df69aff68d6e58d70ada9712` |
| 13 | The payout account pays the guest: it sends XLM, and the ledger delivers USDC | payout | guest | 3.0000000 XLM sent, 4.2743380 USDC delivered (signed minimum 4.2315940) | 10000 | 100 | 6511160 | 2026-12-29T21:24:21Z | `764e51e74f5db5a33a2563c5a2c4cb2ac461c7f6df7033f2bda0773b7607ddac` |
| 14 | The payout account pays XLM back to the host | payout | host | 3.0000000 XLM | 10000 | 100 | 6511171 | 2026-12-29T21:25:16Z | `1d6440059da86f959e2c75e1ff4a36ab3b72c727be4222bd18061f8aef4665e7` |

- Planned: 9. Found on the ledger: 9. Failed: 0.
- The complete histories of the five test wallets (host, guest, payout account, first spare wallet and second spare wallet) hold 14 transactions: the 9 planned and 5 by the faucet. All 14 succeeded (result code 0).
- Fees charged for the 9 planned: 17128 stroops.
- Last ledger of the closing check: 6511253.
- The two spare wallets were opened when the test wallets were set up, before the app started, and took no part.

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | USDC worked out | USDC on the ledger | Agree |
|---|---|---|---|---|---|
| first spare wallet | 10000.0000000 | 10000.0000000 | not set up for USDC | not set up for USDC | yes |
| payout | 9999.9999700 | 9999.9999700 | not set up for USDC | not set up for USDC | yes |
| second spare wallet | 10000.0000000 | 10000.0000000 | not set up for USDC | not set up for USDC | yes |
| host | 9897.9983272 | 9897.9983272 | 28.4141121 | 28.4141121 | yes |
| guest | 10004.9999900 | 10004.9999900 | 4.2743380 | 4.2743380 | yes |

## Run 8. The judge's journey, second part: a keepsake collection and one keepsake

Toronto time: 29 December 2026, 5:48:57 PM to 5:51:07 PM. UTC: 2026-12-29T22:48:57Z to 2026-12-29T22:51:07Z.

After run 7, the same copy of the app set up a keepsake collection of its own, with the one command that we give a judge. A guest was invited to a ticket event and checked in at the door. Then the guest saved one keepsake through the app's pages, to the wallet that is called the guest in run 7.

| Role | Public address |
|---|---|
| collection (contract) | `CBG4VS3AFSMDUUKO6Z5KGPAYFTV2X6JEVCNJORRELPV2KWI2KNQP4JM6` |
| issuer | `GCSQTQIO64ALCOCEITXNW233JQYRWV2ASOAT6WW5VIBVT6HBRF4OEX6H` |
| keepsake owner | `GCZRFBQB4FQPRZUK4OLZW4JHQ22ZHJUEL372IJ5MQHN2SHAMW26PHM6N` |
| funding account | `GCCFLE6SQQREJB2XFSBTODPNFJJQCDUZCVGGQSNHPYQCBEUOUJ5D7DLY` |
| spare account | `GA4EHOISWCSJROR7JJACTI7PIXNZA6QUMZZQ2XPHS7XCAV3BJ655YJBH` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the funding account | faucet | funding | 10000.0000000 XLM | 1000000 | 100 | 6512175 | 2026-12-29T22:48:57Z | `c39fa73878d2b67250af851961a88cca8ad9f3f71e0cd87fd199dbb84f642709` |
| 2 | The funding account opens the issuer account and a spare account | funding | issuer, spare | 11.0000000 XLM to the issuer, 1.0000000 XLM to the spare | 200 | 200 | 6512176 | 2026-12-29T22:49:02Z | `a829193b248b2f5cd4cc5665d4cc947a810774d4070d65bcef075346b9a835e8` |
| 3 | The issuer uploads the contract's program | issuer | the ledger | none | 49089 | 41392 | 6512177 | 2026-12-29T22:49:07Z | `194dc9fd6cda810bdfd9a844a71381d5ff5c34cef0e80f6ab374443322e86dd4` |
| 4 | The issuer creates the collection from that program | issuer | collection | none | 98991 | 82491 | 6512178 | 2026-12-29T22:49:12Z | `34c6597575f2531e44f88a360605f730961843d2c311a676693baef900f4922f` |
| 5 | The issuer mints keepsake number 1 of the collection to the owner | issuer | keepsake owner | token 1 | 3265615 | 2836466 | 6512201 | 2026-12-29T22:51:07Z | `c9eaf284d0f85e433a6b6af3d6e609a9e6aeedccc3effb1c4d1f1522c9e3dcda` |

- Planned: 4. Found on the ledger: 4. Failed: 0.
- The complete histories of the three test wallets (issuer, funding account and spare account) hold 5 transactions: the 4 planned and 1 by the faucet. All 5 succeeded (result code 0).
- Fees charged for the 4 planned: 2960549 stroops.
- Last ledger of the closing check: 6512279.
- Opened before this run: keepsake owner.
- The ledger's entry of the collection names the owner's address as the owner of token 1, and it holds 1 token. Token 2 did not exist when it was looked for, at ledger 6512279.
- The contract's answers to trial calls: name `NovaPass: After Hours`, symbol `NPASS`, owner of token 1 as above, address text of token 1 `https://keepsake.invalid/after-hours/sha256-f992073ebc0461ac5fb0b53d44c4592a554d33209f8b10bbb16440a3f0e55aee/1`.
- The program of the contract: 16262 bytes, SHA-256 `a0b38c2b42585d129d25c0a709cfefc31a1a1325e3731c4c12bb7ebebab69bbd`. It is the same program as in runs 1 and 5.
- After the mint, the reading program made a trial call for a second mint of number 1. The contract refused it, with `HostError: Error(Contract, #1)`. Nothing was signed or sent.

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | Agree |
|---|---|---|---|
| funding | 9987.9999800 | 9987.9999800 | yes |
| issuer | 10.7039651 | 10.7039651 | yes |
| spare | 1.0000000 | 1.0000000 | yes |

## What these runs do not show

- A person's own clicks: an automated browser made them, with throwaway test wallets that live in the browser page.
- The saved spot, and a guest who collects later.
- The README's lines typed exactly as they stand: this copy ran on other ports, the lines for the test wallets were typed one by one, the setup of the keepsake was confirmed with `--yes`, and limits of our own for its cost stood in front of the two lines for the keepsake.
- A first installation over the network: the packages came from a cache on this computer. A guard of ours stood beside the browser and the wallet tool; it counted and limited what they could send.
- A phone, and a crowd: there was one guest, on the same computer.
- Testnet money has no value. Test XLM is given away by a faucet, and any USDC here is Testnet USDC. Testnet quotes are not market prices.
- These facts were read by a separate program of ours. That is not an outside audit.
