#!/usr/bin/env node
// Dated archive of the Testnet evidence: Horizon's own records of every cited
// transaction, kept in the repository because a Testnet reset erases them.
//
//   node scripts/rehearsal/archive-evidence.mjs [--date YYYY-MM-DD] [--source [GROUP=]DIR]... [--dry-run]
//
// Reads every JSON file directly in each source directory, read only. Default:
// this repository's docs/evidence/ (group docs-evidence) and, when it exists,
// its test-results/ (group test-results). Any other folder comes only from
// --source; GROUP names its folder under sources/ (default: the folder's own
// name), so a rerun can keep the group names an earlier archive used. It finds
// every transaction hash in the files that describe Testnet, and saves
// Horizon's transaction record and its operations under
// docs/evidence/archive/<date>/horizon/. Source files are copied beside them
// unchanged (a file holding anything that looks like a secret key, an email
// address, a claim link, a database URL, a sign-in token or a home-directory
// path is not copied, an earlier copy of it is removed, and
// the index says why). Writes INDEX.md, README.md and manifest.json. Read-only
// Horizon traffic: at most 2 requests a second and 300 in total; it stops on
// repeated HTTP 429. Hashes already archived are not fetched again.
// Never writes to docs/evidence/*.json or to a source directory.
//
// Labels: accounts are named by one label each (lib/account-labels.mjs, from
// the snapshot and the evidence files among the sources), with an Accounts
// table that gives each label's key. A Friendbot creation names Friendbot and
// the operation's source, and the transaction's source and fee payer apart.
// The source table says what each file is: run evidence, the snapshot, an
// audit report (the latest is final; earlier ones are superseded), a supplement
// written after the run, or label notes (a file of kind novagift-label-notes:
// notes on terms, and corrected labels by hash, shown in the index). The README
// gives the UTC date(s) the records were fetched, says which audit report is
// final, and points to CORRECTIONS.md and superseded/ when they exist. A copy
// already identical to its source is left untouched.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ROOT, TESTNET_HORIZON } from '../rig/lib/config.mjs';
import { EVIDENCE_DIR } from '../rig/lib/evidence.mjs';
import { formatXlm, toStroops } from '../rig/lib/horizon.mjs';
import { createHorizonClient } from './lib/horizon-client.mjs';
import { labelAccounts, termIn } from './lib/account-labels.mjs';
import { HOME_PATH_PATTERNS } from './lib/home-paths.mjs';
import { adaptJourneyEvidence, isJourneyEvidence, isRunEvidence } from './lib/journey-evidence.mjs';

