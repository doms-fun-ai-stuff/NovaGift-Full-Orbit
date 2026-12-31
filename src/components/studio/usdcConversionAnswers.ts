/**
 * What the server's answers mean for the USDC route of the funding card, and the ways in which one of its presses ends. It asks
 * nobody anything and remembers nothing. For useUsdcConversion.ts.
 */
import { ApiError } from '@/lib/api/errors';
import { CONVERSION_MESSAGES, readConversion, refusalReason, type ConversionAttempt, type FundingConversion } from '@/api/conversion.api';
import { timeLimitOf, type Funding, type ReconcileResult } from '@/api/funding.api';
import { errorCode } from '@/api/http';
import { localRouteAddress, type LocalRoute } from '@/services/usdcConversion';
import { longPast, pastByServer } from './useEventDeposit';
import type { InTheWay } from './usdcConversionTypes';

/** What is still due, as the panel's Amount due row shows it. */
export const dueOf = (funding: Funding | null | undefined): string => funding?.deposit?.amountDueAtomic ?? funding?.shortfallAtomic ?? '0';

/** The payment reserved for this event, as the server describes it (a look, or a refusal). null: not described, a conversion, or so long over that support has to settle it, which the deposit hook says. */
export const paymentNamed = (held: Partial<NonNullable<ReconcileResult['attempt']>> | null | undefined, serverTime: number | null): InTheWay | null => {
  const until = timeLimitOf(held?.validUntil);
  if (!held || held.kind === 'CONVERSION' || until === null || !/^\d+$/.test(held.amountAtomic ?? '') || longPast(until, serverTime)) return null;
  return { event: 'this', amountAtomic: held.amountAtomic as string, validUntil: new Date(until).toISOString(), over: held.pastLimit === true || pastByServer(held.validUntil, serverTime) };
};

/** The sign-in ended, or was replaced by another one, while the server was asked to confirm: its answer was for one that is over. */
export class SignInReplacedError extends Error {}

/** The server's refusal says that the event has ended (its own word, or the funding answer's). */
export const saysEnded = (error: unknown): boolean => errorCode(error) === 'not_eligible' && ['event_ended', 'project_closed'].includes(refusalReason(error) ?? '');

/** Why a press may not go on (stopNow), found before the wallet was asked. */
export type Stop = 'left' | 'closed' | 'elsewhere' | 'covered';
export class StoppedError extends Error {
  constructor(readonly why: Stop) {
    super();
  }
}

/** A look at a conversion was answered with another attempt, another transaction or none: it settles nothing about this one. */
export class OtherAnswerError extends Error {
  constructor() {
    super("NovaGift's answer was not about this conversion, so it is still being checked. Press Check again in a moment.");
    this.name = 'OtherAnswerError';
  }
}

/** The first preparation was asked for and not answered in a way that says whether anything was prepared: the server is asked about that conversion. */
export class PreparationUnknownError extends Error {}
/**
 * Not a refusal that rules a reservation out: no answer, one that cannot be read, a failure without a reason of its own,
 * quote_expired (the server says it also when the quote ran out as it was reserved), or a settlement of something else.
 */
export const saysNothing = (error: unknown): boolean =>
  error instanceof ApiError
    ? error.isNetworkError === true || ((error.status ?? 0) >= 500 && !CONVERSION_MESSAGES[error.code ?? '']) || ['quote_expired', 'conversion_settled'].includes(error.code ?? '')
    : !(error instanceof StoppedError || error instanceof AlreadyShown);

/** The error was already put on screen by the code that threw it: fail adds nothing. */
export class AlreadyShown extends Error {}

/** What the funding answer says about where a conversion may happen. */
export const routeOf = (conversion: FundingConversion): LocalRoute => ({ simulated: conversion.simulated, submitTo: conversion.network.horizonUrl });
export const isLocalRoute = (route: LocalRoute): boolean => {
  try {
    localRouteAddress(route);
    return true;
  } catch {
    return false;
  }
};

/** Converting again names the converted attempt that is set aside, by its id, and nothing else does. */
export const acknowledgement = (aside: ConversionAttempt | null) => (aside === null ? {} : { acknowledgeConversionId: aside.id });

/** Whose conversion block this is. One of another owner, on this event's own answer, is not read as this owner's. */
export function conversionOf(funding: Funding | null, ownerWallet: string | null | undefined): ReturnType<typeof readConversion> {
  const read = readConversion(funding);
  return read.conversion && ownerWallet && read.conversion.ownerWallet !== ownerWallet ? { conversion: null, unreadable: true } : read;
}

/** What the card shows of the event: when the server made it (on its business clock), the conversion in it, and its place in the order of all that came. */
export type Shown = { order: number; madeMs: number | null; attemptId: string | null; state: ConversionAttempt['state'] | null; inTheWay: boolean };
export const shownOf = (funding: Funding | null): Omit<Shown, 'order'> => {
  const { conversion } = readConversion(funding);
  const madeMs = conversion ? Date.parse(conversion.serverNow) : NaN;
  return { madeMs: Number.isFinite(madeMs) ? madeMs : null, attemptId: conversion?.attempt?.id ?? null, state: conversion?.attempt?.state ?? null, inTheWay: conversion?.reason === 'unresolved_attempt' && !conversion.attempt };
};
/** A request as it left: its place in that order, when (steady clock), after how many presses, and with which key. */
export type Asked = { order: number; at: number; press: number; key: string | undefined };
/**
 * The funding was made before what the card shows. Nothing asked for after the card's own is; of two that were on their
 * way together the server's clock decides, and where it does not say, the order in which they were asked for.
 */
export const madeBefore = (asked: Asked, fresh: Funding, shown: Shown): boolean => {
  if (asked.order > shown.order) return false;
  const { madeMs } = shownOf(fresh);
  return madeMs === null || shown.madeMs === null || madeMs === shown.madeMs ? true : madeMs < shown.madeMs;
};

/** A conversion as a look is asked about it: its id, and the hash the server reserved for it (null while none is known). */
export type Held = { id: string; txHash: string | null };
