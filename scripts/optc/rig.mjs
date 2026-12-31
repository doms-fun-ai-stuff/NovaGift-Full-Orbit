// One read-only, repeatable database view bracketed by identical snapshots
// of this copy's simulator. Never take endpoint overrides from the caller.
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Keypair, Networks, StrKey } from '@stellar/stellar-sdk';
import { readOffset } from '../rig/clock.mjs';
import { ROOT, rigFiles, rigNames, rigPorts, loopbackUrl } from '../rig/lib/config.mjs';
import { withPrisma } from '../rig/lib/db.mjs';
import { derivedSettings, loadRigEnv } from '../rig/lib/envfile.mjs';
import { verifyOffset } from './ownership.mjs';
import { ledgerFileFor, PAIR_COMMENT } from '../rig/lib/sim-ledger.mjs';
import { check, digest } from './common.mjs';
import { readThanks, THANKS_TABLE, thanksVersions } from './replies.mjs';

export function checkSettings(env, offset, run) {
  check(
    Number.isInteger(offset) &&
      offset > 0 &&
      run?.root === ROOT &&
      offset <= 20000 &&
      run?.mode === 'sim' &&
      run.offset === offset,
    'no matching simulation launcher'
  );
  check(/^[0-9a-f]{48}$/.test(env.RIG_DB_PASSWORD), 'invalid simulation settings');
  const derived = derivedSettings('sim', offset, env);
  for (const key of [
    'RIG_MODE',
    'NETWORK_PASSPHRASE',
    'VITE_NETWORK_PASSPHRASE',
    'HORIZON_URL',
    'VITE_HORIZON_URL',
    'SIM_ASSETS_URL',
    'SIM_HORIZON_PORT',
    'DATABASE_URL',
    'DIRECT_URL',
    'NOVAGIFT_CLOCK_FILE',
    'NOVAGIFT_TEST_CLOCK',
    'VITE_DEV_WALLET',
    'APP_BASE_URL',
  ]) {
    check(env[key] === derived[key], 'settings do not match the loopback simulation');
  }
  check(!env.RIG_REAL_WALLET && !env.RIG_PUBLIC_ORIGIN, 'local simulation required');
}

/**
 * What the copy's settings say a conversion may cost above its quote and how long a quote lives, or null while USDC
 * funding is off (its settings file then names neither). The exporter measures every recorded quote against them.
 */
export function policyOf(env) {
  if (env.STUDIO_USDC_FUNDING !== 'true') return null;
  const bps = env.STUDIO_USDC_TOLERANCE_BPS;
  check(
    typeof bps === 'string' && /^(0|[1-9]\d{0,4})$/.test(bps) && Number(bps) <= 10000,
    'settings do not state the conversion tolerance'
  );
  const seconds = env.STUDIO_USDC_QUOTE_SECONDS;
  check(typeof seconds === 'string' && /^[1-9]\d{0,4}$/.test(seconds), 'settings do not state how long a quote lives');
  return { toleranceBps: Number(bps), quoteSeconds: Number(seconds) };
}

export function checkSimulator(state, health, assets, counts) {
  check(
    health?.role === 'sim-horizon' &&
      health.ok === true &&
      health.networkPassphrase === Networks.TESTNET &&
      state.networkPassphrase === health.networkPassphrase,
    'simulator identity or passphrase mismatch'
  );
  const { code, issuer, marketMaker } = state.usdc;
  check(
    assets?.simulated === true &&
      code === 'USDC' &&
      assets.usdc?.code === code &&
      StrKey.isValidEd25519PublicKey(issuer) &&
      state.accounts[issuer] &&
      health.usdcIssuer === issuer &&
      assets.usdc.issuer === issuer &&
      assets.market?.marketMaker === marketMaker &&
      state.accounts[marketMaker],
    'simulator issuer or market mismatch'
  );
  check(
    state.ledgers.at(-1).sequence === health.ledger &&
      Object.keys(state.transactions).length === health.transactions &&
      counts?.simulated === true &&
      isDeepStrictEqual(state.pathRequests, counts.counts),
    'simulator moved or wrong ledger file'
  );
}

// A row of EventDepositAttempt. Never the released bytes or the window's key.
const reservation = {
  kind: true,
  route: true,
  conversionId: true,
  state: true,
  eventId: true,
  ownerWallet: true,
  network: true,
  txHash: true,
  sequence: true,
  amountAtomic: true,
  feeAtomic: true,
  validUntil: true,
  resultCode: true,
  feeChargedAtomic: true,
  ledger: true,
  resolvedAt: true,
};

