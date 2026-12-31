#!/usr/bin/env node
// Step 0 of the judge's journey on Stellar Testnet: a look before the run. The journey spends test money and is played once, so
// before it asks the faucet for anything this shows that it can succeed, and hands it its numbers (.rig/judge-testnet-step0.json).
//
//   RIG_JUDGE_TESTNET_STEP0=1 RIG_JUDGE_MOST_DISTRIBUTION_XLM=10000 node tests/rig/judge-testnet/step0.mjs
//                                                                  (with the RIG_PORT_OFFSET of the copy, if it has one)
//   RIG_JUDGE_TESTNET_STEP0=1 node tests/rig/judge-testnet/step0.mjs --market
//                                                                  the market alone, before there is a copy: three or four requests, no GO
//
// It only reads. Horizon is asked with GET; the Soroban RPC is asked five things (getFeeStats, getHealth, getNetwork,
// getLatestLedger and simulateTransaction, with an unsigned transaction that nobody could send); the copy on this machine is asked
// for its public settings and for its inbox. Nothing is signed and nothing is asked twice. The requests are plain ones: the SDK's own clients
// would add headers that name them, and would follow a redirect.
import { closeSync, existsSync, openSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Account, Address, Asset, BASE_FEE, Contract, Keypair, StrKey, TransactionBuilder, contract, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { DUE, LEAST_USDC_FOR_THE_RUN, LEAST_XLM_BACK, MOST_USDC, SWAP_BACK_USDC, SWAP_XLM, TESTNET_ROUTER, TESTNET_RPC } from '../../../scripts/rehearsal/lib/judge-plan.mjs';
import { USDC_GIFT_XLM, readRig } from '../../../scripts/rehearsal/lib/live-checks.mjs';
import { CIRCLE_TESTNET_USDC_ISSUER } from '../../../scripts/rehearsal/lib/payment-guard.mjs';
import { RIG_DIR, TESTNET_HORIZON, TESTNET_PASSPHRASE } from '../../../scripts/rig/lib/config.mjs';
import { loadRigEnv } from '../../../scripts/rig/lib/envfile.mjs';
import { nativeBalance, toStroops } from '../../../scripts/rig/lib/horizon.mjs';
import { ensurePrivateDir, writePrivateFile } from '../../../scripts/rig/lib/private-file.mjs';

/** What the look found. It lies beside the note that the journey was started (ready.mjs), in .rig, which git ignores. */
export const STEP0 = join(RIG_DIR, 'judge-testnet-step0.json');
/** The most requests that one look may make to Stellar Testnet (it needs eleven, and one more when Horizon does not list the direct route). The copy on this machine is not counted. */
export const MOST_REQUESTS = 14;
/**
 * The most that all looks of one copy may make: twenty reads were approved before each run, and a run is one copy with fresh
 * wallets, so they are counted in its folder. The first look is whole, a second one does not ask again which network the two
 * serve (nine requests), and there is no third: then this copy's turn is over. The one request more, for a direct route that is not
 * listed, does not keep a look from beginning. Where it would pass the twenty, the look's last request is not made, and it says STOP.
 */
export const MOST_REQUESTS_A_ROUND = 20;
const WHOLE_LOOK = 11;
/** What does not change within a round, once it was found well: a second look does not ask it again, for an hour. */
const SETTLED = ['the network of Horizon', 'the network of the Soroban RPC'];
const SETTLED_FOR_MS = 60 * 60_000;
/** The RPC may be this many ledgers behind Horizon, about a minute: its prices would be as old. */
const MOST_LEDGERS_BEHIND = 12;
/** How many requests a look makes after what the looks before it settled. */
const needs = (before) => WHOLE_LOOK - (before?.settled.length ?? 0);
/** And the most that it can make: the one for the pool of the two comes on top, inside what is left of the round. */
const mostOf = (before) => Math.min(needs(before) + 1, MOST_REQUESTS_A_ROUND - (before?.toTestnet ?? 0));
const WAIT_SECONDS = 15;
/** What the app waits for an answer about the conversion's price (server/src/lib/studio-conversion-ledger.ts, TestnetHorizon). */
const APP_WAIT_SECONDS = 8;
/** An amount on the ledger is a signed 64-bit number. */
const MOST_AMOUNT = 9_223_372_036_854_775_807n;
/** The swap has to bring the most that the conversion may cost, a tenth more, and the USDC that goes back (judge-plan.mjs). */
const LEAST_USDC = toStroops(LEAST_USDC_FOR_THE_RUN);
/**
 * Under this the distribution account could not pay the fees of the gift and of what goes back: the 1 XLM that Stellar keeps in
 * every account, and the 0.1 XLM that the rig's own check asks for (scripts/rig/lib/checks.mjs, FEE_FLOAT).
 */
const LEAST_DISTRIBUTION_XLM = '1.1';
/**
 * What the app's Swap page offers at most for its place in a ledger (src/lib/soroswap.ts, INCLUSION_FEE). It is held against what
 * others paid for a place alone, which only the RPC says, for payments and for contract calls apart: each have places of their own.
 * Horizon's fee_charged is no measure of it: a contract call pays there for its work as well. On the evening of 28 December 2026 one
 * in ten had paid 418562 stroops or more by that number, while the ledgers were 27 per cent full and a payment cost 100.
 */
const MOST_FEE_STROOPS = 1_000n;
const MOST_LEDGER_AGE_SECONDS = 60;
const QUOTE_SECONDS = 90;

const fixed7 = (stroops) => `${stroops / 10_000_000n}.${(stroops % 10_000_000n).toString().padStart(7, '0')}`;
/** The same without the zeros at its end, for a sentence. */
const short = (stroops) => fixed7(stroops).replace(/\.?0+$/, '');
/** An amount out of an answer in stroops, or null when it is none. */
const amount = (text) => {
  if (typeof text !== 'string' || !/^(0|[1-9]\d{0,11})(\.\d{1,7})?$/.test(text)) return null;
  const value = toStroops(text);
  return value <= MOST_AMOUNT ? value : null;
};
/** 95 percent, rounded down. The Swap page itself accepts one percent less than its quote; the rest is for the price to move until then. */
const least = (quoted) => (quoted * 95n) / 100n;

/** Why one check failed, in a sentence for a person. */
class Problem extends Error {}
/** The answer came and could be read, and the price does not do or nobody sells directly. Everything else that fails is an answer that is not known. */
class TooLittle extends Problem {}
const must = (holds, why, Kind = Problem) => {
  if (!holds) throw new Kind(why);
};

/**
 * The one way out to the network. Every request is noted in requests, is made once, has fifteen seconds (or those named) and follows no redirect;
 * one more than most to Testnet is refused before it is made. send answers the response as it is, json the parsed body of a 200.
 */
export function asker({ read, now, requests = [], most = MOST_REQUESTS }) {
  const send = async (to, what, url, init = {}, seconds = WAIT_SECONDS) => {
    must(to === 'copy' || requests.filter((one) => one.to !== 'copy').length < most, `${what} was not asked: this look may make ${most} requests to Stellar Testnet and has made them`);
    const note = { to, what, status: null, ms: 0 };
    requests.push(note);
    const since = now();
    try {
      const response = await read(url, { signal: AbortSignal.timeout(seconds * 1000), ...init, redirect: 'error' });
      note.status = response.status;
      return response;
    } finally {
      note.ms = now() - since;
    }
  };
  const json = async (to, what, url, init, seconds = WAIT_SECONDS) => {
    const who = `${to === 'rpc' ? 'the Soroban RPC' : 'Horizon'} (${what})`;
    let status = null;
    try {
      const response = await send(to, what, url, init, seconds);
      status = response.status;
      if (status === 200) return await response.json();
    } catch (error) {
      if (error instanceof Problem) throw error;
      if (error?.name === 'TimeoutError') throw new Problem(`${who} did not answer within ${seconds} seconds`);
      if (error?.name === 'SyntaxError') throw new Problem(`${who} answered something that is not JSON`);
      throw new Problem(/redirect/i.test(`${error?.message} ${error?.cause?.message}`) ? `${who} answered with a redirect, and none is followed` : `${who} could not be reached`);
    }
    throw new Problem(`${who} answered HTTP ${status}`);
  };
  return { send, json, requests };
}

/** The two ways to ask: Horizon by its address, the RPC by the name of a question. */
const questions = ({ json, horizon, rpc }) => ({
  ask: (path, seconds) => json('horizon', path.split('?')[0], `${horizon}${path}`, { method: 'GET', headers: { accept: 'application/json' } }, seconds),
  call: async (method, params) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) });
    const answer = await json('rpc', method, rpc, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body });
    must(answer?.result && !answer.error, `the Soroban RPC refused ${method}`);
    return answer.result;
  },
});

