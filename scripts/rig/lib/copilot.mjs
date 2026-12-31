// The real-run co-pilot's eyes: reads the rig's own database (and the web log,
// for wallet sign-ins) and turns what really happened into one line each, with
// evidence a person can check on Stellar Expert. Snapshots are plain objects so
// the step detection (milestones) is a pure function with unit tests.
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { formatXlm } from './horizon.mjs';

export const explorerTx = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
const xlm = (stroops) => formatXlm(BigInt(stroops));

export const EMPTY_SNAPSHOT = Object.freeze({ project: null, event: null, deposits: [], tickets: [], passes: [], payouts: [] });

function payoutStatus(job) {
  if (job.confirmedAt) return 'confirmed';
  if (job.failedAt) return 'failed';
  return job.txHash ? 'submitted' : 'queued';
}

/** Shapes the database rows into the snapshot milestones() compares. */
export function toSnapshot(project, payoutJobs) {
  const event = project.qrEvent;
  const codeById = new Map(event.codes.map((c) => [c.id, c.code]));
  return {
    project: { id: project.id, name: project.name, owner: project.ownerWallet, status: project.status, budget: String(project.budget) },
    event: {
      id: event.id,
      endAt: event.endAt.toISOString(),
      poolSize: event.poolSize,
      amountAtomic: String(event.amountAtomic),
      memo: event.depositMemo,
      fundedAtomic: String(event.fundedAtomic),
    },
    deposits: event.deposits.map((d) => ({ txHash: d.txHash, amountAtomic: String(d.amountAtomic), ledger: d.ledger, source: d.source })),
    tickets: event.codes.map((c) => ({ code: c.code, status: c.status })),
    passes: project.claimPasses.map((p) => ({
      id: p.id,
      status: p.status,
      ticket: p.qrCodeId ? codeById.get(p.qrCodeId) ?? null : null,
      reminders: p.tokens.filter((t) => t.purpose.startsWith('REMINDER')).length,
      wallet: p.walletAddress,
    })),
    payouts: payoutJobs.map((job) => ({
      id: job.id,
      kind: job.payload.sponsorType === 'QR_EVENT' ? 'ticket' : 'pass',
      destination: job.payload.recipient,
      amountAtomic: String(job.payload.amountAtomic ?? '0'),
      status: payoutStatus(job),
      txHash: job.txHash,
    })),
  };
}

/** The newest QR event created since `since`, as a snapshot (EMPTY_SNAPSHOT until there is one). */
export async function readSnapshot(prisma, since) {
  const project = await prisma.project.findFirst({
    where: { createdAt: { gte: since }, qrEvent: { isNot: null } },
    orderBy: { createdAt: 'desc' },
    include: {
      qrEvent: { include: { deposits: { orderBy: { createdAt: 'asc' } }, codes: { orderBy: { id: 'asc' } } } },
      claimPasses: { include: { tokens: true }, orderBy: { issuedAt: 'asc' } },
    },
  });
  if (!project) return EMPTY_SNAPSHOT;
  const payouts = await prisma.outbox.findMany({
    where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: project.id } },
    orderBy: { createdAt: 'asc' },
  });
  return toSnapshot(project, payouts);
}

/** What happened between two snapshots, in the order a person would see it. */
export function milestones(prev, next) {
  if (!next.project) return [];
  const base = prev.project?.id === next.project.id ? prev : EMPTY_SNAPSHOT;
  const found = [];
  if (!base.project) found.push({ kind: 'event-created', snapshot: next });
  for (const deposit of next.deposits) {
    if (!base.deposits.some((d) => d.txHash === deposit.txHash)) found.push({ kind: 'deposit', deposit, snapshot: next });
  }
  if (next.project.status === 'ACTIVE' && base.project?.status !== 'ACTIVE') found.push({ kind: 'activated', snapshot: next });
  for (const pass of next.passes) {
    const before = base.passes.find((p) => p.id === pass.id);
    if (!before) found.push({ kind: 'spot-saved', pass });
    if (pass.reminders > (before?.reminders ?? 0)) found.push({ kind: 'reminder', pass });
  }
  for (const payout of next.payouts) {
    const before = base.payouts.find((p) => p.id === payout.id);
    if (!before) found.push({ kind: 'claimed', payout });
    if (payout.status !== before?.status && (payout.status === 'confirmed' || payout.status === 'failed')) found.push({ kind: payout.status === 'confirmed' ? 'paid' : 'payout-failed', payout });
  }
  for (const pass of next.passes) {
    const before = base.passes.find((p) => p.id === pass.id);
    if (pass.status === 'REDEEMED' && before?.status !== 'REDEEMED') found.push({ kind: 'redeemed', pass });
  }
  return found;
}

