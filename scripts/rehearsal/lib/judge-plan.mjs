// The judge's journey on a guarded ledger (tests/rig/support/judge-journey.ts): every transaction its browsers may send, by
// name, in this order, once each, with exact numbers. The plan reads the signed bytes, as payment-guard.mjs does, and knows
// nothing of the page. tests/rig/support/ledger-guard.ts puts it in front of every request of the journey's browsers.
//
//   the organizer   line        a USDC line for the wallet             (Testnet: the app's Swap page, through the Soroban RPC)
//                   swap        exactly swapXlm for USDC, to itself    (Testnet: the same page, Soroswap's router)
//                   swap-back   exactly swapBackUsdc for XLM, to itself (Testnet: the same page, the other way)
//                   convert     at most mostUsdc into exactly 6 XLM, to itself
//                   deposit     exactly 6 XLM to NovaGift's account, with this event's memo
//   guest 1         guest-line  a USDC line for the wallet
//   guest 2         nothing at all: saving a spot needs no wallet
//
// The faucet: one request for the organizer's account and one for guest 1's, counted apart; when the faucet's answer to it
// failed, ONE more for the same account, and no third. Everything else that a browser would send to a ledger is refused
// before it leaves, and after the first refusal nothing more passes. On Testnet the plan is given what the read-only look
// before the run found (tests/rig/judge-testnet/step0.mjs): the least each swap must promise, in numbers. Before a
// transaction or a faucet request leaves, a line about it is handed to `note` (the guard forces it to the disk): when
// that fails, the request does not leave. What NovaGift's own
// server sends (the gift, the money taken back) is not seen here: the journey asks before each press that leads to it whether
// the run was stopped (goOn), and counts it on the ledger afterwards. So a whole run on Testnet is TESTNET_RUN.
import { Address, Asset, FeeBumpTransaction, Keypair, StrKey, TransactionBuilder, scValToNative } from '@stellar/stellar-sdk';
import { TESTNET_HORIZON, TESTNET_PASSPHRASE } from '../../rig/lib/config.mjs';
import { toStroops } from '../../rig/lib/horizon.mjs';
import { CIRCLE_TESTNET_USDC_ISSUER, PaymentRefused, envelopeIn } from './payment-guard.mjs';
import { MAX_FEE_STROOPS, MAX_VALIDITY_SECONDS } from './policy.mjs';

export const TESTNET_RPC = 'https://soroban-testnet.stellar.org';
/** Soroswap's published Testnet router, as in src/lib/soroswap.ts. */
export const TESTNET_ROUTER = 'CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD';
/** Two gifts of 3 XLM. */
export const DUE = toStroops('6');
export const GIFT = toStroops('3');
/** What the organizer swaps for test USDC on Testnet, exactly. */
export const SWAP_XLM = '100';
/** What the organizer swaps back into XLM on Testnet, exactly: the other direction of the same page. */
export const SWAP_BACK_USDC = '5';
/**
 * The least USDC the first swap must promise before it is pressed, so that the event can still be paid from USDC after
 * SWAP_BACK_USDC went back: the conversion's ceiling, a tenth of it more, and what is swapped back. 12 + 1.2 + 5.
 */
export const LEAST_USDC_FOR_THE_RUN = '18.2';
/** The least XLM that SWAP_BACK_USDC has to promise: with less, that swap could cost as much in fees as it brings. */
export const LEAST_XLM_BACK = '1';
/**
 * The most USDC that the conversion into 6 XLM may name as its maximum. Testnet: 12, the ceiling under which the first live
 * run of host funding was made (scripts/qa/studio.mjs). Simulation: 6 XLM cost 1.5 USDC at the price it starts with.
 */
export const MOST_USDC = Object.freeze({ testnet: '12', sim: '2' });
/** A swap runs a contract: its fee holds the resources too, about 0.02 XLM. */
export const MAX_SWAP_FEE_STROOPS = toStroops('0.5');

