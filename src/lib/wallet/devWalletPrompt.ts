/**
 * The simulated wallet prompt of the local rig's dev wallet.
 *
 * The dev wallet signs at once and without asking, so a person walking through the rig never sees what a
 * wallet would ask and can never say no. With VITE_DEV_WALLET_PROMPT exactly "true" the dev wallet asks first:
 * it shows what it is about to sign and waits for Approve or Decline.
 *
 * This is a wallet's view, not the app's. Everything a request shows is decoded here from the transaction the
 * wallet was handed (and from the wallet's own settings: its account, the network it is connected to). Nothing
 * is taken from the page: no amount, address, memo or label the page holds reaches this file. A wallet cannot
 * know whose account a destination is, so it never names one; it shows the address.
 *
 * It only ever asks and waits, no longer than the transaction can happen. It approves nothing by itself, builds or changes no transaction, and holds no key.
 * A planted test instruction (devWalletSeam.ts: decline, delay, lost) is obeyed before this is reached, so a
 * browser test that plants one never sees a prompt.
 *
 * Reached only from devWalletSeam.ts, which the wallet store reaches behind `import.meta.env.DEV`: a production
 * build carries none of this.
 */
import { Asset, FeeBumpTransaction, Networks, TransactionBuilder, type Operation, type Transaction } from '@stellar/stellar-sdk';
import { shortAddress } from '../stellarAddress';
import { formatXlm, xlmToStroops } from '../stellarAmount';
import { horizonEndpoint } from '../stellarNet';
import { isDevWalletEnabled } from './devWallet';

interface PromptEnv {
  DEV?: boolean;
  VITE_DEV_WALLET?: string;
  VITE_NETWORK?: string;
  VITE_DEV_WALLET_PROMPT?: string;
}

/** True only where the dev wallet itself is active, and only when the setting is exactly "true". */
export function devWalletPromptOn(env: PromptEnv = import.meta.env): boolean {
  return isDevWalletEnabled(env) && env.VITE_DEV_WALLET_PROMPT === 'true';
}

/** What the wallet knows by itself: the account it signs with, and whether its network is the rig's simulation. */
export type WalletSettings = { account: string; simulated: boolean };

export type SigningRequestKind = 'conversion' | 'payment' | 'other';

/** One request to sign, as the wallet reads it. Every field comes from the transaction or from WalletSettings. */
export type SigningRequestView = {
  kind: SigningRequestKind;
  network: { name: string; simulated: boolean; passphrase: string };
  /** The transaction's source account: the account whose signature it needs. */
  signingAccount: string;
  /** The account this wallet signs with. */
  walletAccount: string;
  /** What will happen, in one plain sentence. */
  summary: string;
  /** More that the transaction says: an asset's issuer, a route. */
  notes: string[];
  /** The account a payment goes to, in full. */
  destination: string | null;
  memo: string | null;
  memoType: string | null;
  /** The operations by name, shown for every transaction that is neither a conversion nor a payment. */
  operations: string[];
  /** What a person should know before approving; empty when nothing is unusual. */
  warnings: string[];
  /** The most the network may charge, in stroops of XLM. */
  feeAtomic: string;
  /** When the transaction can no longer happen (ms since 1970), or null when it has no time limit. */
  validUntilMs: number | null;
};

const USUAL_FEE_STROOPS = 100n;
const HIGH_FEE_STROOPS = 100_000n;
/** What Stellar keeps locked in an account for a line it holds (0.5 XLM). */
const LINE_RESERVE_STROOPS = 5_000_000n;
/** The highest limit a line can have, which is also what "no limit named" becomes. */
const HIGHEST_LIMIT = '922337203685.4775807';

const OPERATION_WORDS: Record<string, string> = {
  createAccount: 'create an account and fund it',
  payment: 'payment',
  pathPaymentStrictReceive: 'conversion or payment through the exchange (pathPaymentStrictReceive)',
  pathPaymentStrictSend: 'conversion or payment through the exchange (pathPaymentStrictSend)',
  manageSellOffer: 'place or change an offer to sell',
  manageBuyOffer: 'place or change an offer to buy',
  createPassiveSellOffer: 'place an offer to sell',
  setOptions: 'change account settings or signers (setOptions)',
  changeTrust: 'add, change or remove an asset line (changeTrust)',
  allowTrust: 'authorize an asset line',
  accountMerge: 'close this account and send everything it holds to another (accountMerge)',
  manageData: 'write a data entry on the account',
  bumpSequence: 'move the account sequence number',
  invokeHostFunction: 'call a smart contract (invokeHostFunction)',
};

