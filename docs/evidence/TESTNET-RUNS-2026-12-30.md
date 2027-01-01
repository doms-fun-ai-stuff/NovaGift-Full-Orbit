# NovaGift on Stellar Testnet: 12 live runs of 30 December 2026

- What this is: a record of 12 live runs of the NovaGift app, with what Stellar's public server says about each transaction written out as text. The tables list 176 transactions, 42 of them by the public faucet.
- Runs 9 and 10 were played in the evening of 29 December in Toronto, when it was 30 December in UTC, the clock of the tables. Runs 11 to 15 were played in the morning of 30 December in Toronto. Runs 16 to 20 were played between 11:50 AM and 3:10 PM of that day in Toronto.
- Run 9 is the saved spot, runs 10 and 11 are the judge's journey with USDC, runs 12 and 19 have swaps in both directions and an event paid from USDC, run 13 has ten guests one after the other, run 14 has events and gifts between two guests and by email, run 16 has events, gifts to a wallet and by email, one gift delivered as USDC and a refund, runs 15 and 17 each have a keepsake collection and one keepsake, run 18 has two events and a gift list at the same time and then ten guests who press at the same moment, and in run 20 the payout program is killed four times and started again while it pays four guests. An automated browser played each of them in a clone of its own: runs 9 and 10 with our version of that evening, runs 11 to 15 with our version of the morning of 30 December, runs 16 to 20 with our version of midday on 30 December. After run 20 we changed tests, documents and some words on the pages: on a receipt, on a used ticket, while a deposit is being confirmed, and after an event has ended, where a new link moves the page to the button for taking money back. We also changed checks on payments and deposits. The database and the contract are the same as in runs 16 to 20. [The version in this repository is later. It ran on Testnet once, in the evening of 31 December, Toronto time](../../README.md#proof-on-stellar-testnet): [the record](TESTNET-RUNS-2026-12-31.md). Between run 15 and run 16 we changed the program: the host's guest list now refreshes itself, the guest's ticket page has a calendar and directions, messages to ticket guests were corrected, and so were three payment cases. None of that is in runs 9 to 15. Runs 16 to 20 were played with all of it, but they were not made to show each of these changes. The two runs of the afternoon of 29 December are on [the page of 29 December](TESTNET-RUNS-2026-12-29.md).
- The runs before: [six runs of 28 and 29 December 2026](TESTNET-RUNS-2026-12.md). The numbers of the runs go on from there.
- Network: Stellar Testnet, passphrase "Test SDF Network ; September 2015". Nothing on this page is about the main network.
- To check a hash while the network remembers it: open `https://stellar.expert/explorer/testnet/tx/<hash>` with the hash from the table.
- Stellar Testnet is reset from time to time, and after a reset those links stop working. So Horizon's records of all 176 transactions are kept in [archive/2026-12-30](archive/2026-12-30/). `node docs/evidence/archive/2026-12-30/check.mjs` compares every row of the tables below with them and adds the balances up, without a network.

## How to read the tables

- A separate reading program of this project asked the public Testnet services for these facts after each run. It is a separate program of ours, not an outside audit.
- "From" and "To" use role names. The full public address of each role stands above the table.
- Amounts are in XLM or USDC with seven decimals. Fees are in stroops: 10000000 stroops are 1 XLM.
- "Fee bid" is the most the transaction offered to pay. "Fee charged" is what the ledger took.
- The faucet is the public Testnet service that gives free test XLM. The faucet's side paid the fees of its own transactions, so they are not in our fee totals.
- A "trial call" asks a contract what it would answer. It is never signed and never sent, so it is not a transaction.

## Run 9. A saved spot keeps its money after the host has taken the rest back

Toronto time: 29 December 2026, 7:11:07 PM to 7:16:47 PM. UTC: 2026-12-30T00:11:07Z to 2026-12-30T00:16:47Z.

On Stellar Testnet a host paid 9 XLM for an event of three gifts, and one guest collected 3 XLM. When the event had ended, the host took back 3 XLM, while the app's page said that 3 XLM were still held for a second guest, who collected them afterwards. The ledger shows the four payments in this order.

| Role | Public address |
|---|---|
| host | `GBR3TAIBRBIBGXAPQJ4SBC7DER43KR7UI55T25FAAPS2XQYTCSXJFNNP` |
| first guest | `GAEVCVR25O6KILPOJ2MAKUSK4EJVTS65MLYHFYOAJWTJLAYD5WFQFLUV` |
| second guest | `GBCZO6H43KXRB53USZFTS6LP4T5VUZPCN3ZGMY7ITCIBC3IXWDMCR5IA` |
| payout account | `GAMKTDEFWOV52O35M5PIUYXESQNWGHORUSQXXDEQ5UOHXAJGUCYYT7EW` |
| first spare wallet | `GAADPSWOD7GRIPZ5SAXZS3HF7AM2ZD36JXWAQHYALWPOVBRZGIWCBBKK` |
| second spare wallet | `GBPIC5V5R54RA2SIW6RHGXN7DBNRRV576HHSNVCK3QVPAMPJ27CDSSWF` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the first spare wallet account | faucet | first spare wallet | 10000.0000000 XLM | 1000000 | 100 | 6513161 | 2026-12-30T00:11:07Z | `fe1e6cde6d81ab414f4f1f737f892d8eceddf67675ee759619319861f450c050` |
| 2 | The faucet opens the payout account | faucet | payout | 10000.0000000 XLM | 1000000 | 100 | 6513162 | 2026-12-30T00:11:12Z | `76f5eb2d17143884d5f4dea649ef55ad3df2ba05030e37801416f75c1e359749` |
| 3 | The faucet opens the second spare wallet account | faucet | second spare wallet | 10000.0000000 XLM | 1000000 | 100 | 6513164 | 2026-12-30T00:11:22Z | `3afffd70e624225e5f19e72525a31569dfa7d1f6459dd365eb8cb69630bcece2` |
| 4 | The faucet opens the host account | faucet | host | 10000.0000000 XLM | 1000000 | 100 | 6513176 | 2026-12-30T00:12:22Z | `f48efd5bfb49939b9936ee92a874fcbcb238d614c8af8d120c6c6f9a1a0c2e07` |
| 5 | The host pays the deposit for the event, with a memo that carries the event's reference | host | payout | 9.0000000 XLM | 100 | 100 | 6513186 | 2026-12-30T00:13:12Z | `380b5b15ab953a8a1dc72832047967ed426fb1d142204f0cb0d75a285c2c0d7f` |
| 6 | The faucet opens the first guest account | faucet | first guest | 10000.0000000 XLM | 1000000 | 100 | 6513190 | 2026-12-30T00:13:32Z | `e4997b6defe18ed4ac11f33984eb6d06211addc90b3b11ff7e484376653fca2c` |
| 7 | The payout account pays the first guest in XLM | payout | first guest | 3.0000000 XLM | 10000 | 100 | 6513196 | 2026-12-30T00:14:02Z | `ae4ee4d813748a27152316a93a7a3b25cfb0fe07a192131d222e6e3ce2bcf6d9` |
| 8 | The faucet opens the second guest account | faucet | second guest | 10000.0000000 XLM | 1000000 | 100 | 6513198 | 2026-12-30T00:14:12Z | `be137cbcb3703966d21526a7f3cd8247adc799ee2d4334e0879c1f292eaed317` |
| 9 | The payout account pays XLM back to the host | payout | host | 3.0000000 XLM | 10000 | 100 | 6513215 | 2026-12-30T00:15:37Z | `ca4859e2b22680434a01d51a2dc9658722991c911572de81b0730dc17b7aaadc` |
| 10 | The payout account pays the second guest in XLM | payout | second guest | 3.0000000 XLM | 10000 | 100 | 6513229 | 2026-12-30T00:16:47Z | `9e57523de3a6bdd3c24f82c7a0370d0aadf5362b47ff4994ea04e3c14f19bc2a` |

- Planned: 4. Found on the ledger: 4. Failed: 0.
- The complete histories of the six test wallets (host, first guest, second guest, payout account, first spare wallet and second spare wallet) hold 10 transactions: the 4 planned and 6 by the faucet. All 10 succeeded (result code 0).
- Fees charged for the 4 planned: 400 stroops.
- The closing check began at ledger 6513306. All six balances were read one ledger later, at 6513307.
- The two spare wallets were opened when the test wallets were set up, before the app started, and took no part.
- Between the third and the fourth payment the payout account still had the 3 XLM that were left of the 9. For whom they were held is what the app's page said, not the ledger.

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | Agree |
|---|---|---|---|
| first spare wallet | 10000.0000000 | 10000.0000000 | yes |
| payout | 9999.9999700 | 9999.9999700 | yes |
| second spare wallet | 10000.0000000 | 10000.0000000 | yes |
| host | 9993.9999900 | 9993.9999900 | yes |
| first guest | 10003.0000000 | 10003.0000000 | yes |
| second guest | 10003.0000000 | 10003.0000000 | yes |

## Run 10. The judge's journey once more: an event paid from USDC and a guest paid in USDC

Toronto time: 29 December 2026, 8:34:12 PM to 8:40:42 PM. UTC: 2026-12-30T01:34:12Z to 2026-12-30T01:40:42Z.

The same journey as run 7, on Testnet, with the version of the evening. The host sends a gift of 5 XLM and the guest claims it. Then the host swaps 100 XLM for USDC, changes USDC into the 6 XLM of an event and pays the deposit. One guest receives a ticket of 3 XLM as USDC, and the host ends the event and gets the other 3 XLM back.