export const STEPS = Object.freeze({
  testnet: Object.freeze([['organizer', 'line'], ['organizer', 'swap'], ['organizer', 'swap-back'], ['organizer', 'convert'], ['organizer', 'deposit'], ['guest-1', 'guest-line']]),
  sim: Object.freeze([['organizer', 'convert'], ['organizer', 'deposit'], ['guest-1', 'guest-line']]),
});
/**
 * What a whole run on Testnet is planned to put on the ledger, NovaGift's own two included, and the most that it can.
 * byNovaGiftAtMost: a payment of NovaGift's that FAILS on the ledger costs its fee and is signed anew. The gift: at most 3 tries
 * as USDC (server/src/lib/payout-assets.ts, USDC_MAX_TRIES) and 5 attempts of its job (server/src/jobs/outbox.ts, MAX_ATTEMPTS);
 * the money taken back: 5 attempts. At most one of each succeeds. What never reached the ledger is not counted: it costs nothing.
 */
export const TESTNET_RUN = Object.freeze({
  transactions: 8, byTheBrowsers: 6, byNovaGift: 2, faucet: 2,
  transactionsAtMost: 19, byNovaGiftAtMost: 13, faucetAtMost: 4,
  // Two swaps at MAX_SWAP_FEE_STROOPS; every other transaction at MAX_FEE_STROOPS (policy.mjs; the server's own is the same).
  feesAtMostXlm: '1.017', feesAtMostAsPlannedXlm: '1.006',
});

/**
 * Does the work, but no longer than the run goes on: when the plan is stopped, by whatever, this fails in that moment with the
 * reason, and does not wait for the next press. What the work itself still says afterwards, in browsers that are being closed,
 * says nothing new.
 */
export async function untilStopped(plan, work, { everyMs = 250 } = {}) {
  let watch;
  const stopped = new Promise((_, fail) => {
    watch = setInterval(() => {
      const why = plan.stopped();
      if (why) fail(new Error(`the run was stopped: ${why}`));
    }, everyMs);
  });
  const done = work();
  done.catch(() => {});
  try {
    return await Promise.race([done, stopped]);
  } finally {
    clearInterval(watch);
  }
}

const refuse = (why) => {
  throw new PaymentRefused(`Refused before it reached the ledger: ${why}`);
};

/** The one operation of a transaction that is signed for Testnet by `account` and has a near time limit. */
function opened(envelope, account, now) {
  let tx = null;
  try {
    tx = TransactionBuilder.fromXDR(envelope ?? '', TESTNET_PASSPHRASE);
  } catch {
    refuse('its bytes are no transaction');
  }
  if (tx instanceof FeeBumpTransaction) refuse('it is a fee bump');
  if (tx.operations.length !== 1) refuse(`it holds ${tx.operations.length} operations, not one`);
  const [op] = tx.operations;
  if (tx.source !== account) refuse('its source is not the wallet of this browser');
  if (op.source && op.source !== tx.source) refuse('its operation has a source of its own');
  if (!tx.signatures.some((one) => Keypair.fromPublicKey(account).verify(tx.hash(), one.signature()))) refuse('it is not signed for Testnet by its source');
  const until = Number(tx.timeBounds?.maxTime ?? 0) * 1000;
  if (until === 0) refuse('it has no upper time limit');
  if (until <= now) refuse('its time limit is past');
  if (until - now > MAX_VALIDITY_SECONDS * 1000) refuse(`its time limit is more than ${MAX_VALIDITY_SECONDS} seconds ahead`);
  return { op, hash: tx.hash().toString('hex'), feeStroops: BigInt(tx.fee), memo: tx.memo.type === 'text' ? String(tx.memo.value) : tx.memo.type === 'none' ? null : 'another kind of memo' };
}

const isUsdc = (asset, issuer) => asset?.code === 'USDC' && asset?.issuer === issuer;
const must = (holds, why) => holds || refuse(why);

