// Adapter: the judged journeys' evidence files (what npm run demo:verify:testnet
// writes to test-results/rig-testnet.json, rig-testnet-standard.json and
// rig-testnet-front-door.json; the committed copies in docs/evidence/ have the
// same shape) read as one rehearsal run-evidence record, so the audit checks
// them like any other run. The journeys write these files in Testnet mode only.
//
// What each part becomes:
//   deposits[]       gift-funding, with its memo (the event it funds)
//   refusedDeposit   gift-funding for the other event its memo names (Volunteer
//                    Night refuses it; Other Night is funded by it)
//   payouts[], payout   gift-payout, one gift each (ticket, pass, Standard gift,
//                    front-door gift; a create_account payout creates the guest)
//   usdcPayout       gift-payout as a path payment: exactly the gift's XLM sent,
//                    at least minimumPromised of USDC delivered
//   refund           refund (the unspent part of an expired Standard gift)
// Every entry is "confirmed" (the journey saw it on the ledger); fees are not in
// these files, so the audit takes them from the ledger.
import { toStroops } from '../../rig/lib/horizon.mjs';

/** "3 XLM", "6.6422951 USDC", "1e-7 XLM" (as Number() prints tiny amounts) -> stroops. */
export function amountTextToStroops(text) {
  const match = /^([0-9.eE+-]+) (XLM|USDC)$/.exec(String(text ?? '').trim());
  if (!match) throw new Error(`not an amount: ${text}`);
  const value = /e/i.test(match[1]) ? Number(match[1]).toFixed(7) : match[1];
  return toStroops(value);
}

export const isRunEvidence = (record) => record?.kind === 'novagift-rehearsal-run';
export const isJourneyEvidence = (record) => !isRunEvidence(record) && Boolean(record?.accounts) && Array.isArray(record?.deposits) && Boolean(record?.payouts || record?.payout);

/** Converts one journey evidence file (already parsed) into a run-evidence record. */
export function adaptJourneyEvidence(record, name = 'journey') {
  if (!isJourneyEvidence(record)) throw new Error(`${name} is not a judged-journey evidence file`);
  const journey = record.journey ?? 'volunteer-night';
  const transactions = [];
  const gifts = [];
  const usdcAssets = [];
  const entry = (item, kind, extra = {}) => {
    const out = {
      label: `${journey}: ${item.label}`,
      kind,
      hash: item.hash,
      ledger: item.ledger,
      source: item.source,
      destination: item.destination,
      operation: item.operation,
      asset: 'native',
      amountStroops: amountTextToStroops(item.amount ?? item.sent).toString(),
      status: 'confirmed',
      ...extra,
    };
    if ('memo' in item) out.memo = item.memo;
    transactions.push(out);
    return out;
  };
  for (const deposit of record.deposits) entry(deposit, 'gift-funding');
  if (record.refusedDeposit) entry(record.refusedDeposit, 'gift-funding', { note: 'refused for this event; it funds the event its memo names' });
  for (const payout of [...(record.payouts ?? []), ...(record.payout ? [record.payout] : [])]) {
    const giftId = `${journey}:${payout.label}`;
    const out = entry(payout, 'gift-payout', { giftId });
    gifts.push({ id: giftId, amountStroops: out.amountStroops, recipient: out.destination });
  }
  if (record.usdcPayout) {
    const u = record.usdcPayout;
    const asset = `USDC:${u.usdcIssuer}`;
    usdcAssets.push(asset);
    const giftId = `${journey}:${u.label}`;
    const out = entry(u, 'gift-payout', {
      giftId,
      asset,
      destMinStroops: amountTextToStroops(u.minimumPromised).toString(),
      ...(u.delivered ? { deliveredStroops: amountTextToStroops(u.delivered).toString() } : {}),
    });
    gifts.push({ id: giftId, amountStroops: out.amountStroops, recipient: out.destination });
  }
  if (record.refund) entry(record.refund, 'refund');

  const accounts = { ...record.accounts };
  if (record.usdcPayout && !Object.values(accounts).includes(record.usdcPayout.destination)) accounts.usdcGuest = record.usdcPayout.destination;
  return {
    version: 1,
    kind: 'novagift-rehearsal-run',
    adaptedFrom: name,
    runId: `${journey}-${record.startedAt ?? 'unknown'}`,
    label: `judged journey: ${journey}`,
    // Bare roles in this file ("guestB") are this journey's: lib/account-labels.mjs labels them "${journey}.guestB".
    scope: journey,
    mode: record.mode,
    networkPassphrase: record.network,
    horizonUrl: record.horizon,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    accounts,
    transactions,
    gifts,
    usdcAssets,
    ...(record.notRun ? { notRun: record.notRun } : {}),
  };
}