| Role | Public address |
|---|---|
| host | `GBTWD7UPECZ7U3JZV7LKJRWBW4AVTZJ55GZ73CISUPH23GI2GLKD7CMD` |
| guest | `GBS3P55V3YMHGNFC5FFFSAHXQEU2UZ7T727GW2RBD7S3WDX7W5PDHU2Y` |
| payout account | `GD7JLRWIKC53PP3DCGWI63R5CZRLFN2SYJHLKARWUCSF3FKKISCEDO4D` |
| first spare wallet | `GBHROKCF3ZRIZ5EPMWE2DMWWDAF2MY7HJACUVUCNFI5S7UO24DOIOGUY` |
| second spare wallet | `GDY4WRRYNIMTR76QJXH5DIJIQ5QGYIL35VUOKRJIX6XO55YIGPI2V4KH` |
| issuer of the Testnet USDC | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| swap contract (its own events call it `SoroswapRouter`) | `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the first spare wallet account | faucet | first spare wallet | 10000.0000000 XLM | 1000000 | 100 | 6514158 | 2026-12-30T01:34:12Z | `4658348ddfb33bda42f0cef5a94d69b5086a18f70763c60f8b57bcfd241743e2` |
| 2 | The faucet opens the payout account | faucet | payout | 10000.0000000 XLM | 1000000 | 100 | 6514159 | 2026-12-30T01:34:17Z | `1b59e1784fe313c9e43c04a0ddcb7cfb1a0b77929ca71a1a956a86a38ee774ea` |
| 3 | The faucet opens the second spare wallet account | faucet | second spare wallet | 10000.0000000 XLM | 1000000 | 100 | 6514160 | 2026-12-30T01:34:22Z | `730db2582d2750a6b4e83789c0d7814047a26e36fbefb928f75940aecc64006a` |
| 4 | The faucet opens the host account | faucet | host | 10000.0000000 XLM | 1000000 | 100 | 6514169 | 2026-12-30T01:35:07Z | `5c5e30b03a0b0430ec9914f40976f4ab1d975b1ab13bbfb90f0e8405e1aa0020` |
| 5 | The host pays the gift's deposit, with a memo that carries the gift's reference | host | payout | 5.0000000 XLM | 100 | 100 | 6514177 | 2026-12-30T01:35:47Z | `3db3bf99dfe71a368ec6755cf2d868ddc36cb75fa40552c728c99812727ebc41` |
| 6 | The faucet opens the guest account | faucet | guest | 10000.0000000 XLM | 1000000 | 100 | 6514179 | 2026-12-30T01:35:57Z | `1f726a91e9ad505ceac863ea468287a125d53f5db6c0ac37a8d2a7512ea7e940` |
| 7 | The payout account pays the guest in XLM | payout | guest | 5.0000000 XLM | 10000 | 100 | 6514186 | 2026-12-30T01:36:32Z | `2b2541b64b8576b8020d994925ca1a89d931d029d742b4b8a1d8511a8a75e77b` |
| 8 | The host allows its account to hold USDC | host | host | none | 1000 | 100 | 6514199 | 2026-12-30T01:37:37Z | `20f4944787c81e4859db098afc1600e1159ee02b7dc6b03222b9524518f52abc` |
| 9 | The host swaps XLM for USDC through the swap contract | host | host | 100.0000000 XLM in, 37.0078859 USDC out (signed minimum 36.6378070) | 44022 | 16328 | 6514203 | 2026-12-30T01:37:57Z | `f0e6dc3be96cfddb4b08972ecb017020eedcda92a926f91932696e06c8f6d48b` |
| 10 | The host changes USDC into an exact amount of XLM through a liquidity pool of the ledger | host | host | 8.4739281 USDC in, 6.0000000 XLM out (signed maximum 8.5162978 USDC) | 100 | 100 | 6514208 | 2026-12-30T01:38:22Z | `8c1c2576d94a45d9ed2c01eb742416c8732b70d19bfb11a937a4bbf4b432c2a7` |
| 11 | The host pays the deposit for the event, with a memo that carries the event's reference | host | payout | 6.0000000 XLM | 100 | 100 | 6514211 | 2026-12-30T01:38:37Z | `c14bc4bfdcc2b547c0834ec568e0affd4f4c53a988c4e73052d0f29e7a883dcb` |
| 12 | The guest allows its account to hold USDC | guest | guest | none | 1000 | 100 | 6514218 | 2026-12-30T01:39:12Z | `b2f96f7f3a0b5749d62906f507e56f73b92946d5788276ad77d4f6940afc81d1` |
| 13 | The payout account pays the guest: it sends XLM, and the ledger delivers USDC | payout | guest | 3.0000000 XLM sent, 4.2115639 USDC delivered (signed minimum 4.1694482) | 10000 | 100 | 6514224 | 2026-12-30T01:39:42Z | `e5529ca399314185caea0b4115bfa38bd9415618e94bf1778025facf4fd2c1fc` |
| 14 | The payout account pays XLM back to the host | payout | host | 3.0000000 XLM | 10000 | 100 | 6514236 | 2026-12-30T01:40:42Z | `41fab0aab72a6ad6cf2565e217dc29cd26391b7c2e0d3fef14fa0bcde068b151` |

- Planned: 9. Found on the ledger: 9. Failed: 0.
- The complete histories of the five test wallets (host, guest, payout account, first spare wallet and second spare wallet) hold 14 transactions: the 9 planned and 5 by the faucet. All 14 succeeded (result code 0).
- Fees charged for the 9 planned: 17128 stroops.
- The closing check began at ledger 6514321, and all five XLM balances were read there. That the second spare wallet has no USDC line was read one ledger later, at 6514322.
- The two spare wallets were opened when the test wallets were set up, before the app started, and took no part.
- When this run was read, the Testnet service answered that the network runs Protocol 30. This archive does not hold that answer. The app of that evening uses version 14.6.1 of Stellar's JavaScript library (`package-lock.json`).

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | USDC worked out | USDC on the ledger | Agree |
|---|---|---|---|---|---|
| first spare wallet | 10000.0000000 | 10000.0000000 | not set up for USDC | not set up for USDC | yes |
| payout | 9999.9999700 | 9999.9999700 | not set up for USDC | not set up for USDC | yes |
| second spare wallet | 10000.0000000 | 10000.0000000 | not set up for USDC | not set up for USDC | yes |
| host | 9897.9983272 | 9897.9983272 | 28.5339578 | 28.5339578 | yes |
| guest | 10004.9999900 | 10004.9999900 | 4.2115639 | 4.2115639 | yes |

## Run 11. The judge's journey with the version of the next morning: an event paid from USDC and a guest paid in USDC

Toronto time: 30 December 2026, 8:04:07 AM to 8:10:57 AM. UTC: 2026-12-30T13:04:07Z to 2026-12-30T13:10:57Z.

The same journey as run 10, on Testnet, with our version of the morning of 30 December. The host sends a gift of 5 XLM and the guest claims it. Then the host swaps 100 XLM for USDC, changes USDC into the 6 XLM of an event and pays the deposit. One guest receives a ticket of 3 XLM as USDC, and the host ends the event and gets the other 3 XLM back.

| Role | Public address |
|---|---|
| host | `GAT4H33VVY6J6F4FPNGAAVNX4ZPOVFNKHKI5G63N2RIODRNXHAV27NT4` |
| guest | `GBXUDZMJJM4HAYMHP43TSNKZVDJ3NNSZ3TVX4RQRTKMUN3ZXTVWT5Y66` |
| payout account | `GDXFVDWSMKNWDHAAME3NE2AEBVZLPDOOIUZ3I6XDCUGAM2F2YPGSJ3TI` |
| first spare wallet | `GDMTAUF2IRIEZ4WABN7RVIEQMAOUZM55MQV5Q3BJ4OQZXQ35LY2OK2RA` |
| second spare wallet | `GAJ3TEXSPIQTAW5PQCFG2WPVGGNUEAICJ5OAVYKTOLFFCUGWC3U32PXD` |
| issuer of the Testnet USDC | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| swap contract (its own events call it `SoroswapRouter`) | `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the first spare wallet account | faucet | first spare wallet | 10000.0000000 XLM | 1000000 | 100 | 6522437 | 2026-12-30T13:04:07Z | `2e4ec3969304927ebaf021ad2afc2cda782a64bcb61651f742d32549ccb832a1` |
| 2 | The faucet opens the payout account | faucet | payout | 10000.0000000 XLM | 1000000 | 100 | 6522438 | 2026-12-30T13:04:12Z | `375ede496935de641b3238d2f3cb3f0053a006ca2c5e1590594a7fbfa29ecfd8` |
| 3 | The faucet opens the second spare wallet account | faucet | second spare wallet | 10000.0000000 XLM | 1000000 | 100 | 6522439 | 2026-12-30T13:04:17Z | `638727fcc2bbef3a5a2c2dc6e7ab08559285c765a8e5444e7cf414189731ee9b` |
| 4 | The faucet opens the host account | faucet | host | 10000.0000000 XLM | 1000000 | 100 | 6522451 | 2026-12-30T13:05:17Z | `39b3bef49fd742dcf095bdc50059277fdc7d6f178bc1841fde8a0a25ca6c7b93` |
| 5 | The host pays the gift's deposit, with a memo that carries the gift's reference | host | payout | 5.0000000 XLM | 100 | 100 | 6522461 | 2026-12-30T13:06:07Z | `ceb421ced87d56e7706bbfe33d38af36c6cabfb70523d061e116b742160fd48b` |
| 6 | The faucet opens the guest account | faucet | guest | 10000.0000000 XLM | 1000000 | 100 | 6522463 | 2026-12-30T13:06:17Z | `47832ae8f71211801d8ce5a56b79c8ec7532752fdbba1e09448cbc9f3e4bbf3f` |
| 7 | The payout account pays the guest in XLM | payout | guest | 5.0000000 XLM | 10000 | 100 | 6522471 | 2026-12-30T13:06:57Z | `8a4cfdd80d789545cbdd53931d669260ad9765106ead1ce6a045224eea774134` |
| 8 | The host allows its account to hold USDC | host | host | none | 1000 | 100 | 6522483 | 2026-12-30T13:07:57Z | `16134bb08fc3fc1eaf8e67f525cc7c3af38ee3e1030346582cfcd6972085bc6e` |
| 9 | The host swaps XLM for USDC through the swap contract | host | host | 100.0000000 XLM in, 36.8357321 USDC out (signed minimum 36.4673747) | 44022 | 16328 | 6522486 | 2026-12-30T13:08:12Z | `91e89f61613ef48b9572084dfc9a3d544feee9535e79a6d441f7d894ce16e7b6` |
| 10 | The host changes USDC into an exact amount of XLM through offers on the ledger | host | host | 4.7896739 USDC in, 6.0000000 XLM out (signed maximum 8.4863059 USDC) | 100 | 100 | 6522491 | 2026-12-30T13:08:37Z | `3c0341d9fbcb3fe3c9e856fce8e5c9b89efbd2f2e70ee24f1ae07fc9b8898283` |
| 11 | The host pays the deposit for the event, with a memo that carries the event's reference | host | payout | 6.0000000 XLM | 100 | 100 | 6522496 | 2026-12-30T13:09:02Z | `0c9604c1f0d7bbda7f23c0c43a0693a87371bc457a4541e238dcdf2c454cca54` |
| 12 | The guest allows its account to hold USDC | guest | guest | none | 1000 | 1000 | 6522502 | 2026-12-30T13:09:32Z | `b3b00d96be25d155f2a5c67b4bf4ac188e2390d1f84d37b921c073d6167b832f` |
| 13 | The payout account pays the guest: it sends XLM, and the ledger delivers USDC | payout | guest | 3.0000000 XLM sent, 4.1967463 USDC delivered (signed minimum 4.1547788) | 10000 | 100 | 6522508 | 2026-12-30T13:10:02Z | `31d0171c54423c4494760667b45222a1e8c1e0e841f14cec5c5311d8f0cc5b11` |
| 14 | The payout account pays XLM back to the host | payout | host | 3.0000000 XLM | 10000 | 100 | 6522519 | 2026-12-30T13:10:57Z | `58283b192c0a32f4703e470a2a527efbf7e3652599832eb1620a2f954dfe60d3` |

- Planned: 9. Found on the ledger: 9. Failed: 0.
- The complete histories of the five test wallets (host, guest, payout account, first spare wallet and second spare wallet) hold 14 transactions: the 9 planned and 5 by the faucet. All 14 succeeded (result code 0).
- Fees charged for the 9 planned: 18028 stroops.
- The closing check began at ledger 6522604. All five balances were read one ledger later, at 6522605.
- The clone was installed that night for the version before and then switched to this one. The packages of the two versions are the same. Its simulation had been played before.
- The two spare wallets were opened when the test wallets were set up, before the app started, and took no part.
- Row 10: before the host approved, the app's page named an estimate of 8.4440854 USDC and a highest amount of 8.4863059 USDC, the one that was signed. The ledger took 4.7896739 USDC. The result of the payment names four trades, all with offers in the order book and none with the liquidity pool; together they were cheaper than the estimate. Nobody looked whether those offers were there when the page asked for the price. What the page named is from our picture of it, not from the ledger.
- Row 12 cost 1000 stroops, all that was offered, and row 8 of the same kind cost 100. We did not look into the reason.
- When this run was read, the Testnet service answered that the network runs Protocol 30. This archive does not hold that answer. The app uses version 14.6.1 of Stellar's JavaScript library (`package-lock.json`).

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | USDC worked out | USDC on the ledger | Agree |
|---|---|---|---|---|---|
| first spare wallet | 10000.0000000 | 10000.0000000 | not set up for USDC | not set up for USDC | yes |
| payout | 9999.9999700 | 9999.9999700 | not set up for USDC | not set up for USDC | yes |
| second spare wallet | 10000.0000000 | 10000.0000000 | not set up for USDC | not set up for USDC | yes |
| host | 9897.9983272 | 9897.9983272 | 32.0460582 | 32.0460582 | yes |
| guest | 10004.9999000 | 10004.9999000 | 4.1967463 | 4.1967463 | yes |

## Run 12. Swaps in both directions, an event paid from USDC, a guest paid in USDC, and a saved spot that the host released

Toronto time: 30 December 2026, 10:16:27 AM to 10:19:37 AM. UTC: 2026-12-30T15:16:27Z to 2026-12-30T15:19:37Z.

On Testnet, with our version of the morning of 30 December. On the app's Swap page the host swaps 100 XLM for USDC, and then 5 USDC back into XLM. The host changes USDC into the 6 XLM of an event for two gifts and pays the deposit. One guest receives a ticket of 3 XLM as USDC. A second guest saves a spot, and the host releases it before anybody collects it. Then the host ends the event and gets the other 3 XLM back.

