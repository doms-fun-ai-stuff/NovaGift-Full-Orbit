# Testnet evidence archive: index

19 transaction hashes from 2 Testnet files (2 supplements); 19 archived with Horizon's full record, 0 not returned. Horizon records are in `horizon/` (`<hash>.transaction.json`, `<hash>.operations.json`). Fees are what the ledger charged.

Accounts are named by one label each; the Accounts table below gives each label's key and the other names the files use. A Friendbot creation names Friendbot and the operation's source, and the transaction's source and fee payer apart.

| Label (where the hash is cited) | Hash | Ledger | Time (UTC) | What the operation did | Fee charged | Source file |
| --- | --- | --- | --- | --- | --- | --- |
| transactions[0]: label run 7, 1: The faucet opens the first spare wallet account, kind friendbot | `4d3aac4f2da5c9dc63bc6cd23de07fa2eb7d6fab2ef020a6296171069d34087b` | 6511074 | 2026-12-29T21:17:11Z | create_account: Friendbot (operation source GAIH3...ZNSR) creates first spare wallet with 10000 XLM; transaction source and fee payer GD6P5...PIO4 (a Friendbot channel account, not the operation source) | 100 stroops | runs/run-7-judge-journey.json |
| transactions[1]: label run 7, 2: The faucet opens the payout account, kind friendbot | `cafed7b47bd65210854b27a79ea993dd917ba0a014ab7e9c0462fa6e20ef63c5` | 6511075 | 2026-12-29T21:17:16Z | create_account: Friendbot (operation source GAIH3...ZNSR) creates payout account with 10000 XLM; transaction source and fee payer GAIWR...ZILZ (a Friendbot channel account, not the operation source) | 100 stroops | runs/run-7-judge-journey.json |
| transactions[2]: label run 7, 3: The faucet opens the second spare wallet account, kind friendbot | `9f798375dfd18e5f474ace0fa109bf20b7a91277c3f7eec090b74ea06531fd1f` | 6511076 | 2026-12-29T21:17:21Z | create_account: Friendbot (operation source GAIH3...ZNSR) creates second spare wallet with 10000 XLM; transaction source and fee payer GD7YW...HAHZ (a Friendbot channel account, not the operation source) | 100 stroops | runs/run-7-judge-journey.json |
| transactions[3]: label run 7, 4: The faucet opens the host account, kind friendbot | `7f68deecbb366c407f49840d33271a927eb1407ad204a62b8f1f295192e450bf` | 6511090 | 2026-12-29T21:18:31Z | create_account: Friendbot (operation source GAIH3...ZNSR) creates host with 10000 XLM; transaction source and fee payer GCNMD...I5WI (a Friendbot channel account, not the operation source) | 100 stroops | runs/run-7-judge-journey.json |
| transactions[4]: label run 7, 5: The host pays the gift's deposit, with a memo that carries the gift's reference, kind transaction | `288d07fb6ddfa51957f1da74b0915821216894e8da48a40fdba94fc92e178ee3` | 6511099 | 2026-12-29T21:19:16Z | payment of 5 XLM from host to payout account memo "NG-JG7PGQZHZC" | 100 stroops | runs/run-7-judge-journey.json |
| transactions[5]: label run 7, 6: The faucet opens the guest account, kind friendbot | `cc84ff32a24caee1752b73979ff0ace18a6f61f4538c45bda4f19a4bf10f8e58` | 6511101 | 2026-12-29T21:19:26Z | create_account: Friendbot (operation source GAIH3...ZNSR) creates guest with 10000 XLM; transaction source and fee payer GCHFE...LDE6 (a Friendbot channel account, not the operation source) | 100 stroops | runs/run-7-judge-journey.json |
| transactions[6]: label run 7, 7: The payout account pays the guest in XLM, kind transaction | `3508c19fffac9a6038b4cd00149794f14cac1901f5d5199df8a08b5065037e65` | 6511109 | 2026-12-29T21:20:06Z | payment of 5 XLM from payout account to guest | 100 stroops | runs/run-7-judge-journey.json |
| transactions[7]: label run 7, 8: The host allows its account to hold USDC, kind transaction | `f45949fdf228f53f36b9721577c57d0e3f08a658d6c9aec15d782d76f39ee374` | 6511125 | 2026-12-29T21:21:26Z | change_trust: host adds a USDC trustline | 100 stroops | runs/run-7-judge-journey.json |
| transactions[8]: label run 7, 9: The host swaps XLM for USDC through the swap contract, kind transaction | `abe269dc54057599433d454a08c6638d8c41f421f294706863b77e75a09579c4` | 6511128 | 2026-12-29T21:21:41Z | invoke_host_function by host | 16328 stroops | runs/run-7-judge-journey.json |
| transactions[9]: label run 7, 10: The host changes USDC into an exact amount of XLM through a liquidity pool of the ledger, kind transaction | `d0ebe97c21206aea748bc9294a72c08e05470fd8e4e8fa8e84c6102d43abd4cb` | 6511135 | 2026-12-29T21:22:16Z | path payment: host sends 8.6003203 USDC, host receives 6 XLM | 100 stroops | runs/run-7-judge-journey.json |
| transactions[10]: label run 7, 11: The host pays the deposit for the event, with a memo that carries the event's reference, kind transaction | `c7fe26586e9b750864641af52e7c489cd9573d5f3f76394b52337a8cd4532f81` | 6511138 | 2026-12-29T21:22:31Z | payment of 6 XLM from host to payout account memo "NG-EEH82NZF9T" | 100 stroops | runs/run-7-judge-journey.json |
| transactions[11]: label run 7, 12: The guest allows its account to hold USDC, kind transaction | `34b8b539ebc0740e577a76be74fbf1555d8a7fc6df69aff68d6e58d70ada9712` | 6511154 | 2026-12-29T21:23:51Z | change_trust: guest adds a USDC trustline | 100 stroops | runs/run-7-judge-journey.json |
| transactions[12]: label run 7, 13: The payout account pays the guest: it sends XLM, and the ledger delivers USDC, kind transaction | `764e51e74f5db5a33a2563c5a2c4cb2ac461c7f6df7033f2bda0773b7607ddac` | 6511160 | 2026-12-29T21:24:21Z | path payment: payout account sends 3 XLM, guest receives 4.274338 USDC | 100 stroops | runs/run-7-judge-journey.json |
| transactions[13]: label run 7, 14: The payout account pays XLM back to the host, kind transaction | `1d6440059da86f959e2c75e1ff4a36ab3b72c727be4222bd18061f8aef4665e7` | 6511171 | 2026-12-29T21:25:16Z | payment of 3 XLM from payout account to host | 100 stroops | runs/run-7-judge-journey.json |
| transactions[0]: label run 8, 1: The faucet opens the funding account, kind friendbot | `c39fa73878d2b67250af851961a88cca8ad9f3f71e0cd87fd199dbb84f642709` | 6512175 | 2026-12-29T22:48:57Z | create_account: Friendbot (operation source GAIH3...ZNSR) creates funding account with 10000 XLM; transaction source and fee payer GCNTZ...DGPG (a Friendbot channel account, not the operation source) | 100 stroops | runs/run-8-judge-keepsake.json |
| transactions[1]: label run 8, 2: The funding account opens the issuer account and a spare account, kind transaction | `a829193b248b2f5cd4cc5665d4cc947a810774d4070d65bcef075346b9a835e8` | 6512176 | 2026-12-29T22:49:02Z | create_account: funding account creates issuer with 11 XLM; create_account: funding account creates spare account with 1 XLM | 200 stroops | runs/run-8-judge-keepsake.json |
| transactions[2]: label run 8, 3: The issuer uploads the contract's program, kind transaction | `194dc9fd6cda810bdfd9a844a71381d5ff5c34cef0e80f6ab374443322e86dd4` | 6512177 | 2026-12-29T22:49:07Z | invoke_host_function by issuer | 41392 stroops | runs/run-8-judge-keepsake.json |
| transactions[3]: label run 8, 4: The issuer creates the collection from that program, kind transaction | `34c6597575f2531e44f88a360605f730961843d2c311a676693baef900f4922f` | 6512178 | 2026-12-29T22:49:12Z | invoke_host_function by issuer | 82491 stroops | runs/run-8-judge-keepsake.json |
| transactions[4]: label run 8, 5: The issuer mints keepsake number 1 of the collection to the owner, kind transaction | `c9eaf284d0f85e433a6b6af3d6e609a9e6aeedccc3effb1c4d1f1522c9e3dcda` | 6512201 | 2026-12-29T22:51:07Z | invoke_host_function by issuer | 2836466 stroops | runs/run-8-judge-keepsake.json |

