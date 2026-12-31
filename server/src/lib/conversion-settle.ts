/**
 * What the deposit reservation does to a conversion (funding a Studio event from USDC): the writes that
 * keep a StudioConversion in step with its rows of EventDepositAttempt.
 *
 * A released conversion is a row of kind CONVERSION. The reservation finds, proves and expires it
 * exactly as it does a deposit (deposit-attempt.ts); what differs is here:
 *   settleConversion    its transaction is on the ledger: CONVERTED or FAILED, row and conversion together
 *   expireConversion    its transaction is proven never to land: the conversion is EXPIRED with its row
 *   completeConversion  the deposit that funds from it was verified (the trigger does this; a fallback)
 *   linkDeposit         a new deposit of the project funds from its CONVERTED conversion, if there is one
 *   cancelLiveQuotes    a released deposit ends the project's unsigned quote
 *   deleteUnissued      a draft is deleted: its quotes that never moved anything go with it
 *
 * A conversion never credits a project: this file has no way to record a deposit and must never get
 * one. It imports neither deposit-attempt.ts nor studio-conversion.ts (both import it).
 */
import type { EventDepositAttempt, PrismaClient } from '@prisma/client';
import { HorizonUnavailableError, type Db } from './funding.js';
import type { HorizonReader, LedgerTransaction } from './deposit-history.js';
import { ConversionUnverifiable, decodeConversion } from './studio-conversion-ledger.js';

export { ConversionUnverifiable };

/**
 * Settles a conversion whose transaction is on the ledger, in one database transaction: its row
 * becomes VERIFIED or FAILED and the conversion CONVERTED or FAILED, with what the ledger says (the
 * fee charged; the USDC actually spent, read from the transaction's one operation). Nothing is settled
 * when the answer could not be read (HorizonUnavailableError: ask again), nor when it was read and is
 * not this conversion (ConversionUnverifiable: asking again will not change it).
 */
export async function settleConversion(
  db: PrismaClient,
  horizon: HorizonReader,
  attempt: EventDepositAttempt,
  transaction: LedgerTransaction
): Promise<void> {
  if (attempt.kind !== 'CONVERSION' || !attempt.conversionId) throw new ConversionUnverifiable();
  const conversion = await db.studioConversion.findUnique({ where: { id: attempt.conversionId } });
  // The row and its conversion agree; decodeConversion then holds the transaction against the conversion's own terms.
  if (!conversion || conversion.eventId !== attempt.eventId || conversion.ownerWallet !== attempt.ownerWallet || conversion.network !== attempt.network) {
    throw new ConversionUnverifiable();
  }
  let operations: unknown | null = null;
  if (transaction.record.successful) {
    // What was actually spent is not in the result: it is in the transaction's one operation.
    if (!horizon.transactionOperations) throw new HorizonUnavailableError();
    operations = await horizon.transactionOperations(transaction.record.hash);
    // The record is there and its operations are not (yet): an instance that is behind.
    if (operations === null) throw new HorizonUnavailableError();
  }
  const outcome = decodeConversion(transaction, operations, {
    txHash: attempt.txHash,
    ownerWallet: conversion.ownerWallet,
    issuer: conversion.issuer,
    destAtomic: conversion.destAtomic,
    sendMaxAtomic: conversion.sendMaxAtomic,
    networkFeeAtomic: conversion.networkFeeAtomic,
    network: conversion.network,
  });
  const resolvedAt = new Date();
  const converted = outcome.state === 'CONVERTED';
  // A conversion that is on the ledger and successful is CONVERTED even if it had been called over
  // meanwhile (as a deposit is VERIFIED); a failure settles only what is still PREPARED.
  const from = converted ? (['PREPARED', 'EXPIRED'] as const) : (['PREPARED'] as const);
  await db.$transaction(async (tx) => {
    await tx.eventDepositAttempt.updateMany({
      where: { id: attempt.id, kind: 'CONVERSION', state: { in: [...from] } },
      data: {
        state: converted ? 'VERIFIED' : 'FAILED',
        resolvedAt,
        ledger: outcome.ledger,
        feeChargedAtomic: outcome.feeChargedAtomic,
        resultCode: converted ? null : outcome.failureCode,
      },
    });
    await tx.studioConversion.updateMany({
      where: { id: conversion.id, state: { in: [...from] } },
      data: converted
        ? { state: 'CONVERTED', resolvedAt, ledger: outcome.ledger, feeChargedAtomic: outcome.feeChargedAtomic, actualSourceAtomic: outcome.actualSourceAtomic }
        : { state: 'FAILED', resolvedAt, ledger: outcome.ledger, feeChargedAtomic: outcome.feeChargedAtomic, failureCode: outcome.failureCode },
    });
  });
}

/** The conversion of a row that the reservation's proof has just called over: EXPIRED with it. */
export async function expireConversion(db: Db, attempt: EventDepositAttempt): Promise<void> {
  if (attempt.kind !== 'CONVERSION' || !attempt.conversionId) return;
  await db.studioConversion.updateMany({
    where: { id: attempt.conversionId, state: 'PREPARED' },
    data: { state: 'EXPIRED', resolvedAt: new Date() },
  });
}

/**
 * The conversion a verified deposit funded from becomes COMPLETE. The trigger on "EventDeposit" does
 * this in the recording transaction; this is the reservation's fallback for a deposit row that was
 * written before the trigger could see its reservation. Like the trigger, it completes only a conversion
 * of the deposit's own event and owner, whatever the link says.
 */
export async function completeConversion(db: Db, attempt: EventDepositAttempt): Promise<void> {
  if (attempt.kind !== 'DEPOSIT' || !attempt.conversionId) return;
  await db.studioConversion.updateMany({
    where: { id: attempt.conversionId, state: 'CONVERTED', eventId: attempt.eventId, ownerWallet: attempt.ownerWallet },
    data: { state: 'COMPLETE', resolvedAt: new Date() },
  });
}

/**
 * Inside the reserving transaction of a deposit: the project's latest CONVERTED conversion of this
 * wallet, when there is one, is what the deposit funds from (route USDC); otherwise it is a plain
 * XLM deposit.
 */
export async function linkDeposit(tx: Db, eventId: string, ownerWallet: string): Promise<{ route: 'XLM' | 'USDC'; conversionId: string | null }> {
  const converted = await tx.studioConversion.findFirst({
    where: { eventId, ownerWallet, state: 'CONVERTED' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });
  return converted ? { route: 'USDC', conversionId: converted.id } : { route: 'XLM', conversionId: null };
}

/** Inside the reserving transaction of a deposit: the project's unsigned quote is over. */
export async function cancelLiveQuotes(tx: Db, eventId: string): Promise<void> {
  await tx.studioConversion.updateMany({ where: { eventId, state: 'QUOTED' }, data: { state: 'EXPIRED', resolvedAt: new Date() } });
}

/**
 * Inside the deleting transaction of a draft, after its EXPIRED reservations were removed: the quote
 * replies and the conversions that never moved anything (never prepared, or prepared and proven
 * over). Any other conversion has a VERIFIED or FAILED row, which has already refused the delete; one
 * that slipped through keeps the draft by its foreign key.
 */
export async function deleteUnissued(tx: Db, eventId: string): Promise<void> {
  await tx.studioQuoteReply.deleteMany({ where: { eventId } });
  await tx.studioConversion.deleteMany({ where: { eventId, state: { in: ['QUOTED', 'EXPIRED'] } } });
}
