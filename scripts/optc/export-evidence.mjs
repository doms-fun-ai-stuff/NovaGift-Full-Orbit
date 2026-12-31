#!/usr/bin/env node
// RIG_PORT_OFFSET=... node scripts/optc/export-evidence.mjs RUN [--open ID | --declined ID | --active ID | --close ID | --after ID]
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { writePrivateFile } from '../rig/lib/private-file.mjs';
import {
  check,
  cli,
  digest,
  localFile,
  options,
  parse,
  readJson,
  reasonOf,
  safeText,
} from './common.mjs';
import {
  boundary,
  checkNothingLater,
  observeLedger,
  onlyEmptyLedgers,
  validateFixture,
} from './ledger.mjs';
import { normalize } from './observations.mjs';
import { conversionRow, depositRows } from './preparations.mjs';
import { withRig } from './rig.mjs';

// Coverage and safe directory names only. No amounts, trace templates,
// routes, verdicts or other per-case expectations enter the exporter.
const ids = (
  'direct maya partial swap-restart deposit-restart leave decline stale no-route wrong-issuer ' +
  'fee-floor wallet-switch over-cap repeat hold return expire crowd wallet-only already-funded'
).split(' ');
const blockerCodes = new Set([
  'setup',
  'runner-interrupted',
  'missing-feature',
  'pending',
  'unavailable',
  'journey-failed',
]);
const json = (value) => JSON.stringify(value, null, 2) + '\n';
const present = (dir, file) => existsSync(join(dir, file));
const optional = (dir, file) => (present(dir, file) ? readJson(dir, file) : undefined);
const create = (dir, name, data) =>
  writeFileSync(join(dir, name), json(data), { mode: 0o600, flag: 'wx' });

function loadCase(dir, ctx) {
  const f = readJson(dir, 'fixture.json');
  validateFixture(f, ctx);
  return f;
}

function milestones(dir) {
  const lines = readFileSync(localFile(dir, 'milestones.jsonl'), 'utf8').trim();
  check(lines, 'missing milestones');
  return lines.split(/\r?\n/).map((line) => JSON.parse(line));
}

export function captureOpening(f, snap) {
  const observed = boundary(f, snap);
  if (snap.event) {
    check(
      Object.values(f.tickets ?? {}).every((id) => snap.event.codes.some((c) => c.id === id)),
      'unknown internal ticket id at opening'
    );
    check(
      observed.status === 'DRAFT' &&
        !snap.jobs.length &&
        !snap.event.conversions.length &&
        !snap.event.depositAttempts.length &&
        !snap.event.quoteReplies?.length &&
        !observed.passes.length &&
        !snap.event.codes.some((c) => c.status === 'USED'),
      'expected a fresh draft after setup'
    );
  }
  if (f.opening) {
    const o = f.opening;
    check(
      onlyEmptyLedgers(snap.state, o.ledger) &&
        parse(o.host.xlm) === parse(observed.host.xlm) &&
        parse(o.host.usdc) === parse(observed.host.usdc) &&
        parse(o.distribution.xlm) === parse(observed.distribution.xlm),
      'runner opening disagrees with ledger'
    );
    check(!o.at, 'case already opened');
  }
  return { ...f, opening: observed };
}

// Ticket IDs may first become available after activation. Account identities,
// event identity, build and opening are fixed at the beginning of the run.
function identity(f) {
  const { case: id, identities, projectId, eventId, memo, build, rigOffset, opening } = f;
  return digest({ id, identities, projectId, eventId, memo, build, rigOffset, opening });
}

