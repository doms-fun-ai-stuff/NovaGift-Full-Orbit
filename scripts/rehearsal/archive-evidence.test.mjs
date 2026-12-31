import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { archiveEvidence, assertOutputDir, copyRefusal, defaultSources, describeOperation, fetchDates, fileRoles, findHashes, networkOf, parseSource, renderReadme, writeChecked } from './archive-evidence.mjs';
import { ROOT } from '../rig/lib/config.mjs';

// Built at run time so that no file in this folder spells out a home-directory path.
const HOME_ROOT = '/' + 'home';

const H1 = 'a'.repeat(63) + '1';
const H2 = 'b'.repeat(63) + '2';
const H3 = 'c'.repeat(63) + '3';

test('finds hashes under hash-like keys and in explorer links, once per place', () => {
  const found = findHashes({
    deposits: [{ label: 'Fund with wallet', hash: H1, explorer: `https://stellar.expert/explorer/testnet/tx/${H1}` }],
    payout: { txHash: H2.toUpperCase() },
    note: 'not a hash: ' + 'd'.repeat(64),
  });
  assert.deepEqual(found.map((f) => f.hash).sort(), [H1, H2]);
  assert.match(found.find((f) => f.hash === H1).label, /deposits\[0\]: label Fund with wallet/);
});

test('tells Testnet evidence from sim evidence', () => {
  assert.equal(networkOf({ mode: 'testnet' }), 'testnet');
  assert.equal(networkOf({ mode: 'simulation' }), 'sim');
  assert.equal(networkOf({ horizon: 'http://127.0.0.1:24080' }), 'sim');
  assert.equal(networkOf({ config: {} }), 'unknown');
});

test('describes operations from Horizon records', () => {
  const G = Keypair.random().publicKey();
  assert.match(describeOperation({ type: 'payment', asset_type: 'native', amount: '3.0000000', from: G, to: G }), /payment of 3 XLM/);
  assert.match(describeOperation({ type: 'create_account', funder: G, account: G, starting_balance: '3.0000000' }), /creates .* with 3 XLM/);
  assert.match(describeOperation({ type: 'path_payment_strict_send', from: G, to: G, source_asset_type: 'native', source_amount: '3.0000000', asset_type: 'credit_alphanum4', asset_code: 'USDC', amount: '0.5000000' }), /receives 0.5 USDC/);
});

