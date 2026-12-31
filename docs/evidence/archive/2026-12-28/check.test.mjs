// The trials of check.mjs: the archive as it is passes, and each thing changed in it, in memory only, is named. No network.
//   node --test docs/evidence/archive/2026-12-28/check.test.mjs
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Keypair, Networks, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { fileURLToPath } from 'node:url';
import { HORIZON_SAYS, OUR_WORD, checkAll, inOneForm, readFolder, readPage, recordProblems } from './check.mjs';

const page = readFileSync(new URL('../../TESTNET-RUNS-2026-12.md', import.meta.url), 'utf8');
const { recordOf, numbers, extracts } = readFolder();
const { runs } = readPage(page);
const rowOf = (run, row) => runs.find(({ no }) => no === run).rows.find(({ no }) => no === String(row));
const [deposit, payout, swap, opening] = [rowOf(3, 8), rowOf(3, 11), rowOf(3, 5), rowOf(3, 9)];

/** Checks everything with the page changed by `edit`, and single records by `change`: { [number]: { transaction?, operations? } }. */
function tried({ edit = null, change = {}, read = extracts, kept = numbers } = {}) {
  const changed = edit ? edit(page) : page;
  if (edit && changed === page) throw new Error('the trial changed nothing');
  return checkAll({
    page: changed,
    extracts: read,
    numbers: kept,
    recordOf: (number, kind) => {
      const how = change[number]?.[kind];
      if (how === null) return null;
      return how ? how(structuredClone(recordOf(number, kind))) : recordOf(number, kind);
    },
  });
}
const inTable = (row, from, to) => (text) => text.split('\n').map((line) => (line.includes(row.number) ? line.replace(from, to) : line)).join('\n');
// Before version 17 of Stellar's library a decoded value's field is a method that also sets it; since then it is a plain property.
const get = (one, name) => (typeof one[name] === 'function' ? one[name]() : one[name]);
const put = (one, name, value) => { if (typeof one[name] === 'function') one[name](value); else one[name] = value; };
/** The record with its envelope decoded, changed and written again. Its other fields stay as they are. */
const envelope = (edit) => (record) => {
  const decoded = xdr.TransactionEnvelope.fromXDR(record.envelope_xdr, 'base64');
  edit(get(decoded, 'v1'), TransactionBuilder.fromXDR(record.envelope_xdr, Networks.TESTNET));
  return { ...record, envelope_xdr: decoded.toXDR('base64') };
};
const names = ({ problems }, ...patterns) => {
  for (const pattern of patterns) assert.ok(problems.some((problem) => pattern.test(problem)), `${pattern} is not among: ${problems.join(' | ')}`);
};

test('the archive as it is agrees with the page in all rows and balances', () => {
  const { problems, counts } = tried();
  assert.deepEqual(problems, []);
  assert.deepEqual(counts, { rows: 41, agree: 41, fingerprints: 36, balances: 18 });
});

test('a cell of the page that says something else is named: amount, receiver, fee, ledger, time', () => {
  names(tried({ edit: inTable(deposit, '6.0000000 XLM', '7.0000000 XLM') }), /^run 3, row 8: amount: the page says "7\.0000000 XLM", the record "6\.0000000 XLM"$/);
  names(tried({ edit: inTable(deposit, '| payout |', '| guest |') }), /^run 3, row 8: to: /);
  names(tried({ edit: inTable(swap, '16328', '16329') }), /^run 3, row 5: charged: /);
  names(tried({ edit: inTable(swap, '37.2978632', '37.2978633') }), /^run 3, row 5: amount: /);
  names(tried({ edit: inTable(payout, '4.6417073', '4.6417072') }), /^run 3, row 11: amount: /);
  names(tried({ edit: inTable(deposit, '6498849', '6498850') }), /^run 3, row 8: ledger: /);
  names(tried({ edit: inTable(deposit, '04:18:26Z', '04:18:27Z') }), /^run 3, row 8: at: /);
});

test('a balance of the page that says something else is named', () => {
  names(tried({ edit: (text) => text.replace('| organizer | 9916.3225331 | 9916.3225331 |', '| organizer | 9916.3225331 | 9916.3225332 |') }), /^run 3, balance of organizer: the page says /);
  names(tried({ edit: (text) => text.replace('| 22.8641595 | 22.8641595 |', '| 22.8641594 | 22.8641594 |') }), /^run 3, balance of organizer: the page says 22\.8641594 and 22\.8641594 for USDC, the rows say 22\.8641595$/);
});