| Role | Public address |
|---|---|
| host | `GC3YSROVPVPZDF7DNGNA4S26HVCEZUHQW2PELDA3HEYQ3TXF4XZTA5RJ` |
| guest | `GCI2I2IWPQPQQDWWJL4W3NMPEFVF77ERFYVFG2UOEIBNDNUBFNHMIKYQ` |
| payout account | `GAFE2NC2PUJ2L2YHE44JFDTYJXBJIQFL3QCJ6M6SMWQKWWR3ZYHTP5ZQ` |
| funding account | `GDX7Y2D3WOHL53JATQH7RS6XXH2SNEPD6UBENPK64OY7NY2PUJVZNOGK` |
| issuer of the Testnet USDC | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| swap contract (its own events call it `SoroswapRouter`) | `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the funding account | faucet | funding | 10000.0000000 XLM | 1000000 | 100 | 6524025 | 2026-12-30T15:16:27Z | `e03b8d2dcfdf09bcdce752a3cc8455fcb9352c6bde9237c4ab3afd416c41ee19` |
| 2 | The funding account opens the payout account | funding | payout | 1.1000000 XLM | 100 | 100 | 6524026 | 2026-12-30T15:16:32Z | `9e5f1ee5325626115296593039da79ef1f7a17a365a5742db9b833ca3615688b` |
| 3 | The faucet opens the host account | faucet | host | 10000.0000000 XLM | 1000000 | 100 | 6524039 | 2026-12-30T15:17:37Z | `7eb70ebf666c5d49b922f2a31d170b058c18a923f7933b8a609719aada1ceb84` |
| 4 | The host allows its account to hold USDC | host | host | none | 1000 | 100 | 6524041 | 2026-12-30T15:17:47Z | `3fa0cf9428494d25be0562e67e769320d84c4e5175141bf406bdb36148b50ede` |
| 5 | The host swaps XLM for USDC through the swap contract | host | host | 100.0000000 XLM in, 36.7569131 USDC out (signed minimum 36.3893439) | 44022 | 16328 | 6524043 | 2026-12-30T15:17:57Z | `84f6dbccbf3c224cb9ca706f8064126f25d08c736ffa6deab43626f2c37c0843` |
| 6 | The host swaps USDC for XLM through the swap contract | host | host | 5.0000000 USDC in, 13.5219382 XLM out (signed minimum 13.3867188) | 44024 | 16329 | 6524045 | 2026-12-30T15:18:07Z | `4324854aa59df84b30020100dc328ef19a443fcc3e4543ab09ef5d952aa8fe6e` |
| 7 | The host changes USDC into an exact amount of XLM through offers on the ledger | host | host | 0.7427846 USDC in, 6.0000000 XLM out (signed maximum 8.4824564 USDC) | 100 | 100 | 6524048 | 2026-12-30T15:18:22Z | `550426903f57e22f089b70863244041b9884fca75e654d17ce90ad73ee224206` |
| 8 | The host pays the deposit for the event, with a memo that carries the event's reference | host | payout | 6.0000000 XLM | 100 | 100 | 6524050 | 2026-12-30T15:18:32Z | `77a6ccf644df8324bfb9a0e82b11c111a0d01d31b7bdce7587d9e5c5ade3df0c` |
| 9 | The faucet opens the guest account | faucet | guest | 10000.0000000 XLM | 1000000 | 100 | 6524053 | 2026-12-30T15:18:47Z | `406da27e8ed4dfe3fc4533b3aed664c08ab62c80c3f53a5c3ad1ed98752694b0` |
| 10 | The guest allows its account to hold USDC | guest | guest | none | 1000 | 100 | 6524055 | 2026-12-30T15:18:57Z | `43ab4d12dc2ca3a411d790e85ac78713a73f5071cd6f53216d24eff94b6971a8` |
| 11 | The payout account pays the guest: it sends XLM, and the ledger delivers USDC | payout | guest | 3.0000000 XLM sent, 4.1948443 USDC delivered (signed minimum 4.1528958) | 10000 | 100 | 6524057 | 2026-12-30T15:19:07Z | `bba80bddcc12686203ff0f89e90669e61791e98db9068e977b4601f572c8ab5f` |
| 12 | The payout account pays XLM back to the host | payout | host | 3.0000000 XLM | 10000 | 100 | 6524063 | 2026-12-30T15:19:37Z | `858848bc4e7722a7cbaa68c802aae97642043da516ba7328289c33f78290f859` |

- Planned: 9. Found on the ledger: 9. Failed: 0.
- The complete histories of the four test wallets (host, guest, payout account and funding account) hold 12 transactions: the 9 planned and 3 by the faucet. All 12 succeeded (result code 0).
- Fees charged for the 9 planned: 33357 stroops.
- Last ledger of the closing check: 6524147.
- Row 7: the ledger took 0.7427846 USDC, although the host had signed for up to 8.4824564. It was paid through offers in the order book of Testnet, and those are not market prices.
- The funding account opened the payout account with 1.1 XLM before the app started. That is all the payout account had of its own; the rest came from the host's deposit.
- The saved spot and its release are what the app's pages showed, not the ledger. The ledger shows that nothing was paid for that spot: the payout account sent two payments, one to the guest and one back to the host.
- When this run was read, the Testnet service answered that the network runs Protocol 30. This archive does not hold that answer. The app uses version 14.6.1 of Stellar's JavaScript library (`package-lock.json`).

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | USDC worked out | USDC on the ledger | Agree |
|---|---|---|---|---|---|
| funding | 9998.8999900 | 9998.8999900 | not set up for USDC | not set up for USDC | yes |
| payout | 1.0999800 | 1.0999800 | not set up for USDC | not set up for USDC | yes |
| host | 9916.5186425 | 9916.5186425 | 31.0141285 | 31.0141285 | yes |
| guest | 9999.9999900 | 9999.9999900 | 4.1948443 | 4.1948443 | yes |

## Run 13. Ten guests, one after the other: seven paid in XLM and three in USDC

Toronto time: 30 December 2026, 10:27:22 AM to 10:33:22 AM. UTC: 2026-12-30T15:27:22Z to 2026-12-30T15:33:22Z.

On Testnet, with our version of the morning of 30 December. The host pays 33 XLM for an event of eleven gifts of 3 XLM. Ten guests, each with a wallet of their own, get one gift each, about 25 seconds apart: seven receive XLM and three receive USDC. Two of the wallets had no account on the ledger, and the gift opened it. The tenth guest had saved a spot and collects it. After the event the host gets the 3 XLM of the eleventh gift back.

| Role | Public address |
|---|---|
| host | `GDTNNLBQW2F737KIDQLSGGYNSJNG4DVRIQC5BZWH4I3INCTKFBHQVNWG` |
| guest 1 | `GAIHWNRMRZ5HBFM55DJZERZWMD5ZKJ2OPRTGP2QPEUGPXUMTONXBI5OJ` |
| guest 2 | `GDHE2VDOVAM74WZZHFYW4ESNR2TNATFBBUAZB3HGUDCLIZ6P56FYKY76` |
| guest 3 | `GBWW4VM6LUFT3HAXER4WLNIY2VPL4FDNS5LHUNTKDPR3O2B6GMCYAOTC` |
| guest 4 | `GCXOKTI45GOLXD7VIDJSFKBF4BTIE46DGGNZNPAQ5AFIVAYEWY4WPU25` |
| guest 5 | `GD3LJOJXY3MRZJFOEHELMZGH2SSYRLXXPEYL6LR7VQOXRIHYHUND4PZV` |
| guest 6 | `GDVQA25OBKLGSMLKM3DSZRUJP3E6LGLPACV7T36IYSEPAUC5HACLECMI` |
| guest 7 | `GAYOCCTEWH7NAPU5BAZGUEDBRRXHALIRW65FPQHT3W2TZJPYAMKYXM66` |
| guest 8 | `GABFJ5U32VN4AUJTBGOGB7Z3IY5DFOQ4ORGRY6ZJZYDWSIAUPDKK3VRW` |
| guest 9 | `GDXP2MMJW3ASQG4QF4GGWUDYRPCU6OWBA7FL22YO6V7QWSZLYQCXEIWB` |
| guest 10 | `GCNRGV2JKK2NX4QAZ74PH62U2ZSTPMDTOOLKYXQTBEG6AVZR7FSAW3YU` |
| payout account | `GCIQFKUTRWDXPSOSCFJPRNE22OP5W776FR7M4GFHGK4CV2OZR2FTMXZ7` |
| funding account | `GAYM2XFHNWQ4UTWQEZRAGLAIGQYZXHTWSIQ2L4N6IA6VYJ6WZ4LNSGUC` |
| issuer of the Testnet USDC | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the funding account | faucet | funding | 10000.0000000 XLM | 1000000 | 100 | 6524156 | 2026-12-30T15:27:22Z | `692da3b6fbcbf79462119748155838ce19a0177a010b1003fcd826a0b413cc1b` |
| 2 | The funding account opens the payout account | funding | payout | 1.1000000 XLM | 100 | 100 | 6524157 | 2026-12-30T15:27:27Z | `35bf07ef135cc728413288d3bacba0714b07a16a1cc1f2844685e9bdf0bf3c43` |
| 3 | The faucet opens the host account | faucet | host | 10000.0000000 XLM | 1000000 | 100 | 6524173 | 2026-12-30T15:28:47Z | `210a60882b88d3b8348d297a1747ef7e13ea1fe2a940f0fae62b4091c0b56e19` |
| 4 | The host pays the deposit for the event, with a memo that carries the event's reference | host | payout | 33.0000000 XLM | 100 | 100 | 6524176 | 2026-12-30T15:29:02Z | `e39cb3f9adf28ddeb8ceb63b45b9b269b3c690bc93e747ece8dba98388af41fc` |
| 5 | The funding account opens the accounts of eight guests | funding | guest 1, guest 2, guest 4, guest 5, guest 7, guest 8, guest 9, guest 10 | 1.0000000 XLM to the guest 1, 1.6000000 XLM to the guest 2, 1.0000000 XLM to the guest 4, 1.6000000 XLM to the guest 5, 1.0000000 XLM to the guest 7, 1.6000000 XLM to the guest 8, 1.0000000 XLM to the guest 9, 1.0000000 XLM to the guest 10 | 8000 | 800 | 6524178 | 2026-12-30T15:29:12Z | `05ef669a539d1c3420c27b9562fce0093fd6ba8cb54d24ff63823c6cd9157d9c` |
| 6 | The payout account pays guest 1 in XLM | payout | guest 1 | 3.0000000 XLM | 10000 | 100 | 6524179 | 2026-12-30T15:29:17Z | `6e02a0b625bc678486ab954fd708f139998f8ad3ab38b9423b035fe044a35ea4` |
| 7 | Guest 2 allows the account to hold USDC | guest 2 | guest 2 | none | 1000 | 100 | 6524182 | 2026-12-30T15:29:32Z | `de550b11d4fc7a5f41601d7f49a163f676c1dac3a67f548186bac04b90bf3d5a` |
| 8 | The payout account pays guest 2: it sends XLM, and the ledger delivers USDC | payout | guest 2 | 3.0000000 XLM sent, 4.1884008 USDC delivered (signed minimum 4.1465173) | 10000 | 100 | 6524185 | 2026-12-30T15:29:47Z | `4bc04703a457100634e72ab1149482a94987d2607662e7a05150fb1edfa1a7cf` |
| 9 | The payout account pays guest 3, and the payment opens the wallet's account | payout | guest 3 | 3.0000000 XLM | 10000 | 100 | 6524189 | 2026-12-30T15:30:07Z | `a251286009ff436fdf616b24b86518c58088fa20edf8c10954e27b8227693eaf` |
| 10 | The payout account pays guest 4 in XLM | payout | guest 4 | 3.0000000 XLM | 10000 | 100 | 6524195 | 2026-12-30T15:30:37Z | `a8e566a74a9cc35e8f83f3b53bbefad728bca63968ba34c449558310a6371210` |
| 11 | Guest 5 allows the account to hold USDC | guest 5 | guest 5 | none | 1000 | 100 | 6524197 | 2026-12-30T15:30:47Z | `32d30cd5f7591abd5a7a80b2ac2b5199bcb8d84a0ecd1c1cdd06c8c4797693b7` |
| 12 | The payout account pays guest 5: it sends XLM, and the ledger delivers USDC | payout | guest 5 | 3.0000000 XLM sent, 4.1884005 USDC delivered (signed minimum 4.1465164) | 10000 | 100 | 6524199 | 2026-12-30T15:30:57Z | `082ac1579cec25179b3217e76082905d0f4bdd41f0854d6f899c32cf9c175176` |
| 13 | The payout account pays guest 6, and the payment opens the wallet's account | payout | guest 6 | 3.0000000 XLM | 10000 | 100 | 6524205 | 2026-12-30T15:31:27Z | `8c0f2e6f52d96f489c12f54e742455649d8aea472b9e24f62b8608d801ab4481` |
| 14 | The payout account pays guest 7 in XLM | payout | guest 7 | 3.0000000 XLM | 10000 | 100 | 6524209 | 2026-12-30T15:31:47Z | `ea8f697d8d3819447ae0fa61e122af3bfa0c40b8e00f7a73c40f8e2f2841ffab` |
| 15 | Guest 8 allows the account to hold USDC | guest 8 | guest 8 | none | 1000 | 100 | 6524212 | 2026-12-30T15:32:02Z | `c27f165e8db769c030cda217ee6e53fb0615d605745735fe60a9f0a8854df5db` |
| 16 | The payout account pays guest 8: it sends XLM, and the ledger delivers USDC | payout | guest 8 | 3.0000000 XLM sent, 4.1883986 USDC delivered (signed minimum 4.1465146) | 10000 | 100 | 6524215 | 2026-12-30T15:32:17Z | `ca491dee070ad12e4ae4454658bbbab1bf3c87a0f9e8daea86a4b0126b555739` |
| 17 | The payout account pays guest 9 in XLM | payout | guest 9 | 3.0000000 XLM | 10000 | 100 | 6524220 | 2026-12-30T15:32:42Z | `5a0ea7f318477ef8476084b29a74c30018b12c9c4cb744ac6e551844d912a831` |
| 18 | The payout account pays guest 10 in XLM | payout | guest 10 | 3.0000000 XLM | 10000 | 100 | 6524225 | 2026-12-30T15:33:07Z | `05c0176530799f9d1f41b5ece3b0e10b33a568b39ac06672c5791abc1106de17` |
| 19 | The payout account pays XLM back to the host | payout | host | 3.0000000 XLM | 10000 | 100 | 6524228 | 2026-12-30T15:33:22Z | `ae545b98e3ccd10e85905d3e1348be157dacb380ce49ed01d4063d2e38f37685` |

- Planned: 17. Found on the ledger: 17. Failed: 0.
- The complete histories of the 13 test wallets (host, guest 1, guest 2, guest 3, guest 4, guest 5, guest 6, guest 7, guest 8, guest 9, guest 10, payout account and funding account) hold 19 transactions: the 17 planned and 2 by the faucet. All 19 succeeded (result code 0).
- Fees charged for the 17 planned: 2400 stroops.
- The closing check began at ledger 6524321. All 13 balances were read one ledger later, at 6524322.
- The clone held the program from the morning of 30 December unchanged, with test tools of ours beside it that played the host and the guests.
- The funding account opened the payout account with 1.1 XLM before the app started, and the accounts of eight guests during the run. Guests 3 and 6 had none.
- From a guest's press to the time of the ledger that holds the payment it took 1.0 to 6.7 seconds, 4.3 on average. These are two clocks: the press by the clock of our computer, the payment by the ledger's. The times of the presses are not in this archive.
- Two gifts were never closer together on the ledger than 20 seconds. So this run does not show guests who press at the same moment.
- That guest 10 had saved a spot is what the app's pages showed, not the ledger.
- When this run was read, the Testnet service answered that the network runs Protocol 30. This archive does not hold that answer. The app uses version 14.6.1 of Stellar's JavaScript library (`package-lock.json`).

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | USDC worked out | USDC on the ledger | Agree |
|---|---|---|---|---|---|
| funding | 9989.0999100 | 9989.0999100 | not set up for USDC | not set up for USDC | yes |
| payout | 1.0998900 | 1.0998900 | not set up for USDC | not set up for USDC | yes |
| host | 9969.9999900 | 9969.9999900 | not set up for USDC | not set up for USDC | yes |
| guest 1 | 4.0000000 | 4.0000000 | not set up for USDC | not set up for USDC | yes |
| guest 2 | 1.5999900 | 1.5999900 | 4.1884008 | 4.1884008 | yes |
| guest 4 | 4.0000000 | 4.0000000 | not set up for USDC | not set up for USDC | yes |
| guest 5 | 1.5999900 | 1.5999900 | 4.1884005 | 4.1884005 | yes |
| guest 7 | 4.0000000 | 4.0000000 | not set up for USDC | not set up for USDC | yes |
| guest 8 | 1.5999900 | 1.5999900 | 4.1883986 | 4.1883986 | yes |
| guest 9 | 4.0000000 | 4.0000000 | not set up for USDC | not set up for USDC | yes |
| guest 10 | 4.0000000 | 4.0000000 | not set up for USDC | not set up for USDC | yes |
| guest 3 | 3.0000000 | 3.0000000 | not set up for USDC | not set up for USDC | yes |
| guest 6 | 3.0000000 | 3.0000000 | not set up for USDC | not set up for USDC | yes |

## Run 14. Three events, gifts between two guests, and two gifts by email, one of which ran out

Toronto time: 30 December 2026, 10:42:07 AM to 11:00:12 AM. UTC: 2026-12-30T15:42:07Z to 2026-12-30T16:00:12Z.

On Testnet, with our version of the morning of 30 December, by the repository's own command for a live rehearsal. The host pays 6 XLM for an evening with two tickets of 3 XLM: guest A is paid, and guest B collects a spot that was saved before. Then the two swap roles: guest A holds an event of one ticket and guest B is its guest, and each of them sends the other a gift of 1 XLM. The host opens one more event of one ticket, which nobody claims. At last the host sends two gifts of 3 XLM by email: a new wallet claims one, the other runs out, and its 3 XLM go back to the host.

| Role | Public address |
|---|---|
| host | `GAQYXZSZBCRT4QMWZ4I27EZLHL5WCAHIQMMTD7HAVYVIACK7YISEZRCU` |
| guest A | `GCNQVVK3RKWD7SR373SXWU2FU3IJOGR3NQX33DOXXS5Z7U26TDC7Q26Q` |
| guest B | `GAPYLHGVA7SG4IUIIWKPOMPBU5RE2RFD5LIQ7RBCQLJTCKPH2UCTJO3F` |
| third guest | `GANS2DPHJNZBGIOC7ACWIEGYWVOK4X7KGKVXLHHOSEJW3JRX7JBURV25` |
| emailed guest | `GBAVWW5TOUNZ5LJVMPEQNXGVRGDQ3BX6QO57CJRISELNF45J3YZEQ2VG` |
| payout account | `GABGJWKYQTVP7WSAT3YWL5FRXUBWO2UE2QRXP7JH6UGH64D5NW46FZDB` |
| first round trip account | `GCQGKY2ODLNFOQWO67P6BQHY7XUDW6P55NGDZW2TDZDAWYRS55SFZ6X5` |
| second round trip account | `GDAI6LUZHMDTXDN6MKIK5HZJBRPOC4YNC6R6L3SIDDXZDE5JU72E4KOX` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the host account | faucet | host | 10000.0000000 XLM | 1000000 | 100 | 6524333 | 2026-12-30T15:42:07Z | `3fc78c48685545c08ab9cffbc3e64359e78ed7faff4ae6ff6d4398690298e2b1` |
| 2 | The host opens the payout account | host | payout | 2.0000000 XLM | 100 | 100 | 6524334 | 2026-12-30T15:42:12Z | `930946ba5274d918150942146fd84cafae8ad29d6e51327f18f32a6b38565f17` |
| 3 | The faucet opens guest A's account | faucet | guest A | 10000.0000000 XLM | 1000000 | 100 | 6524362 | 2026-12-30T15:44:32Z | `624c24b439fe9386ba98ddaec329e1c94a3e05d4be20cd556324316b38998cbb` |
| 4 | The faucet opens an account for a third guest, not used in this run | faucet | third guest | 10000.0000000 XLM | 1000000 | 100 | 6524363 | 2026-12-30T15:44:37Z | `1e6cce23f856fa377424bcde307c9fd3bf1acc83439b79a212cdbf4b7f8d3251` |
| 5 | The faucet opens the first round trip account, not used in this run | faucet | first round trip | 10000.0000000 XLM | 1000000 | 100 | 6524364 | 2026-12-30T15:44:42Z | `43df11f4a000fb776c85c252535fc59d953551d3d7a616c43d2d1685d529aa33` |
| 6 | The faucet opens the second round trip account, not used in this run | faucet | second round trip | 10000.0000000 XLM | 1000000 | 100 | 6524365 | 2026-12-30T15:44:47Z | `f328826ada860b934860ef6140f1f2de6b4d838f69e2b97461c5c74784165b5e` |
| 7 | The host pays the deposit for the first event, two tickets of 3 XLM, with a memo that carries its reference | host | payout | 6.0000000 XLM | 100 | 100 | 6524374 | 2026-12-30T15:45:32Z | `048b361beaed11782ef58adbc7fcb9ba21968410bd16121b36fa9ecba11460c2` |
| 8 | The payout account pays the first ticket to guest A | payout | guest A | 3.0000000 XLM | 10000 | 100 | 6524376 | 2026-12-30T15:45:42Z | `b9408d56c5720b8c3a95074c6da839e7016bc7b7e79286c31c0b99f109cbee1b` |
| 9 | The payout account pays the second ticket, a saved spot, to guest B, and the payment opens the account | payout | guest B | 3.0000000 XLM | 10000 | 100 | 6524457 | 2026-12-30T15:52:27Z | `dfdae8f39de4c12f4730a066cee95df30cd8c7356bfd0e6ff5886b9f452f284d` |
| 10 | Guest A, now a host, pays the deposit for an event with one ticket of 1 XLM, with a memo that carries its reference | guest A | payout | 1.0000000 XLM | 100 | 100 | 6524463 | 2026-12-30T15:52:57Z | `821b4f30e3e10197b83670aa7ab4e7feb323a4b6c0bd1f6a22f53cc95b84ca43` |
| 11 | The payout account pays that ticket to guest B | payout | guest B | 1.0000000 XLM | 10000 | 100 | 6524464 | 2026-12-30T15:53:02Z | `0319a00fe8929fa1d6f989a15880c8a2f648bedc8ea736fbfcaa2066910dd250` |
| 12 | Guest A pays for a gift of 1 XLM to guest B, with a memo that carries its reference | guest A | payout | 1.0000000 XLM | 100 | 100 | 6524467 | 2026-12-30T15:53:17Z | `f145c24d878026cb05556913c806a0142e9ddeb0354743a976a82895d3300367` |
| 13 | The payout account pays guest A's gift to guest B | payout | guest B | 1.0000000 XLM | 10000 | 100 | 6524468 | 2026-12-30T15:53:22Z | `3865657ecac48dd45aab7b526f6944e7d56e51d1c3b475c3ef2da0e36273b2c2` |
| 14 | Guest B pays for a gift of 1 XLM to guest A, with a memo that carries its reference | guest B | payout | 1.0000000 XLM | 100 | 100 | 6524471 | 2026-12-30T15:53:37Z | `5a6bccd4e22c48b9ef980ac13ab4bcb802f59b2623d8f9dd531da71d0d90e49e` |
| 15 | The payout account pays guest B's gift to guest A | payout | guest A | 1.0000000 XLM | 10000 | 100 | 6524472 | 2026-12-30T15:53:42Z | `9ad36db2d936bdc1951192f8c8decfa12e86c653cc56a195f5d1c9fc2e886365` |
| 16 | The host pays the deposit for the host's second event, one ticket of 1 XLM that nobody claimed, with a memo that carries its reference | host | payout | 1.0000000 XLM | 100 | 100 | 6524481 | 2026-12-30T15:54:27Z | `070515356a5a72429ab7e601fe2a11f9441f4672f8c5691d6d9a2c782b33110c` |
| 17 | The host pays for two emailed gifts of 3 XLM in one deposit, with a memo that carries their reference | host | payout | 6.0000000 XLM | 100 | 100 | 6524488 | 2026-12-30T15:55:02Z | `a4b610fb0753881bebd6ce3927b2f871ba6284f8fe23f2c722e1b4b9f43ea97c` |
| 18 | The payout account pays the first emailed gift, and the payment opens the emailed guest's account | payout | emailed guest | 3.0000000 XLM | 10000 | 100 | 6524491 | 2026-12-30T15:55:17Z | `76795fd450fc3b6eef9d6a8b8a71c1c4f533e19833d6dd1d82988c56e208941e` |
| 19 | The payout account pays 3 XLM back to the host, for the second emailed gift, which ran out | payout | host | 3.0000000 XLM | 10000 | 100 | 6524550 | 2026-12-30T16:00:12Z | `3c442da2289570e6f0a4f5130f996167e2d9f82ff53deea081fecc79e5d93d16` |

- Planned: 14. Found on the ledger: 14. Failed: 0.
- The complete histories of the eight test wallets (host, guest A, guest B, third guest, emailed guest, payout account, first round trip account and second round trip account) hold 19 transactions: the 14 planned and 5 by the faucet. All 19 succeeded (result code 0).
- Fees charged for the 14 planned: 1400 stroops.
- Last ledger of the closing check: 6524631. The emailed guest's balance was read one ledger later, at 6524632.
- The command then stopped itself before its next part, and nothing of that part was sent. A check of our test wallets had counted 3 XLM as still owed that had already gone back to the host. The app was not the reason.
- The host opened the payout account with 2 XLM before the app started.
- At the end 1 XLM of a host's deposit is still in the payout account: it belongs to the ticket that nobody claimed.
- The third guest and the two round trip accounts were opened for parts that did not run. They hold what the faucet gave them.
- That guest B had saved a spot, that two gifts went out by email and that one of them ran out is what the app's pages and its records showed, not the ledger.

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | Agree |
|---|---|---|---|
| host | 9987.9999600 | 9987.9999600 | yes |
| payout | 2.9999300 | 2.9999300 | yes |
| guest A | 10001.9999800 | 10001.9999800 | yes |
| third guest | 10000.0000000 | 10000.0000000 | yes |
| first round trip | 10000.0000000 | 10000.0000000 | yes |
| second round trip | 10000.0000000 | 10000.0000000 | yes |
| guest B | 3.9999900 | 3.9999900 | yes |
| emailed guest | 3.0000000 | 3.0000000 | yes |

## Run 15. A keepsake collection and one keepsake, with the version of the morning

Toronto time: 30 December 2026, 10:00:47 AM to 10:09:07 AM. UTC: 2026-12-30T15:00:47Z to 2026-12-30T15:09:07Z.

With our version of the morning of 30 December. A copy of the app set up a keepsake collection of its own, with the one command that we give a judge, and was then started with a second command. A guest was invited to a ticket event, and the host found the guest by name on the door page and checked them in. Then the guest saved one keepsake through the app's pages.

| Role | Public address |
|---|---|
| collection (contract) | `CD4SIR3VBHICNNZBOBSSEJGZ33DBEIOAUP5PDUBUZOA4NLPWSBPAPODT` |
| issuer | `GASRHFYMYOUHOU3D627SBN6723Q2MLWK7M2THWFWFO7KOZ56M7BUBR52` |
| keepsake owner | `GA6TU3OPER2OBHGYDPTLO3FHKE4JO63KOIVKTDGRYIQVF64C6YIH7KIV` |
| funding account | `GDPPCGNKWZGI2ULPUQXY34DSPAHE5NTJYS63DN322S6Z4WDYOX6JGBTU` |
| spare account | `GCMCLFJU57UEIZWU5G5MOAWFAS34X5QLZDH2GQBCFKSXRENWY5P3EK3I` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the funding account | faucet | funding | 10000.0000000 XLM | 1000000 | 100 | 6523837 | 2026-12-30T15:00:47Z | `704a21ddb3f6936d3d941ac387a2fddc56740e5fa7bbad2b561dc65e835574fd` |
| 2 | The funding account opens the issuer account and a spare account | funding | issuer, spare | 11.0000000 XLM to the issuer, 1.0000000 XLM to the spare | 200 | 200 | 6523838 | 2026-12-30T15:00:52Z | `2e5d55749e88713cc79abc46841c822d04490fdde4cec01ce138a6f40e131562` |
| 3 | The issuer uploads the contract's program | issuer | the ledger | none | 49089 | 41392 | 6523839 | 2026-12-30T15:00:57Z | `f1ec832c3a916f8ebed1c3483a650d0529b6151750bc20b80ce25ace8eb05eb3` |
| 4 | The issuer creates the collection from that program | issuer | collection | none | 100440 | 83751 | 6523840 | 2026-12-30T15:01:02Z | `7111c3039919fdf89e8fd1a58baef199b5d6d4197297e92102296b83810a9c46` |
| 5 | The issuer mints keepsake number 1 of the collection to the owner | issuer | keepsake owner | token 1 | 457108 | 394159 | 6523937 | 2026-12-30T15:09:07Z | `9c25e994be8c835051a1562e223204b4c771164fd3ed2cc39e4dc6f00802b360` |

- Planned: 4. Found on the ledger: 4. Failed: 0.
- The complete histories of the three test wallets (issuer, funding account and spare account) hold 5 transactions: the 4 planned and 1 by the faucet. All 5 succeeded (result code 0).
- Fees charged for the 4 planned: 519502 stroops.
- Last ledger of the closing check: 6524015. The funding's balance was read one ledger later, at 6524016. The issuer's balance was read one ledger later, at 6524016. The spare's balance was read one ledger later, at 6524016.
- No account of its own on the ledger: keepsake owner (looked for at ledger 6525378).
- The ledger's entry of the collection names the owner's address as the owner of token 1, and it holds 1 token. Token 2 did not exist when it was looked for, at ledger 6524016.
- The contract's answers to trial calls: name `NovaPass: After Hours`, symbol `NPASS`, owner of token 1 as above, address text of token 1 `https://keepsake.invalid/after-hours/sha256-f992073ebc0461ac5fb0b53d44c4592a554d33209f8b10bbb16440a3f0e55aee/1`.
- The program of the contract: 16262 bytes, SHA-256 `a0b38c2b42585d129d25c0a709cfefc31a1a1325e3731c4c12bb7ebebab69bbd`. It is the same program as in runs 1 and 5.
- After the mint, the reading program made a trial call for a second mint of number 1. The contract refused it, with `HostError: Error(Contract, #1)`. Nothing was signed or sent.
- No code was scanned at the door. An automated browser made all the clicks.

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | Agree |
|---|---|---|---|
| funding | 9987.9999800 | 9987.9999800 | yes |
| issuer | 10.9480698 | 10.9480698 | yes |
| spare | 1.0000000 | 1.0000000 | yes |