export function checkpoint(f, snap) {
  const { ledger, status, at, offsetMs, passes } = boundary(f, snap);
  check(
    status === 'ACTIVE' &&
      f.opening.status === 'DRAFT' &&
      ledger >= f.opening.ledger &&
      snap.event.fundedAtomic - snap.event.refundedAtomic >=
        BigInt(snap.event.poolSize) * snap.event.amountAtomic,
    'activation not confirmed by database'
  );
  for (const pass of passes) {
    check(
      pass.status === 'ISSUED' &&
        Object.values(f.tickets ?? {}).includes(pass.qrCodeId) &&
        snap.event.codes.some((c) => c.id === pass.qrCodeId && c.status === 'RESERVED'),
      'saved pass has no reserved fixture ticket'
    );
  }
  return { identity: identity(f), ledger, status, at, offsetMs, passes };
}

// A prompt can be retried with the very same body before expiry. Capture
// the unused identity and a stable ledger boundary before that retry.
export function declineCheckpoint(f, trace, snap, ctx) {
  const name = trace.at(-1)?.name;
  check(
    ['declined-swap', 'declined-deposit'].includes(name),
    'expected a decline as the last milestone'
  );
  const { row, closing } = caseResult(f, trace, snap, ctx, { browser: null }); // the pages are still being played
  const swap = name === 'declined-swap';
  const pending = snap.event.conversions.find((a) =>
    swap
      ? a.state === 'PREPARED'
      : a.state === 'CONVERTED' && 'tx-' + conversionRow(a)?.txHash === row.swapAttempts.at(-1)?.tx
  );
  // The approval that was declined: the conversion's own row, or the deposit released to fund from it.
  const conversionHash = pending && conversionRow(pending)?.txHash;
  const txHash = swap
    ? conversionHash
    : pending && depositRows(pending).findLast((d) => d.state === 'PREPARED')?.txHash;
  check(
    txHash && !closing.submissions[txHash] && !snap.state.transactions[txHash],
    'decline needs an unused live approval'
  );
  return {
    identity: identity(f),
    index: trace.length - 1,
    prefix: digest(trace),
    conversionHash,
    txHash,
    closing,
  };
}

function verifyDecline(f, trace, snap, closing, proof) {
  const { index, closing: at, txHash, conversionHash } = proof;
  const name = trace[index]?.name;
  const a = snap.event?.conversions.find((row) => conversionRow(row)?.txHash === conversionHash);
  const payment = name === 'declined-deposit';
  const applied = snap.state.transactions[txHash];
  check(
    proof.identity === identity(f) &&
      /^[a-f0-9]{64}$/.test(txHash) &&
      /^[a-f0-9]{64}$/.test(conversionHash) &&
      Number.isInteger(index) &&
      index >= 0 &&
      proof.prefix === digest(trace.slice(0, index + 1)) &&
      a &&
      (payment || name === 'declined-swap') &&
      (payment
        ? a.ledger > 0 &&
          a.ledger <= at.ledger &&
          // Still released, since proven over (a linked EXPIRED row), or paid later after all.
          depositRows(a).some((d) => d.txHash === txHash)
        : conversionRow(a).txHash === txHash) &&
      at.ledger <= closing.ledger &&
      !at.submissions[txHash] &&
      (!applied || applied.ledger > at.ledger),
    'decline checkpoint contradicts trace, preparation or ledger'
  );
  observeLedger(f, snap, at);
}

/**
 * One case's row and where it comes from. `active`, `declined` and `saved` are its own earlier checkpoints, `browser`
 * what its pages showed and sent (browser.json); null stands for a checkpoint before the pages are finished.
 */
export function caseResult(f, trace, snap, ctx, { active, saved, declined, browser } = {}) {
  check(
    f.opening?.pathRequests && f.opening.at,
    'missing opening checkpoint, use --open after setup'
  );
  check(!active || active.identity === identity(f), 'activation checkpoint from another case');
  const closing = saved?.closing ?? boundary(f, snap);
  if (declined) verifyDecline(f, trace, snap, closing, declined);
  const { row, provenance } = normalize(f, trace, snap, ctx, { closing, active, declined, browser });
  if (saved) checkNothingLater(f, snap.state, closing, receiptsOf(row).map((x) => x.tx.slice(3)));
  // Detect stale/mixed folders and edits on re-export. The digest is not
  // provenance: the ledger and event database are read and reconciled again.
  const fingerprint = digest({ f, trace, active, declined, browser, closing, row, provenance });
  check(!saved || saved.fingerprint === fingerprint, 'evidence changed since final checkpoint');
  // What the runner's join needs to see that a row and its provenance are from one close (tests/rig/usdc/support/join.mjs).
  const bound = { ...provenance, build: ctx.build, close: fingerprint, row: digest(row) };
  return { row, provenance: bound, closing, fingerprint };
}