test('a missing record is named, whichever of its two files it is', () => {
  names(tried({ change: { [deposit.number]: { transaction: null } } }), /^run 3, row 8: its record is missing$/);
  names(tried({ change: { [deposit.number]: { operations: null } } }), /^run 3, row 8: its record is missing$/);
});

test('another transaction\'s record in the place of this one is named', () => {
  const other = rowOf(6, 8);
  names(tried({ change: { [deposit.number]: { transaction: () => recordOf(other.number, 'transaction'), operations: () => recordOf(other.number, 'operations') } } }),
    /^run 3, row 8: the signed bytes give the number 0d11cae5/, /^run 3, row 8: the record's hash is "0d11cae5/, /^run 3, row 8: ledger: /);
  names(tried({ change: { [deposit.number]: { operations: () => recordOf(other.number, 'operations') } } }), /^run 3, row 8: the operations are not those of this transaction$/);
});

test('an amount changed in the signed bytes no longer gives the number, and no signature fits', () => {
  const change = envelope((v1) => put(get(get(get(get(v1, 'tx'), 'operations')[0], 'body'), 'paymentOp'), 'amount', xdr.Int64.fromString('70000000')));
  names(tried({ change: { [deposit.number]: { transaction: change } } }),
    /^run 3, row 8: the signed bytes give the number (?!44d303a1)/, /^run 3, row 8: a signature is by none of its accounts$/, /^run 3, row 8: amount: /, /^run 3, our notes: transactions\.7\.envelopeSha256 is /);
});

test('a signature by somebody else is named, and so is one that is not there', () => {
  const foreign = envelope((v1, transaction) => put(v1, 'signatures', [Keypair.random().signDecorated(transaction.hash())]));
  names(tried({ change: { [deposit.number]: { transaction: foreign } } }), /^run 3, row 8: a signature is by none of its accounts$/, /^run 3, row 8: the signature of GDOEFDBG\w+ is missing$/);
  names(tried({ change: { [deposit.number]: { transaction: envelope((v1) => put(v1, 'signatures', [])) } } }), /^run 3, row 8: the signature of GDOEFDBG\w+ is missing$/);
  // The faucet's transactions have two signers: the account that sends it and the one that gives the money.
  names(tried({ change: { [opening.number]: { transaction: envelope((v1) => put(v1, 'signatures', get(v1, 'signatures').slice(0, 1))) } } }), /^run 3, row 9: the signature of G\w+ is missing$/);
});

test('a record that says it failed, or another fee or amount than the ledger\'s own bytes, is named', () => {
  names(tried({ change: { [deposit.number]: { transaction: (record) => ({ ...record, successful: false }) } } }), /^run 3, row 8: the record does not say that it succeeded$/);
  names(tried({ change: { [swap.number]: { transaction: (record) => ({ ...record, fee_charged: '16327' }) } } }), /^run 3, row 5: the record names another fee than the ledger's result$/);
  const more = (listed) => {
    for (const change of listed._embedded.records[0].asset_balance_changes) if (change.asset_code === 'USDC') change.amount = '38.0000000';
    return listed;
  };
  names(tried({ change: { [swap.number]: { operations: more } } }), /^run 3, row 5: amount: .*the record "100\.0000000 XLM in, 38\.0000000 USDC out/, /^run 3, our notes: balancesReadAfterTheRun\.GDOEFDBG\w+\.usdcStroops is "228641595", and by the page and the records it is "235662963"$/);
});

test('what our reading program saw after the run has to be the same: the bytes and the balances', () => {
  const read = structuredClone([...extracts]);
  const third = new Map(read).get(3);
  third.transactions[7].envelopeSha256 = '0'.repeat(64);
  Object.values(third.balancesReadAfterTheRun).find(({ role }) => role === 'guest').xlmStroops = '99999999899';
  names(tried({ read: new Map(read) }), /^run 3, our notes: transactions\.7\.envelopeSha256 is "0{64}", /, /^run 3, our notes: balancesReadAfterTheRun\.GDNAWB2K\w+\.xlmStroops is "99999999899", and by the page and the records it is "99999999900"$/);
});

test('a page without the tables does not pass', () => {
  names(tried({ edit: () => 'nothing' }), /^the page has no table that this can read$/, /^run 1 is not on the page, and sources\/runs\/ has it$/);
});

/** The page without the part of this run, or with that part changed. */
const partOf = (no, change = () => '') => (text) => text.split(/^(?=## )/m).map((part) => (part.startsWith(`## Run ${no}. `) ? change(part) : part)).join('');
const after = (line, added) => (text) => text.split('\n').flatMap((one) => (one.startsWith(line) ? [one, added] : [one])).join('\n');

test('a line of a table that this cannot read is named, wherever it stands', () => {
  const invented = '| 99 | The payout account pays a guest | payout | guest | 500.0000000 XLM | 100 | 100 | 6498861 | 2026-12-29T04:19:26Z | not known |';
  names(tried({ edit: after('| 12 | The payout account pays XLM back', invented) }), /^this line of a table is none that can be checked: \| 99 \| The payout account pays a guest/);
  names(tried({ edit: (text) => `${text}\n${invented}\n` }), /^this line of a table is none that can be checked: \| 99 /);
  names(tried({ edit: (text) => text.replace('## Run 1. ', `${invented}\n\n## Run 1. `) }), /^this line of a table is none that can be checked: \| 99 /);
  names(tried({ edit: after('| guest | 9999.9999900 |', '|guest|a lot|a lot|yes|') }), /^this line of a table is none that can be checked: \|guest\|a lot/);
  names(tried({ edit: (text) => text.replace('| 9998.8999900 | 9998.8999900 | yes |', '| 9998.8999900 | 9998.8999900 | no |') }), /^this line of a table is none that can be checked: \| host /);
});

test('a run that is gone, or that its heading no longer calls a run, is named, with its transactions', () => {
  const [gone, renamed] = [partOf(4), partOf(4, (part) => part.replace('## Run 4. ', '## The fourth run. '))].map((edit) => tried({ edit }));
  for (const result of [gone, renamed]) {
    names(result, /^run 4 is not on the page, and sources\/runs\/ has it$/, /^the transaction e73c38b4[0-9a-f]+ is not on the page, and horizon\/ has it$/);
    assert.equal(result.problems.filter((problem) => problem.endsWith('is not on the page, and horizon/ has it')).length, 5);
  }
  names(renamed, /^this line of a table is none that can be checked: \| 3 \| The sender pays the gift's deposit/);
});

test('a row, a run or a balance that stands twice is named, and so is a row that is gone', () => {
  const line = page.split('\n').find((one) => one.includes(deposit.number));
  names(tried({ edit: after(line, line) }), /^the page has the transaction 44d303a1[0-9a-f]+ more than once$/, /^run 3: row 8 stands where row 9 should$/);
  names(tried({ edit: partOf(4, (part) => part + part) }), /^the page has run 4 more than once$/);
  names(tried({ edit: (text) => text.replace(`${line}\n`, '') }), /^the transaction 44d303a1[0-9a-f]+ is not on the page, and horizon\/ has it$/, /^run 3: row 9 stands where row 8 should$/);
  const balance = '| organizer | 9916.3225331 | 9916.3225331 | 22.8641595 | 22.8641595 | yes |';
  names(tried({ edit: after(balance, balance.replaceAll('9916.3225331', '9999.0000000')) }), /^run 3, balance of organizer: the page says 9999\.0000000/, /^run 3, balance of organizer: the page has it more than once$/);
  names(tried({ edit: after(balance, balance.replace('organizer', 'stranger')) }), /^run 3, balance of stranger: no row opens such an account/);
});

test('the page, the records and our notes have to name the same runs, transactions and accounts', () => {
  names(tried({ kept: [...numbers, 'f'.repeat(64)] }), /^the transaction f{64} is not on the page, and horizon\/ has it$/);
  names(tried({ read: new Map([...extracts].filter(([no]) => no !== 2)) }), /^run 2 has no file in sources\/runs\/$/);
  const key = Keypair.random().publicKey();
  names(tried({ edit: after('| guest | `GDNAWB2K', `| second guest | \`${key}\` |`) }), new RegExp(`^run 3, our notes: accounts\\.second guest is not there, and by the page and the records it is "${key}"$`));
});

test('our words in the column "What it did" and the names have to be those of our notes, and the sentences around the tables are not compared', () => {
  names(tried({ edit: inTable(deposit, deposit.what, 'The organizer buys a boat') }), /^run 3, our notes: transactions\.7\.label is "run 3, 8: The organizer pays the deposit .*it is "run 3, 8: The organizer buys a boat"$/);
  names(tried({ edit: (text) => text.replace('| guest | `GDNAWB2K', '| guest (received 9 USDC) | `GDNAWB2K') }), /^run 3, our notes: accounts\.guest \(received 9 USDC\) is not there/, /^run 3, our notes: accounts\.guest is "GDNAWB2K\w+", and by the page and the records it is not there$/);
  names(tried({ edit: (text) => text.replace('call it `SoroswapRouter`)', 'call it `AnotherRouter`)') }), /^run 3, our notes: contracts\.swap contract \(its own events call it `AnotherRouter`\) is not there/);
  names(tried({ edit: (text) => text.replace('## Run 3. A whole USDC journey', '## Run 3. A whole EURC journey') }), /^run 3, our notes: label is /);
  // Said in the README. When this no longer passes, that sentence there is to be changed.
  assert.deepEqual(tried({ edit: (text) => text.replace('- Planned: 9. Found', '- Planned: 8. Found') }).problems, []);
});

/** Our notes with one run changed, and that run's balance of a role. */
const notes = (no, edit) => {
  const all = new Map(structuredClone([...extracts]));
  edit(all.get(no));
  return all;
};
const heldBy = (run, role) => Object.keys(run.balancesReadAfterTheRun).find((key) => run.balancesReadAfterTheRun[key].role === role);
const GUEST = '| guest | 9999.9999900 | 9999.9999900 | 4.6885933 | 4.6885933 | yes |';

test('a row that Markdown draws although it is not in the form of the others is named', () => {
  const said = (line) => new RegExp(`^this line of a table is none that can be checked: ${line}`);
  // Without the "|" at its start or its end it is still a row to a reader.
  for (const [from, to] of [[GUEST, 'guest | 9999.9999900 | 9999.9999900 | 9.0000000 | 9.0000000 | yes |'], [GUEST, '| guest | 9999.9999900 | 9999.9999900 | 9.0000000 | 9.0000000 | yes']]) {
    names(tried({ edit: (text) => text.replace(from, to) }), said('(\\| )?guest \\| 9999'), /^run 3, balance of guest: the page has none$/);
  }
  names(tried({ edit: (text) => text.replace(GUEST, ` ${GUEST}`) }), said('\\| guest'), /^run 3, balance of guest: the page has none$/);
  names(tried({ edit: after(GUEST, 'a stranger got 500 XLM') }), /^this line stands directly under a table and is drawn as a part of it: a stranger got 500 XLM$/);
  names(tried({ edit: after(GUEST, '\nstranger | 500.0000000\n--- | ---') }), said('stranger'), said('---'));
  // The same words under a head that means something else by them.
  names(tried({ edit: partOf(3, (part) => part.replace('| USDC worked out | USDC on the ledger |', '| EURC worked out | EURC on the ledger |')) }), said('\\| Account'), said('\\| guest'), /^run 3, balance of guest: the page has none$/);
});

test('a table that is drawn by HTML, or hidden in a comment or a code block, is not taken', () => {
  for (const edit of [(text) => `${text}\n<table><tr><td>guest</td><td>500 XLM</td></tr></table>\n`, partOf(4, (part) => `<!--\n${part}\n-->\n`), partOf(4, (part) => part.replace(/\n\n/, '\n\n```\n\n')), partOf(4, (part) => part.replace(/\n\n/, '\n\n~~~\n\n')), inTable(deposit, deposit.what, '<b>500 XLM</b>')]) {
    names(tried({ edit }), /^this line is HTML or a code block, and only plain tables can be checked: /);
  }
});

test('every account that a row opens has one balance on the page and one in our notes', () => {
  names(tried({ edit: (text) => text.replace(`${GUEST}\n`, '') }), /^run 3, balance of guest: the page has none$/);
  const noted = (role, what) => new RegExp(`^run 3, our notes: balancesReadAfterTheRun\\.${extracts.get(3).accounts[role]}${what}`);
  names(tried({ read: notes(3, (run) => delete run.balancesReadAfterTheRun[heldBy(run, 'guest')]) }), noted('guest', ' is not there, and '));
  names(tried({ read: notes(1, (run) => delete run.balancesReadAfterTheRun[heldBy(run, 'issuer')]) }), /^run 1, our notes: balancesReadAfterTheRun\.\w+ is not there, and /);
  names(tried({ read: notes(3, (run) => delete run.balancesReadAfterTheRun[heldBy(run, 'guest')].usdcStroops) }), noted('guest', '\\.usdcStroops is not there, and by the page and the records it is "46885933"$'));
  names(tried({ read: notes(3, (run) => { run.balancesReadAfterTheRun[heldBy(run, 'host')].usdcStroops = '0'; }) }), noted('host', '\\.usdcStroops is "0", and by the page and the records it is not there$'));
  names(tried({ read: notes(3, (run) => { run.balancesReadAfterTheRun[heldBy(run, 'guest')].readAtLedger = 6498854; }) }), /^run 3, our notes: the balance of guest was read at ledger 6498854, before 6498860$/);
  names(tried({ edit: (text) => text.replace('| host | 9998.8999900 | 9998.8999900 | not set up for USDC | not set up for USDC |', '| host | 9998.8999900 | 9998.8999900 | 0.0000000 | 0.0000000 |') }), /^run 3, balance of host: the page says 0\.0000000 and 0\.0000000 for USDC, the rows say not set up for USDC$/);
});

/** Another value of the same kind. */
const other = (value) => (typeof value === 'boolean' ? !value : typeof value === 'number' ? value + 1 : typeof value === 'string' ? (/^\d/.test(value) ? `1${value}` : `${value}x`) : value === null ? [] : null);

test('every single value of our notes is compared, but for how they were made and the ledger of a reading', () => {
  let count = 0;
  const change = (value, path) => {
    if (Array.isArray(value)) return value.map((one, index) => change(one, `${path}.${index}`));
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, OUR_WORD.includes(key) ? one : change(one, `${path}.${key}`)]));
    paths.push(path.slice(1));
    return other(value);
  };
  let paths;
  for (const [no, run] of extracts) {
    paths = [];
    const { problems } = tried({ read: new Map(extracts).set(no, change(run, '')) });
    for (const path of paths) assert.ok(problems.some((problem) => problem.startsWith(`run ${no}, our notes: ${path} is `)), `run ${no}: ${path} is not named`);
    count += paths.length;
  }
  // 12 values of each transaction, 7 of each run, 26 accounts and contracts, 4 of each balance, and USDC in four of them.
  assert.equal(count, 41 * 12 + 6 * 7 + 26 + 18 * 4 + 4);
  // And what is not known there is named, wherever it stands: as when operations stood in these notes and nobody compared them.
  names(tried({ read: notes(3, (run) => { run.transactions[10].operations = [{ destination: run.accounts.organizer }]; }) }), /^run 3, our notes: transactions\.10\.operations is \[\{"destination":"GDOEFDBG\w+"\}\], and by the page and the records it is not there$/);
  names(tried({ read: notes(3, (run) => { run.more = 1; }) }), /^run 3, our notes: more is 1, /);
  names(tried({ read: notes(3, (run) => { run.writtenAfterRun.paid = '9 USDC'; }) }), /^run 3, our notes: writtenAfterRun does not say at, by, from and note$/);
  names(tried({ read: notes(3, (run) => run.transactions.pop()) }), /^run 3, our notes: transactions\.11 is not there, /);
  names(tried({ read: notes(3, (run) => run.transactions.push(run.transactions[0])) }), /^run 3, our notes: transactions\.12 is \{.*it is not there$/);
});

test('a name that stands twice in a run is named, also when it is another account', () => {
  const second = page.split('\n').find((line) => line.startsWith('| guest | `GB5SQWIU'));
  names(tried({ edit: (text) => text.replace('| guest | `GDNAWB2K', `${second}\n| guest | \`GDNAWB2K`) }), /^the page has run 3: the name "guest" more than once$/);
  names(tried({ edit: (text) => text.replace('| guest | `GDNAWB2K', `${second.replace('guest', 'guest account')}\n| guest | \`GDNAWB2K`) }), /^the page has run 3: the name "guest" more than once$/);
  // The rows call the faucet by its own name, so a line that gives its address to somebody else is no line at all.
  names(tried({ edit: (text) => text.replace('| guest | `GDNAWB2K', '| guest | `GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR` |\n| guest | `GDNAWB2K') }), /^this line of a table is none that can be checked: \| guest \| `GAIH3ULL/);
});

test('notes that are not those of a run are named, and so is a list where an object should be', () => {
  for (const file of [null, [], [extracts.get(3)], 3, 'notes', false]) names(tried({ read: new Map(extracts).set(3, file) }), /^run 3, our notes: the file is not the notes of a run$/);
  names(tried({ read: notes(2, (run) => { run.contracts = []; }) }), /^run 2, our notes: contracts is \[\], and by the page and the records it is \{\}$/);
  names(tried({ read: notes(2, (run) => { run.transactions = { ...run.transactions }; }) }), /^run 2, our notes: transactions is \{/);
  // One reading was made before the run's last row, and only that one may be.
  assert.ok(extracts.get(1).balancesReadAfterTheRun[extracts.get(1).accounts['keepsake owner']].readAtLedger < rowOf(1, 5).ledger);
  names(tried({ read: notes(1, (run) => { run.balancesReadAfterTheRun[heldBy(run, 'issuer')].readAtLedger = 6493081; }) }), /^run 1, our notes: the balance of issuer was read at ledger 6493081, before 6493082$/);
});

test('an amount that is not in the ledger\'s form is no amount', () => {
  const said = (row, change) => tried({ change: { [row.number]: { operations: (listed) => {
    change(listed._embedded.records[0]);
    return listed;
  } } } });
  for (const amount of ['3.72978632', '372978632', '37.297863', '037.2978632', '37.2978632 ', '+37.2978632', 37.2978632, null]) {
    names(said(swap, (one) => { one.asset_balance_changes[1].amount = amount; }), /^run 3, row 5: it cannot be read: .* is no amount in the ledger's form$/);
    names(said(payout, (one) => { one.amount = amount; }), /^run 3, row 11: it cannot be read: .* is no amount in the ledger's form$/);
  }
  names(tried({ edit: (text) => text.replace('| 22.8641595 | 22.8641595 |', '| 2.28641595 | 2.28641595 |') }), /^this line of a table is none that can be checked: \| organizer /);
});

test('the hint of a signature is that of its key', () => {
  // The transaction's number does not cover it, and of run 1 there is no fingerprint of the whole envelope.
  const first = rowOf(1, 5);
  names(tried({ change: { [first.number]: { transaction: envelope((v1) => { const [one] = get(v1, 'signatures'); put(one, 'hint', typeof one.hint === 'function' ? Buffer.alloc(4) : new xdr.SignatureHint(new Uint8Array(4))); }) } } }), /^run 1, row 5: a signature is by none of its accounts$/);
});

test('every single cell of the tables is compared', () => {
  let count = 0;
  /** The line with this cell changed, in a way that keeps the form of the line. */
  const change = (line, cell) => {
    const cells = line.slice(1, -1).split('|');
    if (cells[cell] === undefined || /^-+$/.test(cells[cell])) return line;
    cells[cell] = cells[cell].replace(/[0-9A-Za-z](?=[^0-9A-Za-z]*$)/, (last) => ({ 7: '6', a: 'b', Z: 'Y' }[last] ?? (/\d/.test(last) ? '7' : /[A-Z]/.test(last) ? 'Z' : 'a')));
    return `|${cells.join('|')}|`;
  };
  for (const { no } of runs) {
    const lines = page.split(/^(?=## )/m).find((one) => one.startsWith(`## Run ${no}. `)).split('\n').filter((line) => line.startsWith('|'));
    const heads = lines.filter((_, index) => lines[index + 1]?.startsWith('|---'));
    const rows = lines.filter((line) => !heads.includes(line) && !line.startsWith('|---'));
    /** Changes one cell in all of these lines at once, and gives what is then named. */
    const named = (some, cell) => tried({ edit: partOf(no, (part) => part.split('\n').map((line) => (some.includes(line) ? change(line, cell) : line)).join('\n')) }).problems;
    for (let cell = 0; cell < 10; cell += 1) {
      const changed = rows.filter((line) => change(line, cell) !== line);
      // The first and the last cell say which line it is, so there it is one line at a time.
      const alone = cell === 0 || cell === 9;
      const together = alone || !changed.length ? [] : named(changed, cell);
      for (const line of changed) {
        const first = line.slice(1, -1).split('|')[0].trim();
        const says = /^\d+$/.test(first) ? new RegExp(`^run ${no}(, row ${first}:|, our notes: transactions\\.${first - 1}\\.)`) : line.includes('`') ? new RegExp(`^run ${no}, our notes: (accounts|contracts)\\.${first.replace(/[()]/g, '\\$&')} is |^this line of a table is none .*\\| ${first.replace(/[()]/g, '\\$&')} `) : new RegExp(`^run ${no}, balance of ${first}: |^this line of a table is none .*\\| ${first} `);
        const problems = alone ? named([line], cell) : together;
        assert.ok(alone ? problems.length : problems.some((problem) => says.test(problem)), `run ${no}, cell ${cell + 1} is not named: ${line}`);
        count += 1;
      }
      for (const head of no === 3 ? heads.filter((line) => change(line, cell) !== line) : []) {
        names({ problems: named([head], cell) }, /^this line of a table is none that can be checked: \| (Rol|N|Accoun)/);
      }
    }
  }
  // 41 rows, 26 accounts and contracts, and the balances in two kinds of table.
  assert.equal(count, 41 * 10 + 26 * 2 + 5 * 4 + 8 * 6);
});

test('a file with a field twice, or one that is not known, is not taken', () => {
  const text = JSON.stringify(recordOf(payout.number, 'operations'), null, 2) + '\n';
  assert.ok(inOneForm(text));
  assert.ok(!inOneForm(text.replace('"to": ', '"to": "somebody",\n          "to": ')));
  const folder = mkdtempSync(join(tmpdir(), 'evidence-'));
  try {
    for (const name of ['horizon', 'sources']) cpSync(fileURLToPath(new URL(name, import.meta.url)), join(folder, name), { recursive: true });
    assert.equal(readFolder(folder).numbers.length, 41);
    const file = join(folder, 'horizon', `${payout.number}.operations.json`);
    writeFileSync(file, text.replace('"to": ', '"to": "somebody",\n          "to": '));
    assert.throws(() => readFolder(folder).recordOf(payout.number, 'operations'), /not written in the one form/);
    writeFileSync(join(folder, 'horizon', `${payout.number}.more.json`), '{}');
    assert.throws(() => readFolder(folder), /no file that is known here: 3253cf98\w+\.more\.json/);
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test('the receiver of a path payment in the record has to be the one that was signed for', () => {
  const { organizer } = extracts.get(3).accounts;
  const exchange = rowOf(3, 7);
  const receiver = (to) => (listed) => {
    listed._embedded.records[0].to = to;
    return listed;
  };
  names(tried({ change: { [payout.number]: { operations: receiver(organizer) } } }), /^run 3, row 11: operation 1's to is "GDOEFDBG\w+", and the signed bytes say "GDNAWB2K\w+"$/);
  names(tried({ change: { [exchange.number]: { operations: receiver(extracts.get(3).accounts.guest) } } }), /^run 3, row 7: operation 1's to is "GDNAWB2K\w+", and the signed bytes say "GDOEFDBG\w+"$/);
});

test('each field of each kind of record: what the signed bytes decide is named when it differs, and the rest is on the list of Horizon\'s word', () => {
  const kinds = new Map();
  for (const row of runs.flatMap(({ rows }) => rows)) {
    const [record, listed] = [recordOf(row.number, 'transaction'), recordOf(row.number, 'operations')._embedded.records];
    const kind = `${listed.map(({ type, function: what = '', asset_balance_changes: changes }) => `${type} ${what} ${Boolean(changes)}`).join()} ${record.memo_type}`;
    if (!kinds.has(kind)) kinds.set(kind, { row, record, listed });
  }
  assert.equal(kinds.size, 11);
  let tries = 0;
  for (const { row, record, listed } of kinds.values()) {
    assert.deepEqual(recordProblems(row.number, record, listed).problems, []);
    const wrong = (what, one, many) => {
      tries += 1;
      names(recordProblems(row.number, one, many), new RegExp(`^${what} is `));
    };
    // The envelope is the signed bytes themselves; the trials above change it.
    for (const field of [...Object.keys(record), 'a_new_field'].filter((one) => one !== 'envelope_xdr' && !HORIZON_SAYS.transaction.includes(one))) {
      wrong(`the record's ${field}`, { ...record, [field]: other(record[field]) }, listed);
    }
    listed.forEach((operation, index) => {
      const says = [...HORIZON_SAYS.operation, ...(HORIZON_SAYS[operation.type] ?? []), ...(operation.asset_balance_changes ? HORIZON_SAYS.swap : [])];
      for (const field of [...Object.keys(operation), 'a_new_field'].filter((one) => !says.includes(one) && one !== 'transaction_hash')) {
        wrong(`operation ${index + 1}'s ${field}`, record, listed.map((one, at) => (at === index ? { ...one, [field]: other(one[field]) } : one)));
      }
    });
  }
  assert.ok(tries > 250, `${tries} fields were tried`);
});

test('what is Horizon\'s word has to agree with the page, with our notes and with what was signed for', () => {
  const said = (row, field, value) => tried({ change: { [row.number]: { operations: (listed) => {
    listed._embedded.records[0][field] = value;
    return listed;
  } } } });
  names(said(rowOf(3, 7), 'source_amount', '9.4337038'), /^run 3, row 7: amount: /, /^run 3, row 7: the ledger's result names other amounts than the record$/, /^run 3, balance of organizer: the page says /);
  names(said(rowOf(3, 7), 'source_amount', '9.5000000'), /^run 3, row 7: more was taken than was signed for$/);
  names(said(payout, 'amount', '4.0000000'), /^run 3, row 11: less was delivered than was signed for$/, /^run 3, balance of guest: the page says /);
  const tryMove = (changed) => {
    try {
      return said(swap, 'asset_balance_changes', changed).problems.length;
    } catch {
      return 1; // What is no address or no asset at all ends the command with an error, and never with PASSED.
    }
  };
  const moves = recordOf(swap.number, 'operations')._embedded.records[0].asset_balance_changes;
  const { guest } = extracts.get(3).accounts;
  names(said(swap, 'asset_balance_changes', [moves[0], { ...moves[1], to: guest }]), /^run 3, row 5: its two movements are not those of a swap by this account$/);
  names(said(swap, 'asset_balance_changes', [...moves, moves[1]]), /^run 3, row 5: its two movements are not those of a swap by this account$/);
  names(said(swap, 'asset_balance_changes', [moves[0], { ...moves[1], amount: '30.0000000' }]), /^run 3, row 5: the swap gave less than was signed for$/);
  for (const [index, move] of moves.entries()) {
    for (const field of [...Object.keys(move), 'a_new_field']) {
      const changed = moves.map((one, at) => (at === index ? { ...one, [field]: field === 'asset_issuer' ? deposit.number : other(one[field]) } : one));
      assert.ok(tryMove(changed) > 0, `${index}, ${field}`);
    }
  }
  names(said(swap, 'id', '1'), /^run 3, row 5: operation 1's id and paging_token are not those that follow the transaction's$/);
  names(tried({ change: { [swap.number]: { transaction: (record) => ({ ...record, paging_token: '1' }) } } }), /^run 3, row 5: the record's paging_token is of another ledger$/);
  names(tried({ change: { [swap.number]: { operations: (listed) => ({ ...listed, more: 1 }) } } }), /^run 3, row 5: the list of its operations holds something more$/);
  for (const [field, value] of Object.entries({ ledger: 6498850, created_at: '2026-12-29T04:18:27Z', fee_charged: '101' })) {
    names(tried({ change: { [deposit.number]: { transaction: (record) => ({ ...record, [field]: value }) } } }), /^run 3, our notes: transactions\.7\.(ledger|at|feeChargedStroops) is /, /^run 3, row 8: (ledger|at|charged): the page says /);
  }
});