## Run 16. Nine deposits, nine gifts paid and one refund, with the version of midday

Toronto time: 30 December 2026, 11:50:42 AM to 12:11:32 PM. UTC: 2026-12-30T16:50:42Z to 2026-12-30T17:11:32Z.

With our version of midday on 30 December. On Testnet, by the repository's own command for a live rehearsal, in two parts. First the host gives guest A 1 XLM three times: to the wallet, as the one ticket of an event, and by email. Then the host pays 6 XLM in two deposits for an evening with two tickets of 3 XLM: guest A is paid, and guest B, who had saved the spot, collects it after the end of the event with a new wallet. A deposit of 4 XLM that belongs to another event is offered for that evening in between, and the app refuses it there; that other event then pays its ticket of 3 XLM to a guest who takes it as USDC. The host pays for three gifts of 3 XLM by email: guest A claims one, a new wallet claims one, the third runs out, and its 3 XLM go back to the host. At last the host pays 5 XLM for a gift by pressing the button twice, and 3 XLM for another while the page is loaded again: each is paid for once. A new wallet collects the first; nobody collected the second.

| Role | Public address |
|---|---|
| host | `GAJZCWAWMSYC523WUFRJ3LOHKB3WPDI5N3UHL7PZ3K6QRTWQR7E5SMIV` |
| guest A | `GDGZXME7FXLNHYTB7IVHNL4YYRDRBUJJOYUTHTMUVMJIXOF5TZU5ONIG` |
| guest B | `GA3373QOTEZ5ZKHJKJTFX32XMRR4K7FU6NKLL6UXB72DAMFX7QGGWDEA` |
| guest paid in USDC | `GBLPLODYYKAL5JNXD3HMRMZTZK5T6GTD4SUSO7QU7GEM344HDYAPVDLE` |
| emailed guest | `GA3LKPMDIGWSISWBFQ3D47AVBFI7QUUM25ZN4LH5CUAXOILJZGYPNSQW` |
| guest of the 5 XLM gift | `GCMOJTPAKIMQQYJ5MJTYR7EZCBHPPW7DQSWEP4N7F6THXMP3GA6CMEPC` |
| third guest | `GBKRTDDVELJ3ZV7Q5X62GIJ2VRWJ7JHYEGUQ2RFTVA67RPRNAINLMKV4` |
| payout account | `GBANOHWJDH25IZ3XS2W6JC67SHDWRSSMRKJUM5M75R5BF3CLUE442QBT` |
| first round trip account | `GBVNEUA32GC6UL6L5W3MOX3CNSDF2JTTSIUAQ7SMH3KGBIEM6SYF4PMO` |
| second round trip account | `GBE6TFUUHED6MAKSVCAQK74FY5JU72WVRQZEQ2VPIBNYBKQF3B4I3WB3` |
| issuer of the Testnet USDC | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the host account | faucet | host | 10000.0000000 XLM | 1000000 | 100 | 6525156 | 2026-12-30T16:50:42Z | `67590cae3bbdc968f7d19086f9c8b3c569e31a91a6844b1df244c7c4b2dc5d27` |
| 2 | The host opens the payout account | host | payout | 2.0000000 XLM | 100 | 100 | 6525157 | 2026-12-30T16:50:47Z | `15fd9530714f9d957354dc5f3fbd73d3d11e8313c8ef5d08ff7c3306d4b070b6` |
| 3 | The faucet opens guest A's account | faucet | guest A | 10000.0000000 XLM | 1000000 | 100 | 6525197 | 2026-12-30T16:54:07Z | `6c7f52fefe8603749198637d6e9a5565a0656ee3db0741f4a3e1593f8ac287e0` |
| 4 | The faucet opens an account for a third guest, not used in this run | faucet | third guest | 10000.0000000 XLM | 1000000 | 100 | 6525199 | 2026-12-30T16:54:17Z | `aaf151ebccd3291dae86d2d552ee5a8d89bb00b76c8345c4905b5de0c6d0980d` |
| 5 | The faucet opens the first round trip account, not used in this run | faucet | first round trip | 10000.0000000 XLM | 1000000 | 100 | 6525200 | 2026-12-30T16:54:22Z | `b50b06b7363e7261945ada0a1fc76d6b27d93ff26c8610843297bf2063f8ae51` |
| 6 | The faucet opens the second round trip account, not used in this run | faucet | second round trip | 10000.0000000 XLM | 1000000 | 100 | 6525201 | 2026-12-30T16:54:27Z | `9379e3cbcbe57b836ab7c92070642103fa6f44934d40df74f55c3998ce373372` |
| 7 | The host pays for a gift of 1 XLM to guest A's wallet, with a memo that carries its reference | host | payout | 1.0000000 XLM | 100 | 100 | 6525213 | 2026-12-30T16:55:27Z | `7bcbe040cd1c14912c597a2da9c0b5ec2d99b07cf9b45bfda2f8a36180caadfa` |
| 8 | The payout account pays that gift to guest A | payout | guest A | 1.0000000 XLM | 10000 | 100 | 6525215 | 2026-12-30T16:55:37Z | `3c79ebc146670373bb5455cd646980668bee12bb05c985e79f9bce69306a0085` |
| 9 | The host pays the deposit for an event with one ticket of 1 XLM, with a memo that carries its reference | host | payout | 1.0000000 XLM | 100 | 100 | 6525218 | 2026-12-30T16:55:52Z | `8a5fe7667bb45b9d6f96aa7aaf443c60c37ab897477477ec61ff578c97471a30` |
| 10 | The payout account pays that ticket to guest A | payout | guest A | 1.0000000 XLM | 10000 | 100 | 6525220 | 2026-12-30T16:56:02Z | `39fba655d8512983a76fa52ceb0d7f8bb8bc3feaf2617865409bb1413b71259f` |
| 11 | The host pays for a gift of 1 XLM by email, with a memo that carries its reference | host | payout | 1.0000000 XLM | 100 | 100 | 6525223 | 2026-12-30T16:56:17Z | `ef09516ec6c67bb414f2aac4b87b5a669b7848082e35bfd5475cbfe673ae8d92` |
| 12 | The payout account pays the emailed gift to guest A | payout | guest A | 1.0000000 XLM | 10000 | 100 | 6525225 | 2026-12-30T16:56:27Z | `500c7751cac8734f57b4c8c03b3481dfaf4a87f10885f550d353e09155995088` |
| 13 | The host pays the first 2 XLM for the evening with two tickets of 3 XLM, with a memo that carries its reference | host | payout | 2.0000000 XLM | 100 | 100 | 6525250 | 2026-12-30T16:58:32Z | `4543fca734fb5861c6102478d0bb197964704aa06c1d593f7c9865ee8d6866e1` |
| 14 | The host pays the deposit of 4 XLM for the other event, with a memo that carries its reference | host | payout | 4.0000000 XLM | 100 | 100 | 6525251 | 2026-12-30T16:58:37Z | `d5ff0b5c7e0c8ef8a55ed12ebc59639451c7988758a0fe480984e0b4403674c2` |
| 15 | The host pays the remaining 4 XLM for the evening, with the same memo | host | payout | 4.0000000 XLM | 100 | 100 | 6525252 | 2026-12-30T16:58:42Z | `669591420cb64aaa33db480182d3fa1c6a92f3e6a9895d4d82f4478916888a95` |
| 16 | The payout account pays the first ticket of the evening to guest A | payout | guest A | 3.0000000 XLM | 10000 | 100 | 6525254 | 2026-12-30T16:58:52Z | `6e3616034ba02082e986cb9f7c7b618459a1eddc648aceef378a79b8c9aab44e` |
| 17 | The faucet opens the account of the guest who is paid in USDC | faucet | guest paid in USDC | 10000.0000000 XLM | 1000000 | 100 | 6525258 | 2026-12-30T16:59:12Z | `c9be96b6c5e5d1f65130fc3c5e33e7ae88fe4f51e8b88236bd26e2612a084500` |
| 18 | The guest who wants USDC adds the USDC line to the account | guest paid in USDC | guest paid in USDC | none | 100 | 100 | 6525259 | 2026-12-30T16:59:17Z | `9462fe067de6cbc16de57e83f2d7cf9b40eeffda0cf350da510eb2411f0f6dbd` |
| 19 | The payout account pays the other event's ticket, 3 XLM, delivered as USDC | payout | guest paid in USDC | 3.0000000 XLM sent, 4.1542011 USDC delivered (signed minimum 4.1126590) | 10000 | 100 | 6525261 | 2026-12-30T16:59:27Z | `f94b855a3e834a239b5666a1bbd41afe664e927a927b4d221819074cc6e360d6` |
| 20 | The payout account pays the second ticket of the evening, the saved spot, to guest B, and the payment opens the account | payout | guest B | 3.0000000 XLM | 10000 | 100 | 6525333 | 2026-12-30T17:05:27Z | `8936b3128ea75a771110343349cabc50fa8c0747c407fa577975102841f32c3c` |
| 21 | The host pays for three emailed gifts of 3 XLM in one deposit, with a memo that carries their reference | host | payout | 9.0000000 XLM | 100 | 100 | 6525337 | 2026-12-30T17:05:47Z | `a846dc80ef7d922d9c1c4c46fdcd24d6bd6d5bf9af90ca85adfb150261246478` |
| 22 | The payout account pays the first emailed gift of 3 XLM to guest A | payout | guest A | 3.0000000 XLM | 10000 | 100 | 6525338 | 2026-12-30T17:05:52Z | `805ed8397dc374e901e1481947b4b7f59fa93565f62b21b6fc1e8bb6027cc35e` |
| 23 | The payout account pays the second one, and the payment opens the emailed guest's account | payout | emailed guest | 3.0000000 XLM | 10000 | 100 | 6525339 | 2026-12-30T17:05:57Z | `cd19cbd39e423a05c71d94f72a68c4c5318ccec5bce5612d4b33591be741afb0` |
| 24 | The payout account pays 3 XLM back to the host, for the third one, which ran out | payout | host | 3.0000000 XLM | 10000 | 100 | 6525398 | 2026-12-30T17:10:52Z | `932fe6e98430f13b80288a3a5a4b398d7cd95430e808f3d871963ea4d8ccc12f` |
| 25 | The host pays for a gift of 5 XLM, once, with a memo that carries its reference | host | payout | 5.0000000 XLM | 100 | 100 | 6525403 | 2026-12-30T17:11:17Z | `96d53d4d0550b957ca5b68e19da15ad79c696b186cfb549665e766c0a012048c` |
| 26 | The payout account pays that gift, and the payment opens its guest's account | payout | guest of the 5 XLM gift | 5.0000000 XLM | 10000 | 100 | 6525404 | 2026-12-30T17:11:22Z | `89f365160ca0c63ab2ffde70b63c99c8a731f35e986d77bfb71a177e36394091` |
| 27 | The host pays for a gift of 3 XLM, once, with a memo that carries its reference | host | payout | 3.0000000 XLM | 100 | 100 | 6525406 | 2026-12-30T17:11:32Z | `d143d23c2b2f5ab3517af2ee988ee404de3e628d40a4651eb7f83ac653044892` |

