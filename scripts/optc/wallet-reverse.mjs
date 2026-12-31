#!/usr/bin/env node
// Standalone wallet control. The rehearsal runner provisions roundTripA
// before the interval. No distribution signer or funding API is involved.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  Account,
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { tsImport } from 'tsx/esm/api';
import {
  loadOrCreateSimWalletSet,
  readRoleFile,
  SIM_ROLES,
  simWalletsPath,
} from '../rehearsal/lib/wallet-set.mjs';
import { atomic, check, cli, EvidenceError, fmt, options, parse } from './common.mjs';
import { captureOpening, caseResult, saveClose } from './export-evidence.mjs';
import { validateFixture } from './ledger.mjs';
import { checkWalletProof } from './observations.mjs';
import { withRig } from './rig.mjs';

const { capFor } = await tsImport(
  '../../server/src/lib/studio-conversion-ledger.ts',
  import.meta.url
);
const exact = 100000000n;
const toleranceBps = 50;
const id = 'wallet-only';

function wallet(offset, init) {
  const path = simWalletsPath(offset);
  if (init && !existsSync(path))
    loadOrCreateSimWalletSet({ path, networkPassphrase: Networks.TESTNET });
  check(
    existsSync(path) && realpathSync(path) === path && (statSync(path).mode & 0o077) === 0,
    'missing or non-private rehearsal wallet file'
  );
  const record = readRoleFile(path, { networkPassphrase: Networks.TESTNET, roles: SIM_ROLES });
  check(
    record.mode === 'sim' && record.kind === 'novagift-rehearsal-wallets',
    'wrong rehearsal wallet mode'
  );
  return Keypair.fromSecret(record.wallets.roundTripA.secret);
}

function preflight(host, asset, state) {
  const account = state.accounts[host];
  check(account, 'provision the synthetic host before opening');
  const line = account.trustlines?.[asset.toString()];
  check(
    line &&
      !line.frozen &&
      atomic(line.limit) - atomic(line.balance) - atomic(line.buyingLiabilities ?? '0') >= exact,
    'missing, frozen or full rig USDC trustline'
  );
  const reserve = (2n + BigInt(Object.keys(account.trustlines).length)) * 5000000n;
  const available =
    atomic(account.balance) -
    reserve -
    atomic(account.sellingLiabilities ?? '0') -
    BigInt(BASE_FEE);
  check(available > 0n, 'insufficient XLM fee room');
  return { available, sequence: account.sequence };
}

async function quote(rig, asset) {
  const sdk = new Horizon.Server(rig.base, { allowHttp: true });
  const url = new URL(sdk.strictReceivePaths([Asset.native()], asset, fmt(exact)).url.toString());
  check(
    url.origin === rig.base && url.pathname === '/paths/strict-receive',
    'unexpected route endpoint'
  );
  const response = await rig.request(url.pathname + url.search);
  check(response.ok, 'path request failed');
  const data = await response.json();
  const rows = data._embedded?.records;
  check(
    data.simulated === true && Array.isArray(rows) && rows.length === 1,
    'no unique simulated reverse route'
  );
  const [r] = rows;
  check(
    r.simulated === true &&
      r.source_asset_type === 'native' &&
      !('source_asset_code' in r) &&
      !('source_asset_issuer' in r) &&
      r.destination_asset_type === asset.getAssetType() &&
      r.destination_asset_code === asset.getCode() &&
      r.destination_asset_issuer === asset.getIssuer() &&
      parse(r.destination_amount) === exact &&
      Array.isArray(r.path) &&
      r.path.length === 0,
    'reverse route identity mismatch'
  );
  const estimated = parse(r.source_amount);
  return { estimated, cap: capFor(estimated, toleranceBps) };
}