/**
 * What exactly the amount due costs in USDC by the direct route, and its allowance rounded up, on the way that the app goes
 * (server/src/lib/studio-conversion-ledger.ts: quote, bestSource, poolSource): the cheapest direct route of Horizon's list; and only
 * when the list names none, because five detours are cheaper, the pool of XLM and that USDC, by the ledger's own rule. Each of the
 * two has the time that the app gives it. The arithmetic is this file's own.
 */
async function conversionCost({ ask, issuer, toleranceBps }) {
  const usdc = `USDC:${issuer}`;
  const costs = (estimate, from) => {
    const most = (estimate * (10_000n + BigInt(toleranceBps)) + 9_999n) / 10_000n;
    must(most <= MOST_AMOUNT, `the most that ${short(DUE)} XLM may cost is more than an amount on the ledger can be`, TooLittle);
    return { estimate, most, from };
  };
  const listed = (await ask(`/paths/strict-receive?${new URLSearchParams({ source_assets: usdc, destination_amount: fixed7(DUE), destination_asset_type: 'native' })}`, APP_WAIT_SECONDS))._embedded.records;
  const direct = listed
    .filter((one) => one?.source_asset_type === 'credit_alphanum4' && one.source_asset_code === 'USDC' && one.source_asset_issuer === issuer)
    // XLM has neither a code nor an issuer: a record that names one says two things at once, and the app does not take it.
    .filter((one) => one.destination_asset_type === 'native' && one.destination_asset_code === undefined && one.destination_asset_issuer === undefined)
    .filter((one) => amount(one.destination_amount) === DUE && Array.isArray(one.path) && one.path.length === 0)
    .map((one) => amount(one.source_amount) ?? 0n)
    .filter((cost) => cost > 0n);
  if (direct.length) return costs(direct.reduce((best, cost) => (cost < best ? cost : best)), 'the direct route in Horizon\'s list');
  must(listed.every((one) => Array.isArray(one?.path) && amount(one.source_amount) !== null && amount(one.destination_amount) !== null), 'Horizon listed a route that cannot be read, so whether there is a direct one is not known');

  const pools = (await ask(`/liquidity_pools?${new URLSearchParams({ reserves: `native,${usdc}` })}`, APP_WAIT_SECONDS))._embedded.records;
  must(!Array.isArray(pools) || pools.length > 0, `nobody on the public ledger sells ${short(DUE)} XLM for the test USDC directly: no such route is listed, and there is no pool of the two`, TooLittle);
  const [pool] = pools;
  const held = (asset) => amount(pool.reserves?.find((one) => one.asset === asset)?.amount);
  const [reserveXlm, reserveUsdc] = [held('native'), held(usdc)];
  must(pools.length === 1 && pool.type === 'constant_product' && pool.fee_bp === 30 && pool.reserves?.length === 2 && reserveXlm !== null && reserveUsdc !== null, 'Horizon did not describe the one pool of XLM and the test USDC');
  must(reserveXlm > DUE && reserveUsdc > 0n, `the pool of XLM and the test USDC holds too little to give ${short(DUE)} XLM`, TooLittle);
  const [whole, share] = [10_000n * reserveUsdc * DUE, (reserveXlm - DUE) * 9_970n];
  const estimate = (whole + share - 1n) / share;
  must(estimate <= MOST_AMOUNT - reserveUsdc, 'the pool of XLM and the test USDC could not take the payment in', TooLittle);
  return costs(estimate, 'the pool of the two, because Horizon does not list the direct route');
}
function conversionIsAffordable({ estimate, most, from }) {
  must(most <= toStroops(MOST_USDC.testnet), `the conversion into ${short(DUE)} XLM may cost up to ${short(most)} USDC, more than the ${MOST_USDC.testnet} of this run`, TooLittle);
  return `about ${short(estimate)} USDC, at most ${short(most)}, by ${from}`;
}