const SECRET_KEY = /\bS[A-Z2-7]{55}\b/;
const NOT_COPIED = [
  [/\bS[A-Z2-7]{55}\b/, 'looks like it holds a secret key'],
  [/[^\s@"'<>()]+@[^\s@"'<>()]+\.[a-z]{2,}/i, 'holds an email address'],
  [/\/(claim-pass|qr-claim|claim)\b|[?&](code|token)=/i, 'holds a claim link'],
  [/postgres(ql)?:\/\//i, 'holds a database URL'],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'holds a sign-in token'],
  // A user's home folder in any spelling lib/home-paths.mjs knows: plain, escaped, encoded, a leading tilde, Windows, WSL, the HOME variable.
  ...HOME_PATH_PATTERNS.map((pattern) => [pattern, 'holds a home-directory path']),
];
const HASH = /^[0-9a-f]{64}$/i;
const HASH_KEY = /^(hash|tx_?hash|transaction_?hash)$|Hash$/i;
const EXPLORER_TX = /\/tx\/([0-9a-f]{64})\b/gi;
const LABEL_KEYS = ['label', 'step', 'name', 'what', 'kind', 'type', 'role', 'guest', 'recipientRole', 'from', 'to', 'asset'];

/** Testnet, sim or unknown, from the fields the rig's evidence writers use. */
export function networkOf(record) {
  const text = [record?.mode, record?.network, record?.horizon, record?.horizonUrl].filter(Boolean).join(' ').toLowerCase();
  if (/testnet/.test(text)) return 'testnet';
  if (/\bsim\b|simulation|127\.0\.0\.1|localhost/.test(text)) return 'sim';
  return 'unknown';
}

/** Every transaction hash in a record: [{ hash, path, label }]. A hash appears once per path. */
export function findHashes(record) {
  const found = [];
  const walk = (value, path, parent) => {
    if (Array.isArray(value)) return value.forEach((item, i) => walk(item, `${path}[${i}]`, value));
    if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        const kind = typeof value.kind === 'string' ? value.kind : undefined;
        if (typeof item === 'string' && HASH_KEY.test(key) && HASH.test(item)) found.push({ hash: item.toLowerCase(), path: `${path}.${key}`, label: labelFor(value, path), kind });
        else if (typeof item === 'string') for (const m of item.matchAll(EXPLORER_TX)) found.push({ hash: m[1].toLowerCase(), path: `${path}.${key}`, label: labelFor(value, path), kind });
        else walk(item, `${path}.${key}`, value);
      }
    }
  };
  walk(record, '$', null);
  const unique = new Map();
  for (const entry of found) if (!unique.has(entry.hash + entry.path.replace(/\.(explorer|[a-z]*url)$/i, '.hash'))) unique.set(entry.hash + entry.path.replace(/\.(explorer|[a-z]*url)$/i, '.hash'), entry);
  return [...unique.values()];
}

function labelFor(object, path) {
  const parts = LABEL_KEYS.filter((k) => typeof object[k] === 'string' || typeof object[k] === 'number').map((k) => `${k} ${object[k]}`);
  const where = path.replace(/^\$\.?/, '') || 'top level';
  return parts.length ? `${where}: ${parts.slice(0, 3).join(', ')}` : where;
}

const short = (key) => (key ? key.slice(0, 5) + '...' + key.slice(-4) : '?');
const assetName = (op, prefix = '') => (op[prefix + 'asset_type'] === 'native' ? 'XLM' : op[prefix + 'asset_code'] ?? '?');
const amount = (value, asset = 'XLM') => formatXlm(toStroops(value)).replace(/ XLM$/, ' ' + asset);

/**
 * One line saying what an operation did, from Horizon's operation record.
 * Options: tx (the transaction record: its source and fee payer are named when
 * they differ from the operation's source), who (key -> name; default the
 * short key), friendbot (the evidence calls it a Friendbot creation).
 */
export function describeOperation(op, { tx = null, who = short, friendbot = false } = {}) {
  const opSource = op.source_account ?? tx?.source_account;
  const payer = tx ? tx.fee_account ?? tx.source_account : null;
  let note = '';
  if (tx && tx.source_account === payer && tx.source_account !== opSource) note = `; transaction source and fee payer ${who(tx.source_account)}${friendbot ? ' (a Friendbot channel account, not the operation source)' : ' (not the operation source)'}`;
  else if (tx && tx.source_account !== payer) note = `; transaction source ${who(tx.source_account)}, fee payer ${who(payer)}`;
  switch (op.type) {
    case 'payment':
      return `payment of ${amount(op.amount, assetName(op))} from ${who(op.from)} to ${who(op.to)}${note}`;
    case 'create_account':
      return `create_account: ${friendbot ? `Friendbot (operation source ${short(op.funder)})` : who(op.funder)} creates ${who(op.account)} with ${amount(op.starting_balance)}${note}`;
    case 'path_payment_strict_send':
    case 'path_payment_strict_receive':
      return `path payment: ${who(op.from)} sends ${amount(op.source_amount, assetName(op, 'source_'))}, ${who(op.to)} receives ${amount(op.amount, assetName(op))}${note}`;
    case 'change_trust':
      return `change_trust: ${who(op.trustor ?? op.source_account)} ${Number(op.limit) === 0 ? 'removes' : 'adds'} a ${op.asset_code ?? '?'} trustline${note}`;
    default:
      return `${op.type} by ${who(op.source_account)}${note}`;
  }
}

export const isAuditReport = (record) => record?.kind === 'novagift-rehearsal-audit-report' || (Array.isArray(record?.checks) && Array.isArray(record?.transactions) && Array.isArray(record?.evidenceNames));
export const isSupplement = (record) => Boolean(record?.writtenAfterRun);
export const isLabelNotes = (record) => record?.kind === 'novagift-label-notes';

/** What each source file is: { role, text } (the text is what the index says). */
export function fileRoles(files) {
  const reports = files.filter((f) => isAuditReport(f.record)).sort((a, b) => String(a.record.generatedAt).localeCompare(String(b.record.generatedAt)));
  const final = reports.at(-1);
  const roles = new Map();
  for (const f of files) {
    const r = f.record;
    let role = 'other';
    let text = 'other';
    if (isAuditReport(r)) {
      role = f === final ? 'final audit report' : 'superseded audit report';
      text = f === final ? 'audit report: the final one (latest)' : `audit report: superseded by ${final.group}/${final.name}, kept unchanged`;
    } else if (isSupplement(r)) [role, text] = ['supplement', `supplement written after the run, from the ledger (${r.writtenAfterRun.at})`];
    else if (r?.kind === 'novagift-rehearsal-snapshot') [role, text] = ['snapshot', 'snapshot taken before the first transaction'];
    else if (isLabelNotes(r)) [role, text] = ['label notes', 'notes on labels, written after the run'];
    else if (isRunEvidence(r) || isJourneyEvidence(r)) [role, text] = ['evidence', 'evidence written by the run'];
    roles.set(f, { role, text });
  }
  return { roles, final };
}

/** One label per account, from the snapshot and the run's evidence files among the sources (Testnet only). */
export function labelsFromFiles(files) {
  const testnet = files.filter((f) => f.network === 'testnet' && f.record);
  const snapshotFile = testnet.find((f) => f.record.kind === 'novagift-rehearsal-snapshot');
  const evidences = testnet
    .filter((f) => isRunEvidence(f.record) || isJourneyEvidence(f.record))
    .map((f) => ({ name: `${f.group}/${f.name}`, record: isRunEvidence(f.record) ? f.record : adaptJourneyEvidence(f.record, f.name) }));
  return labelAccounts({ snapshot: snapshotFile?.record ?? null, evidences, snapshotFile: snapshotFile ? `${snapshotFile.group}/${snapshotFile.name}` : 'snapshot' });
}

/** Notes on labels from every label-notes file: { notes: [{ term, note }], relabel: [{ hash, label, original?, why? }] }. */
export function labelNotesFrom(files) {
  const notes = [];
  const relabel = [];
  for (const f of files.filter((x) => isLabelNotes(x.record))) {
    notes.push(...(f.record.notes ?? []));
    relabel.push(...(f.record.relabel ?? []));
  }
  return { notes, relabel };
}

/** The UTC dates (YYYY-MM-DD) of the runs that fetched records from Horizon. */
export function fetchDates(runs) {
  const fetched = runs.filter((run) => run.horizonRequests > 0);
  return [...new Set((fetched.length ? fetched : runs).map((run) => new Date(run.generatedAt).toISOString().slice(0, 10)))].sort();
}

/** Writes a file only if nothing in it looks like a secret key. */
export function writeChecked(path, text) {
  if (SECRET_KEY.test(text)) throw new Error(`refusing to write ${basename(path)}: it holds something that looks like a secret key`);
  writeFileSync(path, text, { mode: 0o644 });
}

/** Why a source file may not be copied unchanged, or null. */
export function copyRefusal(text) {
  for (const [pattern, reason] of NOT_COPIED) if (pattern.test(text)) return reason;
  return null;
}

const GROUP = /^[a-z0-9][a-z0-9._-]*$/i;

/** "GROUP=DIR" or "DIR" -> { dir, group }; the group defaults to the folder's own name. */
export function parseSource(value, cwd = process.cwd()) {
  const at = value.indexOf('=');
  const named = at > 0 && GROUP.test(value.slice(0, at));
  const dir = resolve(cwd, named ? value.slice(at + 1) : value);
  const group = named ? value.slice(0, at) : basename(dir);
  if (!GROUP.test(group)) throw new Error(`--source ${value}: the group name must be letters, digits, dot, dash or underscore`);
  return { dir, group };
}

/** This repository's own evidence folders: docs/evidence, and test-results when it exists. */
export function defaultSources(root = ROOT, evidenceDir = EVIDENCE_DIR) {
  const testResults = join(root, 'test-results');
  return [{ dir: evidenceDir, group: 'docs-evidence' }, ...(existsSync(testResults) ? [{ dir: testResults, group: 'test-results' }] : [])];
}

function listJson(dir) {
  return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith('.json')).map((d) => join(dir, d.name)).sort();
}