- Planned: 21. Found on the ledger: 21. Failed: 0.
- The complete histories of the ten test wallets (host, guest A, guest B, guest paid in USDC, emailed guest, guest of the 5 XLM gift, third guest, payout account, first round trip account and second round trip account) hold 27 transactions: the 21 planned and 6 by the faucet. All 27 succeeded (result code 0).
- Fees charged for the 21 planned: 2100 stroops.
- Last ledger of the closing check: 6525489. The host's balance was read one ledger later, at 6525490. The payout's balance was read one ledger later, at 6525490. The guest A's balance was read one ledger later, at 6525490. The third guest's balance was read one ledger later, at 6525490. The first round trip's balance was read one ledger later, at 6525490. The second round trip's balance was read one ledger later, at 6525490. The guest paid in USDC's balance was read one ledger later, at 6525490. The guest B's balance was read one ledger later, at 6525490. The emailed guest's balance was read one ledger later, at 6525490. The guest of the 5 XLM gift's balance was read one ledger later, at 6525490.
- The host opened the payout account with 2 XLM before the app started.
- At the end 4 XLM of the host's deposits are still in the payout account: 1 XLM of the other event's 4, and the 3 XLM of the last gift, which nobody had collected when the run ended. A gift of this kind runs out after one hour at the earliest, and the run did not wait for that.
- The third guest and the two round trip accounts were opened for parts that did not run. They hold what the faucet gave them.
- That a button was pressed twice, that a page was loaded again, that a deposit was refused for the wrong event, that guest B had saved a spot and that gifts went out by email is what the app's pages and the run's own records showed, not the ledger. The emails went to a mailbox on the same computer.

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | USDC worked out | USDC on the ledger | Agree |
|---|---|---|---|---|---|
| host | 9970.9999000 | 9970.9999000 | not set up for USDC | not set up for USDC | yes |
| payout | 5.9999000 | 5.9999000 | not set up for USDC | not set up for USDC | yes |
| guest A | 10009.0000000 | 10009.0000000 | not set up for USDC | not set up for USDC | yes |
| third guest | 10000.0000000 | 10000.0000000 | not set up for USDC | not set up for USDC | yes |
| first round trip | 10000.0000000 | 10000.0000000 | not set up for USDC | not set up for USDC | yes |
| second round trip | 10000.0000000 | 10000.0000000 | not set up for USDC | not set up for USDC | yes |
| guest paid in USDC | 9999.9999900 | 9999.9999900 | 4.1542011 | 4.1542011 | yes |
| guest B | 3.0000000 | 3.0000000 | not set up for USDC | not set up for USDC | yes |
| emailed guest | 3.0000000 | 3.0000000 | not set up for USDC | not set up for USDC | yes |
| guest of the 5 XLM gift | 5.0000000 | 5.0000000 | not set up for USDC | not set up for USDC | yes |