/** The two swaps of the run, each with what it has to bring: [there, back]. */
function swapWays(issuer) {
  const [xlmId, usdcId] = [Asset.native(), new Asset('USDC', issuer)].map((asset) => asset.contractId(TESTNET_PASSPHRASE));
  return [
    {
      what: `${SWAP_XLM} XLM into USDC`, amountIn: toStroops(SWAP_XLM), path: [xlmId, usdcId],
      enough: (out) => {
        must(least(out) >= LEAST_USDC, `${SWAP_XLM} XLM are quoted at ${short(out)} USDC, of which 95 percent, ${short(least(out))}, are counted on, and the run needs ${short(LEAST_USDC)}`, TooLittle);
        return `${short(out)} USDC, counted on ${short(least(out))}`;
      },
    },
    {
      what: `${SWAP_BACK_USDC} USDC back into XLM`, amountIn: toStroops(SWAP_BACK_USDC), path: [usdcId, xlmId],
      enough: (out) => {
        must(least(out) >= toStroops(LEAST_XLM_BACK), `${SWAP_BACK_USDC} USDC are quoted at ${short(out)} XLM, of which 95 percent, ${short(least(out))}, are counted on, and with less than ${LEAST_XLM_BACK} that swap could cost as much as it brings`, TooLittle);
        return `${short(out)} XLM, counted on ${short(least(out))}`;
      },
    },
  ];
}

/** What the router would pay out, by its own answer to an unsigned question. by: the account in whose name it is asked; the answer does not depend on it. */
async function paidOut({ call, now, by, amountIn, path, what }) {
  const args = [nativeToScVal(amountIn, { type: 'i128' }), xdr.ScVal.scvVec(path.map((id) => new Address(id).toScVal()))];
  const timebounds = { minTime: 0, maxTime: Math.floor(now() / 1000) + 300 };
  const tx = new TransactionBuilder(by, { fee: BASE_FEE, networkPassphrase: TESTNET_PASSPHRASE, timebounds })
    .addOperation(new Contract(TESTNET_ROUTER).call('router_get_amounts_out', ...args))
    .build();
  const answer = await call('simulateTransaction', { transaction: tx.toXDR() });
  must(!answer.error, `Soroswap has no price for ${what}: ${String(answer.error).split('\n')[0].slice(0, 120)}`);
  must(!answer.restorePreamble && answer.results?.[0]?.xdr, `Soroswap has no price for ${what}`);
  const amounts = scValToNative(xdr.ScVal.fromXDR(answer.results[0].xdr, 'base64'));
  // The way has two stations, so the answer has two amounts: what goes in, which has to be what was asked about, and what comes
  // out. A list of another length, or with another first amount, is an answer to something else and no price.
  must(Array.isArray(amounts) && amounts.length === 2 && amounts.every((one) => typeof one === 'bigint') && amounts[0] === amountIn, `Soroswap's answer about ${what} is not the amount asked about and one paid out`);
  const [, out] = amounts;
  must(out > 0n, `Soroswap would pay nothing for ${what}`, TooLittle);
  return out;
}