const receiptsOf = (row) => [...row.swapAttempts, ...row.deposits, ...row.credits, ...row.refunds];

export function saveClose(dir, result) {
  const { closing, fingerprint } = result;
  create(dir, 'closing.json', { closing, fingerprint });
}

async function capture(dir, action, ctx, rig) {
  check(ctx.id !== 'wallet-only', 'use wallet-reverse for this case');
  const f = loadCase(dir, ctx);
  check(!present(dir, 'closing.json'), 'already closed');
  const snap = await rig.sample(f);
  if (action === 'open') {
    check(
      !present(dir, 'active.json') &&
        !present(dir, 'declined.json') &&
        (!present(dir, 'milestones.jsonl') ||
          !readFileSync(localFile(dir, 'milestones.jsonl'), 'utf8').trim()),
      'case already started'
    );
    writePrivateFile(join(dir, 'fixture.json'), json(captureOpening(f, snap)));
  } else if (action === 'active') {
    create(dir, 'active.json', checkpoint(f, snap));
  } else if (action === 'declined') {
    create(dir, 'declined.json', declineCheckpoint(f, milestones(dir), snap, ctx));
  } else {
    saveClose(dir, caseResult(f, milestones(dir), snap, ctx, checkpoints(dir)));
  }
}

const checkpoints = (dir) => ({
  active: optional(dir, 'active.json'),
  declined: optional(dir, 'declined.json'),
  browser: optional(dir, 'browser.json') ?? undefined,
});

/**
 * The last look, after the export and right before a rig is wiped: the case is still what it was at its close, and
 * the whole ledger has nothing new, not one transaction and not one submission.
 */
async function lookAfter(dir, ctx, rig) {
  const f = loadCase(dir, ctx);
  const saved = optional(dir, 'closing.json');
  check(saved, 'not closed yet');
  const snap = await rig.sample(f);
  const { fingerprint, closing } = caseResult(f, milestones(dir), snap, ctx, { ...checkpoints(dir), saved });
  check(
    onlyEmptyLedgers(snap.state, closing.ledger) &&
      isDeepStrictEqual({ ...snap.state.submissions }, { ...closing.submissions }),
    'the ledger has something new since this case closed'
  );
  // Read fresh, and equal to the close in every count, balance and row version. Only the clock may have been set back and
  // a saved spot may have run out since; what became of the spots is compared with the database above.
  const fresh = JSON.parse(json(boundary(f, snap)));
  const changed = [...new Set([...Object.keys(fresh), ...Object.keys(closing)])].filter(
    (name) => !['at', 'offsetMs', 'ledger', 'passes'].includes(name) && !isDeepStrictEqual(fresh[name], closing[name])
  );
  check(!changed.length, 'changed since this case closed: ' + changed.join(', '));
  const { sequence, closedAt } = snap.latest;
  check(sequence >= closing.ledger, 'the ledger is older than at the close');
  create(dir, 'after.json', { fingerprint, ledger: sequence, closedAt, at: snap.at.toISOString() });
}