## Run 17. A keepsake collection and one keepsake, with the version of midday

Toronto time: 30 December 2026, 12:22:37 PM to 12:31:12 PM. UTC: 2026-12-30T17:22:37Z to 2026-12-30T17:31:12Z.

With our version of midday on 30 December, as in run 16. A copy of the app set up a keepsake collection of its own, with the one command that we give a judge, and was then started with a second command. A guest was invited to a ticket event, and the host found the guest by name on the door page and checked them in. Then the guest saved one keepsake through the app's pages.

| Role | Public address |
|---|---|
| collection (contract) | `CBORQHVT2R2R3NKZYF5FAPDEDG5VMDBOBTVZOXOJ4ZHN6FLQPIPOWGIE` |
| issuer | `GCREMQIQXJC37EKORVYSJSXGEVNJV2HJ2VGWPOYJ25JYPR37FD7S3L2L` |
| keepsake owner | `GDX5NOVWVVVCRUSH4W5DKMV4I5LXLXLBULESRPFDEBJEIZDUFZARNJRI` |
| funding account | `GABKQJCQ7ZG5WBLPFBJ6ESPHVAGLXPXYTOVGOLPMW3I5DBV4E4NLLKKB` |
| spare account | `GASZASXODQKPYDTHJIPTPFTR7YHECNVJTH56B4ZEU7WD5YFUBK7COLST` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the funding account | faucet | funding | 10000.0000000 XLM | 1000000 | 100 | 6525539 | 2026-12-30T17:22:37Z | `a9103de7ca5e4307681edccc4e39a86cb009d1633a06e82c94de8535e8ddfac9` |
| 2 | The funding account opens the issuer account and a spare account | funding | issuer, spare | 11.0000000 XLM to the issuer, 1.0000000 XLM to the spare | 200 | 200 | 6525540 | 2026-12-30T17:22:42Z | `79f5a417e4219b6f1d3c543e597a122e9b9f35e35221046fde4f49ed8b98e682` |
| 3 | The issuer uploads the contract's program | issuer | the ledger | none | 49089 | 41392 | 6525541 | 2026-12-30T17:22:47Z | `867c3d12696f483e21751f7c4b8980221aca1ef60621b8a70121c483ce377333` |
| 4 | The issuer creates the collection from that program | issuer | collection | none | 101696 | 84843 | 6525542 | 2026-12-30T17:22:52Z | `b55cae9d6ed6114699ed0f3e8a4af289c09ac5e6b34bd79fae66ce6f6eeb0c78` |
| 5 | The issuer mints keepsake number 1 of the collection to the owner | issuer | keepsake owner | token 1 | 464223 | 400346 | 6525642 | 2026-12-30T17:31:12Z | `9480960df823c7a1e7a32ceed106c98066f8e5f8c53c2e207d02881780f03950` |

- Planned: 4. Found on the ledger: 4. Failed: 0.
- The complete histories of the three test wallets (issuer, funding account and spare account) hold 5 transactions: the 4 planned and 1 by the faucet. All 5 succeeded (result code 0).
- Fees charged for the 4 planned: 526781 stroops.
- Last ledger of the closing check: 6525723. The funding's balance was read one ledger later, at 6525724. The issuer's balance was read one ledger later, at 6525724. The spare's balance was read one ledger later, at 6525724.
- No account of its own on the ledger: keepsake owner (looked for at ledger 6525724).
- The ledger's entry of the collection names the owner's address as the owner of token 1, and it holds 1 token. Token 2 did not exist when it was looked for, at ledger 6525724.
- The contract's answers to trial calls: name `NovaPass: After Hours`, symbol `NPASS`, owner of token 1 as above, address text of token 1 `https://keepsake.invalid/after-hours/sha256-f992073ebc0461ac5fb0b53d44c4592a554d33209f8b10bbb16440a3f0e55aee/1`.
- The program of the contract: 16262 bytes, SHA-256 `a0b38c2b42585d129d25c0a709cfefc31a1a1325e3731c4c12bb7ebebab69bbd`. It is the same program as in runs 1 and 5.
- After the mint, the reading program made a trial call for a second mint of number 1. The contract refused it, with `HostError: Error(Contract, #1)`. Nothing was signed or sent.
- No code was scanned at the door. An automated browser made all the clicks.

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | Agree |
|---|---|---|---|
| funding | 9987.9999800 | 9987.9999800 | yes |
| issuer | 10.9473419 | 10.9473419 | yes |
| spare | 1.0000000 | 1.0000000 | yes |

## Run 18. Two events and a gift list at the same time, then ten guests who press at the same moment, with the version of midday

Toronto time: 30 December 2026, 12:38:52 PM to 12:49:07 PM. UTC: 2026-12-30T17:38:52Z to 2026-12-30T17:49:07Z.

With our version of midday on 30 December, as in run 16. One host runs three things at the same time: an event with four gifts of 3 XLM, an event with two, and a list of three people who get 3 XLM by email. The host pays for them in three deposits, 27 XLM together. Seven guests are paid. Two guests of the first event had saved a spot: the host releases one of them, so its link no longer pays, and the other collects only after the host has ended the event and taken back 6 XLM. Then the host pays 30 XLM for a third event, and ten guests, ten browsers on one computer, press at the same moment; each is paid 3 XLM.

