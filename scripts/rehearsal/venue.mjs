#!/usr/bin/env node
// A venue client cohort shares a single loopback network with two organizer dashboards.
// Tenant, wallet and ticket values never leave this process in test evidence.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import { makeContext, fundedEvent } from './claim-throughput.mjs';
import { runExclusive, offset, save, audit } from './venue-run.mjs';
import { observe, stats } from './venue-resources.mjs';
const n = Number(process.argv[2]),
  profile = process.argv[3],
  ip = '127.0.0.1';
const profiles = ['burst', 'staggered'];
const flags = new Set(process.argv.slice(4));
assert([...flags].every((x) => ['--single', '--no-reauth'].includes(x)));
assert([12, 30, 60, 61, 100, 200, 500, 1000].includes(n) && profiles.includes(profile));
const ctx = makeContext(offset);
const digest = (v) => createHash('sha256').update(v).digest('hex');
const bins = (rows, key) =>
  rows.reduce((a, r) => {
    const k = key(r);
    a[k] = (a[k] ?? 0) + 1;
    return a;
  }, {});
const since = (t) => Date.now() - t;
let stage = 'setup',
  end = false;
const mark = (...v) => console.log('VENUE', offset, ...v);
const count = {};
const observeHttp = (name, status) => {
  const k = name + '_' + status;
  count[k] = (count[k] || 0) + 1;
};
async function call(g, kind, proof = true) {
  const opts = { method: 'GET', headers: {} };
  let path = '/api/qr/' + encodeURIComponent(g.code);
  if (proof && g.proof) opts.headers['X-Ticket-Proof'] = g.proof;
  if (kind === 'options')
    path = '/api/qr/payout-options?' + new URLSearchParams({ code: g.code, address: g.wallet });
  if (kind === 'claim') {
    path = '/api/qr/claim';
    opts.method = 'POST';
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify({ code: g.code, wallet: g.wallet });
    g.posts++;
  }
  const start = Date.now();
  try {
    const r = await fetch(ctx.api + path, {
      ...opts,
      signal: AbortSignal.timeout(kind === 'claim' ? 20000 : 15000),
    });
    const b = await r.json().catch(() => null);
    const at = Date.now();
    observeHttp(kind, r.status);
    if (b?.ticketProof) g.proof = b.ticketProof;
    return { at, ms: at - start, status: r.status, b, retry: Number(r.headers.get('retry-after')) };
  } catch {
    observeHttp(kind, 0);
    return { at: Date.now(), ms: since(start), status: 0, b: null };
  }
}
async function prepare() {
  const projectCount = n === 200 && !flags.has('--single') ? 2 : 1;
  const projects = [];
  for (let i = 0; i < projectCount; i++)
    projects.push(await fundedEvent(ctx, n / projectCount, 'Venue ' + offset + ' ' + (i + 1), ip));
  const guests = Array.from({ length: n }, (_, i) => {
    const project = i % projects.length;
    return {
      id: i + 1,
      project,
      code: projects[project].codes[Math.floor(i / projects.length)],
      wallet: Keypair.random().publicKey(),
      existing: i % 8 === 0 || i % 8 === 5,
      posts: 0,
      reads: 0,
      scenario: [
        'lostClaimReply',
        'lostReceipt',
        'closed',
        'refresh',
        'offline',
        'active',
        'active',
        'active',
        'active',
        'active',
      ][i % 10],
    };
  });
  assert.equal(new Set(guests.map((g) => g.wallet)).size, n);
  assert.equal(new Set(guests.map((g) => g.code)).size, n);
  for (const g of guests)
    if (g.existing) assert((await fetch(ctx.sim + '/friendbot?addr=' + g.wallet)).ok);
  save(
    'expected.json',
    guests.map((g) => ({
      guest: g.id,
      project: g.project,
      existing: g.existing,
      walletDigest: digest(g.wallet),
      amountStroops: 30000000,
    }))
  );
  return { projects, guests };
}
// Mirror Studio's two project panes on the very same address.
async function dashboard(projects) {
  const duration = [];
  const previous = new Map();
  let renewed = Date.now();
  async function get(p, name, path) {
    const t = Date.now(),
      r = await p.as('GET', path).catch(() => ({ status: 0 }));
    duration.push(since(t));
    observeHttp(name, r.status);
    return r.json;
  }
  while (!end) {
    // Exercise real wallet re-authorization. Do not change the expiry or token.
    if (!flags.has('--no-reauth') && since(renewed) >= 14 * 60_000) {
      await Promise.all(
        projects.map(async (p) => {
          try {
            await p.signIn();
            observeHttp('reauthorized', 200);
          } catch {
            observeHttp('reauthorized', 0);
          }
        })
      );
      renewed = Date.now();
    }
    await Promise.all(
      projects.map(async (p) => {
        const base = '/api/qr/projects/' + p.projectId;
        const [result] = await Promise.all([
          get(p, 'funding', base + '/funding'),
          get(p, 'payouts', '/api/outbox/projects/' + p.projectId + '/payouts'),
        ]);
        const f = result?.funding,
          old = previous.get(p);
        if (
          f &&
          (!old ||
            f.fundedAtomic !== old.fundedAtomic ||
            f.paidAtomic !== old.paidAtomic ||
            f.reservedAtomic !== old.reservedAtomic)
        ) {
          previous.set(p, f);
          await Promise.all([
            get(p, 'detail', base),
            get(p, 'spots', base + '/claim-passes'),
            !old || f.paidAtomic !== old.paidAtomic ? get(p, 'aura', '/api/aura') : null,
          ]);
        }
      })
    );
    for (let i = 0; !end && i < 25; i++) await sleep(200);
  }
  return stats(duration);
}
// Seeded offsets make changes comparable without synchronizing every receipt read.
function nextRead(g) {
  const age = since(g.ack),
    r = ((g.id * 1879 + g.reads * 491) % 997) / 997;
  if (age < 30000) return 6000 + r * 4000;
  if (age < 120000) return 18000 + r * 12000;
  if (age < 300000) return 40000 + r * 20000;
  return 60000 + r * 30000;
}
async function journey(g, zero) {
  if (profile === 'staggered') await sleep(Math.max(0, (g.id - 1) * 4000 - since(zero)));
  g.arrival = Date.now();
  const open = await call(g, 'open');
  g.openStatus = open.status;
  if (open.status !== 200 || !open.b?.active || !g.proof) {
    g.stop = 'open';
    return;
  }
  if (g.scenario === 'refresh') {
    const refresh = await call(g, 'refresh', false);
    if (refresh.status !== 200) {
      g.stop = 'refresh';
      return;
    }
  }
  await sleep(Math.max(0, 2000 - since(g.arrival)));
  const offer = await call(g, 'options');
  g.options = offer.status;
  await sleep(Math.max(0, 4000 - since(g.arrival)));
  g.sent = Date.now();
  const post = await call(g, 'claim');
  g.http = post.status;
  g.ms = post.ms;
  if (post.status !== 200 || !post.b?.success) {
    g.stop = 'claim';
    g.retry = post.retry;
    return;
  }
  g.ack = post.at;
  // Lost acknowledgements are deliberately discarded by the synthetic client.
  // A second POST is never used; a read must establish the destination.
  if (g.scenario === 'lostClaimReply') await sleep(900);
  if (g.scenario === 'closed' || g.scenario === 'offline') {
    const delay = g.scenario === 'closed' ? 45000 + (g.id % 4) * 10000 : 11000;
    await sleep(delay);
    g.proof = undefined;
    g.away = delay;
  }
  const deadline = zero + (n <= 200 ? 1800000 : 2100000);
  while (Date.now() < deadline) {
    const status = await call(g, 'receipt');
    g.reads++;
    if (g.scenario === 'lostReceipt' && g.reads === 1) {
      await sleep(1400);
      continue;
    }
    if (status.status === 200) {
      const p = status.b?.payout;
      if (p) {
        if (p.destination !== g.wallet || p.kind !== 'QR' || p.amountAtomic !== '30000000') {
          g.stop = 'mismatch';
          return;
        }
        g.secure ??= status.at;
        if (p.status === 'confirmed') {
          if (!p.txHash || !p.confirmedAt || Date.parse(p.confirmedAt) > status.at) {
            g.stop = 'premature';
            return;
          }
          g.receipt = status.at;
          g.hash = p.txHash;
          return;
        }
        if (p.status === 'failed') {
          g.stop = 'payment';
          return;
        }
      }
    }
    await sleep(status.status === 429 ? Math.max(nextRead(g), status.retry * 1000) : nextRead(g));
  }
  g.stop = 'timeout';
}
async function reconcile(db, projects, guests, zero) {
  const jobs = await db.outbox.findMany({
    where: { type: 'QR_PAYOUT' },
    select: {
      payload: true,
      confirmedAt: true,
      failedAt: true,
      txHash: true,
      createdAt: true,
      submittedAt: true,
      attempts: true,
    },
  });
  const ids = await db.qrCode.findMany({
    select: { id: true, code: true, status: true, claimTxHash: true },
  });
  const details = guests.map((g) => {
    const ticket = ids.find((t) => t.code === g.code);
    const rows = jobs.filter((j) => j.payload.claimId === ticket?.id);
    const job = rows[0],
      pay = job?.confirmedAt?.getTime();
    return {
      guest: g.id,
      project: g.project,
      existing: g.existing,
      scenario: g.scenario,
      stop: g.stop ?? null,
      open: g.openStatus,
      options: g.options,
      claim: g.http,
      retry: g.retry,
      posts: g.posts,
      reads: g.reads,
      accepted: !!g.ack,
      amountStroops: job?.payload.deliveredAmountAtomic,
      confirmed: !!pay,
      jobs: rows.length,
      actualDigest: job ? digest(job.payload.recipient) : null,
      hashDigest: job?.txHash ? digest(job.txHash) : null,
      matched:
        !!job &&
        job.payload.recipient === g.wallet &&
        g.hash === job.txHash &&
        ticket.claimTxHash === job.txHash &&
        job.payload.projectId === projects[g.project].projectId &&
        job.payload.deliveredAsset === 'XLM' &&
        job.payload.deliveredAmountAtomic === '30000000',
      arrivalMs: g.arrival - zero,
      postMs: g.sent ? g.sent - zero : null,
      postResponseMs: g.ms,
      acceptedMs: g.ack ? g.ack - zero : null,
      firstStatusMs: g.secure ? g.secure - zero : null,
      settledMs: pay ? pay - zero : null,
      observedMs: g.receipt ? g.receipt - zero : null,
      queueAndSettlementMs: pay && g.ack ? pay - g.ack : null,
      submissionMs: pay && job.submittedAt ? pay - job.submittedAt.getTime() : null,
      afterSettlementMs: pay && g.receipt ? g.receipt - pay : null,
      simulatedVisibleMs: g.receipt && g.ack ? g.receipt - g.ack : null,
    };
  });
  const summaries = [];
  for (const p of projects) {
    const response = await p.as('GET', '/api/qr/projects/' + p.projectId + '/funding');
    const f = response.json?.funding;
    summaries.push({
      http: response.status,
      funded: f?.fundedAtomic,
      paid: f?.paidAtomic,
      reserved: f?.reservedAtomic,
      available: f?.availableAtomic,
    });
  }
  const paid = details.filter((i) => i.confirmed);
  const confirmed = paid.map((x) => x.settledMs);
  const accepted = details.filter((x) => x.accepted);
  const checked = details.filter(
    (i) => i.matched && i.observedMs && i.confirmed && i.afterSettlementMs >= 0
  );
  const times = Object.fromEntries(
    [
      'postResponseMs',
      'queueAndSettlementMs',
      'submissionMs',
      'afterSettlementMs',
      'simulatedVisibleMs',
      'settledMs',
      'observedMs',
    ].map((k) => [k, stats(accepted.map((r) => r[k]))])
  );
  const first = Math.min(...confirmed),
    last = Math.max(...confirmed);
  const counters = {
    startedUtc: new Date(zero).toISOString(),
    guests: n,
    networkAddresses: 1,
    profile,
    arrivalsPerMinute: profile === 'staggered' ? 15 : null,
    projects: summaries,
    existingWallets: guests.filter((g) => g.existing).length,
    requests: count,
    outcomes: bins(details, (g) => g.stop ?? 'complete'),
    accepted: accepted.length,
    paid: paid.length,
    receipts: checked.length,
    failedJobs: jobs.filter((r) => r.failedAt).length,
    duplicatePayments: details.reduce((s, r) => s + Math.max(0, r.jobs - 1), 0),
    lostAccepted: accepted.filter((x) => !x.confirmed).length,
    unmatched: paid.filter((r) => !r.matched).length,
    uniqueHashes: new Set(paid.map((r) => r.hashDigest)).size,
    repeatedPosts: guests.reduce((s, g) => s + Math.max(0, g.posts - 1), 0),
    early: paid.filter((g) => g.afterSettlementMs < 0).length,
    peakQueue: Math.max(
      0,
      ...accepted.map(
        (a) =>
          accepted.filter(
            (k) => k.acceptedMs <= a.acceptedMs && (!k.settledMs || k.settledMs > a.acceptedMs)
          ).length
      )
    ),
    firstMs: paid.length ? first : null,
    lastMs: paid.length ? last : null,
    perMinute:
      paid.length > 1 ? Math.round((6000000 * (paid.length - 1)) / (last - first)) / 100 : null,
    times,
  };
  save('timings.json', details);
  return counters;
}
async function run({ db, env, delay }) {
  stage = 'projects';
  const { projects, guests } = await prepare();
  stage = 'resources';
  const monitor = await observe(db);
  const dashboardTask = dashboard(projects);
  const zero = Date.now();
  mark('wave', n, profile, new Date(zero).toISOString());
  const update = () => {
    const status = {
      elapsed: since(zero),
      accepted: guests.filter((g) => g.ack).length,
      seen: guests.filter((g) => g.receipt).length,
      paid: monitor.samples.at(-1)?.paid,
      stops: bins(
        guests.filter((g) => g.stop),
        (g) => g.stop
      ),
      counts: count,
    };
    save('progress.json', status);
  };
  const pulse = setInterval(update, 5000);
  let resources, dashboardMs;
  try {
    stage = 'journeys';
    await Promise.all(guests.map((g) => journey(g, zero)));
  } finally {
    clearInterval(pulse);
    end = true;
    dashboardMs = await dashboardTask;
    resources = await monitor.stop();
    update();
    save('resources.json', monitor.samples);
  }
  stage = 'receipts';
  const result = await reconcile(db, projects, guests, zero);
  stage = 'ledger';
  const ledger = await audit(env);
  const clean =
    result.paid === result.accepted &&
    result.receipts === result.paid &&
    result.uniqueHashes === result.paid &&
    result.failedJobs +
      result.duplicatePayments +
      result.unmatched +
      result.repeatedPosts +
      result.early ===
      0 &&
    ledger.ok &&
    ledger.balanced &&
    ledger.accountStroops.difference === '0' &&
    Number(ledger.accountStroops.funded) === n * 30000000 &&
    Number(ledger.accountStroops.paid) === result.paid * 30000000;
  const complete =
    clean && result.accepted === n && Object.keys(count).every((k) => k.endsWith('_200'));
  const status = {
    ...result,
    offset,
    delay,
    ordinaryLimit: 100,
    organizerReauthorization: !flags.has('--no-reauth'),
    monitor: resources,
    dashboardMs,
    ledger,
    clean,
    complete,
  };
  save('result.json', status);
  mark(
    'results',
    result.accepted,
    result.paid,
    result.receipts,
    clean,
    complete,
    result.times.postResponseMs?.p95
  );
  assert(clean, 'money or receipt check');
  if (n <= 200) assert(complete, 'incomplete venue');
}
try {
  await runExclusive(run);
} catch (e) {
  mark(
    'failed',
    stage,
    e.name,
    /^[A-Z0-9_]+$/.test(e.code) ? e.code : '',
    String(e.stack).match(/\w[-.\w]+\.mjs:\d+:\d+/)?.[0]
  );
  process.exitCode = 1;
}