/** Refuses any output directory that is not a dated folder under docs/evidence/archive/. */
export function assertOutputDir(outDir, sources, evidenceDir = EVIDENCE_DIR) {
  const out = resolve(outDir);
  const archiveRoot = resolve(evidenceDir, 'archive') + sep;
  if (!out.startsWith(archiveRoot) || !/^\d{4}-\d{2}-\d{2}$/.test(basename(out))) throw new Error(`the archive goes in docs/evidence/archive/<date>/, not ${out}`);
  for (const source of sources) if (out.startsWith(resolve(source) + sep) && resolve(source) !== resolve(evidenceDir)) throw new Error(`refusing to write inside a source directory (${source})`);
}

export async function archiveEvidence({ sources, outDir, client, dryRun = false, log = () => {}, evidenceDir = EVIDENCE_DIR }) {
  assertOutputDir(outDir, sources.map((s) => (typeof s === 'string' ? s : s.dir)), evidenceDir);
  const horizonDir = join(outDir, 'horizon');
  const files = [];
  for (const { dir, group } of sources.map((s) => (typeof s === 'string' ? { dir: s, group: basename(s) } : s))) {
    for (const path of listJson(dir)) {
      const text = readFileSync(path, 'utf8');
      let record = null;
      try {
        record = JSON.parse(text);
      } catch {
        record = null;
      }
      files.push({ path, group, name: basename(path), text, record, network: record ? networkOf(record) : 'not JSON', sha256: createHash('sha256').update(text).digest('hex') });
    }
  }

  const hashes = new Map(); // hash -> { occurrences: [{ file, label }] }
  for (const f of files) {
    f.hashes = f.record ? findHashes(f.record) : [];
    if (f.network !== 'testnet') continue;
    for (const { hash, label, kind } of f.hashes) {
      if (!hashes.has(hash)) hashes.set(hash, { occurrences: [] });
      hashes.get(hash).occurrences.push({ file: `${f.group}/${f.name}`, label, kind });
    }
  }
  log(`${files.length} source files, ${hashes.size} unique Testnet transaction hashes`);
  if (dryRun) return { files, hashes, fetched: 0, missing: [], requests: client.used };

  mkdirSync(horizonDir, { recursive: true });
  const missing = [];
  const records = new Map();
  let fetched = 0;
  for (const hash of hashes.keys()) {
    const txPath = join(horizonDir, `${hash}.transaction.json`);
    const opsPath = join(horizonDir, `${hash}.operations.json`);
    if (existsSync(txPath) && existsSync(opsPath)) {
      records.set(hash, { tx: JSON.parse(readFileSync(txPath, 'utf8')), ops: JSON.parse(readFileSync(opsPath, 'utf8')) });
      continue;
    }
    const tx = await client.get(`/transactions/${hash}`);
    if (tx.status !== 200 || tx.body?.hash !== hash) {
      missing.push({ hash, status: tx.status });
      log(`${hash}: Horizon answered HTTP ${tx.status}`);
      continue;
    }
    const ops = await client.get(`/transactions/${hash}/operations?limit=200`);
    if (ops.status !== 200) {
      missing.push({ hash, status: ops.status, what: 'operations' });
      continue;
    }
    writeChecked(txPath, JSON.stringify(tx.body, null, 2) + '\n');
    writeChecked(opsPath, JSON.stringify(ops.body, null, 2) + '\n');
    records.set(hash, { tx: tx.body, ops: ops.body });
    fetched += 1;
  }

  const copied = [];
  for (const f of files) {
    const refusal = copyRefusal(f.text);
    f.copy = refusal ? { copied: false, reason: refusal } : { copied: true, to: `sources/${f.group}/${f.name}` };
    if (refusal) {
      // A copy an earlier run made before this rule existed is removed, so a rerun corrects the archive.
      const stale = join(outDir, 'sources', f.group, f.name);
      const removed = existsSync(stale);
      if (removed) rmSync(stale);
      log(`not copied: ${f.group}/${f.name} (${refusal})${removed ? '; removed the copy an earlier run made' : ''}`);
      continue;
    }
    mkdirSync(join(outDir, 'sources', f.group), { recursive: true });
    const copyPath = join(outDir, 'sources', f.group, f.name);
    // A copy already identical to its source is left untouched (same bytes, same file).
    if (!existsSync(copyPath) || readFileSync(copyPath, 'utf8') !== f.text) writeChecked(copyPath, f.text);
    copied.push(f.copy.to);
  }

  const manifestPath = join(outDir, 'manifest.json');
  const previous = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;
  const generatedAt = new Date().toISOString();
  // Every run that built this folder, with its own request count, so a rerun does not hide the first run's traffic.
  const runs = [
    ...(previous?.runs ?? (previous ? [{ generatedAt: previous.generatedAt, horizonRequests: previous.horizonRequests }] : [])),
    { generatedAt, horizonRequests: client.used },
  ];
  const labels = labelsFromFiles(files);
  const notes = labelNotesFrom(files);
  const { roles, final } = fileRoles(files);
  writeChecked(join(outDir, 'INDEX.md'), renderIndex({ hashes, records, missing, files, labels, notes, roles }));
  writeChecked(join(outDir, 'README.md'), renderReadme({
    outDir, hashes, missing, files, roles, final, fetched: fetchDates(runs),
    hasCorrections: existsSync(join(outDir, 'CORRECTIONS.md')), hasSuperseded: existsSync(join(outDir, 'superseded')),
  }));
  const manifest = {
    generatedAt,
    horizon: client.baseUrl,
    horizonRequests: client.used,
    horizonRequestsTotal: runs.reduce((sum, run) => sum + run.horizonRequests, 0),
    runs,
    hashes: [...hashes.keys()],
    archived: [...records.keys()].length,
    missing,
    sources: files.map((f) => ({ file: `${f.group}/${f.name}`, network: f.network, role: roles.get(f)?.role ?? 'other', sha256: f.sha256, hashes: f.hashes.length, ...f.copy })),
  };
  writeChecked(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  return { files, hashes, fetched, missing, records, requests: client.used, copied };
}

const cell = (text) => String(text ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** "[note 1]" for every note whose term appears in the text. */
const marks = (text, notes) => notes.map((n, i) => (termIn(text, n.term) ? ` [note ${i + 1}]` : '')).join('');

/** The labels a hash is cited under, with any corrected label applied (the original stays in the notes). */
function citedLabels(hash, occurrences, notes) {
  const fix = notes.relabel.find((r) => r.hash === hash);
  const labels = [...new Set(occurrences.map((o) => o.label))].map((label) => {
    if (!fix) return label;
    if (fix.original && label.includes(fix.original)) return label.split(fix.original).join(fix.label) + ` [corrected label, note R${notes.relabel.indexOf(fix) + 1}]`;
    return label;
  });
  const text = labels.join('; ');
  return text + marks(text, notes.notes);
}

export function renderIndex({ hashes, records, missing, files, labels = new Map(), notes = { notes: [], relabel: [] }, roles = new Map() }) {
  const who = (key) => labels.get(key)?.label ?? short(key);
  const rows = [];
  for (const [hash, { occurrences }] of hashes) {
    const r = records.get(hash);
    const cited = citedLabels(hash, occurrences, notes);
    const sources = [...new Set(occurrences.map((o) => o.file))].join(', ');
    if (!r) {
      const m = missing.find((x) => x.hash === hash);
      rows.push(`| ${cell(cited)} | \`${hash}\` | - | - | not returned by Horizon (HTTP ${m?.status ?? '?'}) | - | ${cell(sources)} |`);
      continue;
    }
    const friendbot = occurrences.some((o) => o.kind === 'friendbot');
    const ops = (r.ops?._embedded?.records ?? []).map((op) => describeOperation(op, { tx: r.tx, who, friendbot })).join('; ');
    const result = r.tx.successful ? '' : ' (FAILED on the ledger)';
    const memo = r.tx.memo ? ` memo "${r.tx.memo}"` : '';
    rows.push(`| ${cell(cited)} | \`${hash}\` | ${r.tx.ledger} | ${r.tx.created_at} | ${cell(ops + memo + result)} | ${r.tx.fee_charged} stroops | ${cell(sources)} |`);
  }
  const notCopied = files.filter((f) => f.copy && !f.copy.copied);
  const testnet = files.filter((f) => f.network === 'testnet');
  const count = (role) => testnet.filter((f) => roles.get(f)?.role === role).length;
  const kinds = [['evidence', 'run evidence file'], ['snapshot', 'snapshot'], ['final audit report', 'final audit report'], ['superseded audit report', 'superseded audit report'], ['supplement', 'supplement'], ['label notes', 'label notes file']]
    .filter(([role]) => count(role)).map(([role, words]) => `${count(role)} ${words}${count(role) > 1 ? 's' : ''}`);
  return [
    '# Testnet evidence archive: index',
    '',
    `${hashes.size} transaction hashes from ${testnet.length} Testnet files${kinds.length ? ` (${kinds.join(', ')})` : ''}; ${records.size} archived with Horizon's full record, ${missing.length} not returned. Horizon records are in \`horizon/\` (\`<hash>.transaction.json\`, \`<hash>.operations.json\`). Fees are what the ledger charged.`,
    '',
    ...(labels.size ? ["Accounts are named by one label each; the Accounts table below gives each label's key and the other names the files use. A Friendbot creation names Friendbot and the operation's source, and the transaction's source and fee payer apart.", ''] : []),
    '| Label (where the hash is cited) | Hash | Ledger | Time (UTC) | What the operation did | Fee charged | Source file |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    ...(labels.size ? [
      '## Accounts',
      '',
      '| Label | Public key | Also called (file) |',
      '| --- | --- | --- |',
      ...[...labels.values()].map((l) => `| ${cell(l.label)} | \`${l.publicKey}\` | ${cell(l.aliases.filter((a) => a.name !== l.label).map((a) => `${a.name} in ${a.file}`).join('; ') || '-')} |`),
      '',
    ] : []),
    '## Source files',
    '',
    '| File | Network | What it is | Hashes | Copied | SHA-256 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...files.map((f) => `| ${f.group}/${f.name} | ${f.network} | ${cell(roles.get(f)?.text ?? 'other')} | ${f.hashes.length} | ${f.copy?.copied ? 'yes, unchanged' : `no: ${f.copy?.reason}`} | \`${f.sha256.slice(0, 16)}...\` |`),
    '',
    notCopied.length ? 'Files not copied are listed for completeness; none of them names a transaction hash that is not archived above.' : 'Every source file was copied unchanged.',
    '',
    ...(notes.notes.length || notes.relabel.length ? [
      '## Notes on labels',
      '',
      ...notes.notes.map((n, i) => `${i + 1}. "${n.term}": ${n.note}`),
      ...notes.relabel.map((r, i) => `R${i + 1}. \`${r.hash.slice(0, 12)}...\`: shown as "${r.label}"${r.original ? `; the source file says "${r.original}"` : ''}${r.why ? `. ${r.why}` : ''}`),
      '',
    ] : []),
  ].join('\n');
}