/**
 * A swap on Soroswap's router, one way or the other. 'in': exactly swapXlm of XLM for USDC, promising at least leastUsdc.
 * 'back': exactly swapBackUsdc of USDC for XLM, promising at least leastXlmBack. The least amounts are numbers the run was
 * given (the read-only look before it): "more than nothing" is not a floor.
 */
function swapRule({ op, memo }, know, now, way) {
  must(op.type === 'invokeHostFunction' && op.func.switch().name === 'hostFunctionTypeInvokeContract', `it is a ${op.type}, not a call of the swap`);
  must((op.auth ?? []).every((entry) => entry.credentials().switch().name === 'sorobanCredentialsSourceAccount'), 'it carries an authorization of somebody else');
  const call = op.func.invokeContract();
  must(Address.fromScAddress(call.contractAddress()).toString() === TESTNET_ROUTER, 'it calls another contract than Soroswap\'s router');
  must(call.functionName().toString() === 'swap_exact_tokens_for_tokens', `it calls ${call.functionName()}, not the swap of an exact amount`);
  must(call.args().length === 5, `it calls the swap with ${call.args().length} arguments, not five`);
  const [amountIn, leastOut, path, to, deadline] = call.args().map((arg) => scValToNative(arg));
  must(typeof amountIn === 'bigint' && typeof leastOut === 'bigint', 'its amounts are no whole numbers');
  const [xlm, usdc] = [Asset.native(), new Asset('USDC', know.issuer)].map((asset) => asset.contractId(TESTNET_PASSPHRASE));
  const [from, into, exactly, unit, least, leastUnit] = way === 'in' ? [xlm, usdc, know.swapXlm, 'XLM', know.leastUsdc, 'USDC'] : [usdc, xlm, know.swapBackUsdc, 'USDC', know.leastXlmBack, 'XLM'];
  must(amountIn === toStroops(exactly), `it swaps ${amountIn} stroops, not exactly ${exactly} ${unit}`);
  must(least !== null && least !== undefined, `the run was given no least amount of ${leastUnit} for this swap`);
  must(leastOut >= toStroops(least) && leastOut > 0n, `it accepts ${leastOut} stroops of ${leastUnit} in return, less than the ${least} of this run`);
  must(Array.isArray(path) && path.length === 2 && path[0] === from && path[1] === into, way === 'in' ? 'it is not XLM for the USDC of this run, by the direct pool' : 'it is not the USDC of this run for XLM, by the direct pool');
  must(to === know.account, 'what it buys goes to another account');
  must(Number(deadline) * 1000 > now, 'its deadline is past');
  must(Number(deadline) * 1000 - now <= MAX_VALIDITY_SECONDS * 1000, 'its deadline is too far ahead');
  must(memo === null, 'it carries a memo');
  return way === 'in'
    ? { does: `swaps exactly ${know.swapXlm} XLM for USDC`, leastUsdcAtomic: String(leastOut) }
    : { does: `swaps exactly ${know.swapBackUsdc} USDC back for XLM`, leastXlmAtomic: String(leastOut) };
}