export async function readEvent(db, f) {
  const event = await db.qrEvent.findUnique({
    where: { id: f.eventId },
    select: {
      id: true,
      projectId: true,
      eventType: true,
      depositMemo: true,
      poolSize: true,
      amountAtomic: true,
      fundedAtomic: true,
      paidAtomic: true,
      refundedAtomic: true,
      spentAtomic: true,
      redeemed: true,
      // The scheduler unbinds a ticket on expiry. Read passes by project,
      // including expired passes whose qrCodeId is now null.
      project: {
        select: {
          ownerWallet: true,
          assetCode: true,
          kind: true,
          status: true,
          claimPasses: {
            select: {
              id: true,
              projectId: true,
              qrCodeId: true,
              status: true,
              expiresAt: true,
              reservedAmount: true,
              claimTxHash: true,
              walletAddress: true,
            },
            orderBy: { id: 'asc' },
          },
        },
      },
      deposits: {
        select: { txHash: true, source: true, amountAtomic: true, ledger: true, createdAt: true },
      },
      quoteReplies: {
        where: { ownerWallet: f.identities.host, errorCode: { not: null } },
        select: { errorCode: true },
      },
      conversions: {
        select: {
          ownerWallet: true,
          issuer: true,
          network: true,
          state: true,
          quotedAt: true,
          expiresAt: true,
          ledger: true,
          actualSourceAtomic: true,
          feeChargedAtomic: true,
          failureCode: true,
          resolvedAt: true,
          destAtomic: true,
          estimatedSourceAtomic: true,
          toleranceBps: true,
          networkFeeAtomic: true,
          depositFeeAtomic: true,
          sendMaxAtomic: true,
          // The conversion's own transaction (its row of kind CONVERSION) and the deposits that fund from it
          // (the rows of kind DEPOSIT linked to it), oldest first.
          attempts: {
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: reservation,
          },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      },
      // Every transaction the app released for this event, also the deposits that name no conversion.
      depositAttempts: { select: reservation, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      codes: { select: { id: true, status: true, claimTxHash: true } },
    },
  });
  check(
    event &&
      event.projectId === f.projectId &&
      event.depositMemo === f.memo &&
      event.project.ownerWallet === f.identities.host &&
      event.project.kind === 'QR_EVENT' &&
      event.project.assetCode === 'XLM' &&
      event.eventType !== 'DIRECT',
    'project, owner, asset or event memo mismatch'
  );
  const jobs = await db.outbox.findMany({
    where: {
      type: 'QR_PAYOUT',
      OR: [
        { payload: { path: ['eventId'], equals: f.eventId } },
        { payload: { path: ['projectId'], equals: f.projectId } },
      ],
    },
    // lastError is only asked whether there is one: its words never leave this process.
    select: {
      id: true,
      dedupeKey: true,
      txHash: true,
      submittedAt: true,
      confirmedAt: true,
      processedAt: true,
      failedAt: true,
      lastError: true,
      payload: true,
    },
  });
  return { event, jobs, thanks: await readThanks(db, f) };
}

// PostgreSQL xmin changes even on an in-place update that leaves the row
// count unchanged. No payload, signed bytes, message or ticket is selected.
const tables = [
  'Project',
  'QrEvent',
  'EventDeposit',
  'EventDepositAttempt',
  'StudioConversion',
  'QrCode',
  'ClaimPass',
  'Recipient',
  'Envelope',
  'SwapReceipt',
  'Outbox',
  'Notification',
];
export async function walletProof(db) {
  const versions = {};
  for (const table of tables) {
    const rows = await db.$queryRawUnsafe(
      'SELECT id, xmin::text AS version FROM "' + table + '" ORDER BY id'
    );
    versions[table] = { count: rows.length, fingerprint: digest(rows) };
  }
  const quotes = await db.$queryRawUnsafe(
    'SELECT "requestHash", xmin::text AS version FROM "StudioQuoteReply" ORDER BY "ownerWallet", "requestHash"'
  );
  versions.StudioQuoteReply = { count: quotes.length, fingerprint: digest(quotes) };
  // How far each project's reading of its owner's payments has come: one row per event, with no id of its own.
  const cursors = await db.$queryRawUnsafe(
    'SELECT "eventId", xmin::text AS version FROM "EventDepositCursor" ORDER BY "eventId"'
  );
  versions.EventDepositCursor = { count: cursors.length, fingerprint: digest(cursors) };
  const thanks = await thanksVersions(db);
  if (thanks) versions[THANKS_TABLE] = { count: thanks.length, fingerprint: digest(thanks) };
  return versions;
}

async function pairedFile(db, offset, env) {
  const [{ comment }] = await db.$queryRaw`SELECT shobj_description(oid, 'pg_database') AS comment
    FROM pg_database WHERE datname = current_database()`;
  const pair = PAIR_COMMENT.exec(comment ?? '');
  check(
    pair && env.SIM_LEDGER_FILE === ledgerFileFor(rigNames('sim', offset), pair[1]),
    'wrong database and ledger pair'
  );
  const path = resolve(ROOT, env.SIM_LEDGER_FILE);
  check(realpathSync(path) === path, 'unexpected ledger file link');
  return { path, pair: pair[1] };
}

// The ledger file is rewritten when a transaction lands, a control changes the market or a counter, and
// about once a day of idling, when the simulator reserves the next ledger numbers for its empty closes
// (servedThrough). An empty close itself writes nothing into it. Discard the entire reading and try
// again only when nothing but that reservation changed.
export async function stableSample(read, capture) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = read();
    const state = JSON.parse(before);
    const { health, assets, counts, ...data } = await capture(state);
    const after = read();
    if (before.equals(after)) {
      checkSimulator(state, health, assets, counts);
      return { state, ...data };
    }
    const next = JSON.parse(after);
    check(
      next.servedThrough !== state.servedThrough &&
        isDeepStrictEqual({ ...state, servedThrough: 0 }, { ...next, servedThrough: 0 }),
      'ledger changed during checkpoint'
    );
  }
  check(false, 'ledger kept moving during checkpoint');
}