const dateList = (dates) => (dates.length <= 1 ? dates.join('') : `${dates.slice(0, -1).join(', ')} and ${dates.at(-1)}`);

export function renderReadme({ outDir, hashes, missing, files, roles = new Map(), final = null, fetched = [new Date().toISOString().slice(0, 10)], hasCorrections = false, hasSuperseded = false }) {
  const date = basename(outDir);
  const name = (f) => `${f.group}/${f.name}`;
  const roleOf = (f) => roles.get(f)?.role;
  const byEvidence = new Set([...hashes].filter(([, h]) => h.occurrences.some((o) => roleOf(files.find((f) => name(f) === o.file)) === 'evidence')).map(([hash]) => hash));
  const others = hashes.size - byEvidence.size;
  const superseded = files.filter((f) => roleOf(f) === 'superseded audit report');
  const supplements = files.filter((f) => roleOf(f) === 'supplement');
  const cited = roles.size && others
    ? `the ${hashes.size} transaction hashes cited in the source files (${byEvidence.size} in the run's own evidence files; ${others} only in audit reports or supplements, because the audit found them on the ledger)`
    : `the ${hashes.size} transaction hashes cited in the evidence files`;
  const correction = [
    hasCorrections ? ' `CORRECTIONS.md` says what was mislabelled, how it reads now, and that no amount, hash or result changed.' : '',
    hasSuperseded ? ' `superseded/` holds this README, INDEX.md and manifest.json as they were before the correction.' : '',
  ].join('');
  return [
    `# Testnet evidence archive, ${date}`,
    '',
    `What this is: a dated, read-only copy of the Stellar Testnet records behind NovaGift's published evidence. For each of ${cited}, \`horizon/\` holds Horizon's full transaction record (including the envelope, result and fee) and its operation records, fetched from ${TESTNET_HORIZON} on ${dateList(fetched)} (UTC). \`sources/\` holds the files the hashes came from, copied unchanged, and \`INDEX.md\` lists every hash with its ledger, time, what it did, the fee charged and where it is cited.`,
    '',
    'Why: Stellar Testnet is reset from time to time, and a reset erases every transaction on it, so the explorer links in the evidence would stop working. This archive keeps what the ledger said while it still says it.',
    '',
    'Safety: the envelope of a confirmed transaction is public ledger data (anyone can read it from Horizon), so keeping it here discloses nothing new. No secret key, seed, sign-in token, email address, claim link, database URL or home-directory path is stored: the archiver refuses to write any file containing something shaped like a secret key and does not copy source files that hold any of the others.',
    '',
    `How it was made: \`node scripts/rehearsal/archive-evidence.mjs --date ${date}\` over the source groups listed below (a folder outside this repository's docs/evidence and test-results is given with \`--source GROUP=DIR\`; read-only Horizon calls, at most 2 a second and 300 in total). ${missing.length ? `${missing.length} hash(es) were not returned; see INDEX.md.` : 'Horizon returned every hash.'} \`manifest.json\` records the request count of every run and a SHA-256 of every source file.`,
    '',
    `Sources: ${[...new Set(files.map((f) => f.group))].join(', ')}.`,
    '',
    ...(final ? [`Which audit report is final: \`${name(final)}\`, the latest.${superseded.length ? ` The earlier audit report(s) ${superseded.map((f) => `\`${name(f)}\``).join(', ')} are superseded by it and kept unchanged for the record.` : ''}`, ''] : []),
    ...(supplements.length ? [`Supplements: ${supplements.map((f) => `\`${name(f)}\``).join(', ')} ${supplements.length > 1 ? 'were' : 'was'} written after the run, from the ledger, to fill gaps in the run's own evidence. Each says so in its \`writtenAfterRun\` field; none changes an amount, a hash or a result.`, ''] : []),
    ...(correction ? [`Corrections:${correction}`, ''] : []),
  ].join('\n');
}