/** How the command ends after a look at the market alone. No number that whole.mjs gives another meaning (3). */
export const MARKET_EXITS = Object.freeze({ ENOUGH: 0, 'NOT ENOUGH': 1, 'NOT KNOWN': 4 });
/** How many requests the market alone takes at most: three, and one more when Horizon does not list the direct route. */
export const MARKET_REQUESTS = 4;

/**
 * The market alone, before there is any copy or wallet: whether both swaps and the conversion would bring what the run needs now.
 * The router is asked in the name of the SDK's own "no account", as the app's Swap page asks it.
 * Three requests or four, none twice, and nothing is written: it is an estimate and no GO, and the journey starts from none of it. It
 * answers { verdict, problems }: 'NOT ENOUGH' only when a price came and does not do, or when nobody sells directly; an answer that
 * did not come, or that nobody can read, is 'NOT KNOWN'.
 */
export async function lookAtTheMarket({ read, now, horizon, rpc, issuer, toleranceBps = 50, say = () => {} }) {
  if (typeof read !== 'function' || typeof now !== 'function') throw new TypeError('the look has to be told how to read, and how to ask the time');
  const { json } = asker({ read, now, most: MARKET_REQUESTS });
  const { ask, call } = questions({ json, horizon, rpc });
  const problems = [];
  let [short, unknown] = [false, false];
  const check = async (name, work) => {
    try {
      say(`${name}: ${await work()}`);
    } catch (error) {
      if (error instanceof TooLittle) short = true;
      else unknown = true;
      problems.push(error instanceof Problem ? error.message : `${name}: the answer could not be understood`);
      say(`${name}: ${error instanceof TooLittle ? 'NOT ENOUGH' : 'NOT KNOWN'}. ${problems.at(-1)}`);
    }
  };
  for (const way of swapWays(issuer)) await check(`the swap of ${way.what}`, async () => way.enough(await paidOut({ call, now, by: new Account(contract.NULL_ACCOUNT, '0'), ...way })));
  await check('the conversion of USDC into 6 XLM', async () => conversionIsAffordable(await conversionCost({ ask, issuer, toleranceBps })));
  return { verdict: short ? 'NOT ENOUGH' : unknown ? 'NOT KNOWN' : 'ENOUGH', problems };
}

/**
 * The look itself. It answers what it found and writes nothing. read (shaped like fetch) and now (a function that gives the time
 * in milliseconds) have no default, so that no test can reach the network by accident. One check that fails does not stop the
 * others: one look tells everything. A number that was read is in the answer even when it is the problem; one that was not is null.
 * say, when given, hears one line about each check. before: what the looks of this copy have asked and settled already (roundSoFar).
 */
