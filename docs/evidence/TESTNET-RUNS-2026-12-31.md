# NovaGift on Stellar Testnet: four live runs of 31 December 2026

- What this is: a written record of four live runs of the NovaGift app. The tables list 35 transactions. A small program of ours asked Horizon, Stellar's public server, for each of them in the night to 1 January 2027 and wrote the fields down. All 35 succeeded.
- This page is not part of the checked archive: Horizon's own records of these transactions are not kept in this repository, and no check command reads the page.
- In three of the runs every planned payment was made. In the evening run one journey without money, at the door of a ticket event, was not played. One run was stopped by our own payment guard after six transactions and is not counted as passed. The runs are not added up.
- The evening run was played with the application of commit `7493070e`, the second of this repository. The commit was made about half an hour after the run, and between the two only documents and pictures changed. The other three were played with the application of the first commit, `6abf84e2`. The morning run was before that commit was made; between the two only documents and one test changed.
- Network: Stellar Testnet, passphrase "Test SDF Network ; September 2015". Nothing on this page is about the main network.
- To check a hash while the network remembers it: open `https://stellar.expert/explorer/testnet/tx/<hash>` with the hash from the table. Stellar Testnet is reset from time to time, and after a reset those links stop working.
- After each run we compared its payments with the public ledger. Whoever made this check had not sent the payments. The morning run and the stopped run were checked by our usual checker, the repeat and the evening run by another one. It is our own check, not an outside audit.
- The runs before: [twelve runs of 30 December 2026](TESTNET-RUNS-2026-12-30.md).

## How to read the tables

- "Source account" is the account that signed and sent the transaction, shortened to its first and last four characters. All of them are throwaway wallets.
- "Operation" is Stellar's name for what the transaction does. `change_trust` lets a wallet hold an asset, or stops that. It moves no money.
- Only deposits carry a memo. It names the event. Gifts and money sent back have none.
- USDC is Circle's on Testnet, issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`.
- The public faucet opened most of the test wallets with free test XLM. Its transactions are not in the tables.
- "What it did" is our account of the run. The ledger shows the accounts and the amounts, not the events and the guests.

## The evening run: two paying events, both whole

First and last transaction, Toronto time: 31 December 2026, 10:03:48 PM to 10:20:58 PM. UTC: 2027-01-01T03:03:48Z to 2027-01-01T03:20:58Z.

Automated browsers played two hosts and their guests. The first event had four gifts of 3 XLM, the second two gifts and three invited guests, one of whom was told that no gift is free. After the first event had ended, its host took back 3 XLM, and then a guest who had saved a spot was paid. Two more events, with tickets and no money, were open beside them, each with one invited guest. The guest of one accepted the invitation and got the ticket. The door journey was planned for the other and was not played, because of our own timing: its guest opened the invitation at 10:12 PM, and replies had closed at 10:08 PM.