const assetWords = (asset: Asset) => (asset.isNative() ? 'XLM' : asset.getCode());
const issuerNote = (asset: Asset) => (asset.isNative() ? null : `${asset.getCode()} issued by ${shortAddress(asset.getIssuer())}.`);
/** XLM the way the page writes it ("6 XLM"); any other asset with all seven decimals ("1.2060000 USDC"). */
const amountWords = (amount: string, asset: Asset) => (asset.isNative() ? formatXlm(xlmToStroops(amount)) : `${amount} ${asset.getCode()}`);

/** A text memo as text, an id as its number, a hash as hexadecimal: read from the bytes, without Node's Buffer. */
function memoWords(type: string, value: string | Uint8Array): string {
  if (typeof value === 'string') return value;
  if (type === 'text') return new TextDecoder().decode(value);
  return Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function parse(xdr: string, networkPassphrase: string): Transaction | FeeBumpTransaction | null {
  try {
    return TransactionBuilder.fromXDR(xdr, networkPassphrase);
  } catch {
    return null;
  }
}

function networkOf(networkPassphrase: string, simulated: boolean): SigningRequestView['network'] {
  const known = networkPassphrase === Networks.TESTNET ? 'Stellar Testnet' : networkPassphrase === Networks.PUBLIC ? 'Stellar Mainnet (the public network)' : null;
  // The rig's simulation uses Testnet's passphrase on a ledger of its own, on this computer.
  const name = simulated && networkPassphrase === Networks.TESTNET ? 'Local simulation' : (known ?? 'A network this wallet does not know');
  return { name, simulated: simulated && networkPassphrase === Networks.TESTNET, passphrase: networkPassphrase };
}

/**
 * SEP-10 sign-in: the server's challenge is a transaction of nothing but data entries, the first named
 * "<domain> auth", with a time limit. Signing it proves who holds the key; a transaction of data entries can
 * move no money, whoever sends it. Recognised strictly: one payment slipped in, or any other operation, makes
 * it an ordinary request that is asked about.
 *
 * (SEP-10 also gives the challenge sequence number 0, which no ledger accepts. This repository's server issues
 * sequence number 1, so the sequence number is not part of the test here.)
 */
export function isSignInChallenge(xdr: string, networkPassphrase: string): boolean {
  const tx = parse(xdr, networkPassphrase);
  if (!tx || tx instanceof FeeBumpTransaction) return false;
  const [first] = tx.operations;
  if (!first || !tx.operations.every((op) => op.type === 'manageData')) return false;
  return first.type === 'manageData' && first.name.endsWith(' auth') && Number(tx.timeBounds?.maxTime ?? 0) > 0;
}

/**
 * Reads a transaction the way a wallet shows it before signing. `now` only decides nothing here: the time
 * limit is returned as the transaction states it. Throws when the bytes are not a transaction.
 */
export function describeSigningRequest(xdr: string, networkPassphrase: string, wallet: WalletSettings, _now: number = Date.now()): SigningRequestView {
  const parsed = parse(xdr, networkPassphrase);
  if (!parsed) throw new Error('The wallet was handed something that is not a transaction, so there is nothing to sign.');
  const feeBump = parsed instanceof FeeBumpTransaction;
  const tx: Transaction = feeBump ? parsed.innerTransaction : parsed;
  const signingAccount = feeBump ? parsed.feeSource : tx.source;
  const network = networkOf(networkPassphrase, wallet.simulated);
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  const memoValue = tx.memo.type === 'none' || tx.memo.value === null || tx.memo.value === undefined ? null : tx.memo.value;
  const view: SigningRequestView = {
    kind: 'other',
    network,
    signingAccount,
    walletAccount: wallet.account,
    summary: '',
    notes: [],
    destination: null,
    memo: memoValue === null ? null : memoWords(tx.memo.type, memoValue),
    memoType: memoValue === null ? null : tx.memo.type,
    operations: tx.operations.map((op) => OPERATION_WORDS[op.type] ?? op.type),
    warnings: [],
    feeAtomic: parsed.fee,
    validUntilMs: maxTime > 0 ? maxTime * 1000 : null,
  };

  const [op] = tx.operations as Operation[];
  // A tidy sentence only for a transaction that is exactly one operation, by the transaction's own account.
  const plain = !feeBump && tx.operations.length === 1 && (op.source === undefined || op.source === tx.source);
  if (plain && op.type === 'pathPaymentStrictReceive' && op.destination === tx.source && !op.sendAsset.isNative() && op.destAsset.isNative()) {
    view.kind = 'conversion';
    view.summary = `Convert at most ${amountWords(op.sendMax, op.sendAsset)} into exactly ${amountWords(op.destAmount, op.destAsset)}, into this same account.`;
    view.notes.push(issuerNote(op.sendAsset)!);
    if (op.path.length > 0) view.notes.push(`It converts through ${op.path.length} other ${op.path.length === 1 ? 'asset' : 'assets'} on the way: ${op.path.map(assetWords).join(', ')}.`);
  } else if (plain && op.type === 'payment') {
    view.kind = 'payment';
    view.destination = op.destination;
    view.summary = `Pay ${amountWords(op.amount, op.asset)} to ${shortAddress(op.destination)}.`;
    const issuer = issuerNote(op.asset);
    if (issuer) view.notes.push(issuer);
  } else if (plain && op.type === 'changeTrust' && op.line instanceof Asset && Number(op.limit) > 0) {
    // Only a line that is opened or kept: a limit of zero removes it, and a pool share is not an asset by name.
    const code = op.line.getCode();
    view.summary = `Let this account hold ${code} issued by ${shortAddress(op.line.getIssuer())}; Stellar keeps ${formatXlm(LINE_RESERVE_STROOPS)} of its balance locked as a reserve for that.`;
    if (op.limit !== HIGHEST_LIMIT) view.notes.push(`It may hold at most ${op.limit} ${code}.`);
  } else {
    const count = tx.operations.length;
    view.summary = `This transaction has ${count} ${count === 1 ? 'operation' : 'operations'} that this simulated wallet does not put into plain words.`;
    view.warnings.push('Approving signs all of it, exactly as built. Decline unless you know what every operation does.');
    if (feeBump) view.notes.push(`It is a fee bump: ${shortAddress(parsed.feeSource)} pays the network fee for a transaction from ${shortAddress(tx.source)}.`);
  }

  if (network.name === 'A network this wallet does not know') view.warnings.push('This request names a network this wallet does not know. Decline unless you set that network up yourself.');
  if (networkPassphrase === Networks.PUBLIC) view.warnings.push('This request is for the public network, where money is real. The local rig never uses it: decline.');
  if (signingAccount !== wallet.account) {
    view.warnings.push(
      `This transaction is from ${shortAddress(signingAccount)}, not from this wallet's account ${shortAddress(wallet.account)}. This wallet's signature would not make it valid.`,
    );
  }
  if (view.validUntilMs === null) view.warnings.push('It has no time limit: once signed it could be sent at any later time.');
  if (BigInt(parsed.fee) >= HIGH_FEE_STROOPS) view.warnings.push(`Its network fee is far above the usual ${formatXlm(USUAL_FEE_STROOPS)}.`);
  return view;
}

/**
 * A request waiting for the person's answer. `late` is set once Approve was pressed at or after the
 * transaction's time limit: the press approved nothing, and the window says so.
 */
export type PendingRequest = { id: number; view: SigningRequestView; late?: boolean };

/**
 * What the wallet itself watches while a request is open: `stillCurrent`
 * is false once the wallet's account, or the session the request was made in, is no longer the one it was
 * opened for. Then the request is closed without signing and `onClosed` is called. `onTimeOver` is called instead
 * when it is closed because nobody answered before the transaction's time limit (closeAtLimit).
 */
export type RequestOwner = { stillCurrent: () => boolean; onClosed?: () => void; onTimeOver?: () => void };

type Waiting = PendingRequest & { settle: (approved: boolean) => void; owner?: RequestOwner };
const queue: Waiting[] = [];
const listeners = new Set<() => void>();
let lastId = 0;
const changed = () => {
  for (const listener of [...listeners]) listener();
};

/** The request on screen now: the oldest unanswered one. Others wait their turn. */
export const pendingRequest = (): PendingRequest | null => queue[0] ?? null;

export function subscribeToRequests(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** How often an open request looks at the wallet's account and the session (a change in this same tab fires no event). */
export const OWNER_CHECK_MS = 250;
let watching: ReturnType<typeof setInterval> | null = null;

/**
 * Closes, without signing, every waiting request whose account or session is no longer the one it was opened
 * for (ruling 4). The wallet's window must not go on showing another account's transaction, and nobody is
 * left an Approve to press for it.
 */
export function closeStaleRequests(): void {
  let closed = false;
  for (let i = queue.length - 1; i >= 0; i--) {
    const owner = queue[i].owner;
    let current = true;
    try {
      current = !owner || owner.stillCurrent();
    } catch {
      current = false; // what cannot be read is not known to be the same
    }
    if (current) continue;
    const [request] = queue.splice(i, 1);
    request.owner?.onClosed?.();
    request.settle(false);
    closed = true;
  }
  if (closed) changed();
  watch();
}

/**
 * Nobody answered, and the transaction can no longer happen: the request is closed without signing. The page that asked
 * waits for the answer with its payment lock held, and there is nothing left to approve.
 */
function closeAtLimit(id: number): void {
  const at = queue.findIndex((request) => request.id === id);
  if (at < 0) return;
  const [request] = queue.splice(at, 1);
  request.owner?.onTimeOver?.();
  request.settle(false);
  changed();
  watch();
}

/** Looks while a request with an owner waits, and stops looking when none does. */
function watch(): void {
  const needed = queue.some((request) => request.owner);
  if (needed && watching === null) {
    watching = setInterval(closeStaleRequests, OWNER_CHECK_MS);
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', closeStaleRequests);
      window.addEventListener('focus', closeStaleRequests);
    }
  } else if (!needed && watching !== null) {
    clearInterval(watching);
    watching = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', closeStaleRequests);
      window.removeEventListener('focus', closeStaleRequests);
    }
  }
}