## Accounts

| Label | Public key | Also called (file) |
| --- | --- | --- |
| host | `GCEQZ53MVIPDTBVWH6W63LDG3OJN3RHUVFNE2TC2JYWLQ5YAMS62RKZ3` | - |
| guest | `GCZRFBQB4FQPRZUK4OLZW4JHQ22ZHJUEL372IJ5MQHN2SHAMW26PHM6N` | keepsake owner in runs/run-8-judge-keepsake.json |
| payout account | `GDW56GWV657ILJLFWNISR7J7NAPJKKQMANDS6EZASDRVHIGLCYEN3RGJ` | - |
| first spare wallet | `GBA62A322PSZLO32WFLSJPCDLE2FGCWXWNTFJWOPJMB5T43XTYGBA7WX` | - |
| second spare wallet | `GDWZOB6WMA5D4JAAJQH6MGUJQYACLR2CHANY2QL33IYWBEQK6VRRFRLW` | - |
| issuer of the Testnet USDC | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` | - |
| issuer | `GCSQTQIO64ALCOCEITXNW233JQYRWV2ASOAT6WW5VIBVT6HBRF4OEX6H` | - |
| funding account | `GCCFLE6SQQREJB2XFSBTODPNFJJQCDUZCVGGQSNHPYQCBEUOUJ5D7DLY` | - |
| spare account | `GA4EHOISWCSJROR7JJACTI7PIXNZA6QUMZZQ2XPHS7XCAV3BJ655YJBH` | - |

## Source files

| File | Network | What it is | Hashes | Copied | SHA-256 |
| --- | --- | --- | --- | --- | --- |
| runs/run-7-judge-journey.json | testnet | supplement written after the run, from the ledger (2026-12-29) | 14 | yes, unchanged | `c51d97b7aa6863ef...` |
| runs/run-8-judge-keepsake.json | testnet | supplement written after the run, from the ledger (2026-12-29) | 5 | yes, unchanged | `da9f16c9eb95600b...` |

Every source file was copied unchanged.
