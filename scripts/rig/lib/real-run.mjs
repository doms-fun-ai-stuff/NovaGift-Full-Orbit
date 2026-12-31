// The co-pilot's loop for npm run demo:real: polls the rig, prints each step as
// it really happens, keeps the evidence, and writes test-results/rig-real.json
// (public keys, hashes, ledgers, explorer links, times; never a secret, a mail
// body, a claim link or an email address).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './config.mjs';
import { EMPTY_SNAPSHOT, describe, explorerTx, finished, milestones, readSnapshot } from './copilot.mjs';
import { formatXlm } from './horizon.mjs';
import { publishEvidence, publishRequested } from './evidence.mjs';

export const EVIDENCE_FILE = join(ROOT, 'test-results', 'rig-real.json');
const xlm = (stroops) => formatXlm(BigInt(stroops));

async function ledgerOf(horizon, hash) {
  try {
    const res = await fetch(`${horizon}/transactions/${hash}`, { signal: AbortSignal.timeout(10_000) });
    return res.ok ? (await res.json()).ledger : null;
  } catch {
    return null;
  }
}

/**
 * Creates the co-pilot. tick() reads the rig once and prints what changed;
 * onMilestone lets the caller react (for example, play the guests after
 * activation). loadTotals(eventId) returns the server's own Funding view.
 */
export function createCopilot({ prisma, since, origin, horizon, readSignIns, loadTotals, say, onMilestone = async () => {} }) {
  let last = EMPTY_SNAPSHOT;
  let done = false;
  const record = { signIns: [], milestones: [], ledgers: {} };
  const stamp = () => new Date().toISOString();

  async function totalsLine(snapshot) {
    try {
      const f = await loadTotals(snapshot.event.id);
      return `Totals: funded ${xlm(f.fundedAtomic)}, paid ${xlm(f.paidAtomic)}, reserved ${xlm(f.reservedAtomic)}, available ${xlm(f.availableAtomic)}`;
    } catch (error) {
      return `Totals unavailable right now (${error.message})`;
    }
  }

  async function tick() {
    for (const account of readSignIns()) {
      record.signIns.push({ account, at: stamp() });
      say(`Host signed in with ${account}. Next: click the Volunteer Night demo shortcut, check the form and click Create Event.`);
    }
    const next = await readSnapshot(prisma, since);
    for (const m of milestones(last, next)) {
      record.milestones.push({ kind: m.kind, at: stamp() });
      say(describe(m, { origin }));
      if (m.kind === 'paid') record.ledgers[m.payout.txHash] = await ledgerOf(horizon, m.payout.txHash);
      if (m.kind === 'paid' || m.kind === 'activated') say(await totalsLine(next));
      await onMilestone(m, next);
    }
    if (!done && finished(next)) {
      done = true;
      say('All gifts are paid and confirmed. Press Ctrl-C to stop the rig and write test-results/rig-real.json.');
    }
    last = next;
  }

  async function writeEvidence({ distribution, ...runInfo }) {
    const { project, event, deposits, payouts } = last;
    let totals = null;
    if (event) {
      try {
        const f = await loadTotals(event.id);
        totals = { funded: xlm(f.fundedAtomic), paid: xlm(f.paidAtomic), reserved: xlm(f.reservedAtomic), available: xlm(f.availableAtomic) };
      } catch {
        totals = null;
      }
    }
    const evidence = {
      mode: 'testnet',
      run: 'real accounts (npm run demo:real)',
      startedAt: since.toISOString(),
      finishedAt: stamp(),
      ...runInfo,
      signIns: record.signIns,
      accounts: { host: project?.owner ?? null, distribution },
      event: project ? { name: project.name, budget: `${project.budget} XLM`, gifts: event.poolSize, perGift: xlm(event.amountAtomic), memo: event.memo, endAt: event.endAt } : null,
      milestones: record.milestones,
      deposits: deposits.map((d) => ({ amount: xlm(d.amountAtomic), source: d.source, memo: event.memo, hash: d.txHash, ledger: d.ledger, explorer: explorerTx(d.txHash) })),
      payouts: payouts.map((p) => ({
        kind: p.kind,
        destination: p.destination,
        amount: xlm(p.amountAtomic),
        status: p.status,
        hash: p.txHash,
        ledger: p.txHash ? record.ledgers[p.txHash] ?? null : null,
        explorer: p.txHash ? explorerTx(p.txHash) : null,
      })),
      totals,
    };
    mkdirSync(join(ROOT, 'test-results'), { recursive: true });
    writeFileSync(EVIDENCE_FILE, JSON.stringify(evidence, null, 2) + '\n');
    if (publishRequested()) publishEvidence('rig-real.json', evidence);
    return EVIDENCE_FILE;
  }

  return { tick, writeEvidence, snapshot: () => last };
}