/** True once every gift is paid and confirmed: nothing left for the co-pilot to watch. */
export function finished(snapshot) {
  const { event, payouts } = snapshot;
  return Boolean(event) && payouts.length === event.poolSize && payouts.every((p) => p.status === 'confirmed');
}

const ticketUrl = (origin, code) => `${origin}/qr-claim?code=${code}`;
const shortfall = (s) => BigInt(s.event.amountAtomic) * BigInt(s.event.poolSize) - BigInt(s.event.fundedAtomic);

/** One line (or a few) of plain English per milestone, with the evidence. */
export function describe(m, { origin }) {
  switch (m.kind) {
    case 'event-created': {
      const { project, event } = m.snapshot;
      return `Event created: "${project.name}", budget ${project.budget} XLM (${event.poolSize} gifts of ${xlm(event.amountAtomic)}), ends ${event.endAt}. Next: click Fund with wallet and approve the ${xlm(shortfall(m.snapshot))} payment.`;
    }
    case 'deposit': {
      const due = shortfall(m.snapshot);
      const next = due > 0n ? `Still due: ${xlm(due)}.` : 'Fully funded. Next: click Activate event.';
      return `Deposit verified: ${xlm(m.deposit.amountAtomic)} with memo ${m.snapshot.event.memo}, ledger ${m.deposit.ledger}, tx ${m.deposit.txHash}\n    ${explorerTx(m.deposit.txHash)}\n    ${next}`;
    }
    case 'activated':
      return [`Event activated: guests can claim now.`, ...m.snapshot.tickets.map((t, i) => `    Ticket ${i + 1}: ${ticketUrl(origin, t.code)}`)].join('\n');
    case 'claimed':
      return `A guest claimed ${m.payout.kind === 'ticket' ? 'a ticket' : 'with their Claim Pass'}: ${xlm(m.payout.amountAtomic)} queued for ${m.payout.destination}.`;
    case 'paid':
      return `Payout confirmed: ${xlm(m.payout.amountAtomic)} to ${m.payout.destination}, tx ${m.payout.txHash}\n    ${explorerTx(m.payout.txHash)}`;
    case 'payout-failed':
      return `Payout FAILED for ${m.payout.destination}; the host can see it in Studio and retry. It will not be paid twice.`;
    case 'spot-saved':
      return `Save My Spot: ticket ${m.pass.ticket ?? '?'} is held for the guest; their Claim Pass email is on its way.`;
    case 'reminder':
      return `Reminder sent for ticket ${m.pass.ticket ?? '?'}: the event has ended and the guest can claim from the email.`;
    case 'redeemed':
      return `Claim Pass redeemed to ${m.pass.wallet}.`;
    default:
      return m.kind;
  }
}

/** Follows a log file from its current end and returns accounts named in "[rig] signed in G..." lines. */
export function signInWatcher(path) {
  let offset = statSafe(path);
  return () => {
    const size = statSafe(path);
    if (size <= offset) return [];
    const buffer = Buffer.alloc(size - offset);
    const fd = openSync(path, 'r');
    try {
      readSync(fd, buffer, 0, buffer.length, offset);
    } finally {
      closeSync(fd);
    }
    offset = size;
    return [...buffer.toString('utf8').matchAll(/\[rig\] signed in (G[A-Z2-7]{55})/g)].map((match) => match[1]);
  };
}

function statSafe(path) {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}