export async function lookBeforeTheRun({ read, now, horizon, rpc, issuer, distribution, copy, quoteSeconds, toleranceBps, mostDistributionXlm, before = null, say = () => {} }) {
  if (typeof read !== 'function' || typeof now !== 'function') throw new TypeError('the look has to be told how to read, and how to ask the time');
  if (!StrKey.isValidEd25519PublicKey(distribution)) throw new Error('the look needs the public key of the distribution account');
  if (!Number.isInteger(toleranceBps) || toleranceBps < 0 || toleranceBps > 10_000) throw new Error('the tolerance has to be a whole number from 0 to 10000');
  if (amount(mostDistributionXlm) === null) throw new Error('the look has to be told the most XLM that the distribution account may hold');
  const mostDistribution = toStroops(mostDistributionXlm);
  const { send, json, requests } = asker({ read, now, most: Math.min(MOST_REQUESTS, MOST_REQUESTS_A_ROUND - (before?.toTestnet ?? 0)) });
  const settled = [];
  const problems = [];
  const numbers = {
    leastUsdc: null, leastXlmBack: null, quotedUsdcFor100Xlm: null, quotedXlmFor5Usdc: null, conversionEstimateUsdc: null, conversionMaxUsdc: null,
    giftUsdcFor3Xlm: null, placeP90Stroops: null, contractPlaceP90Stroops: null, quoteSeconds: null, quoteSecondsFrom: null,
  };
  const account = { account: distribution, xlm: null, sequence: null };
  const ledgers = { horizon: null, rpc: null };
  // As old as its oldest number, and not younger: the time is taken before the first request.
  const at = new Date(now()).toISOString();

  const { ask, call } = questions({ json, horizon, rpc });
  const check = async (name, work) => {
    if (before?.settled.includes(name)) {
      settled.push(name);
      return say(`${name}: as an earlier look at this copy's ledger found it`);
    }
    try {
      say(`${name}: ${await work()}`);
      if (SETTLED.includes(name)) settled.push(name);
    } catch (error) {
      // An answer of another shape than the network's own is a problem too, whatever it was that could not be read in it.
      problems.push(error instanceof Problem ? error.message : `${name}: the answer could not be understood`);
      say(`${name}: PROBLEM. ${problems.at(-1)}`);
    }
  };

  // ---- A. Horizon, the ledger's public reader
  await check('the network of Horizon', async () => {
    must((await ask('/'))?.network_passphrase === TESTNET_PASSPHRASE, 'Horizon does not serve Stellar Testnet');
    return 'Stellar Testnet';
  });
  await check('the newest ledger', async () => {
    const [newest] = (await ask('/ledgers?order=desc&limit=1'))._embedded.records;
    const age = (now() - Date.parse(newest.closed_at)) / 1000;
    must(Number.isSafeInteger(newest.sequence) && Number.isFinite(age), 'Horizon did not say which ledger is the newest, or when it closed');
    ledgers.horizon = newest.sequence;
    must(age <= MOST_LEDGER_AGE_SECONDS, `the newest ledger of Horizon closed ${Math.ceil(age)} seconds ago, and more than ${MOST_LEDGER_AGE_SECONDS} means that it lags behind`);
    // Transactions carry a time limit by this machine's clock, so a clock that is far behind would end the run as well.
    must(age >= -MOST_LEDGER_AGE_SECONDS, `the newest ledger of Horizon closed ${Math.ceil(-age)} seconds in the future: the clock of this machine is wrong`);
    return `${newest.sequence}, closed ${Math.round(age)} seconds ago`;
  });
  await check('the network fees', async () => {
    const { inclusionFee, sorobanInclusionFee } = await call('getFeeStats');
    const [payment, contractCall] = [inclusionFee?.p90, sorobanInclusionFee?.p90];
    must([payment, contractCall].every((fee) => /^\d{1,10}$/.test(fee)), 'the Soroban RPC did not say what a place in a ledger costs');
    Object.assign(numbers, { placeP90Stroops: String(payment), contractPlaceP90Stroops: String(contractCall) });
    const said = `for a place in a ledger 90 in 100 payments paid at most ${payment} stroops, and 90 in 100 contract calls at most ${contractCall}`;
    must([payment, contractCall].every((fee) => BigInt(fee) <= MOST_FEE_STROOPS), `the network is busy: ${said}, and the run starts up to ${MOST_FEE_STROOPS}`);
    return said;
  });

  // ---- B. NovaGift's own account, which pays the gift and the money that goes back
  await check('the distribution account', async () => {
    const answer = await ask(`/accounts/${distribution}`);
    must(answer.account_id === distribution && /^[1-9]\d{0,18}$/.test(answer.sequence), 'Horizon did not describe the distribution account');
    const xlm = nativeBalance(answer);
    Object.assign(account, { xlm: fixed7(xlm), sequence: String(answer.sequence) });
    must(xlm >= toStroops(LEAST_DISTRIBUTION_XLM), `the distribution account holds ${short(xlm)} XLM, and under ${LEAST_DISTRIBUTION_XLM} it cannot pay the fees`);
    must(xlm <= mostDistribution, `the distribution account holds ${short(xlm)} XLM, more than the ${mostDistributionXlm} that it may hold for this run`);
    return `${short(xlm)} XLM`;
  });

  // ---- C. The conversion's price by the direct route, the only one the server takes, from where the server takes it.
  await check('the conversion of USDC into 6 XLM', async () => {
    const cost = await conversionCost({ ask, issuer, toleranceBps });
    Object.assign(numbers, { conversionEstimateUsdc: fixed7(cost.estimate), conversionMaxUsdc: fixed7(cost.most) });
    return conversionIsAffordable(cost);
  });

  // ---- D. The gift's route, asked and chosen as the worker does it (server/src/lib/payout-assets.ts: quoteStrictSend)
  await check(`the gift of ${USDC_GIFT_XLM} XLM as USDC`, async () => {
    const query = new URLSearchParams({ source_asset_type: 'native', source_amount: USDC_GIFT_XLM, destination_assets: `USDC:${issuer}` });
    const best = (await ask(`/paths/strict-send?${query}`))._embedded.records
      .filter((one) => one.destination_asset_code === 'USDC' && one.destination_asset_issuer === issuer)
      .map((one) => amount(one.destination_amount) ?? 0n)
      .reduce((top, one) => (one > top ? one : top), 0n);
    must(best > 0n, `the public ledger has no route from ${USDC_GIFT_XLM} XLM to the test USDC now, so the gift would arrive as XLM`);
    numbers.giftUsdcFor3Xlm = fixed7(best);
    return `${short(best)} USDC`;
  });

  // ---- E. The Soroban RPC, which the app's Swap page sends through
  await check('the health of the Soroban RPC', async () => {
    const { status } = await call('getHealth');
    must(status === 'healthy', 'the Soroban RPC does not say that it is healthy');
    return status;
  });
  await check('the network of the Soroban RPC', async () => {
    must((await call('getNetwork')).passphrase === TESTNET_PASSPHRASE, 'the Soroban RPC does not serve Stellar Testnet');
    return 'Stellar Testnet';
  });
  await check('the newest ledger of the Soroban RPC', async () => {
    const { sequence } = await call('getLatestLedger');
    must(Number.isSafeInteger(sequence) && sequence > 0, 'the Soroban RPC did not say which ledger is the newest');
    ledgers.rpc = sequence;
    must(ledgers.horizon === null || ledgers.horizon - sequence <= MOST_LEDGERS_BEHIND, `the Soroban RPC is ${ledgers.horizon - sequence} ledgers behind Horizon, so its prices are old`);
    return String(sequence);
  });

  // ---- F. The swap, both ways: the question of the app's Swap page (src/lib/soroswap.ts, amountOut), the router's own
  //         router_get_amounts_out by the direct pool. The page asks it in the name of no account; here it is the
  //         distribution account's public key. The answer does not depend on it. The last amount is what would be paid out.
  const swapFrom = (way) => {
    must(account.sequence, `the swap of ${way.what} was not asked about: the question needs the distribution account, which could not be read`);
    return paidOut({ call, now, by: new Account(distribution, account.sequence), ...way });
  };
  const [there, back] = swapWays(issuer);
  await check(`the swap of ${SWAP_XLM} XLM into USDC`, async () => {
    const out = await swapFrom(there);
    Object.assign(numbers, { quotedUsdcFor100Xlm: fixed7(out), leastUsdc: fixed7(least(out)) });
    return there.enough(out);
  });
  await check(`the swap of ${SWAP_BACK_USDC} USDC back into XLM`, async () => {
    const out = await swapFrom(back);
    Object.assign(numbers, { quotedXlmFor5Usdc: fixed7(out), leastXlmBack: fixed7(least(out)) });
    return back.enough(out);
  });

  // ---- G. The copy on this machine: what ready.mjs asks before the journey, said here before anything is spent
  await check('the copy on this machine', async () => {
    const own = [copy.web, copy.mail].every((url) => ['127.0.0.1', 'localhost'].includes(new URL(url).hostname));
    must(own, 'the copy is open to other machines (RIG_PUBLIC_ORIGIN). Start it without');
    const { settings, inbox } = await readRig(copy, (url, init) => send('copy', new URL(url).pathname, url, init));
    must(settings, 'no copy answers. Start it with npm run demo:testnet, and with the same RIG_PORT_OFFSET if you set one');
    must(String(settings.network).toLowerCase() === 'testnet', 'the copy that answers is not on Stellar Testnet');
    must(settings.studioUsdcFunding === true, 'the copy does not offer paying an event from USDC (npm run demo:testnet has to switch it on)');
    must(settings.usdcPayouts === true, 'the copy does not offer guests USDC');
    must(inbox?.role === 'mail-sink', 'the local inbox does not answer');
    must(inbox.relay?.enabled === false, 'the local inbox forwards mail to a real one. Start the copy without --real-mail');
    return 'on Stellar Testnet, offers USDC to the organizer and to guests, and its mail stays here';
  });
  await check('how long a quote holds', async () => {
    const seconds = Number(quoteSeconds?.value ?? NaN);
    Object.assign(numbers, { quoteSeconds: Number.isFinite(seconds) ? seconds : null, quoteSecondsFrom: quoteSeconds?.from ?? null });
    must(seconds === QUOTE_SECONDS, `a quote of the copy holds ${numbers.quoteSeconds ?? 'an unknown number of'} seconds, and the journey is made for ${QUOTE_SECONDS}`);
    return `${seconds} seconds, from ${numbers.quoteSecondsFrom}`;
  });

  const given = {
    swapXlm: SWAP_XLM, swapBackUsdc: SWAP_BACK_USDC, dueXlm: short(DUE), mostUsdc: MOST_USDC.testnet, leastUsdcNeeded: short(LEAST_USDC),
    toleranceBps, mostDistributionXlm,
  };
  // How old the oldest thing is that was not asked again.
  const settledAt = before?.settled.length ? before.settledAt : at;
  const round = { looks: (before?.looks ?? 0) + 1, toTestnet: (before?.toTestnet ?? 0) + requests.filter(({ to }) => to !== 'copy').length, settled, settledAt };
  return { schema: 1, at, verdict: problems.length ? 'STOP' : 'GO', problems, given, numbers, distribution: account, ledgers, requests, round };
}