/** The newest ledger of all, empty ones included, as the simulator's own GET /ledgers answers it. */
export function newestLedger(page) {
  const [record] = page?._embedded?.records ?? [];
  check(
    Number.isSafeInteger(record?.sequence) &&
      record.sequence > 0 &&
      typeof record.closed_at === 'string' &&
      Number.isFinite(Date.parse(record.closed_at)),
    'simulator did not name its newest ledger'
  );
  return { sequence: record.sequence, closedAt: record.closed_at };
}

export async function withRig(offset, use) {
  check(!process.env.RIG_MODE || process.env.RIG_MODE === 'sim', 'simulation mode only');
  const run = await verifyOffset(offset, true);
  const files = rigFiles('sim', offset);
  check(
    realpathSync(files.env) === files.env && realpathSync(files.run) === files.run,
    'unexpected rig file link'
  );
  const env = loadRigEnv('sim', offset);
  checkSettings(env, offset, run);
  const distribution = Keypair.fromSecret(env.DISTRIBUTION_SECRET).publicKey();
  const policy = policyOf(env);
  const base = loopbackUrl(rigPorts(offset).sim);
  const request = async (path, init) => {
    if (init?.method === 'POST') await verifyOffset(offset, true);
    check(
      path.startsWith('/') && !path.startsWith('//') && new URL(path, base).origin === base,
      'invalid simulator endpoint'
    );
    return fetch(base + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(10000) });
  };
  const get = async (path) => {
    const res = await request(path);
    check(res.ok, 'simulator read failed');
    return res.json();
  };
  return withPrisma(env.DATABASE_URL, async (prisma) => {
    const { path } = await pairedFile(prisma, offset, env);
    const clock = resolve(ROOT, files.clock);
    const sample = (f) =>
      stableSample(
        () => readFileSync(path),
        async (state) => {
          // The first SELECT in a repeatable read fixes its snapshot. Read the
          // ledger before that SELECT, including the pairing query itself.
          const shift = readOffset(clock);
          const at = new Date(Date.now() + shift);
          return prisma.$transaction(
            async (db) => {
              await db.$executeRaw`SET TRANSACTION READ ONLY`;
              const { pair } = await pairedFile(db, offset, env);
              const health = await get('/health');
              const assets = await get('/__sim/assets');
              const counts = await get('/__sim/path-requests');
              // Read after the file: a ledger that had closed by now had closed, whatever lands later.
              const latest = newestLedger(await get('/ledgers?order=desc&limit=1'));
              check(
                latest.sequence >= state.ledgers.at(-1).sequence,
                'simulator moved or wrong ledger file'
              );
              check(state.accounts[distribution], 'distribution missing from simulation');
              const data = !f
                ? {}
                : f.case === 'wallet-only'
                  ? { versions: await walletProof(db) }
                  : await readEvent(db, f);
              check(shift === readOffset(clock), 'clock moved during checkpoint');
              // The pair of ledger and database this copy was reset with: every wiped rig has another one.
              const run = digest(['rig', pair]);
              return { health, assets, counts, latest, policy, distribution, at, offsetMs: shift, run, ...data };
            },
            { isolationLevel: 'RepeatableRead', timeout: 30000 }
          );
        }
      );
    return use({ offset, base, request, sample });
  });
}