test('refuses to write anything that looks like a secret key; refuses to copy private details', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-archive-'));
  try {
    assert.throws(() => writeChecked(join(dir, 'x.json'), JSON.stringify({ k: Keypair.random().secret() })), /secret key/);
    assert.equal(existsSync(join(dir, 'x.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(copyRefusal('{"to":"guest@example.test"}'), 'holds an email address');
  assert.equal(copyRefusal('{"u":"http://127.0.0.1:1/claim/AB12"}'), 'holds a claim link');
  assert.equal(copyRefusal('{"db":"postgresql://u:p@127.0.0.1/x"}'), 'holds a database URL');
  assert.equal(copyRefusal(JSON.stringify({ k: Keypair.random().secret() })), 'looks like it holds a secret key');
  assert.equal(copyRefusal('{"hash":"' + H1 + '"}'), null);
  assert.equal(copyRefusal(`{"file":"${HOME_ROOT}/someone/projects/x/tests/a.spec.ts"}`), 'holds a home-directory path');
  assert.equal(copyRefusal('{"file":"/' + 'Users/someone/x.json"}'), 'holds a home-directory path');
  assert.equal(copyRefusal('{"file":"C:\\\\Users\\\\someone\\\\x.json"}'), 'holds a home-directory path');
  assert.equal(copyRefusal('{"href":"https://horizon-testnet.stellar.org/transactions/' + H1 + '"}'), null);
});

test('default sources are this repository\'s own folders only; others come from --source GROUP=DIR', () => {
  const root = mkdtempSync(join(tmpdir(), 'ng-archive-root-'));
  try {
    const ev = join(root, 'docs', 'evidence');
    assert.deepEqual(defaultSources(root, ev), [{ dir: ev, group: 'docs-evidence' }]);
    mkdirSync(join(root, 'test-results'));
    assert.deepEqual(defaultSources(root, ev).map((s) => s.group), ['docs-evidence', 'test-results']);
    assert.ok(defaultSources(root, ev).every((s) => s.dir.startsWith(root)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  assert.deepEqual(parseSource('full-orbit-test-results=/data/baseline/test-results'), { dir: '/data/baseline/test-results', group: 'full-orbit-test-results' });
  assert.deepEqual(parseSource('/data/baseline/test-results'), { dir: '/data/baseline/test-results', group: 'test-results' });
  assert.deepEqual(parseSource('docs/evidence', '/repo'), { dir: '/repo/docs/evidence', group: 'evidence' });
});

test('writes only inside a dated folder under docs/evidence/archive/', () => {
  const ev = '/x/docs/evidence';
  assert.throws(() => assertOutputDir(ev, [], ev), /archive/);
  assert.throws(() => assertOutputDir(ev + '/archive', [], ev), /archive/);
  assert.throws(() => assertOutputDir('/x/elsewhere/2026-12-19', [], ev), /archive/);
  assert.doesNotThrow(() => assertOutputDir(ev + '/archive/2026-12-19', [ev], ev));
});

test('archives each Testnet hash once, reports one Horizon lacks, skips sim files, copies sources unchanged', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ng-archive-'));
  try {
    const evidenceDir = join(root, 'docs', 'evidence');
    const other = join(root, 'other');
    mkdirSync(evidenceDir, { recursive: true });
    mkdirSync(other);
    const testnetText = JSON.stringify({ mode: 'testnet', deposits: [{ label: 'deposit', hash: H1 }], payouts: [{ hash: H2 }] });
    writeFileSync(join(evidenceDir, 'rig-testnet.json'), testnetText);
    writeFileSync(join(other, 'copy.json'), JSON.stringify({ mode: 'testnet', hash: H1 }));
    writeFileSync(join(other, 'sim.json'), JSON.stringify({ mode: 'sim', hash: H3 }));
    writeFileSync(join(other, 'mail.json'), JSON.stringify({ mode: 'sim', to: 'guest@example.test' }));
    writeFileSync(join(other, 'report.json'), JSON.stringify({ config: { rootDir: `${HOME_ROOT}/someone/projects/app/tests` } }));
    // A copy left by an earlier run, from before the home-path rule: the rerun must remove it.
    mkdirSync(join(evidenceDir, 'archive', '2026-12-19', 'sources', 'other'), { recursive: true });
    writeFileSync(join(evidenceDir, 'archive', '2026-12-19', 'sources', 'other', 'report.json'), 'stale');
    const logs = [];
    const G = Keypair.random().publicKey();
    const requests = [];
    const client = {
      baseUrl: 'https://horizon-testnet.stellar.org',
      get used() { return requests.length; },
      async get(path) {
        requests.push(path);
        const hash = path.split('/')[2].split('?')[0];
        if (hash !== H1) return { status: 404, body: null };
        if (path.includes('/operations')) return { status: 200, body: { _embedded: { records: [{ type: 'payment', asset_type: 'native', amount: '3.0000000', from: G, to: G }] } } };
        return { status: 200, body: { hash: H1, ledger: 7, created_at: '2026-12-19T00:00:00Z', fee_charged: '100', successful: true, envelope_xdr: 'AAAA' } };
      },
    };
    const outDir = join(evidenceDir, 'archive', '2026-12-19');
    const result = await archiveEvidence({ sources: [{ dir: evidenceDir, group: 'docs-evidence' }, { dir: other, group: 'other' }], outDir, client, evidenceDir, log: (line) => logs.push(line) });
    assert.equal(existsSync(join(outDir, 'sources', 'other', 'report.json')), false, 'the stale copy with a home path is gone');
    assert.ok(logs.some((line) => /not copied: other\/report.json \(holds a home-directory path\); removed the copy/.test(line)));
    const manifest = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8'));
    assert.deepEqual(manifest.sources.find((s) => s.file === 'other/report.json'), { file: 'other/report.json', network: 'unknown', role: 'other', sha256: manifest.sources.find((s) => s.file === 'other/report.json').sha256, hashes: 0, copied: false, reason: 'holds a home-directory path' });
    assert.equal(result.hashes.size, 2, 'H1 (twice) and H2; the sim file is not queried');
    assert.deepEqual(result.missing.map((m) => m.hash), [H2]);
    assert.equal(requests.filter((p) => p.includes(H3)).length, 0);
    assert.equal(readFileSync(join(outDir, 'sources', 'docs-evidence', 'rig-testnet.json'), 'utf8'), testnetText);
    assert.equal(existsSync(join(outDir, 'sources', 'other', 'mail.json')), false);
    const index = readFileSync(join(outDir, 'INDEX.md'), 'utf8');
    assert.match(index, new RegExp(`${H1}\` \\| 7 \\| 2026-12-19T00:00:00Z \\| payment of 3 XLM`));
    assert.match(index, /not returned by Horizon \(HTTP 404\)/);
    assert.match(index, /mail.json \| sim \| other \| 0 \| no: holds an email address/);
    assert.match(readFileSync(join(outDir, 'README.md'), 'utf8'), /Testnet is reset/);
    // A second run fetches only what is still missing.
    const before = requests.length;
    // A new process gets a new client, so its count starts at zero.
    const rerunClient = { baseUrl: client.baseUrl, get used() { return requests.length - before; }, get: (path) => client.get(path) };
    await archiveEvidence({ sources: [{ dir: evidenceDir, group: 'docs-evidence' }, { dir: other, group: 'other' }], outDir, client: rerunClient, evidenceDir });
    assert.deepEqual(requests.slice(before), [`/transactions/${H2}`]);
    const rerun = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8'));
    assert.equal(rerun.runs.length, 2);
    assert.equal(rerun.horizonRequestsTotal, requests.length, 'the manifest keeps every run\'s request count');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a Friendbot creation names Friendbot and the operation source, and the channel account that sent and paid for it', () => {
  const dir = join(ROOT, 'docs', 'evidence', 'archive', '2026-12-20', 'horizon');
  const hash = 'e0c65c81f9f45a1f925ee174a41c4747272437a6c9e2f0a8a2126a78b2c14414';
  const tx = JSON.parse(readFileSync(join(dir, `${hash}.transaction.json`), 'utf8'));
  const [op] = JSON.parse(readFileSync(join(dir, `${hash}.operations.json`), 'utf8'))._embedded.records;
  assert.equal(describeOperation(op), 'create_account: GAIH3...ZNSR creates GAPU5...NII7 with 10000 XLM', 'without the transaction, as before');
  assert.equal(
    describeOperation(op, { tx, friendbot: true, who: (key) => (key === op.account ? 'volunteer-night.usdcGuest' : key.slice(0, 5) + '...' + key.slice(-4)) }),
    'create_account: Friendbot (operation source GAIH3...ZNSR) creates volunteer-night.usdcGuest with 10000 XLM; transaction source and fee payer GALUV...5LDI (a Friendbot channel account, not the operation source)',
  );
  const G = Keypair.random().publicKey();
  assert.equal(describeOperation({ type: 'payment', asset_type: 'native', amount: '1.0000000', from: G, to: G, source_account: G }, { tx: { source_account: G, fee_account: G } }).includes('transaction source'), false, 'nothing to add when the sender sent and paid');
});

test('the README gives the UTC date of the runs that fetched records, whatever the local date was', () => {
  // The 2026-12-19 archive: fetched at 19:42 on 2026-12-19 in US Eastern time, which is 2026-12-20 in UTC.
  const runs = [{ generatedAt: '2026-12-20T00:42:30.785Z', horizonRequests: 90 }, { generatedAt: '2026-12-20T02:07:48.680Z', horizonRequests: 0 }];
  assert.deepEqual(fetchDates(runs), ['2026-12-20']);
  assert.deepEqual(fetchDates([{ generatedAt: '2026-12-19T23:59:59Z', horizonRequests: 5 }, { generatedAt: '2026-12-20T00:00:01Z', horizonRequests: 1 }]), ['2026-12-19', '2026-12-20']);
  const readme = renderReadme({ outDir: '/x/docs/evidence/archive/2026-12-19', hashes: new Map(), missing: [], files: [], fetched: fetchDates(runs) });
  assert.match(readme, /fetched from https:\/\/horizon-testnet\.stellar\.org on 2026-12-20 \(UTC\)/);
  assert.doesNotMatch(readme, /on 2026-12-19/);
});

test('the index labels accounts once, says which audit report is final, shows notes and corrected labels; identical copies are left alone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ng-archive-labels-'));
  try {
    const evidenceDir = join(root, 'docs', 'evidence');
    const runs = join(root, 'runs');
    mkdirSync(evidenceDir, { recursive: true });
    mkdirSync(runs);
    const [host, guest, funder, channel] = [0, 1, 2, 3].map(() => Keypair.random().publicKey());
    const testnet = { mode: 'testnet', horizonUrl: 'https://horizon-testnet.stellar.org' };
    writeFileSync(join(runs, 'snapshot.json'), JSON.stringify({ ...testnet, kind: 'novagift-rehearsal-snapshot', ledger: { sequence: 1 }, accounts: { host: { publicKey: host, exists: true }, guestB: { publicKey: guest, exists: false } } }));
    const fresh = Keypair.random().publicKey();
    writeFileSync(join(runs, 'rig-testnet.json'), JSON.stringify({ ...testnet, accounts: { host, guestB: fresh }, deposits: [], payouts: [{ label: 'guest B, account created by the payout', hash: H1, source: host, destination: fresh, operation: 'create_account', amount: '3 XLM' }] }));
    writeFileSync(join(runs, 'run.json'), JSON.stringify({ ...testnet, kind: 'novagift-rehearsal-run', accounts: { 'persona.guestB': guest }, transactions: [{ label: 'Friendbot creates guest B (funded by the lead)', kind: 'friendbot', hash: H2, source: funder, destination: guest }] }));
    writeFileSync(join(runs, 'audit-report-old.json'), JSON.stringify({ ...testnet, generatedAt: '2026-12-20T05:00:00Z', evidenceNames: [], checks: [], transactions: [{ label: 'old', hash: H1 }] }));
    writeFileSync(join(runs, 'audit-report-new.json'), JSON.stringify({ ...testnet, kind: 'novagift-rehearsal-audit-report', generatedAt: '2026-12-20T06:00:00Z', evidenceNames: [], checks: [], transactions: [{ label: 'new', hash: H1 }] }));
    writeFileSync(join(runs, 'setup.supplement.json'), JSON.stringify({ ...testnet, kind: 'novagift-rehearsal-run', writtenAfterRun: { at: '2026-12-20T07:00:00Z' }, accounts: {}, transactions: [{ label: 'setup', hash: H2 }] }));
    writeFileSync(join(runs, 'label-notes.json'), JSON.stringify({ kind: 'novagift-label-notes', notes: [{ term: 'guest B', note: 'two accounts' }], relabel: [{ hash: H2, original: 'Friendbot creates guest B (funded by the lead)', label: 'Friendbot creates guest B' }] }));
    const records = {
      [H1]: { tx: { hash: H1, ledger: 7, created_at: '2026-12-20T05:10:00Z', fee_charged: '100', successful: true, source_account: host, fee_account: host }, ops: [{ type: 'create_account', source_account: host, funder: host, account: fresh, starting_balance: '3.0000000' }] },
      [H2]: { tx: { hash: H2, ledger: 6, created_at: '2026-12-20T05:05:00Z', fee_charged: '100', successful: true, source_account: channel, fee_account: channel }, ops: [{ type: 'create_account', source_account: funder, funder, account: guest, starting_balance: '10000.0000000' }] },
    };
    const client = {
      baseUrl: 'https://horizon-testnet.stellar.org',
      used: 0,
      async get(path) {
        const hash = path.split('/')[2].split('?')[0];
        return path.includes('/operations') ? { status: 200, body: { _embedded: { records: records[hash].ops } } } : { status: 200, body: records[hash].tx };
      },
    };
    const outDir = join(evidenceDir, 'archive', '2026-12-20');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'CORRECTIONS.md'), '# Corrections\n');
    const result = await archiveEvidence({ sources: [{ dir: runs, group: 'runs' }], outDir, client, evidenceDir });
    const index = readFileSync(join(outDir, 'INDEX.md'), 'utf8');
    assert.match(index, /\| guestB \(\.\.\.[A-Z2-7]{4,}\) \| `[A-Z2-7]{56}` \| guestB in runs\/snapshot\.json; persona\.guestB in runs\/run\.json \|/, 'the snapshot name, tailed: two accounts are called guestB');
    assert.match(index, /\| volunteer-night\.guestB \(\.\.\.[A-Z2-7]{4,}\) \| `[A-Z2-7]{56}` \| guestB in runs\/rig-testnet\.json \|/, 'the journey\'s guestB is qualified with its journey');
    assert.match(index, /create_account: Friendbot \(operation source G[A-Z2-7]{4}\.\.\.[A-Z2-7]{4}\) creates guestB \(\.\.\.[A-Z2-7]{4,}\) with 10000 XLM; transaction source and fee payer G[A-Z2-7]{4}\.\.\.[A-Z2-7]{4} \(a Friendbot channel account, not the operation source\)/);
    assert.match(index, /Friendbot creates guest B, kind friendbot \[corrected label, note R1\]/);
    assert.match(index, /runs\/audit-report-new\.json \| testnet \| audit report: the final one \(latest\)/);
    assert.match(index, /runs\/audit-report-old\.json \| testnet \| audit report: superseded by runs\/audit-report-new\.json, kept unchanged/);
    assert.match(index, /runs\/setup\.supplement\.json \| testnet \| supplement written after the run, from the ledger/);
    assert.match(index, /\[note 1\]/);
    assert.match(index, /R1\. `[0-9a-f]{12}\.\.\.`: shown as "Friendbot creates guest B"; the source file says "Friendbot creates guest B \(funded by the lead\)"/);
    const readme = readFileSync(join(outDir, 'README.md'), 'utf8');
    assert.match(readme, /Which audit report is final: `runs\/audit-report-new\.json`, the latest\. The earlier audit report\(s\) `runs\/audit-report-old\.json` are superseded/);
    assert.match(readme, /Supplements: `runs\/setup\.supplement\.json` was written after the run/);
    assert.match(readme, /`CORRECTIONS\.md` says what was mislabelled/);
    assert.deepEqual(fileRoles(result.files).final.name, 'audit-report-new.json');
    // A rerun leaves copies that already match their source untouched.
    const copy = join(outDir, 'sources', 'runs', 'rig-testnet.json');
    const before = statSync(copy).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await archiveEvidence({ sources: [{ dir: runs, group: 'runs' }], outDir, client, evidenceDir });
    assert.equal(statSync(copy).mtimeMs, before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('home folders are refused in every spelling: JSON-escaped, URL-encoded, a leading ~/ and WSL paths from Windows', () => {
  // Built from pieces so that this file itself spells out no home path.
  const h = 'ho' + 'me';
  const bs = '\\';
  const refused = [
    JSON.stringify({ file: `/${h}/someone/x.json` }),
    `{"file":"${bs}/${h}${bs}/someone${bs}/x.json"}`,
    `{"file":"${bs}${bs}/${h}${bs}${bs}/someone"}`,
    `{"url":"file:%2F${h}%2Fsomeone%2Fx.json"}`,
    `{"url":"file:%2f${h}/someone"}`,
    '{"file":"~' + '/projects/x.json"}',
    'see ~' + '/x.json',
    JSON.stringify({ file: `${bs}${bs}wsl.localhost${bs}Ubuntu${bs}${h}${bs}someone` }),
    JSON.stringify({ file: `${bs}${bs}wsl$${bs}Ubuntu${bs}${h}${bs}someone` }),
    `{"file":"//wsl.localhost/Ubuntu/${h}/someone"}`,
  ];
  for (const text of refused) assert.equal(copyRefusal(text), 'holds a home-directory path', text);
  for (const text of ['{"href":"https://horizon-testnet.stellar.org/accounts/GABC"}', '{"note":"about 3~4 XLM"}', '{"page":"/homepage/x"}', '{"path":"a~/b"}']) assert.equal(copyRefusal(text), null, text);
});

test('home folders are refused when double-encoded, unicode-escaped, named after a tilde or written with the HOME variable', () => {
  // Built from pieces so that this file itself spells out no home path.
  const h = 'ho' + 'me';
  const u = String.fromCharCode(92) + 'u002F';
  const refused = [
    '{"url":"file:%25' + '2F' + h + '%25' + '2Fsomeone"}',
    '{"file":"' + u + h + u + 'someone"}',
    '{"file":"' + u + 'Users' + u + 'someone"}',
    '{"file":"~' + 'someone/projects/x.json"}',
    '{"file":"$' + 'HOME/projects/x.json"}',
    '{"file":"$' + '{HOME}/x.json"}',
  ];
  for (const text of refused) assert.equal(copyRefusal(text), 'holds a home-directory path', text);
  for (const text of ['{"note":"about ~3 XLM"}', '{"note":"5 XLM a month, $5/month"}', '{"note":"HOME page"}', '{"code":"%252Fabc"}']) assert.equal(copyRefusal(text), null, text);
});