// Injectable only for the in-process simulator tests. The CLI always uses
// withRig, a private role file and an exclusive case directory.
export async function reverse(rig, signer, build, sink) {
  check(/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(rig.base), 'local simulation required');
  const before = await rig.sample({ case: id });
  const host = signer.publicKey();
  const issuer = before.state.usdc.issuer;
  const ctx = { id, build, offset: rig.offset };
  const baseFixture = {
    case: id,
    build,
    rigOffset: rig.offset,
    networkPassphrase: before.state.networkPassphrase,
    identities: { host, distribution: before.distribution, issuer },
    projectId: null,
    eventId: null,
    memo: null,
  };
  validateFixture(baseFixture, ctx);
  const asset = new Asset('USDC', issuer);
  const { available, sequence } = preflight(host, asset, before.state);
  const f = captureOpening(baseFixture, before);
  sink.open(f);
  const trace = [];
  const mark = (name) => {
    const m = { t: new Date().toISOString(), name, seen: 'api' };
    trace.push(m);
    sink.mark(m);
  };
  const { estimated, cap } = await quote(rig, asset);
  check(available >= cap, 'insufficient XLM for explicit spend cap');
  mark('quote');
  const tx = new TransactionBuilder(new Account(host, sequence), {
    fee: BASE_FEE,
    networkPassphrase: f.networkPassphrase,
  })
    .addOperation(
      Operation.pathPaymentStrictReceive({
        destination: host,
        sendAsset: Asset.native(),
        sendMax: fmt(cap),
        destAsset: asset,
        destAmount: fmt(exact),
        path: [],
      })
    )
    .setTimeout(30)
    .build();
  tx.sign(signer);
  const hash = tx.hash().toString('hex');
  mark('swap');
  let response, acknowledgement;
  try {
    response = await rig.request('/transactions', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ tx: tx.toXDR() }).toString(),
    });
    if (response.ok) acknowledgement = await response.json();
  } catch {
    // A dropped response can follow a successful application. Never resubmit.
  }
  const after = await rig.sample(f);
  checkWalletProof(before.versions, after.versions);
  const record = after.state.transactions[hash];
  check(record, 'reverse receipt absent or pending, do not resubmit');
  if (!record.successful) {
    check(!response?.ok, 'successful response contradicts failed reverse receipt');
    const failure = caseResult(f, trace, after, ctx);
    sink.close(failure);
    throw new EvidenceError('reverse transaction included but failed, fee recorded');
  }
  if (response?.ok) {
    check(
      acknowledgement?.hash === hash &&
        acknowledgement.successful === true &&
        acknowledgement.simulated === true &&
        acknowledgement.ledger === record.ledger &&
        acknowledgement.fee_charged === record.feeCharged &&
        acknowledgement.result_xdr === record.resultXdr,
      'submission response contradicts reverse receipt'
    );
  } else {
    check(!response || response.status >= 500, 'submission refusal contradicts reverse receipt');
  }
  mark('ready');
  const result = caseResult(f, trace, after, ctx);
  const { row } = result;
  const [swap] = row.swapAttempts;
  check(
    row.routeReads === 1 &&
      row.guestRouteReads === 0 &&
      row.swapAttempts.length === 1 &&
      swap.tx === 'tx-' + hash &&
      swap.assetIn === 'XLM' &&
      swap.assetOut === 'USDC@rig' &&
      parse(swap.maxIn) === cap &&
      parse(swap.received) === exact &&
      parse(swap.spent) <= cap &&
      row.distributionDeltaXlm === fmt(0n),
    'reverse settlement mismatch'
  );
  sink.close(result);
  return { row, estimatedXlm: fmt(estimated), acknowledged: !!response?.ok };
}

function directorySink(root) {
  const dir = join(root, id);
  return {
    open(f) {
      check(!existsSync(dir), 'wallet case already started, do not resubmit');
      mkdirSync(dir, { mode: 0o700 });
      writeFileSync(join(dir, 'fixture.json'), JSON.stringify(f, null, 2) + '\n', {
        mode: 0o600,
        flag: 'wx',
      });
    },
    mark(m) {
      appendFileSync(join(dir, 'milestones.jsonl'), JSON.stringify(m) + '\n', { mode: 0o600 });
    },
    close(result) {
      saveClose(dir, result);
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await cli(async () => {
    const { dir, offset, build, init } = options({ init: { type: 'boolean' } });
    await withRig(offset, async (rig) => {
      await rig.sample();
      const signer = wallet(offset, init);
      if (init) {
        writeFileSync(
          join(dir, 'reverse-host.json'),
          JSON.stringify({ host: signer.publicKey() }) + '\n',
          { mode: 0o600, flag: 'wx' }
        );
        console.log('[optc] synthetic host identity ready for fixture setup');
        return;
      }
      const { row, estimatedXlm, acknowledged } = await reverse(
        rig,
        signer,
        build,
        directorySink(dir)
      );
      const [s] = row.swapAttempts;
      console.log(
        '[optc] simulated self-payment, 1 path request, ' +
          s.received +
          ' USDC received, ' +
          estimatedXlm +
          ' XLM estimated, ' +
          s.maxIn +
          ' maximum, ' +
          s.spent +
          ' spent, ' +
          s.feeXlm +
          ' fee'
      );
      console.log(
        '[optc] ' +
          (acknowledged ? 'confirmed' : 'reconciled from ledger') +
          ', events, gift receipts, deposits and distribution balance unchanged'
      );
    });
  });
}