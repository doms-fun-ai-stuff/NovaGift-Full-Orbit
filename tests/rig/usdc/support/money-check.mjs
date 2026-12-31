// The runner's reading of the money check (scripts/rig/ledger-check.mjs --mode sim --settings rig --json).
// The check prints its lines for people and, with --json, writes its report to test-results/ledger-check.json.
// A report is kept as evidence only when it is that JSON, of this very run: text under a JSON name, a report
// left by an earlier run, or one that disagrees with the check's own exit code is a money check that failed.
const EXIT = { PASS: 0, FAIL: 1, UNSTABLE: 3 };

/** Where a journey writes the payments it knows are credited to no event, beside its evidence: [{ kind, hash }]. */
export const DECLARED_UNMATCHED = 'declared-unmatched.json';

/** The list in that file's text: [] when there is no file, null when it is not such a list. */
export function declaredUnmatched(text) {
  if (!text) return [];
  try {
    const list = JSON.parse(text);
    return Array.isArray(list) && list.every((entry) => typeof entry?.kind === 'string' && /^[0-9a-f]{64}$/.test(entry?.hash)) ? list : null;
  } catch {
    return null;
  }
}

/**
 * Case V9 of the state table: the payments the money check lists as credited to no event (account.unmatched) are
 * exactly the ones the case declared, by kind and hash. The check itself only warns about them, so a run could
 * pass with a payment nobody accounted for. Null when they agree, otherwise the problem in words.
 */
export function unmatchedProblem(report, declared) {
  if (declared === null) return 'the list of declared payments cannot be read';
  const listed = report?.account?.unmatched;
  if (!Array.isArray(listed)) return 'the report lists no account.unmatched';
  const key = (entry) => `${entry.kind} ${entry.hash}`;
  const [found, expected] = [listed.map(key), declared.map(key)];
  const extra = found.filter((entry) => !expected.includes(entry));
  const missing = expected.filter((entry) => !found.includes(entry));
  if (extra.length === 0 && missing.length === 0 && found.length === expected.length) return null;
  const say = (entries) => entries.map((entry) => entry.slice(0, entry.indexOf(' ') + 13)).join(', ') || 'none';
  return `payments credited to no event differ from what the case declared: ${found.length} listed, ${expected.length} declared (not declared: ${say(extra)}; declared and not listed: ${say(missing)})`;
}

/**
 * { outcome: 'passed' | 'FAILED', report, problem }. text is the report file as read ('' when it is not
 * there), since the time in milliseconds just before the check started, exitCode the check's own.
 * report is the parsed JSON when it is this run's (also for a check that did not pass), else null.
 */
export function readMoneyReport(text, { since, exitCode }) {
  const refused = (problem) => ({ outcome: 'FAILED', report: null, problem });
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    return refused("the money check left a file that is not the JSON report (it does not parse); its result is not kept");
  }
  if (report === null || typeof report !== 'object' || Array.isArray(report) || !(report.result in EXIT)) {
    return refused('the money check left a file that is not the JSON report (no result of PASS, FAIL or UNSTABLE); its result is not kept');
  }
  const written = Date.parse(report.generatedAt);
  if (!Number.isFinite(written) || written < since || report.mode !== 'sim') {
    return refused("the money check's report is not this run's (an earlier run's, or another mode's); its result is not kept");
  }
  if (EXIT[report.result] !== exitCode) {
    return refused('the money check exited ' + exitCode + ' and its report says ' + report.result + ': the report is not this run\'s; its result is not kept');
  }
  if (report.result === 'PASS' && !Array.isArray(report.account?.unmatched)) {
    return refused('the money check left a file that is not the JSON report (a PASS without account.unmatched); its result is not kept');
  }
  return { outcome: report.result === 'PASS' ? 'passed' : 'FAILED', report, problem: null };
}
