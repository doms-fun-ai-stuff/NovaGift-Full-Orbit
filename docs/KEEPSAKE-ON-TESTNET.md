# Save a keepsake on Stellar Testnet

This is optional. The keepsake is a small collectible (an NFT) that a guest of a ticket event can save to a wallet after check-in. `npm run demo -- --events` shows it on a ledger simulated on this computer, and needs nothing of what follows ([the same path, click by click](RUNNING.md#ticket-events-and-the-keepsake)). With the steps below you make a collection of your own on Stellar Testnet and save the keepsake there. The keepsake grants no admission, no re-entry, no payment and no perk.

One server offers the keepsake to one guest of one event at a time. The setup was reviewed for protocol 30 of the Stellar network and stops if Testnet runs another one. The simulation above does not depend on that, and [our record of 30 December](evidence/TESTNET-RUNS-2026-12-30.md) shows the transactions of our own collections.

In the simulation and on Testnet alike, the host's guest list forgets an offer when the host leaves that page or loads it again, and it never says that a guest has saved: **Offer Save as NFT** then stands beside that guest again, and pressing it for the guest who still holds the offer changes nothing on the server and only shows the offer again. After check-in, the offer (**Save as NFT**) and the save (**View NFT status**) show on the guest's own ticket, under **View keepsake**.

Before check-in, press **Show ticket**. After check-in, **Entry status** shows the admission while the event is open. Keep the signed-in guest tab open. **View keepsake** opens the same wallet sheet from either ticket page whenever a keepsake is available, even after the event ends. You can request a new link only until the event ends or the host closes it. The entry code disappears after use.

Stop a running demo first, the simulation as well as the ordinary Testnet one: they all use the same ports. Then, in this order:

```sh
npm run wallets -- create
npm run keepsake:testnet -- setup
npm run demo:testnet -- --events
npm run keepsake:testnet -- verify 1
```

| Line | What it asks and what it prints |
| --- | --- |
| `npm run wallets -- create` (once per clone) | It asks nothing. It makes the app's own throwaway wallets, prints their public addresses and ends with `Next: npm run wallets -- fund`. If you have done [The same app on Stellar Testnet](MORE-TO-TRY.md#the-same-app-on-stellar-testnet) in this clone, leave the line out. Without that file `demo:testnet` does not start. The keepsake does not need `npm run wallets -- fund`. Without it the start warns that the distribution account does not exist, and only gifts cannot be paid. |
| `npm run keepsake:testnet -- setup` (once per clone) | It says what it is going to send and asks you to type `testnet`. At the end it prints the address of your collection with links to Stellar Expert, the line `Next: npm run demo:testnet -- --events`, and where the keys are. It needs a clone made with git: in a downloaded archive, run `git init` in the folder once first, because without git's word that the keys are ignored no key is made or used. |
| `npm run demo:testnet -- --events` | It asks nothing. Besides the usual lines it prints `Save as NFT is on for this start`, the address of your collection, what is left of the setup's budget, and how many keepsakes this copy may still send. |
| Then [the same clicks as in the simulation](RUNNING.md#ticket-events-and-the-keepsake), in two browser windows | In the form for the event, set **Starts** to today, a few minutes ago. The form proposes tomorrow. Until the start **Event Mode** says **Scheduled** and its **Scan Ticket** cannot be pressed, and without a check-in there is no keepsake. Time is real here and cannot be moved. At the end the page shows the edition number, the collection and the transaction, with two links to Stellar Expert. |
| `npm run keepsake:testnet -- verify 1`, in another terminal, with your edition number in place of `1` | It asks nothing and sends nothing. It reads that keepsake from the ledger and prints its owner, its address text, and whether the picture in your clone is the one that the text names. The last line sums it up in one sentence. A number that was never issued is said to be so. |

**What it costs.** Test XLM, which the network's faucet gives away and which is worth nothing. The setup makes one request to the faucet and three transactions. After that, each saved keepsake is one transaction. The page's own test wallet also asks the public faucet for test money by itself, once when it is made in a browser and again later if its account is not there. The keepsake does not need that money, and by the code of the server and the contract the wallet needs no account on the ledger to receive it.

The setup's account gets a budget of 10 test XLM, which pays for two of the setup's transactions and for every keepsake of the collection. If you ask for nothing, a copy may send up to 5 keepsake transactions, and each may cost up to 65,000,000 stroops (6.5 test XLM). These are limits and not prices. A keepsake has two prices on Stellar Testnet. The contract's program is one entry on the ledger for every collection that is made from this repository, and a keepsake pays to keep it there for about 30 days whenever less than about 29 of them are left. Measured on 28 December 2026 and in the night that followed: the keepsake that paid for the program's 30 days cost 45,068,583 stroops (about 4.5 test XLM). A keepsake that found them paid cost 166,905 stroops (less than 0.02 test XLM) in the same collection, and 353,950 stroops (less than 0.04 test XLM) as the first one of a new collection nine hours later. On 29 December, 27 hours after the dear one, the first keepsake of a third collection cost 2,836,466 stroops (about 0.28 test XLM). So what your first keepsake costs depends on when anybody last saved one with this program, and not only on your own collection: a few hundredths of a test XLM soon after another, about 0.3 test XLM a day later, and, by an estimate from the first three of these figures, up to about 5.8 test XLM after weeks without one. The limit of 6.5 test XLM is there for that case. The app compares it with the highest fee that the transaction allows, which was about 15 percent above the charge in our mints, so it covers a charge of up to about 5.6 test XLM. The budget could never pay for five keepsakes at the dear price. Each start counts what is left of the budget, prints it, and lets no keepsake cost more than that; apart from that the limit for one keepsake is the same for the first and for the later ones. To set the limits lower or higher for one start, put `KEEPSAKE_MOST_MINTS` (how many) and `KEEPSAKE_MAX_FEE_STROOPS` (the most for each, in stroops) in front of the command, for example `KEEPSAKE_MOST_MINTS=2 npm run demo:testnet -- --events`. Think twice before you lower the second one: you cannot see beforehand which price a keepsake meets, a keepsake that may cost more than the limit is not sent, and that guest cannot try again.

**What becomes public, and stays.** Anyone can look up your collection, the wallet address that received each keepsake, and when. So anyone can connect that address with this collection, and with everything else the address did there. Nobody can delete it. No name, email address or ticket is written there. Stellar Testnet is reset from time to time, and everything on it is gone then, your collection and its keepsakes included.

**Where the throwaway keys are.** The setup makes them on this computer and does not print them. It prints these lines instead, with the place of your own clone where `/path/to/your/clone` stands here:

```text
The keys of this setup are in a folder inside this checkout: /path/to/your/clone/.rig/keepsake-testnet-keys
It holds the throwaway Stellar Testnet keys of this checkout's keepsake setup, with the record of that setup's transactions, and nothing else.
Git ignores that folder. Deleting it, or the whole clone, removes the keys for good.
This command removes nothing. When you are done with the keepsake, this line deletes the folder:
  rm -r -- '/path/to/your/clone/.rig/keepsake-testnet-keys'
```

Copy that last line from your own terminal, not from here. `npm run keepsake:testnet -- show` prints it again. If the path of your clone is one that the command cannot write safely for a shell, it gives no such line and tells you to delete the folder by hand. Without the keys nobody can add a keepsake to that collection. What is on the ledger stays.

**How to begin again.** Rename both folders by hand, for example with `.old` at the end: `.rig/keepsake-testnet-keys` and `.rig/keepsake-testnet`. Then run `npm run keepsake:testnet -- setup` again. That is a new collection with new keys, one more request to the faucet and three new transactions.

**What is not there.** No mainnet, no real funds and no wallet of your own: the keepsake goes to the throwaway test wallet that the page makes in the guest's browser. `--events` is refused together with a real wallet, real mail or a public address. The setup uploads only the contract program that `contracts/novapass-keepsake/build-record.json` records.

**Known limits.**

- Keep the guest's tab open until the page says that the keepsake was issued. The app looks for the outcome of a save only while that guest's page asks: when the keepsake is opened, then every four seconds for three minutes while the save is on the screen, then each time you press **Check again**. Nobody looks at any other time, also not after a restart of the app.
- If the save was closed or the page reloaded, press **View keepsake** again in the same tab, at once. If you closed the tab, open the invitation email again and press **Open my invitation**. The link works once. You can ask for a new one with **Email me a new link** only until the event ends or the host closes it. A save fails for good if the transaction reserved for it does not reach the ledger within about 90 seconds of preparation. That can also happen when the app is stopped just before it sends.
- One request for each guest, for ever. A guest whose save failed, or stays at `Saving is paused` because it would cost more than the limit, cannot try again. Offer the keepsake to another guest.
- The offer goes to one guest at a time. While the outcome of one save is not known, the next guest's save waits.
- By default a copy sends at most 5 keepsakes for one collection, over all starts together. `KEEPSAKE_MOST_MINTS=10 npm run demo:testnet -- --events` allows 10 in all, the ones already sent included, and 20 is the most. A save that you begin when none is left is not sent. Start the app again with a number above those already sent and open the keepsake once more: it may still go through. A save fails for good if the transaction reserved for it does not reach the ledger within about 90 seconds of preparation.
- `npm run rig:reset -- --yes --mode testnet` wipes the database that knows which keepsakes were issued. Once a keepsake was saved in it, do not use the collection after that, although the next start still says that Save as NFT is on: the app counts from number 1 again, and the contract refuses a number that was issued. Begin again as described above.
- A collection belongs to the one copy of the app that first ran with it. A copy with another `RIG_PORT_OFFSET` says so and starts without the keepsake.
- With a proxy set in your shell (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`), the setup and the start stop with a sentence that names it. Start them from a shell without it.
- Linux or WSL2. The demo itself has also started on a Mac ([what was tried](../README.md#how-to-run)), but this setup has not been tried there. In WSL2, keep the clone in the Linux file system (for example in your home folder) and not under `/mnt/c`: the folder of the keys has to be closed to other users, and a Windows drive normally does not keep that.
- Read a keepsake back within a few days. The ledger keeps the entry that names its owner for about a week. After that the entry is archived, not lost: somebody would have to pay to restore it, which nothing here does, and `verify` can stop because it cannot read the owner.
- Wallets and explorers show no picture. The address text on the ledger names a place on the internet that does not exist, together with the fingerprint (SHA-256) of the picture, and `verify` compares that with the picture in your clone.

[Every setting, every refusal and what to do about it](RUNNING.md#the-keepsake-on-stellar-testnet) is in the manual.