| No. | What it did | Source account | Operation | Amount | Memo | Successful | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The first host pays the deposit for four gifts | `GCB5…IFKN` | payment | 12.0000000 XLM | NG-K2S6YB2YBL | yes | 6549793 | 2027-01-01T03:03:48Z | `1edf4f6d36cd3237671c04ee2b55404382ada33ffd332587b293bee42fdfad33` |
| 2 | A guest's gift | `GB4D…P4UE` | payment | 3.0000000 XLM | none | yes | 6549853 | 2027-01-01T03:08:48Z | `93bd77b4d9df59efc343ec0b76e8cb264aa7aad1cd8e4f7b385eb5ce781a8a25` |
| 3 | The second guest's wallet begins to hold USDC | `GBP4…DLNE` | change_trust | None, line for USDC | none | yes | 6549871 | 2027-01-01T03:10:18Z | `90d951919a7901105bc7e5a9b6ab26d75306ba48bd4602ae1b8758446c7cb05c` |
| 4 | The second guest's gift, delivered as USDC | `GB4D…P4UE` | path_payment_strict_send | 3.0000000 XLM, arrived as 6.0327086 USDC, signed minimum 5.9723815 | none | yes | 6549875 | 2027-01-01T03:10:38Z | `4cb213f306036a9245a95a50845f8dfe90d637c0a197bd04f12d7675e4854e92` |
| 5 | The second host pays the deposit for two gifts | `GBGF…JTWN` | payment | 6.0000000 XLM | NG-4G5P63PNK7 | yes | 6549906 | 2027-01-01T03:13:13Z | `0c327a6044cc8740998277c00ccb0b70f2c057673a43ceb2100245f276b8aa75` |
| 6 | A gift of the second event | `GB4D…P4UE` | payment | 3.0000000 XLM | none | yes | 6549932 | 2027-01-01T03:15:23Z | `b46daf74d109d308f7579522598ce615ae3f1c78b950e5ee6964c84e0b28ac43` |
| 7 | The other gift of the second event | `GB4D…P4UE` | payment | 3.0000000 XLM | none | yes | 6549942 | 2027-01-01T03:16:13Z | `518de9c965efccb7ab39470aa75d2b597e7796b180d9fb40e1dc4c6fdf38419b` |
| 8 | Back to the first host, for the gift nobody had claimed | `GB4D…P4UE` | payment | 3.0000000 XLM | none | yes | 6549983 | 2027-01-01T03:19:38Z | `309cfa3c715f32ee5117c71bb5c9e582a949928dcf278887516ae83265fb572d` |
| 9 | The gift of the guest who had saved a spot; the payment opens that guest's account | `GB4D…P4UE` | create_account | 3.0000000 XLM | none | yes | 6549999 | 2027-01-01T03:20:58Z | `d73d5141aa20c93eb6e2e849ef1254b79a39907fb8fc9f3183728cd0e26399b6` |

The USDC of row 4 went through another asset that is also called USDC, from another issuer, before it became Circle's. That is the network's own market for test coins: the amount says nothing about a real price.

## The repeat: the plan of the stopped run, from the start

First and last transaction, Toronto time: 31 December 2026, 5:52:52 PM to 7:09:32 PM. UTC: 2026-12-31T22:52:52Z to 2027-01-01T00:09:32Z.

The same two paying events, played again on fresh wallets after the stopped run below. It went through whole. Two ticket events were open beside them here too. At the door of one its guest was checked in, and a second try for the same guest was held.

| No. | What it did | Source account | Operation | Amount | Memo | Successful | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The first host pays the deposit for four gifts | `GCBS…JVZP` | payment | 12.0000000 XLM | NG-L892WVHRD5 | yes | 6546782 | 2026-12-31T22:52:52Z | `6c46f5adfa1df9a29888e529e9f09d6cf0fea43a5f7696bd7adcf40e2e3a1671` |
| 2 | A guest's gift | `GADS…IXIQ` | payment | 3.0000000 XLM | none | yes | 6546808 | 2026-12-31T22:55:02Z | `48315e03a79ece850add42fefdf202466c5ebb42482ce1e2b4968e72715f8231` |
| 3 | The second guest's wallet begins to hold USDC | `GDPR…WRH2` | change_trust | None, line for USDC | none | yes | 6546827 | 2026-12-31T22:56:37Z | `e8015ce87c3bf6923fe324ed9c3def8c4e64d5e4539209da6ebcc11cdd67a868` |
| 4 | The second guest's gift, delivered as USDC | `GADS…IXIQ` | path_payment_strict_send | 3.0000000 XLM, arrived as 3.8832126 USDC, signed minimum 3.8443804 | none | yes | 6546832 | 2026-12-31T22:57:02Z | `5b3ae15c1127124583d4898ab636ae92a89557a9410c8cdd5b25c7c2d91d0a31` |
| 5 | The second host pays the deposit for two gifts | `GAQE…UL7R` | payment | 6.0000000 XLM | NG-23CWA6U7MM | yes | 6546866 | 2026-12-31T22:59:52Z | `4ef9d704ea32108fd4efe54a2c9b02655c06fa1f3f3b9f45d19afe97454fb23c` |
| 6 | A gift of the second event | `GADS…IXIQ` | payment | 3.0000000 XLM | none | yes | 6546892 | 2026-12-31T23:02:02Z | `b5271887dd1900184049ba5e51d1254dccd9bf3e4989c292d0adffa72abe7b33` |
| 7 | The other gift of the second event | `GADS…IXIQ` | payment | 3.0000000 XLM | none | yes | 6546905 | 2026-12-31T23:03:07Z | `596926cfd75f0c4ff03dd85395e01fcf32b10ac33cc867fb4525421508111137` |
| 8 | Back to the first host, for the gift nobody had claimed | `GADS…IXIQ` | payment | 3.0000000 XLM | none | yes | 6547686 | 2027-01-01T00:08:12Z | `d3a2675e2108b0556dfabe77ebe61ca202adeadf4a27f4a4d0e3ab5905d687b8` |
| 9 | The gift of the guest who had saved a spot; the payment opens that guest's account | `GADS…IXIQ` | create_account | 3.0000000 XLM | none | yes | 6547702 | 2027-01-01T00:09:32Z | `abc61b8d8503b89184041159a2337a180d6927cff500f7920310899d70c40165` |

