#!/usr/bin/env node
// Checks the tables of docs/evidence/TESTNET-RUNS-2026-12-29.md against Horizon's records in horizon/. It asks no network.
//
//   node docs/evidence/archive/2026-12-29/check.mjs        (after npm ci, from anywhere in the repository)
//
// The work is done by ../2026-12-28/check.mjs, whose first lines say what it compares. Added here: every account that a row opens has a name and its balance
// on the page; every other address of the tables is said either to have been opened before the run or to have no account, and the second as our notes have it; no account is called the faucet but
// the faucet; the heading and the first lines name the page's day and count the runs and the transactions rightly; and each run began on the page's day, in Toronto or in UTC. The balances "on
// the ledger" were read after the run and stand in sources/runs/; nobody can ask the ledger for them again.
// Exit 1 when anything is missing or differs, and it says what.
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkAll, readFolder, readPage } from '../2026-12-28/check.mjs';

const FAUCET = 'GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR';
const HERE = fileURLToPath(new URL('.', import.meta.url));
export const PAGE = fileURLToPath(new URL('../../TESTNET-RUNS-2026-12-29.md', import.meta.url));

/** The result of checkAll, with what this page has to have besides. */
export function checkDay(page, folder) {
  const result = checkAll({ page, ...folder });
  const { runs } = readPage(page);
  const sections = new Map(page.split(/\n(?=## )/).map((part) => [Number(part.match(/^## Run (\d+)\./)?.[1]), part]));
  for (const run of runs) {
    const read = folder.extracts.get(run.no)?.balancesReadAfterTheRun ?? {};
    const before = sections.get(run.no)?.match(/^- Opened before this run: (.*)\.$/m)?.[1].split(', ') ?? [];
    const none = sections.get(run.no)?.match(/^- (No account of its own on the ledger: .*\.)$/m)?.[1], noted = folder.extracts.get(run.no)?.writtenAfterRun?.note?.match(/No account of its own on the ledger: .*\.$/)?.[0];
    if (none !== noted) result.problems.push(`run ${run.no}: which address has no account, the page and sources/runs/ do not say the same`);
    const without = [...(none ?? '').matchAll(/(?:: |, )([^,:()]+) \(looked for at ledger (\d+)\)/g)], last = Math.max(...run.rows.map(({ ledger }) => Number(ledger)));
    if (without.some(([, , ledger]) => !(Number(ledger) >= last))) result.problems.push(`run ${run.no}: an account was looked for before the last row`);
    for (const [, role] of without) if (run.rows.some(({ from }) => from === role.replace(/ account$/, ''))) result.problems.push(`run ${run.no}: ${role} sent a transaction, so it has an account`);
    const openings = new Set(run.rows.flatMap(({ number }) => (folder.recordOf(number, 'operations')?._embedded.records ?? []).filter(({ type }) => type === 'create_account').map(({ account }) => account)));
    for (const key of openings) if (!run.roles.has(key)) result.problems.push(`run ${run.no}: a row opens ${key}, and the table of the accounts does not name it`);
    if (run.balances.length !== openings.size) result.problems.push(`run ${run.no}: its rows open ${openings.size} accounts, and the page shows ${run.balances.length} balances`);
    for (const [key, role] of run.roles) {
      if (/faucet|friendbot/i.test(role) && key !== FAUCET) result.problems.push(`run ${run.no}: ${role} is not the faucet's account`);
      if (!key.startsWith('G') || key === FAUCET) continue;
      const name = role.replace(/ \(.*\)$/, '').replace(/ account$/, '');
      const opened = openings.has(key);
      if (!opened && role === 'issuer of the Testnet USDC') continue; // it was there before every run, and it is named as the issuer only
      if (!opened && before.includes(role) && without.some(([, one]) => one === role)) result.problems.push(`run ${run.no}: ${role} cannot be opened before and have no account`);
      if (opened === (before.includes(role) || without.some(([, one]) => one === role))) result.problems.push(`run ${run.no}: ${opened ? 'a row opens the account' : 'no row opens the account'} of ${role}, and the page says otherwise`);
      if (opened && !(read[key] && run.balances.some((one) => one.role === name))) result.problems.push(`run ${run.no}, balance of ${name}: the page or sources/runs/ has none`);
    }
    const began = folder.recordOf(run.rows[0]?.number, 'transaction')?.created_at;
    if (!began || !['UTC', 'America/Toronto'].some((timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(began)) === '2026-12-29')) result.problems.push(`run ${run.no} began at ${began}, which is not the page's day`);
  }
  const many = `${['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][runs.length] ?? runs.length} live run${runs.length === 1 ? '' : 's'}`;
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date('2026-12-29T12:00:00Z'));
  const rows = runs.flatMap((run) => run.rows);
  const lines = page.split('\n'), given = rows.filter(({ from }) => from === 'faucet').length;
  const first = [`# NovaGift on Stellar Testnet: ${many} of ${day}`, '', `- What this is: a record of ${many} of the NovaGift app, with what Stellar's public server says about each transaction written out as text. The tables list ${rows.length} transactions, ${given} of them by the public faucet.`];
  first.forEach((line, index) => { if (lines[index] !== line) result.problems.push(`the first lines of the page: line ${index + 1} should be "${line}"`); });
  // Whatever else speaks of these numbers before the first run has to say the same.
  const head = page.slice(0, page.search(/^## Run /m));
  for (const [, said] of head.matchAll(/(?:records of all|tables list) (\d+) transactions/g)) if (Number(said) !== rows.length) result.problems.push(`the lines before the runs say ${said} transactions, the tables have ${rows.length}`);
  if (!head.includes(`Horizon's records of all ${rows.length} transactions are kept in`)) result.problems.push(`the lines before the runs do not say that the records of all ${rows.length} transactions are kept`);
  return result;
}
export const folder = () => readFolder(HERE);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { lines, problems, counts } = checkDay(readFileSync(PAGE, 'utf8'), folder());
  for (const line of [...lines, ...problems.map((problem) => `DIFFERS: ${problem}`)]) console.log(line);
  console.log(`${counts.agree} of ${counts.rows} transactions agree with the page; ${counts.fingerprints} have the very bytes that were read after the run; ${counts.balances} balances add up.`);
  console.log(problems.length ? 'FAILED' : 'PASSED');
  process.exitCode = problems.length ? 1 : 0;
}