/** What the looks of this copy have asked and settled so far, or null when there was none. Throws when that cannot be told. */
export function roundSoFar({ path = STEP0, distribution, now }) {
  let found = null;
  try {
    found = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('what an earlier look found cannot be read, so its requests cannot be counted. Use another copy');
  }
  const { looks, toTestnet, settled, settledAt } = found?.round ?? {};
  const age = now - Date.parse(settledAt);
  const whole = Number.isFinite(age) && Number.isInteger(looks) && looks > 0 && Number.isInteger(toTestnet) && toTestnet >= 0 && Array.isArray(settled) && settled.every((name) => SETTLED.includes(name));
  if (!whole) throw new Error('what an earlier look found does not say what it asked. Use another copy');
  if (found.distribution?.account !== distribution) throw new Error('an earlier look from this folder was at another distribution account. Use another copy');
  // Too old, or from a clock that was changed: everything is asked again.
  return { looks, toTestnet, settled: age >= 0 && age <= SETTLED_FOR_MS ? settled : [], settledAt };
}

/** Why there may be no further look at this copy, or null. */
export function roundProblem(before) {
  const all = (before?.toTestnet ?? 0) + needs(before);
  return all <= MOST_REQUESTS_A_ROUND ? null : `the looks of this copy have made ${before.toTestnet} requests to Stellar Testnet, another one needs ${needs(before)}, and ${MOST_REQUESTS_A_ROUND} are allowed before a run: this copy's turn is over`;
}