| Role | Public address |
|---|---|
| host | `GBZUBVPRLGGMXYA6DG7MRIX3K3XWCFXW3PRRC5R45HX32JYQAZDDLAPV` |
| opening account | `GCXV56XN4Q4LYDORM6UEQHAKVMXWYD4CLJXZVYYLTW5Y5FOS3PSUVGQ3` |
| spare guest | `GD3AQJNHUV5Z6LFXB2AEA4PH4YX3NY4GDOH5ELJ7VKYTVEAP3ETQKZJZ` |
| payout account | `GD7OZ4BOPKJCWALR2LROWNX3LKXKAKCXNF5KYH7PFXXDV2SIBURH55V4` |
| guest 1 | `GBHQASJO2YBFZDF7SLWSD5IYUZCGHXXOWCKXSKL65NCCOSQNENHGIZVG` |
| guest 2 | `GAOU3BEKOCG6KVRLGJLJFBC62P7WYGRYB5QHWV7WNBW4MPTGJFGFHQZ5` |
| guest 3 | `GDLSLMF7T5DQAV3MGSVSWXFYD5S2QB5RJCBCWN2KTBO5IB5QAXB624DG` |
| guest 4 | `GAPHCW35YNRLJKPKZFRFH6TGT7QZ7AHLMBJO3FAAEWHJRZ6IAIG2CRAT` |
| guest 5 | `GCRQXJBYYOJ7GM3FOSBXSTKUXD45RQ5N4BGVFYXAPVSDAT3B4UOJA42H` |
| guest 6 | `GD3AQ2GA46GXZTS5323W7YLDNOVYYPIBUK2FYVWCCQNXZZ7XUWPL3OBF` |
| guest 7 | `GCI6LWCT6MGHBDQADT2W7LTAQGWQ6X6TXXRS77RUOXQUZYKDOKZML3HD` |
| guest 8 | `GB5UBWEOUUHZTICF6RUE25VYKI7VI7OBEHAVA2VUG4DE3E5OCXLBX4IG` |
| guest 9 | `GCB7OG5EANZTHIHCLSS3ROE46Y7J5Y7OCMEZUXLSQD3EM7RVQGPEP5MB` |
| guest 10 | `GAZJ5DBGPT7YF6ZUQFRFY3GUKWLZBEGTSRXIKHTEGXYQTGPPPIQKXYK6` |
| guest 11 | `GAMZZBDSZNHWCKGE5G7JONF3BTSWZJDOYATV3RKV5OWTOI6D72K7KAEI` |
| guest 12 | `GDCBFVH6NZKBZGOYFYXPGCEWFMJXVH5P7ZZU4TFET76NECS4BG652IPO` |
| guest 13 | `GCIH6ZRNZVN6JDRWRWYVFP5A3554UYAKMIDS6XTQNYFREP75BT2ESTYT` |
| guest 14 | `GAEKXZYLF4TTIFXZW5CNJEBTHKWXIP5AZDOR62C7WNG4HZOALIAKPK2N` |
| guest 15 | `GCB6UVM2VXQ625L6J73X3FS3NUPX6RYKVOUH65UJQ6QB2YWMCJL53JE2` |
| guest 16 | `GBVODXP4BABMDKQRAKRTLFGKCAOLVCZLMXBN52PFXGVPX6I62CXOBJNY` |
| guest 17 | `GCHRL4FIXRWZUHYRMBMVBAI6Z4PR2ZBDNPSZAYCTJSYOTBBQMNUCGZV3` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the opening account | faucet | opening | 10000.0000000 XLM | 1000000 | 100 | 6525734 | 2026-12-30T17:38:52Z | `82138338c7cf9d6cdb613fdfa33f2f70505da7c742602bbb4d018ebd3e4bb897` |
| 2 | The opening account opens the payout account | opening | payout | 2.0000000 XLM | 100 | 100 | 6525735 | 2026-12-30T17:38:57Z | `e1d21805fffd0cc741dd9aa31af85ea887c621e539879bf504d15d80388fe4e0` |
| 3 | The faucet opens the account of a spare guest, not used in this run | faucet | spare guest | 10000.0000000 XLM | 1000000 | 100 | 6525736 | 2026-12-30T17:39:02Z | `a2e72532b52a7a8151d3567356b36fd33ede3ccd422c118a235da203e109cfc0` |
| 4 | The faucet opens the host account | faucet | host | 10000.0000000 XLM | 1000000 | 100 | 6525767 | 2026-12-30T17:41:37Z | `8d30a81a38783864bfeb6763c2bc79b9490ffd8c9ca4da97f0819717ce209176` |
| 5 | The host pays the deposit for the first event, four gifts of 3 XLM, with a memo that carries its reference | host | payout | 12.0000000 XLM | 100 | 100 | 6525775 | 2026-12-30T17:42:17Z | `8d1a516bed2c57c9aba55d2e8aa890657bc4a9d50c5f49fe03605211505bb336` |
| 6 | The host pays the deposit for the second event, two gifts of 3 XLM, with a memo that carries its reference | host | payout | 6.0000000 XLM | 100 | 100 | 6525781 | 2026-12-30T17:42:47Z | `3a3e5d8eebc1a1d9fc1b91a76d08079d70ad9b75ecfdb48d1df6663b15c54793` |
| 7 | The host pays for the list of three emailed gifts of 3 XLM, with a memo that carries its reference | host | payout | 9.0000000 XLM | 100 | 100 | 6525788 | 2026-12-30T17:43:22Z | `7785a9f0ff736dcb0e7b84f1fff80f7715a232c2d3d8153db75fd4b8098cdf1a` |
| 8 | The payout account pays guest 1, and the payment opens the account | payout | guest 1 | 3.0000000 XLM | 10000 | 100 | 6525802 | 2026-12-30T17:44:32Z | `c93fc923732865345ecc2919470bcf76bbbfbe9cff0c5346aff32edea7b1a8ee` |
| 9 | The payout account pays guest 2, and the payment opens the account | payout | guest 2 | 3.0000000 XLM | 10000 | 100 | 6525803 | 2026-12-30T17:44:37Z | `860b8e6788c4cfd7a17a5179b6ef80bd8be97c6feb44637fd2971237a20fd4c3` |
| 10 | The payout account pays guest 3, and the payment opens the account | payout | guest 3 | 3.0000000 XLM | 10000 | 100 | 6525804 | 2026-12-30T17:44:42Z | `67e1b78a87a77d795dd2767ce8c82e44e91b0554f94ee9e26e8824255eab7a48` |
| 11 | The payout account pays guest 4, and the payment opens the account | payout | guest 4 | 3.0000000 XLM | 10000 | 100 | 6525808 | 2026-12-30T17:45:02Z | `a6fb4f254bbbe819794b1530cab8724c86102a33f2784f375bfbb9dbc7f200cd` |
| 12 | The payout account pays guest 5, and the payment opens the account | payout | guest 5 | 3.0000000 XLM | 10000 | 100 | 6525809 | 2026-12-30T17:45:07Z | `e31a1bc9ec6510e6cd40f5b6e3758bf6f2b4d0710b0473d02e8494f95f6cdbaf` |
| 13 | The payout account pays guest 6, and the payment opens the account | payout | guest 6 | 3.0000000 XLM | 10000 | 100 | 6525810 | 2026-12-30T17:45:12Z | `22763ad2287d12d89c9df1b48123f08cccb5fd00df6ff08d2f36b0329bda68c9` |
| 14 | The payout account pays 6 XLM back to the host, for the two gifts of the first event that nobody had collected or still held | payout | host | 6.0000000 XLM | 10000 | 100 | 6525818 | 2026-12-30T17:45:52Z | `110fe284d7fe55b9b2476b8535b50d49aafa55d07be531171700e85b6b401d92` |
| 15 | The payout account pays guest 7, who had saved a spot of the first event, and the payment opens the account | payout | guest 7 | 3.0000000 XLM | 10000 | 100 | 6525829 | 2026-12-30T17:46:47Z | `2deba953907ad74328fcfa9cf254a464fd1f682bd691bbde00a7b1233889e008` |
| 16 | The host pays the deposit for the third event, ten gifts of 3 XLM, with a memo that carries its reference | host | payout | 30.0000000 XLM | 100 | 100 | 6525840 | 2026-12-30T17:47:42Z | `503284fb4af28155afc324e474aed8c41a51a37a370b6714ea026af2eb279850` |
| 17 | The payout account pays guest 8, the first of the ten, and the payment opens the account | payout | guest 8 | 3.0000000 XLM | 10000 | 100 | 6525848 | 2026-12-30T17:48:22Z | `58684d397c40dc0b2c6d53943146d6aa9af6d9e1fc89f1e238755533aaaec3c1` |
| 18 | The payout account pays guest 9, number 2 of the ten, and the payment opens the account | payout | guest 9 | 3.0000000 XLM | 10000 | 100 | 6525849 | 2026-12-30T17:48:27Z | `58a16109d5cb04f3db5e67b4cd54dc721007c7b393f20241e1cd9967f59b9cd7` |
| 19 | The payout account pays guest 10, number 3 of the ten, and the payment opens the account | payout | guest 10 | 3.0000000 XLM | 10000 | 100 | 6525850 | 2026-12-30T17:48:32Z | `5450e63ce6e42932bb70bb3fc857aad7586eda18d09055c90c217ecba645ff8d` |
| 20 | The payout account pays guest 11, number 4 of the ten, and the payment opens the account | payout | guest 11 | 3.0000000 XLM | 10000 | 100 | 6525851 | 2026-12-30T17:48:37Z | `8fb4cbb586834cd537b8a994a239ac073c00b594d98212c0afb25591e4a4de2b` |
| 21 | The payout account pays guest 12, number 5 of the ten, and the payment opens the account | payout | guest 12 | 3.0000000 XLM | 10000 | 100 | 6525852 | 2026-12-30T17:48:42Z | `1586cdc8a6c1ddf3ada41736b7d105cd56992dd446ec786d2f33cb12b7ee67a0` |
| 22 | The payout account pays guest 13, number 6 of the ten, and the payment opens the account | payout | guest 13 | 3.0000000 XLM | 10000 | 100 | 6525853 | 2026-12-30T17:48:47Z | `7b2fac8e318cc960519c70646736e6407b4f331b8b3d1c8fe96653768cc83088` |
| 23 | The payout account pays guest 14, number 7 of the ten, and the payment opens the account | payout | guest 14 | 3.0000000 XLM | 10000 | 100 | 6525854 | 2026-12-30T17:48:52Z | `5ce1f7795a1e470450cae0e291188c58a288333c55681b218309ac0cd45cec23` |
| 24 | The payout account pays guest 15, number 8 of the ten, and the payment opens the account | payout | guest 15 | 3.0000000 XLM | 10000 | 100 | 6525855 | 2026-12-30T17:48:57Z | `e5fd4af8dbcc7beedf68b334d03025da0cefd18216044f98188f54885e4dada1` |
| 25 | The payout account pays guest 16, number 9 of the ten, and the payment opens the account | payout | guest 16 | 3.0000000 XLM | 10000 | 100 | 6525856 | 2026-12-30T17:49:02Z | `fd7e26e82be890f00d6d96de60198daa6f27cdfc697ceb97f34551d76b3cbbd1` |
| 26 | The payout account pays guest 17, number 10 of the ten, and the payment opens the account | payout | guest 17 | 3.0000000 XLM | 10000 | 100 | 6525857 | 2026-12-30T17:49:07Z | `920fbd3164082303f8931f6e5cb922fc3c05699482fede5e9255ba2150ca184e` |

- Planned: 23. Found on the ledger: 23. Failed: 0.
- The complete histories of the 21 test wallets (host, opening account, spare guest, payout account, guest 1, guest 2, guest 3, guest 4, guest 5, guest 6, guest 7, guest 8, guest 9, guest 10, guest 11, guest 12, guest 13, guest 14, guest 15, guest 16 and guest 17) hold 26 transactions: the 23 planned and 3 by the faucet. All 26 succeeded (result code 0).
- Fees charged for the 23 planned: 2300 stroops.
- Last ledger of the closing check: 6525937. The spare guest's balance was read one ledger later, at 6525938. The host's balance was read one ledger later, at 6525938. The guest 1's balance was read one ledger later, at 6525938. The guest 2's balance was read one ledger later, at 6525938. The guest 3's balance was read one ledger later, at 6525938. The guest 4's balance was read one ledger later, at 6525938. The guest 5's balance was read one ledger later, at 6525938. The guest 6's balance was read one ledger later, at 6525938. The guest 7's balance was read one ledger later, at 6525938. The guest 8's balance was read one ledger later, at 6525938. The guest 9's balance was read one ledger later, at 6525938. The guest 10's balance was read one ledger later, at 6525938. The guest 11's balance was read one ledger later, at 6525938. The guest 12's balance was read one ledger later, at 6525938. The guest 13's balance was read one ledger later, at 6525938. The guest 14's balance was read one ledger later, at 6525938. The guest 15's balance was read one ledger later, at 6525938. The guest 16's balance was read one ledger later, at 6525938. The guest 17's balance was read one ledger later, at 6525938.
- The opening account opened the payout account with 2 XLM before the app started. Besides these 2 XLM it held only what the host had paid in.
- Every guest gave a new address, and the gift opened its account.
- The ten pressed within 0.7 seconds of each other. By the run's own records the first of them was paid 7 seconds after pressing and the last 52 seconds after; their pages said so 8 to 61 seconds after pressing. On the ledger the ten payments stand in ten ledgers in a row: the app pays one gift after the other.
- That a spot was saved, that the host released one, that gifts went out by email and that ten guests pressed at the same moment is what the app's pages and the run's own records showed, not the ledger. The emails went to a mailbox on the same computer.

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | Agree |
|---|---|---|---|
| opening | 9997.9999900 | 9997.9999900 | yes |
| payout | 1.9998200 | 1.9998200 | yes |
| spare guest | 10000.0000000 | 10000.0000000 | yes |
| host | 9948.9999600 | 9948.9999600 | yes |
| guest 1 | 3.0000000 | 3.0000000 | yes |
| guest 2 | 3.0000000 | 3.0000000 | yes |
| guest 3 | 3.0000000 | 3.0000000 | yes |
| guest 4 | 3.0000000 | 3.0000000 | yes |
| guest 5 | 3.0000000 | 3.0000000 | yes |
| guest 6 | 3.0000000 | 3.0000000 | yes |
| guest 7 | 3.0000000 | 3.0000000 | yes |
| guest 8 | 3.0000000 | 3.0000000 | yes |
| guest 9 | 3.0000000 | 3.0000000 | yes |
| guest 10 | 3.0000000 | 3.0000000 | yes |
| guest 11 | 3.0000000 | 3.0000000 | yes |
| guest 12 | 3.0000000 | 3.0000000 | yes |
| guest 13 | 3.0000000 | 3.0000000 | yes |
| guest 14 | 3.0000000 | 3.0000000 | yes |
| guest 15 | 3.0000000 | 3.0000000 | yes |
| guest 16 | 3.0000000 | 3.0000000 | yes |
| guest 17 | 3.0000000 | 3.0000000 | yes |

## Run 19. Swaps in both directions, an event paid from USDC, a guest paid in USDC, and a saved spot that the host released, with the version of midday

Toronto time: 30 December 2026, 1:25:37 PM to 1:28:22 PM. UTC: 2026-12-30T18:25:37Z to 2026-12-30T18:28:22Z.

With our version of midday on 30 December, as in run 16. The steps are those of run 12. On the app's Swap page the host swaps 100 XLM for USDC, and then 5 USDC back into XLM. The host changes USDC into the 6 XLM of an event for two gifts and pays the deposit. One guest receives a ticket of 3 XLM as USDC. A second guest saves a spot, and the host releases it before anybody collects it. Then the host ends the event and gets the other 3 XLM back.

