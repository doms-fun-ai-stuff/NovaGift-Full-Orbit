// Which cases of a run may stand together in the file for the owner's checker (cases/run.mjs, join.test.mjs).
//
// A row counts only when everything about its case passed: the journey in the browser, the exporter's own reading, the
// money check, and the last look before the rig was wiped. And nothing may count twice: every case is played on a rig
// of its own, so no transaction, event, project, ticket or rig may appear in two of them. The exporter names those by
// digests (provenance.json, "identity"), so two cases can be compared without saying which event it was: every ticket of
// the event, and every payment it was credited with, also one from the setup ("setupDeposits").
//
// It binds a row to the provenance, the rig, the commit and the last look it came with. It cannot tell whether somebody
// wrote all of these files by hand (scripts/optc/README.md, "What this cannot show").
import { digest } from '../../../../scripts/optc/common.mjs';

/** What is wrong with one case, in words; empty when its row may count. `gifts` is what this runner set the case up with, null for none. */
export function reasonsAgainst(result, gifts, build) {
  const { row, provenance, played, exporter, moneyCheck, after, close, trace, missing } = result;
  const reasons = [];
  if (played !== 'ran') reasons.push(`the journey: ${played}`);
  if (!row || exporter !== 'exported') reasons.push(`the exporter: ${exporter ?? 'no row'}`);
  if (moneyCheck !== 'passed') reasons.push(`the money check: ${moneyCheck ?? 'not made'}`);
  if (after !== 'passed') reasons.push(`the last look: ${after ?? 'not made'}`);
  if (row && (row.id !== result.id || provenance?.id !== result.id)) reasons.push('the row or its provenance is of another case');
  if (!row) return reasons;
  if (!provenance?.identity?.run) reasons.push('the exporter does not name the rig');
  if (provenance?.row !== digest(row)) reasons.push('the provenance was written for another row');
  if (!close || provenance?.close !== close) reasons.push('the last look was at another close than the one exported');
  if (!build || provenance?.build !== build) reasons.push('the exporter was of another commit');
  if (missing?.length !== 0) reasons.push(`the journey could not do everything: ${missing?.join(', ') ?? 'not said'}`);
  if (!trace || trace.join() !== row.trace.join()) reasons.push('the journey says other milestones than the row');
  for (const tx of provenance?.pages?.outside ?? []) reasons.push(`${tx} was paid from outside the app`);
  const { event, project, tickets = [] } = provenance?.identity ?? {};
  if (gifts ? !event || !project || tickets.length !== gifts.tickets : event || project || tickets.length)
    reasons.push('the exporter does not name the event with every ticket this case was set up with');
  const { typed, network, eventPage } = provenance?.pages ?? {};
  if (gifts && !(network && eventPage && typed === `${gifts.tickets} gifts of ${gifts.each} XLM`)) reasons.push('no record of what the pages showed');
  const made = provenance?.gifts ? `${provenance.gifts.tickets} of ${provenance.gifts.each}` : 'none';
  const wanted = gifts ? `${gifts.tickets} of ${gifts.each}` : 'none';
  if (made !== wanted) reasons.push(`the event has gifts of XLM: ${made}, and this case was set up with: ${wanted}`);
  return reasons;
}

const KINDS = ['transaction', 'event', 'project', 'ticket', 'run'];
const things = ({ row, provenance }) => {
  const { event, project, tickets = [], run } = provenance?.identity ?? {};
  return {
    transaction: [...['swapAttempts', 'deposits', 'credits', 'refunds'].flatMap((list) => row[list].map((x) => x.tx)), ...(provenance?.setupDeposits ?? [])].map((tx) => tx.toLowerCase()),
    event: [event],
    project: [project],
    ticket: tickets,
    run: [run],
  };
};

/**
 * The rows that count, the others with their reasons, and the proof that nothing counts twice: how many of each kind the
 * joined rows have, how many different ones, and what was found in more than one case. A thing used twice takes every
 * case that has it out: which of them is the honest one cannot be told here.
 */
export function join(results, giftsOf, build) {
  const aside = [];
  const sound = [];
  for (const result of results) {
    const reasons = reasonsAgainst(result, giftsOf(result.id), build);
    if (reasons.length) aside.push({ id: result.id, reasons, row: result.row ?? null });
    else sound.push({ result, has: things(result) });
  }
  const repeated = [];
  const inOthers = new Map();
  for (const kind of KINDS) {
    const owners = new Map();
    for (const { result, has } of sound)
      for (const value of has[kind].filter(Boolean)) owners.set(value, [...(owners.get(value) ?? []), result.id]);
    for (const [value, ids] of owners) {
      if (ids.length < 2) continue;
      repeated.push({ kind, value, cases: ids });
      for (const id of ids) inOthers.set(id, [...new Set([...(inOthers.get(id) ?? []), `the same ${kind} stands in ${[...new Set(ids)].join(' and ')}`])]);
    }
  }
  const joined = sound.filter(({ result }) => !inOthers.has(result.id));
  for (const { result } of sound) if (inOthers.has(result.id)) aside.push({ id: result.id, reasons: inOthers.get(result.id), row: result.row });
  const counted = Object.fromEntries(
    KINDS.map((kind) => {
      const all = joined.flatMap(({ has }) => has[kind].filter(Boolean));
      return [kind, { all: all.length, different: new Set(all).size }];
    })
  );
  return { rows: joined.map(({ result }) => result.row), aside, nothingTwice: { counted, repeated } };
}