async function main() {
  const { values } = parseArgs({
    options: { date: { type: 'string', default: new Date().toISOString().slice(0, 10) }, source: { type: 'string', multiple: true }, 'dry-run': { type: 'boolean', default: false } },
  });
  const sources = values.source?.length ? values.source.map((value) => parseSource(value)) : defaultSources();
  const groups = sources.map((s) => s.group);
  if (new Set(groups).size !== groups.length) throw new Error(`two sources share a group name (${groups.join(', ')}); name them with --source GROUP=DIR`);
  console.log(`[archive] sources: ${groups.join(', ')}`);
  const outDir = join(EVIDENCE_DIR, 'archive', values.date);
  const client = createHorizonClient({ baseUrl: TESTNET_HORIZON, ratePerSecond: 2, budget: 300, max429: 3, onEvent: (e) => e.type === '429' && console.log(`[archive] HTTP 429 (${e.consecutive} in a row); waiting`) });
  const result = await archiveEvidence({ sources, outDir, client, dryRun: values['dry-run'], log: (line) => console.log('[archive] ' + line) });
  console.log(`[archive] ${relative(ROOT, outDir)}: ${result.hashes.size} hashes, ${result.fetched} fetched now, ${result.missing.length} not returned, ${result.requests} Horizon requests`);
  if (result.missing.length) {
    for (const m of result.missing) console.log(`[archive] not returned: ${m.hash} (HTTP ${m.status})`);
    process.exitCode = 1;
  } else if (!values['dry-run']) console.log('[archive] PASS every cited Testnet transaction is archived with its Horizon record');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('[archive] FAIL ' + error.message);
    process.exitCode = 1;
  });
}