export async function collectRun(build, read) {
  check(/^[a-f0-9]{7,64}$/.test(build), 'unexpected build identifier');
  const cases = [],
    blocked = [],
    sources = [],
    seen = new Set();
  const once = (keys, what) => {
    check(keys.every((key) => !seen.has(key)), what + ' also included in another case');
    for (const key of keys) seen.add(key);
  };
  for (const id of ids) {
    try {
      const result = await read(id);
      if (!result || result.blocked) {
        const reason = result?.blocked;
        check(!reason || blockerCodes.has(reason), 'invalid blocked reason');
        blocked.push({
          id,
          status: reason ? 'blocked' : 'not-run',
          reason: reason || 'no case folder',
        });
        continue;
      }
      const { row } = result;
      const text = json([row, result.provenance]);
      check(safeText(text) && !/\b[GCM][A-Z2-7]{55}\b/.test(text), 'private evidence refused'); // names and digests only, no account
      check(row.id === id, 'case identity mismatch');
      once([...receiptsOf(row).map((x) => x.tx), ...result.provenance.setupDeposits], 'transaction');
      const { event, project, tickets } = result.provenance.identity;
      once([event, project, ...tickets].filter(Boolean), 'event, project or ticket');
      cases.push(row);
      sources.push(result.provenance);
    } catch (error) {
      blocked.push({ id, status: 'blocked', reason: reasonOf(error) });
    }
  }
  return {
    observed: { schema: 1, origin: 'isolated-rig', build, cases },
    blocked,
    provenance: { schema: 1, build, cases: sources },
  };
}

export async function run({ dir, offset, build, ...flags }, rig) {
  const actions = Object.entries(flags);
  check(actions.length <= 1, 'choose one checkpoint action');
  if (actions.length) {
    const [[action, id]] = actions;
    check(ids.includes(id), 'unknown case');
    const [folder, ctx] = [localFile(dir, id), { id, build, offset }];
    await (action === 'after' ? lookAfter(folder, ctx, rig) : capture(folder, action, ctx, rig));
    console.log('[optc] ' + id + ' ' + action + ' recorded');
    return;
  }
  check(
    readdirSync(dir, { withFileTypes: true }).every(
      (d) => !d.isDirectory() || ids.includes(d.name)
    ),
    'unknown case folder'
  );
  await rig.sample(); // also guard a run with no completed folders
  const { observed, blocked, provenance } = await collectRun(build, async (id) => {
    if (!present(dir, id)) return null;
    const folder = localFile(dir, id);
    const block = optional(folder, 'blocked.json');
    if (block) {
      check(
        blockerCodes.has(block.reason) && !present(folder, 'closing.json'),
        'invalid or contradictory blocker'
      );
      return { blocked: block.reason };
    }
    check(present(folder, 'fixture.json'), 'missing fixture');
    const ctx = { id, build, offset };
    const f = loadCase(folder, ctx);
    const saved = optional(folder, 'closing.json');
    check(saved || id !== 'wallet-only', 'interrupted wallet check');
    check(present(folder, 'milestones.jsonl'), 'missing milestones');
    const trace = milestones(folder);
    const snap = await rig.sample(f);
    const result = caseResult(f, trace, snap, ctx, { ...checkpoints(folder), saved });
    if (!saved) saveClose(folder, result); // allow a single live final case
    return result;
  });
  writePrivateFile(join(dir, 'blocked.json'), json(blocked));
  writePrivateFile(join(dir, 'observed.json'), json(observed));
  writePrivateFile(join(dir, 'provenance.json'), json(provenance));
  console.log('[optc] ' + observed.cases.length + ' observed, ' + blocked.length + ' incomplete');
  for (const item of blocked)
    if (item.status === 'blocked') console.error('[optc] ' + item.id + ' ' + item.reason);
  if (blocked.length) process.exitCode = blocked.some((x) => x.status === 'blocked') ? 1 : 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await cli(async () => {
    const opts = options({
      open: { type: 'string' },
      declined: { type: 'string' },
      active: { type: 'string' },
      close: { type: 'string' },
      after: { type: 'string' },
    });
    await withRig(opts.offset, (rig) => run(opts, rig));
  });
}