/** What each step has to be, exactly. know: { account, distribution, memos, issuer, swapXlm, swapBackUsdc, leastUsdc, leastXlmBack, mostUsdc }. Answers what it does, for the record. */
const RULES = {
  line({ op, memo }, know) {
    must(op.type === 'changeTrust', `it is a ${op.type}, not a USDC line`);
    must(isUsdc(op.line, know.issuer), 'the line is not for the USDC of this run');
    must(toStroops(op.limit) > 0n, 'it removes the line');
    must(memo === null, 'it carries a memo');
    return { does: 'opens a USDC line' };
  },
  swap: (read, know, now) => swapRule(read, know, now, 'in'),
  'swap-back': (read, know, now) => swapRule(read, know, now, 'back'),
  convert({ op, memo }, know) {
    must(op.type === 'pathPaymentStrictReceive', `it is a ${op.type}, not a conversion into an exact amount`);
    must(isUsdc(op.sendAsset, know.issuer), 'it does not pay with the USDC of this run');
    must(op.destAsset.isNative() && toStroops(op.destAmount) === DUE, `it does not give exactly 6 XLM, but ${op.destAmount}`);
    must(op.destination === know.account, 'what it buys goes to another account');
    must(toStroops(op.sendMax) <= toStroops(know.mostUsdc), `it may cost up to ${op.sendMax} USDC, more than the ${know.mostUsdc} of this run`);
    must(memo === null, 'it carries a memo');
    return { does: 'converts USDC into exactly 6 XLM', mostUsdcAtomic: String(toStroops(op.sendMax)) };
  },
  deposit({ op, memo }, know) {
    must(op.type === 'payment', `it is a ${op.type}, not a payment`);
    must(op.asset.isNative() && toStroops(op.amount) === DUE, `it does not pay exactly 6 XLM, but ${op.amount} ${op.asset.getCode()}`);
    must(op.destination === know.distribution, 'it does not go to the distribution account of this rig');
    must(/^NG-[A-HJ-NP-Z2-9]{10}$/.test(memo ?? '') && know.memos.includes(memo), 'its memo belongs to no event of this run');
    return { does: 'deposits exactly 6 XLM for the event' };
  },
  'guest-line': (read, know) => RULES.line(read, know),
};
/** Where each step may go: the app's Swap page sends through the Soroban RPC, everything else to Horizon. */
const BY_RPC = new Set(['line', 'swap', 'swap-back']);
/** The steps that run a contract, and so may bid the larger fee. */
const SWAPS = new Set(['swap', 'swap-back']);

/**
 * The plan of one run. mode: 'sim' or 'testnet'; horizon and issuer: the rig's own on the simulation; distribution:
 * NovaGift's account.
 *   allow({ role, url, body, memos })   checks a transaction that a browser is about to send, and counts it before it leaves
 *   faucet({ role, url })               true for the one request of this role, and for ONE more after faucetAnswered said
 *                                       that the first failed; false for any other repeated one, which is turned away
 *   faucetAnswered({ role, ok })        what became of the request that passed: answered well, or not
 *   answered({ hash, status })          the HTTP status that came back for a transaction that passed, or null for none: a note
 *                                       for the record. What became of the transaction only the ledger says.
 *   note(line)                          given by the caller: called with one line BEFORE a request may leave (a send, a
 *                                       faucet request) and at a stop. When it throws, the request does not leave.
 *   halted()                            given by the caller: why the runner was told to stop, or null. Asked before anything passes.
 *   leastUsdc, leastXlmBack             Testnet: the least each swap must promise, from the read-only look before the run
 *   stop(reason)                        nothing passes any more
 *   goOn(press)                         throws once the run was stopped: asked before every press that makes somebody pay
 */