/**
 * The person's answer to the request on screen. An answer for any other request, or a second answer, is nothing.
 *
 * Approve is judged at the moment it is pressed (ruling 1), not by what the window last drew: the clock is
 * read here. At or after the transaction's time limit the press approves nothing ('late'): the request is
 * marked, with only Decline left, until it closes by itself (closeAtLimit). And if the account or the session is no longer the request's own,
 * the request is closed without signing ('closed').
 */
export function answerRequest(id: number, approved: boolean, now: number = Date.now()): 'answered' | 'late' | 'closed' | 'nothing' {
  if (queue[0]?.id !== id) return 'nothing';
  if (approved) {
    closeStaleRequests();
    if (queue[0]?.id !== id) return 'closed';
    const limit = queue[0].view.validUntilMs;
    if (limit !== null && now >= limit) {
      // A new object, so the window is drawn again; the request keeps its place and its answer.
      queue[0] = { ...queue[0], late: true };
      changed();
      return 'late';
    }
  }
  const [request] = queue.splice(0, 1);
  request.settle(approved);
  changed();
  watch();
  return 'answered';
}

let mounting: Promise<unknown> | null = null;
/** Puts the prompt's own window on the page, once. In a test without a page there is nothing to draw on. */
function showPrompt(): Promise<unknown> {
  if (typeof document === 'undefined') return Promise.resolve();
  mounting ??= import('@/components/wallet/mountDevWalletPrompt').then((ui) => ui.mountDevWalletPrompt());
  return mounting;
}