## The stopped run: stopped, not counted as passed

First and last transaction, Toronto time: 31 December 2026, 2:08:22 PM to 2:17:32 PM. UTC: 2026-12-31T19:08:22Z to 2026-12-31T19:17:32Z.

The first try of the same plan. Our payment guard lets a test run send only the payments on a list made beforehand. The test program let a guest claim before the public faucet had opened that guest's account. So the app was about to open the account with the gift, which the list did not hold, and the guard stopped the run. That payment was not sent. The fault was in our test program, not in the app. Two gifts and the money back to the first host, 9 XLM together, were never sent in this run.

| No. | What it did | Source account | Operation | Amount | Memo | Successful | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | The first host pays the deposit for four gifts | `GA47…AMQS` | payment | 12.0000000 XLM | NG-L978MU9RN2 | yes | 6544088 | 2026-12-31T19:08:22Z | `ab5534e6d12c26ae50e39b91d22950f2a5edc2544dc15f644ea856fa75c62c29` |
| 2 | A guest's gift | `GBZP…LMIC` | payment | 3.0000000 XLM | none | yes | 6544114 | 2026-12-31T19:10:32Z | `001b0574d6ba38d051ad5c14b11d9d3eafa4fc341294ef6c881805c29a145709` |
| 3 | The second guest's wallet begins to hold USDC | `GCK4…5FD7` | change_trust | None, line for USDC | none | yes | 6544131 | 2026-12-31T19:11:57Z | `82af2ab72ee148f1484c68b48943c364228e2f56645a1c73a76c9ebc87f817b1` |
| 4 | The second guest's gift, delivered as USDC | `GBZP…LMIC` | path_payment_strict_send | 3.0000000 XLM, arrived as 3.9948330 USDC, signed minimum 3.9548844 | none | yes | 6544136 | 2026-12-31T19:12:22Z | `d2d45694e932f68ba3cad8352a6e6265abacbfaac6af023d4be46c6a1037cf76` |
| 5 | The second host pays the deposit for two gifts | `GB5F…XM6B` | payment | 6.0000000 XLM | NG-3TBKLENZ39 | yes | 6544173 | 2026-12-31T19:15:27Z | `90be3ab30579f4d32238e4c8835f81944eae1df3ea437a0a2d4ffaea29162024` |
| 6 | A gift of the second event | `GBZP…LMIC` | payment | 3.0000000 XLM | none | yes | 6544198 | 2026-12-31T19:17:32Z | `b0e95bbc8f9d22e5560a1b1925fa6d775baa8a7ae221f580d8b85550e0b66d6c` |

## The morning run: the payout program killed four times

First and last transaction, Toronto time: 31 December 2026, 8:53:57 AM to 9:00:17 AM. UTC: 2026-12-31T13:53:57Z to 2026-12-31T14:00:17Z.