export function judgePlan({
  mode, horizon = TESTNET_HORIZON, issuer = CIRCLE_TESTNET_USDC_ISSUER, distribution, swapXlm = SWAP_XLM, swapBackUsdc = SWAP_BACK_USDC,
  leastUsdc = null, leastXlmBack = null, mostUsdc = MOST_USDC[mode], now = () => Date.now(), note = () => {}, halted = () => null,
}) {
  if (!STEPS[mode]) throw new Error(`no plan for the mode ${mode}`);
  if (mode === 'testnet' && (horizon !== TESTNET_HORIZON || issuer !== CIRCLE_TESTNET_USDC_ISSUER)) throw new Error('on Testnet this plan knows one ledger and one USDC');
  if (!StrKey.isValidEd25519PublicKey(distribution)) throw new Error('the plan needs the distribution account');
  if (mode === 'testnet') {
    // Without these two numbers no swap could pass: said at the start, not at the first press.
    for (const [name, value] of [['leastUsdc', leastUsdc], ['leastXlmBack', leastXlmBack]]) {
      if (typeof value !== 'string' || !/^\d+(\.\d{1,7})?$/.test(value) || toStroops(value) <= 0n) throw new Error(`on Testnet the plan needs ${name}, the least a swap must promise, as a number`);
    }
    if (toStroops(leastXlmBack) < toStroops(LEAST_XLM_BACK)) throw new Error(`the swap back must promise at least ${LEAST_XLM_BACK} XLM, and the run was given ${leastXlmBack}`);
    if (toStroops(leastUsdc) < toStroops(LEAST_USDC_FOR_THE_RUN)) throw new Error(`the first swap must promise at least ${LEAST_USDC_FOR_THE_RUN} USDC, and the run was given ${leastUsdc}`);
  }
  const steps = STEPS[mode];
  const sent = [];
  const accounts = new Map(); // role -> the account its page asked the faucet for: the one wallet that browser may sign with
  const turnedAway = [];
  const again = []; // the same signed bytes handed over once more: counted, and written down
  const asks = new Map(); // role -> { asked: how often a request passed, answers: [true | false] }
  let stopped = null;
  const stop = (reason) => {
    if (stopped) return;
    stopped = reason;
    try {
      note({ what: 'stopped', why: String(reason), at: new Date(now()).toISOString() });
    } catch {
      // The stop holds whether or not it could be written down.
    }
  };
  /** One line about what is about to leave. When it cannot be written, nothing leaves. */
  const written = (line) => {
    try {
      note({ ...line, at: new Date(now()).toISOString() });
    } catch (error) {
      // The reason's own words can name a folder of this machine, and this sentence is kept: its short code alone.
      refuse(`it could not be written down before it left (${typeof error?.code === 'string' ? error.code : 'no reason given'})`);
    }
  };
  /** Why nothing passes any more, or null. The runner's own word counts from the moment it is there. */
  const isStopped = () => {
    const word = stopped ? null : halted();
    if (word) stop(word);
    return stopped;
  };
  const guarded = (work) => {
    if (isStopped()) refuse(`the run was stopped (${stopped})`);
    try {
      return work();
    } catch (error) {
      stop(error.message);
      throw error;
    }
  };
  return {
    stop,
    /** Why nothing passes any more, or null. */
    stopped: isStopped,
    goOn: (press) => {
      if (isStopped()) refuse(`"${press}" is not pressed: the run was stopped (${stopped})`);
    },
    account: (role) => accounts.get(role) ?? null,
    faucet: ({ role, url }) =>
      guarded(() => {
        const target = new URL(url);
        must(mode === 'testnet' ? target.origin === 'https://friendbot.stellar.org' : target.origin === new URL(horizon).origin, `the faucet at ${target.host} is not the one of this run`);
        const account = target.searchParams.get('addr');
        must(StrKey.isValidEd25519PublicKey(account ?? ''), 'the faucet is asked for no account');
        must(steps.some(([one]) => one === role), `${role} asks the faucet, and is planned without a wallet`);
        if (accounts.get(role) === account) {
          const one = asks.get(role);
          // One more for the same account, only after the faucet's answer to the first failed, and never a third.
          if (one.asked === 1 && one.answers.length === 1 && one.answers[0] === false) {
            written({ what: 'faucet', role, account, ask: 2 });
            one.asked = 2;
            return true;
          }
          turnedAway.push(role); // the page asks once more while the ledger has not shown the account yet
          return false;
        }
        must(!accounts.has(role), `${role} asks the faucet for a second account`);
        written({ what: 'faucet', role, account, ask: 1 });
        accounts.set(role, account);
        asks.set(role, { asked: 1, answers: [] });
        return true;
      }),
    /** What became of a faucet request that passed. ok: the faucet answered with success. */
    faucetAnswered: ({ role, ok }) => {
      const one = asks.get(role);
      if (!one || one.answers.length >= one.asked) return;
      one.answers.push(ok === true);
      try {
        note({ what: 'faucet answered', role, ok: ok === true, ask: one.answers.length, at: new Date(now()).toISOString() });
      } catch {
        // Only a note: nothing leaves here.
      }
    },
    /** Whether the faucet's answer to this role's first request failed and the one further request has not passed yet. */
    faucetFailedOnce: (role) => {
      const one = asks.get(role);
      return Boolean(one && one.asked === 1 && one.answers[0] === false);
    },
    allow: ({ role, url, body, memos = [] }) =>
      guarded(() => {
        const target = new URL(url);
        const rpc = mode === 'testnet' && target.origin === TESTNET_RPC;
        let envelope = null;
        if (rpc) {
          let call = null;
          try {
            call = JSON.parse(body ?? '');
          } catch {
            call = null;
          }
          must(call?.method === 'sendTransaction' && typeof call.params?.transaction === 'string', 'the request to the Soroban RPC is not one plain sendTransaction');
          envelope = call.params.transaction;
        } else {
          must(target.origin === new URL(horizon).origin && target.pathname === '/transactions', `it goes to ${target.host}${target.pathname}, not to the ledger of this run`);
          envelope = envelopeIn(body);
        }
        const account = accounts.get(role);
        must(account, `${role} has no wallet in this plan`);
        const read = opened(envelope, account, now());
        // The same signed bytes once more are the same transaction: the ledger applies it once at most.
        const before = sent.find((one) => one.hash === read.hash);
        if (before) {
          again.push({ hash: read.hash, step: before.step, at: new Date(now()).toISOString() });
          written({ what: 'the same bytes again', step: before.step, role, hash: read.hash });
          return { ...before, again: true };
        }
        must(sent.length < steps.length, 'everything that was planned has been sent');
        const [who, step] = steps[sent.length];
        must(who === role, `it is one of ${role}, and the next one planned is "${step}" of ${who}`);
        must(rpc === (mode === 'testnet' && BY_RPC.has(step)), `the step "${step}" takes another way to the ledger`);
        const mostFee = SWAPS.has(step) ? MAX_SWAP_FEE_STROOPS : MAX_FEE_STROOPS;
        must(read.feeStroops <= mostFee, `its fee of ${read.feeStroops} stroops is more than ${mostFee}`);
        const does = RULES[step](read, { account, distribution, memos, issuer, swapXlm, swapBackUsdc, leastUsdc, leastXlmBack, mostUsdc }, now());
        const entry = { step, role, account, hash: read.hash, at: new Date(now()).toISOString(), feeBidStroops: String(read.feeStroops), ...does };
        // On the disk before it leaves: after a kill this line says what may be on the ledger.
        written({ what: 'send', step, role, account, hash: read.hash, by: rpc ? 'the Soroban RPC' : 'Horizon' });
        sent.push(entry);
        return { ...entry, again: false };
      }),
    answered: ({ hash, status }) => {
      const entry = sent.find((one) => one.hash === hash);
      if (!entry) return;
      (entry.answers ??= []).push(status);
      try {
        note({ what: status === null ? 'no answer' : 'answered', step: entry.step, role: entry.role, hash, status, at: new Date(now()).toISOString() });
      } catch {
        // Only a note: nothing leaves here.
      }
    },
    /** What has passed so far, for the journey to compare and to write down. */
    report: () => ({
      planned: steps.map(([, step]) => step),
      sent: sent.map((one) => ({ ...one, answers: [...(one.answers ?? [])] })),
      sentAgain: again.map((one) => ({ ...one })),
      faucet: [...accounts].map(([role, account]) => ({ role, account, asked: asks.get(role)?.asked ?? 0, answers: [...(asks.get(role)?.answers ?? [])] })),
      faucetTurnedAway: [...turnedAway],
      given: { swapXlm, swapBackUsdc, leastUsdc, leastXlmBack, mostUsdc },
      stopped,
    }),
  };
}