/** Writes what was found, whole or not at all, for this user alone. */
export function writeStep0(found, path = STEP0) {
  ensurePrivateDir(dirname(path));
  writePrivateFile(path, `${JSON.stringify(found, null, 2)}\n`);
}

const AMOUNT = /^\d{1,12}\.\d{7}$/;
/** What the journey counts on, and how each has to look. */
const SHAPES = Object.freeze({
  leastUsdc: AMOUNT, leastXlmBack: AMOUNT, quotedUsdcFor100Xlm: AMOUNT, quotedXlmFor5Usdc: AMOUNT, conversionEstimateUsdc: AMOUNT, conversionMaxUsdc: AMOUNT,
  giftUsdcFor3Xlm: AMOUNT, placeP90Stroops: /^\d{1,10}$/, contractPlaceP90Stroops: /^\d{1,10}$/, xlm: AMOUNT, sequence: /^[1-9]\d{0,18}$/,
});

/** Why the journey may not start from what was found, or null. now is a time in milliseconds here. */
export function step0Problem({ path = STEP0, now = Date.now(), maxAgeMs = 5 * 60_000, distribution } = {}) {
  let found = null;
  try {
    found = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    return error.code === 'ENOENT' ? 'nobody looked at the ledger first (step 0, tests/rig/judge-testnet/step0.mjs)' : 'what step 0 found cannot be read. Look again';
  }
  if (found?.schema !== 1) return 'what step 0 found was written by another version of it. Look again';
  if (found.verdict !== 'GO' || found.problems?.length !== 0) return `step 0 said STOP: ${[found.problems].flat().join('; ') || 'without a reason'}`;
  const age = now - Date.parse(found.at);
  if (Number.isNaN(age)) return 'what step 0 found does not say when. Look again';
  if (age < 0) return 'what step 0 found is from the future by the clock of this machine. Look again';
  if (age > maxAgeMs) return `step 0 looked ${Math.round(age / 1000)} seconds ago, and prices move: it counts for ${Math.round(maxAgeMs / 1000)}. Look again`;
  if (!distribution || found.distribution?.account !== distribution) return 'step 0 looked at another distribution account than the one of this copy';
  const read = { ...found.numbers, xlm: found.distribution.xlm, sequence: found.distribution.sequence };
  if (!found.given || amount(found.given.mostDistributionXlm) === null) return 'what step 0 found does not say how much the distribution account may hold. Look again';
  const bad = Object.entries(SHAPES).find(([name, shape]) => typeof read[name] !== 'string' || !shape.test(read[name]));
  const missing = bad?.[0] ?? (read.quoteSeconds === QUOTE_SECONDS ? null : 'quoteSeconds');
  return missing && `what step 0 found has no usable number for ${missing}. Look again`;
}

/** The numbers that the journey takes from the look. Ask step0Problem first: this checks nothing. */
export function step0Numbers(path = STEP0) {
  const { numbers, distribution, at } = JSON.parse(readFileSync(path, 'utf8'));
  return { leastUsdc: numbers.leastUsdc, leastXlmBack: numbers.leastXlmBack, distribution: { account: distribution.account, xlm: distribution.xlm, sequence: distribution.sequence }, at };
}

/** The public key of the account that this folder's own copy pays from. The key itself never leaves this function, nor does the reason why it cannot be used, which could quote it. */
export function ownDistribution(values = loadRigEnv('testnet')) {
  try {
    return Keypair.fromSecret(values.DISTRIBUTION_SECRET).publicKey();
  } catch {
    throw new Error('the distribution account of the copy has no usable key');
  }
}

/**
 * Why the copy's payout account is no longer what the look saw, or null. account: Horizon's own record of it, or null when it has
 * none. The sequence number as well as the balance: money in and out of the same size would leave the balance as it was.
 */
export function movedProblem(look, account) {
  const now = account ? { xlm: fixed7(nativeBalance(account)), sequence: String(account.sequence) } : { xlm: 'nothing', sequence: 'none' };
  const seen = look.distribution;
  if (account && account.account_id !== seen.account) return 'the account that was read is not the one that step 0 looked at';
  if (now.xlm === seen.xlm && now.sequence === seen.sequence) return null;
  return `NovaGift's account held ${seen.xlm} XLM at sequence number ${seen.sequence} when step 0 looked, and holds ${now.xlm} at ${now.sequence} now: something else pays from it or into it`;
}