Four guests collected, and the payout program was killed four times without warning and started again, twice right after a payment had reached the ledger. Each guest was paid once. The ledger shows that. It does not show the kills.

| No. | What it did | Source account | Operation | Amount | Memo | Successful | Ledger | Time (UTC) | Transaction hash |
|---|---|---|---|---|---|---|---|---|---|
| 1 | A test wallet of ours opens the payout account | `GBGM…FGSB` | create_account | 1.1000000 XLM | none | yes | 6540315 | 2026-12-31T13:53:57Z | `869b1ac6b0dc8d9a26832570689905b6df821948ede0d8851783ef9882a36b92` |
| 2 | The host pays the deposit for five gifts | `GBND…WH64` | payment | 15.0000000 XLM | NG-TR7B22FVYY | yes | 6540328 | 2026-12-31T13:55:02Z | `9a63d70995fb5e704e9cda403c442455026f8ff5aa0beab0ae24286db1f3a2c4` |
| 3 | A test wallet of ours opens the accounts of guests 2, 3 and 4 | `GBGM…FGSB` | create_account (3) | 1.0000000 + 1.6000000 + 1.6000000 XLM | none | yes | 6540330 | 2026-12-31T13:55:12Z | `39a032bfdedf4fc65075e4791cf73b4ef5bba6b4966d144827832c78b07d606e` |
| 4 | The gift of guest 1; the payment opens that guest's account | `GACX…7M6W` | create_account | 3.0000000 XLM | none | yes | 6540344 | 2026-12-31T13:56:22Z | `71df2e3d07a400de8ccf3f7d2b1e0cd185da7026683b710adecb7bc379162a06` |
| 5 | The gift of guest 2 | `GACX…7M6W` | payment | 3.0000000 XLM | none | yes | 6540349 | 2026-12-31T13:56:47Z | `20822cdc348cad0a364a4e4bb356ff1127b685727030d954c618012f19889461` |
| 6 | Guest 3's wallet begins to hold USDC | `GD7Z…OW6T` | change_trust | None, line for USDC | none | yes | 6540365 | 2026-12-31T13:58:07Z | `3ecdad1aeb1850fc2b0e270552104391d9814d24373f42213878ac05166da053` |
| 7 | The gift of guest 3, delivered as USDC | `GACX…7M6W` | path_payment_strict_send | 3.0000000 XLM, arrived as 3.9594800 USDC, signed minimum 3.9198852 | none | yes | 6540367 | 2026-12-31T13:58:17Z | `4bb0782d041b142c0e8d4e5ae7cfd48f8ad2089e549fbe5296a6a3b237c53a83` |
| 8 | Guest 4's wallet begins to hold USDC | `GCOC…Y2OV` | change_trust | None, line for USDC | none | yes | 6540385 | 2026-12-31T13:59:47Z | `403864f321f5833d435ec9543cfa18d85b8442f1180dd5e4bc21012cafd483fa` |
| 9 | Guest 4's wallet stops holding USDC | `GCOC…Y2OV` | change_trust | None, line for USDC removed | none | yes | 6540387 | 2026-12-31T13:59:57Z | `d22fd5b13f4e57bc59503a338852fe650898315999ea4a6d9487ee2e5b9603b7` |
| 10 | The gift of guest 4 | `GACX…7M6W` | payment | 3.0000000 XLM | none | yes | 6540388 | 2026-12-31T14:00:02Z | `98b0cd6ac7e38a3867306dc04a5862d3e7b123adcc039517aeb98e0aaad59439` |
| 11 | Back to the host, for the fifth gift | `GACX…7M6W` | payment | 3.0000000 XLM | none | yes | 6540391 | 2026-12-31T14:00:17Z | `324033457a08c7d400ee00cfd4bbbe1f1df8c6304d0f62b49eadda579f952cfd` |

## What these runs do not show

- None of them was played by a person, and none used real money.
- The door journey of the evening run's ticket event. The ledger does not show that of the repeat either: it is in the run's own journal, which is not public.
- The morning run was not repeated with the application of the second commit, which has the same server.
