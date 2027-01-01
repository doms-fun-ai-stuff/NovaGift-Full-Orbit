# Opening an event and saving a spot, before 14 December 2026 and now

“Now” here means the server's rules. On 1 January 2027 we added Welcome, a personal Home page and a header with tabs and a menu, and changed the look of Create, Gift Studio, Studio projects, the host's event pages, Contacts, Activity and the guest's ticket and Clover Passes. The server's rules below did not change with it.

The Testnet example below is from the version of the evening of 29 December in Toronto. The version with the new look [ran on Stellar Testnet on 1 January 2027](evidence/TESTNET-RUNS-2027-01-01.md), with automated browsers. It has not met a real wallet extension, real email, a public server or Safari. Compared with `7493070e`, git shows no change in this version under `server/`, `prisma/`, `contracts/` and `docker/`, in `package.json` and `package-lock.json`, or in the three claim pages themselves (`BoundGiftPage.tsx`, `ClaimPassPage.tsx` and `QrClaimPage.tsx` in `src/pages/`), but the link **Create a gift of your own** under their receipts now leads to `/create`.

Guests can collect only after an event has been activated. These are the lines of the server that decide it, copied word for word from `server/src/routes/qr.ts`, only moved to the left edge.

**Before**, on 24 February 2026, the last commit before the hackathon (`41a2a5a9`). The route had asked three things: is there such a project, is it yours (or are you an administrator), is it a QR event. Then:

```ts
// Idempotent: if already ACTIVE, return current project
if (project.status === 'ACTIVE') {
  res.json({ project: serializeProject(project) });
  return;
}

// Update status to ACTIVE
const updated = await prisma.project.update({
  where: { id: projectId },
  data: { status: 'ACTIVE' },
  include: { qrEvent: true },
});

res.json({ project: serializeProject(updated) });
```

Nothing here asks whether the event has been paid for. A guest's claim asked about the ticket, the time, the wallet and, where guests share a pool, the gifts left, but not whether the event had been paid for. Then it put a payout into the queue. The word "deposit" does not occur in that file, and by our own search nowhere else in the server code of that commit.

[The whole file as it was that day](before-2026-12-14/qr.ts.txt), 2,031 lines, is kept beside this page. Lines 936 to 982 open an event, and lines 585 to 807 are a guest's claim. `git hash-object docs/before-2026-12-14/qr.ts.txt` prints `04ca88583855278087474425928fc5ae71f02cda`, the number under which git holds it in our working repository.

**Now**, since 19 December 2026 (`3c2253da`), these lines stand before the status is set:

```ts
// Read funding (including the network float) before the conditional write.
const funding = await loadFunding(prisma, project.qrEvent.id);
if (!funding.isFullyFunded) {
  res.status(409).json({
    error: 'funding_required',
    message: `Deposit ${fromAtomic(BigInt(funding.shortfallAtomic))} XLM more to activate this event`,
    funding,
  });
  return;
}
```

| The host has sent | What happens | Seen in the test |
| --- | --- | --- |
| Nothing | **Activate event** is locked, and the server refuses | [lines 153 to 158](../tests/rig/volunteer-night.spec.ts#L153-L158), and [45 to 50](../tests/rig/volunteer-night.spec.ts#L45-L50) for the two refusals |
| 2 of the 6 XLM | **Partially funded**, still refused | [lines 165 to 171](../tests/rig/volunteer-night.spec.ts#L165-L171) |
| 4 XLM with another event's memo | Refused here (`deposit_memo_mismatch`). It counts for that other event, and never for two (`deposit_already_used`) | [lines 173 to 187](../tests/rig/volunteer-night.spec.ts#L173-L187) |
| The missing 4 XLM with the right memo | The event shows **Funded**. The host can now choose **Activate event**. | [lines 189 to 195](../tests/rig/volunteer-night.spec.ts#L189-L195) |

This is the first step of Volunteer Night, which `npm run demo:verify` plays in a real browser.

**What counts as a deposit.** The server reads the signed transaction itself and not only the ledger's summary: it succeeded, on this network, one payment, from the host's own wallet, to the app's account, in XLM, with this event's memo. It is recorded once, under a lock ([funding.ts](../server/src/lib/funding.ts), `verifyDeposit` and `recordDeposit`).

## A saved spot, then and now

**Before**, in the same file of 24 February ([lines 171 to 174](before-2026-12-14/qr.ts.txt#L171-L174) and [1050 to 1075](before-2026-12-14/qr.ts.txt#L1050-L1075)): Save My Spot asked for the event and an email address. It counted one gift of the pool as taken. It was not tied to a ticket, and nothing asked whether the money was there.

**Now** the request names a ticket. In one database transaction the spot takes that ticket, so nobody else can claim with it, and the checked deposit has to cover the gift ([funding.ts](../server/src/lib/funding.ts), `holdCapacity`). Taking back the rest leaves that money where it is (`reserveRefund`) until the guest collects, the host releases the spot or its time runs out. [refunds.spec.ts](../tests/rig/usdc/refunds.spec.ts) plays it at 9 XLM on the simulation: one gift is paid, one spot is held, the host takes back exactly 3 XLM, and then the guest collects.

On 30 December 2026 in UTC, the evening of 29 December in Toronto, the same order was played on Stellar Testnet: [the host paid 9 XLM](https://stellar.expert/explorer/testnet/tx/380b5b15ab953a8a1dc72832047967ed426fb1d142204f0cb0d75a285c2c0d7f) for an event of three gifts, [the first guest collected 3 XLM](https://stellar.expert/explorer/testnet/tx/ae4ee4d813748a27152316a93a7a3b25cfb0fe07a192131d222e6e3ce2bcf6d9), a second guest saved a spot, the event ended, [the host took back 3 XLM](https://stellar.expert/explorer/testnet/tx/ca4859e2b22680434a01d51a2dc9658722991c911572de81b0730dc17b7aaadc), and then [the guest with the saved spot collected 3 XLM](https://stellar.expert/explorer/testnet/tx/9e57523de3a6bdd3c24f82c7a0370d0aadf5362b47ff4994ea04e3c14f19bc2a). The ledger shows these four payments and their order. That a saved spot with 3 XLM was still held between the last two of them is what the app's page said at that moment ([the run](evidence/TESTNET-RUNS-2026-12-30.md)).

The old file comes from our working repository, which is private. That it was the file of that day is our word. [The list of commits since 14 December](hackathon-commits.md) shows what came after it.