/**
 * Asks the person whether to sign. Resolves true only on Approve. If the prompt cannot be drawn the request is
 * refused: nothing is ever signed unseen.
 */
export async function askDevWallet(xdr: string, networkPassphrase: string, account: string, owner?: RequestOwner): Promise<boolean> {
  const view = describeSigningRequest(xdr, networkPassphrase, { account, simulated: horizonEndpoint().allowHttp });
  const id = ++lastId;
  // Closed by itself at the time limit, when that is still ahead. (2^31 ms is the longest a timer can wait.) One opened
  // after it says so in its window and waits for Decline: whoever opened it has just pressed something.
  const left = view.validUntilMs === null ? 0 : view.validUntilMs - Date.now();
  const atLimit = left > 0 && left < 2 ** 31 - 1 ? setTimeout(() => closeAtLimit(id), left) : undefined;
  const answer = new Promise<boolean>((resolve) => {
    const settle = (approved: boolean) => {
      clearTimeout(atLimit);
      resolve(approved);
    };
    queue.push({ id, view, settle, ...(owner ? { owner } : {}) });
  });
  changed();
  watch();
  try {
    await showPrompt();
  } catch {
    mounting = null;
    const mine = queue.findIndex((request) => request.view === view);
    if (mine >= 0) {
      const [request] = queue.splice(mine, 1);
      request.settle(false);
      changed();
      watch();
    }
  }
  return answer;
}