/** What the look needs from the settings of this folder's own copy. */
function ownCopy(env) {
  const values = loadRigEnv('testnet');
  if (values.HORIZON_URL !== TESTNET_HORIZON) throw new Error('the settings of the copy do not name Horizon Testnet');
  return {
    distribution: ownDistribution(values),
    copy: { web: values.APP_BASE_URL, mail: values.RESEND_BASE_URL },
    // The public settings (GET /api/qr/settings) do not say how long a quote holds, so it is what the copy was last started with.
    quoteSeconds: { value: values.STUDIO_USDC_QUOTE_SECONDS, from: 'the settings file of the copy, not the running process' },
    toleranceBps: Number(values.STUDIO_USDC_TOLERANCE_BPS || '50'),
    mostDistributionXlm: env.RIG_JUDGE_MOST_DISTRIBUTION_XLM,
  };
}

/** The command. Answers its exit code: 0 for GO, 1 for STOP, 2 when it could not run. */
export async function main({ args = [], env = process.env, read = globalThis.fetch, print = console.log, own = ownCopy, path = STEP0, now = () => Date.now() } = {}) {
  if (env.RIG_JUDGE_TESTNET_STEP0 !== '1') {
    print('[step 0] not started: it asks Stellar Testnet, so it starts only with RIG_JUDGE_TESTNET_STEP0=1, and whether it runs is the product owner\'s decision. Nothing was sent.');
    return 2;
  }
  if (args.some((one) => one !== '--market') || args.length > 1) {
    print(`[step 0] not started: it knows --market and no other argument (${args.join(' ')}). Nothing was sent.`);
    return 2;
  }
  if (args.includes('--market')) {
    // Its requests are counted by nobody but the person who names them to the first look (RIG_JUDGE_READS_BEFORE). Behind a look
    // nobody would add them to the twenty.
    if (existsSync(path) || existsSync(`${path}.lock`)) {
      print('[step 0] not started: --market is the look before there is a copy, and a look was made from this folder already. Nothing was sent.');
      return 2;
    }
    const { verdict, problems } = await lookAtTheMarket({ read, now, horizon: TESTNET_HORIZON, rpc: TESTNET_RPC, issuer: CIRCLE_TESTNET_USDC_ISSUER, say: (line) => print(`[market] ${line}`) });
    print(`THE MARKET: ${verdict}`);
    for (const problem of problems) print(`  - ${problem}`);
    print('Market estimate only. No permission to start.');
    return MARKET_EXITS[verdict];
  }
  const readsBefore = env.RIG_JUDGE_READS_BEFORE ?? '0';
  if (!/^\d{1,2}$/.test(readsBefore)) {
    print('[step 0] not started: RIG_JUDGE_READS_BEFORE has to be the number of requests that were made for this run before. Nothing was sent.');
    return 2;
  }
  if (amount(env.RIG_JUDGE_MOST_DISTRIBUTION_XLM) === null) {
    print('[step 0] not started: RIG_JUDGE_MOST_DISTRIBUTION_XLM has to say the most XLM that the copy\'s payout account may hold, because nothing else bounds what its worker could pay. An account that the faucet made holds 10000. Nothing was sent.');
    return 2;
  }
  // One look at a time: two at once would each count for themselves. A look that is killed leaves this behind, and its requests used.
  const lock = `${path}.lock`;
  try {
    ensurePrivateDir(dirname(path));
    closeSync(openSync(lock, 'wx', 0o600));
  } catch (error) {
    print(`[step 0] not started: ${error.code === 'EEXIST' ? 'another look is under way, or was killed, and what it asked is used up. Use another copy' : 'nothing can be written in .rig'}. Nothing was sent.`);
    return 2;
  }
  try {
    const known = { horizon: TESTNET_HORIZON, rpc: TESTNET_RPC, issuer: CIRCLE_TESTNET_USDC_ISSUER, ...own(env) };
    // What was asked for this run before there was a copy to count in (the market alone) belongs to the same twenty.
    const before = roundSoFar({ path, distribution: known.distribution, now: now() }) ?? (Number(readsBefore) ? { looks: 0, toTestnet: Number(readsBefore), settled: [], settledAt: new Date(now()).toISOString() } : null);
    const over = roundProblem(before);
    if (over) {
      print(`[step 0] not started: ${over}. Nothing was sent.`);
      return 2;
    }
    // Counted before it is made: a look that is ended halfway has used what it could have asked, and says STOP.
    writeStep0({
      schema: 1, at: new Date(now()).toISOString(), verdict: 'STOP', problems: ['the look was not finished'], distribution: { account: known.distribution },
      round: { looks: (before?.looks ?? 0) + 1, toTestnet: (before?.toTestnet ?? 0) + mostOf(before), settled: before?.settled ?? [], settledAt: before?.settledAt ?? new Date(now()).toISOString() },
    }, path);
    const found = await lookBeforeTheRun({ read, now, ...known, before, say: (line) => print(`[step 0] ${line}`) });
    writeStep0(found, path);
    print(`STEP 0: ${found.verdict}`);
    for (const problem of found.problems) print(`  - ${problem}`);
    return found.verdict === 'GO' ? 0 : 1;
  } catch (error) {
    // The words of a failed JSON.parse quote the file, and the file of the wallets holds their keys.
    const why = error instanceof SyntaxError ? 'a file of the copy in .rig cannot be read' : error.message;
    print(`[step 0] could not run: ${why}. It only reads: nothing was sent to the ledger.`);
    return 2;
  } finally {
    rmSync(lock, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main({ args: process.argv.slice(2) });