| Role | Public address |
|---|---|
| host | `GAXAMWCYO7BTBPMRDSRVGG77UO5BYJCBMOC2GPLIELCCFDRZDAN3NMNV` |
| guest | `GBLK7NMILWGUWAB32PV3WQOE7HMYOT7J6YVXLDF5OGBWKKZQ6LQ5NZ7R` |
| payout account | `GASXVXUXEPPSEZB2LI2ZAADHQ7HXAO765WL2W767QCG45TMJMN25LETV` |
| funding account | `GBOPDUPIBQBVPND5FYKGQIHAX4HWWGJTRMHRMWFGBI2TIGQHZZOVAHEV` |
| issuer of the Testnet USDC | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| swap contract (its own events call it `SoroswapRouter`) | `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the funding account | faucet | funding | 10000.0000000 XLM | 1000000 | 100 | 6526295 | 2026-12-30T18:25:37Z | `12b80ffdd26707f7d993677bd5ac02a27682b95ae42d34db8747bb3284127ab6` |
| 2 | The funding account opens the payout account | funding | payout | 1.1000000 XLM | 100 | 100 | 6526296 | 2026-12-30T18:25:42Z | `d2df972d204023860867d2e8d87a061264f9190b361ea207c4ce1e3def92fd20` |
| 3 | The faucet opens the host account | faucet | host | 10000.0000000 XLM | 1000000 | 100 | 6526304 | 2026-12-30T18:26:22Z | `e123873d96ef43abc60f44c44c15e0484f24e3eb8624b9b90bfc46474c80847d` |
| 4 | The host allows its account to hold USDC | host | host | none | 1000 | 100 | 6526306 | 2026-12-30T18:26:32Z | `de7d210ac01598d3274834d68338861f0a0b4da307eae8fdbd68ee297f4a0eb6` |
| 5 | The host swaps XLM for USDC through the swap contract | host | host | 100.0000000 XLM in, 36.6477800 USDC out (signed minimum 36.2813022) | 44022 | 16328 | 6526308 | 2026-12-30T18:26:42Z | `62579370e4cdc27b50f3d297def86084228494c3964384086da69fe86fcc6380` |
| 6 | The host swaps USDC for XLM through the swap contract | host | host | 5.0000000 USDC in, 13.5622040 XLM out (signed minimum 13.4265819) | 44024 | 16329 | 6526310 | 2026-12-30T18:26:52Z | `8b5b5ed3c378df49b760ff6ed6acfa62ced45689c0e108e4c4d210ebddb8777c` |
| 7 | The host changes USDC into an exact amount of XLM through offers on the ledger | host | host | 1.0102963 USDC in, 6.0000000 XLM out (signed maximum 8.3935122 USDC) | 100 | 100 | 6526313 | 2026-12-30T18:27:07Z | `dee0fc55a0514acdc600e1db5a4667ce2eb63cd64162053fbb7893030d4f0f3c` |
| 8 | The host pays the deposit for the event, with a memo that carries the event's reference | host | payout | 6.0000000 XLM | 100 | 100 | 6526315 | 2026-12-30T18:27:17Z | `a6ca4c685b3a187f893a958ae5f1412749575fbf3e7e500a21f773d6c3dfdc55` |
| 9 | The faucet opens the guest account | faucet | guest | 10000.0000000 XLM | 1000000 | 100 | 6526318 | 2026-12-30T18:27:32Z | `2324d3363081047fcb35b74ac9e27e0d0426ca53dd3747ed549b939a549ea2f4` |
| 10 | The guest allows its account to hold USDC | guest | guest | none | 1000 | 100 | 6526320 | 2026-12-30T18:27:42Z | `7e2299037e90ca6337b77608626877d135facd05be9916ee5d15ef396ff7622b` |
| 11 | The payout account pays the guest: it sends XLM, and the ledger delivers USDC | payout | guest | 3.0000000 XLM sent, 4.1507447 USDC delivered (signed minimum 4.1092657) | 10000 | 100 | 6526322 | 2026-12-30T18:27:52Z | `c7852da648c778ba90eb5f760ad98f7f7c08a5b9008cefcbf69a963be922ab59` |
| 12 | The payout account pays XLM back to the host | payout | host | 3.0000000 XLM | 10000 | 100 | 6526328 | 2026-12-30T18:28:22Z | `b9b0ea3e5239c023559fea4bb8faabcc5fa668fc5af9dd7a91836b2b01c4de4b` |

- Planned: 9. Found on the ledger: 9. Failed: 0.
- The complete histories of the four test wallets (host, guest, payout account and funding account) hold 12 transactions: the 9 planned and 3 by the faucet. All 12 succeeded (result code 0).
- Fees charged for the 9 planned: 33357 stroops.
- Last ledger of the closing check: 6526411.
- Row 7: the ledger took 1.0102963 USDC, although the app had estimated 8.3517534 USDC and the host had signed for up to 8.3935122. It was paid through offers in the order book of Testnet, and those are not market prices.
- The funding account opened the payout account with 1.1 XLM before the app started. That is all the payout account had of its own; the rest came from the host's deposit.
- The saved spot and its release are what the app's pages showed, not the ledger. The ledger shows that nothing was paid for that spot: the payout account sent two payments, one to the guest and one back to the host.
- The Swap page is the same in both versions: what we changed between run 15 and run 16 does not touch it. This run shows it once more with the version of midday.

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | USDC worked out | USDC on the ledger | Agree |
|---|---|---|---|---|---|
| funding | 9998.8999900 | 9998.8999900 | not set up for USDC | not set up for USDC | yes |
| payout | 1.0999800 | 1.0999800 | not set up for USDC | not set up for USDC | yes |
| host | 9916.5589083 | 9916.5589083 | 30.6374837 | 30.6374837 | yes |
| guest | 9999.9999900 | 9999.9999900 | 4.1507447 | 4.1507447 | yes |

## Run 20. Four guests, and a payout program that is killed four times and started again, with the version of midday

Toronto time: 30 December 2026, 2:53:57 PM to 3:04:57 PM. UTC: 2026-12-30T19:53:57Z to 2026-12-30T20:04:57Z.

With our version of midday on 30 December, as in run 16. The host pays 15 XLM for an event with five gifts of 3 XLM, and four guests collect, one after the other. Each time the payout program is killed without warning and started again: for guest 1 before the payment had left, for guests 2 and 3 right after the ledger had taken it, and for guest 4 before the payment was made. While the program is stopped, guest 4 turns off the wallet's ability to receive USDC. Rows 10 and 11 show the guest adding and removing the USDC trustline. No USDC moves in either transaction. The app pays 3 XLM instead. Each guest is paid once. Then the host ends the event and gets the 3 XLM of the fifth gift back.

| Role | Public address |
|---|---|
| host | `GC4RMRP5MQNNRDI2HOBXI5ZHB4VRL5FBONH7QF7WPW5OE47GAIN7EXY6` |
| guest 1 | `GDOYSVZ5Z65HBJMQ6XGN4Y4ZTJJMM6BKR32UUO3O7D4JEONP35IWCYDJ` |
| guest 2 | `GA2R5YNMOL5SEOHUZFTNAYOK44CRYTRM2M2YFW62BTVNKPOVBPQL5PQV` |
| guest 3 | `GC7M2ENY5CMFEC2YYHOXKX7EFBIPESU3CBZ2QLAYCC6QPDC5TKPHJRGP` |
| guest 4 | `GBGUGHTKRU6VDJZTSNKEL6UJSE7A5SVKJINCJSEV2SW4S2Y5TLP4HZ7C` |
| payout account | `GC5ZKSIGNU334TKXQ2EO6O7ZJLKJIDTKHSKLHUHVILUJIITCIQKTT332` |
| funding account | `GBLNBM3FFOAYQQIANVWN7FRJNQSXAOQUTMXZU5UAXNO5KJ2VNPM6USS6` |
| issuer of the Testnet USDC | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |

| No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The faucet opens the funding account | faucet | funding | 10000.0000000 XLM | 1000000 | 100 | 6527355 | 2026-12-30T19:53:57Z | `91331e6acacad53fade832cb98e88289e5318660d8b597561bca32754f05f88f` |
| 2 | The funding account opens the payout account | funding | payout | 1.1000000 XLM | 100 | 100 | 6527356 | 2026-12-30T19:54:02Z | `9e1bec7306fd10892863cfc26f92759b10bd884a92112e8d662d66c1ee026ae0` |
| 3 | The faucet opens the host account | faucet | host | 10000.0000000 XLM | 1000000 | 100 | 6527421 | 2026-12-30T19:59:27Z | `cd6b57105d38728efa15f53ab86f636ff4ec8a9519f09ee483e82451baf4f4b1` |
| 4 | The host pays the deposit for the event, five gifts of 3 XLM, with a memo that carries its reference | host | payout | 15.0000000 XLM | 100 | 100 | 6527424 | 2026-12-30T19:59:42Z | `f53af2755810c7fb13527d934852523bbe473110d82b619002c5f9350068ebcd` |
| 5 | The funding account opens the accounts of guests 2, 3 and 4 | funding | guest 2, guest 3, guest 4 | 1.0000000 XLM to the guest 2, 1.6000000 XLM to the guest 3, 1.6000000 XLM to the guest 4 | 3000 | 300 | 6527425 | 2026-12-30T19:59:47Z | `07650926bb6ed614e74bee527c165ead2406b43dca85d85ab9dd7b7323fbb9cc` |
| 6 | The payout account pays guest 1, and the payment opens the account. The program was killed before this payment left, and sent the same signed payment after its new start | payout | guest 1 | 3.0000000 XLM | 10000 | 100 | 6527439 | 2026-12-30T20:00:57Z | `3b37f9372eeb99e21d63965c55acdf1edcad3e8a9d43e34892b3f9aa77382bd1` |
| 7 | The payout account pays guest 2. The program was killed right after it | payout | guest 2 | 3.0000000 XLM | 10000 | 100 | 6527443 | 2026-12-30T20:01:17Z | `aafde07b4c3e08492f76df8ac58ed452d8d77c4a44639918695efec01456a81b` |
| 8 | Guest 3 adds USDC to the wallet | guest 3 | guest 3 | none | 1000 | 100 | 6527461 | 2026-12-30T20:02:47Z | `460f5af3c7fc936bdfeb0469a84aed35c9036d5ad321a7a8ba92b1dbe44ba241` |
| 9 | The payout account pays guest 3 in USDC. The program was killed right after it | payout | guest 3 | 3.0000000 XLM sent, 4.1468266 USDC delivered (signed minimum 4.1053584) | 10000 | 100 | 6527463 | 2026-12-30T20:02:57Z | `59f00db0a6a29c194bb3809ef9639f6ebb8a1508d0b714ad2524e13d664b5e11` |
| 10 | Guest 4 adds USDC to the wallet | guest 4 | guest 4 | none | 1000 | 100 | 6527481 | 2026-12-30T20:04:27Z | `4294c9460fd0865271aea674d207eaf02b2a36e5ee539d0b675def4ed4157db0` |
| 11 | Guest 4 takes USDC out of the wallet again, while the payout program is stopped | guest 4 | guest 4 | none | 1000 | 100 | 6527483 | 2026-12-30T20:04:37Z | `101e5d78aef1fae7e748257c7b6ef51d4934cf9115b2d06aaa96d692267b35c2` |
| 12 | The payout account pays guest 4 in XLM, because the wallet no longer takes USDC. The program was killed before this payment and started again | payout | guest 4 | 3.0000000 XLM | 10000 | 100 | 6527484 | 2026-12-30T20:04:42Z | `345357c9495de3d272ca149c171ee65a7a32a454d161ba61753d8828900cc048` |
| 13 | The payout account pays 3 XLM back to the host, for the gift that nobody collected | payout | host | 3.0000000 XLM | 10000 | 100 | 6527487 | 2026-12-30T20:04:57Z | `9652e5b5f4ee29e71b1662fe06f98f763be030a8d81998beb32980125d94344c` |

- Planned: 11. Found on the ledger: 11. Failed: 0.
- The complete histories of the seven test wallets (host, guest 1, guest 2, guest 3, guest 4, payout account and funding account) hold 13 transactions: the 11 planned and 2 by the faucet. All 13 succeeded (result code 0).
- Fees charged for the 11 planned: 1300 stroops.
- Last ledger of the closing check: 6527576.
- That the program was killed, and when, is in the record that the run itself kept, not on the ledger. Its times in UTC: 19:59:52, 20:01:18, 20:02:57 and 20:04:31. The ledger shows that each guest was paid once, and that the five payments of the payout account have five sequence numbers in a row, with none left out.
- The funding account opened the payout account with 1.1 XLM before the app started. That is all the payout account had of its own; the rest came from the host's deposit.
- An automated browser played the host and the guests, and a tool of ours stopped and started the payout program at these four moments. No other moment was tried on Testnet.

Final balances, worked out from the transactions and then read from the ledger:

| Account | XLM worked out | XLM on the ledger | USDC worked out | USDC on the ledger | Agree |
|---|---|---|---|---|---|
| funding | 9994.6999600 | 9994.6999600 | not set up for USDC | not set up for USDC | yes |
| payout | 1.0999500 | 1.0999500 | not set up for USDC | not set up for USDC | yes |
| host | 9987.9999900 | 9987.9999900 | not set up for USDC | not set up for USDC | yes |
| guest 2 | 4.0000000 | 4.0000000 | not set up for USDC | not set up for USDC | yes |
| guest 3 | 1.5999900 | 1.5999900 | 4.1468266 | 4.1468266 | yes |
| guest 4 | 4.5999800 | 4.5999800 | not set up for USDC | not set up for USDC | yes |
| guest 1 | 3.0000000 | 3.0000000 | not set up for USDC | not set up for USDC | yes |

## What these runs do not show

- A person's own clicks: an automated browser made them, with throwaway test wallets that live in the browser page.
- The README's lines typed exactly as they stand: these copies ran on other ports, and the lines for the test wallets were typed one by one or replaced by lines of our own that set up less.
- A first installation over the network: the packages came from a cache on this computer. A guard of ours stood beside the browser and the wallet tool; it counted and limited what they could send.
- A phone: every guest was a browser on the same computer.
- A crowd that presses at the same moment: in run 18 it was ten guests, ten browsers on one computer and behind one network address. In the other runs the guests came one after the other.
- A payment that Stellar turns away before it records it: the ledger keeps no trace of such a try.
- The second look at a payment that is reported as failed, which came with the version of the morning of 30 December: no payment was reported as failed in runs 11 to 20.
- The page texts that were changed after run 20: they were seen in our local simulation only.
- Testnet money has no value. Test XLM is given away by a faucet, and any USDC here is Testnet USDC. Testnet quotes are not market prices.
- These facts were read by a separate program of ours. That is not an outside audit.
