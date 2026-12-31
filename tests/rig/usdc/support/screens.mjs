// What a screen says, in figures: the exact words of a quote, a receipt, a list or the wallet's window, taken apart.
// Pure text in, so that a cut hash or an amount in other words is a failed case and never a value left out
// (screens.test.mjs). Whether a figure is right is for the exporter to say (scripts/optc/browser.mjs).
const line = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const HASH = /^[0-9a-f]{64}$/;

function read(what, text, pattern) {
  const match = pattern.exec(line(text));
  if (!match) throw new Error(`${what} is not on screen in the expected words: "${line(text).slice(0, 160)}"`);
  return match.slice(1);
}
/** "6 XLM" -> "6"; "about 0.00001 XLM" as well where the page says about. */
export const amount = (what, text, code, about = false) => read(what, text, new RegExp(`^${about ? 'about ' : ''}(\\d+(?:\\.\\d{1,7})?) ${code}$`))[0];
/** The whole hash, or an error that names the place. */
export function wholeHash(where, text) {
  const hash = line(text);
  if (!HASH.test(hash)) throw new Error(`${where} shows no complete transaction hash: ${hash ? `${hash.length} characters` : 'nothing'}`);
  return hash;
}
// What the page calls each ledger (src/lib/ledgerName.ts), and what this repository's runs call it.
const LEDGERS = { 'the local simulation': 'simulation', Stellar: 'testnet' };
const NAMED = `(${Object.keys(LEDGERS).join('|')})`;
/** Which ledger a sentence names, held to the ledger of the run. `silent`: the ledgers on which that sentence rightly names none. */
function ledgerSaid(what, text, name, ledger, silent = []) {
  if (!Object.values(LEDGERS).includes(ledger)) throw new Error(`which ledger this run is on was not said to the reader of ${what}: ${ledger}`);
  const named = LEDGERS[name] ?? null;
  const spoken = (one) => (one === 'simulation' ? 'the simulation' : one);
  if (named ? named !== ledger : !silent.includes(ledger)) {
    throw new Error(`${what} ${named ? `is said to be on ${spoken(named)}` : 'names no ledger'}, and this run is on ${spoken(ledger)}: "${line(text).slice(0, 160)}"`);
  }
  return named;
}

/** The rows of a quote, each by its value alone. */
export const quoteTerms = ({ receive, estimate, max, fee, depositFee }) => ({
  receiveXlm: amount('what the quote gives', receive, 'XLM'),
  estimateUsdc: amount('the estimate', estimate, 'USDC'),
  maxUsdc: amount('the maximum', max, 'USDC'),
  feeXlm: amount('the fee', fee, 'XLM'),
  depositFeeXlm: amount('the later fee', depositFee, 'XLM', true),
});

const receipt = (page, of, rest) => ({ page, of, tx: null, amountXlm: null, spentUsdc: null, feeXlm: null, to: null, ...rest });
/** The receipt of a conversion on the organizer's page. */
export const conversionReceipt = ({ received, spent, fee, tx }) =>
  receipt('host', 'conversion', {
    tx: wholeHash('the receipt of the conversion', tx),
    amountXlm: amount('what the conversion gave', received, 'XLM'),
    spentUsdc: amount('what the conversion cost', spent, 'USDC'),
    feeXlm: amount('the fee of the conversion', fee, 'XLM'),
  });
// The page's three notices of a verified deposit (depositWords.ts), each followed by the whole hash. Two of them name
// no amount: another window, or the server's own look, was first to record the payment. The amount is then null, and the
// exporter looks for the hash among the event's verified deposits. Those two are also the same words on every ledger ("already on
// Stellar" is no name of this run's), so only the one with the amount is held to it.
const RECORDED_BEFORE = 'That deposit was already recorded for this (?:event|project|gift)\\.|The payment you just approved is already on Stellar, and NovaGift has recorded it\\.';
const VERIFIED = new RegExp(`^(?:Deposit of (\\S+) XLM verified(?: on ${NAMED})?\\.|${RECORDED_BEFORE}) Transaction ?(\\S*)`);
/**
 * "Deposit of 6 XLM verified on Stellar. Transaction <hash>", on the simulation "... verified on the local simulation.
 * Transaction <hash> (no public explorer page)", or one of the other two; with the ledger that the sentence names. `ledger` is
 * the one of this run: a deposit that is said to be on the other, or on none, is refused.
 */
export function depositReceipt(text, ledger) {
  const [xlm, name, tx] = read('the verified deposit', text, VERIFIED);
  const deposit = receipt('host', 'deposit', {
    tx: wholeHash('the verified deposit', tx),
    amountXlm: xlm === undefined ? null : amount('the verified deposit', `${xlm} XLM`, 'XLM'),
  });
  return { ...deposit, ledger: ledgerSaid('the verified deposit', text, name, ledger, xlm === undefined ? Object.values(LEDGERS) : []) };
}
/**
 * The lasting record of an event that was paid from USDC: "Paid from USDC: you spent 1.2 USDC (simulated) for 6 XLM, and
 * deposited 6 XLM for this event.", the time, then both transactions, shortened.
 */
export function usdcRecord(text) {
  const pattern = /^Paid from USDC: you spent (\d+(?:\.\d+)?) USDC(?: \(simulated\))? for (\d+(?:\.\d+)?) XLM, and deposited (\d+(?:\.\d+)?) XLM for this event\. .*Conversion ([0-9a-f]{6}…[0-9a-f]{6}) ?Deposit ([0-9a-f]{6}…[0-9a-f]{6})$/;
  const [spentUsdc, boughtXlm, depositedXlm, conversionTx, depositTx] = read('the record of a payment from USDC', text, pattern);
  return { spentUsdc, boughtXlm, depositedXlm, conversionTx, depositTx };
}
/** A guest's receipt: "Paid: 3 XLM", "Sent to GABC…WXYZ", "Transaction hash", <hash>. `page` is whose page it is. */
export function giftReceipt(page, text) {
  const [xlm, to, tx] = read('the receipt of a gift', text, /^Paid: (\S+) XLM Sent to (\S+) Transaction hash ?(\S*)/);
  return receipt(page, 'gift', { tx: wholeHash('the receipt of a gift', tx), amountXlm: amount('the receipt of a gift', `${xlm} XLM`, 'XLM'), to });
}

/** The wallet's window: what it says will happen, to whom, with which memo and fee, and with whose signature. */
export function walletWindow({ kind, summary, destination, memo, fee, account }) {
  const from = read("the signing account in the wallet's window", account, /\b(G[A-Z2-7]{55})\b/)[0];
  const feeXlm = read("the fee in the wallet's window", fee, /At most (\d+(?:\.\d+)?) XLM, paid by/)[0];
  if (kind === 'conversion') {
    const [maxUsdc, amountXlm] = read("the wallet's window", summary, /^Convert at most (\d+(?:\.\d+)?) USDC into exactly (\d+(?:\.\d+)?) XLM, into this same account\.$/);
    read("the memo in the wallet's window", memo, /No memo\.$/);
    return { kind, amountXlm, maxUsdc, feeXlm, from, to: null, memo: null };
  }
  const [amountXlm, payee] = read("the wallet's window", summary, /^Pay (\d+(?:\.\d+)?) XLM to (\S+)\.$/);
  const to = read("the receiver in the wallet's window", destination, /\b(G[A-Z2-7]{55})\b/)[0];
  if (payee !== `${to.slice(0, 4)}…${to.slice(-4)}`) throw new Error("the wallet's window names two different receivers");
  return {
    kind,
    amountXlm,
    maxUsdc: null,
    feeXlm,
    from,
    to,
    memo: read("the memo in the wallet's window", memo, /(\S+) \(text\)$/)[0],
  };
}

/** "6 XLM · ledger 13", then the shortened hash. */
export function depositRow(text) {
  const [amountXlm, ledger, tx] = read('a verified deposit in the list', text, /^(\d+(?:\.\d+)?) XLM · ledger (\d+) ([0-9a-f]{6}…[0-9a-f]{6})$/);
  return { amountXlm, ledger: Number(ledger), tx };
}
// What a payout and a refund say of themselves (PayoutsList.tsx, RefundPanel.tsx). The status is the one a person reads;
// the one behind it (data-status) must be the same.
const PAYOUT_WORDS = { Queued: 'queued', 'Signed, being sent': 'submitted', Confirmed: 'confirmed', 'Not confirmed': 'failed' };
/** Each sentence of a refund: its status, its words, and the ledgers on which the page names none in it. */
const REFUND_WORDS = [
  ['queued', `on its way, queued to be sent(?: on ${NAMED})?`, ['testnet']],
  ['submitted', `on its way, waiting (?:for ${NAMED} to confirm|to be confirmed)`, []],
  ['confirmed', `confirmed(?: on ${NAMED})?\\.`, []],
  ['failed', 'did not go through', ['simulation', 'testnet']],
  ['failed', `could not be confirmed(?:.*? Try again asks ${NAMED} first)?`, []],
];
function statusRead(what, words, marked) {
  if (words !== marked) throw new Error(`${what} reads "${words}" and is marked "${marked}"`);
  return words;
}
/** "3 XLM to GABC…WXYZ · Ticket", its status, then the shortened hash once there is one. */
export function payoutRow(marked, text) {
  const [amountXlm, to, kind, words, tx] = read('a payout in the list', text, new RegExp(`^(\\d+(?:\\.\\d+)?) XLM to (\\S+) ?· (Ticket|Saved spot|Refund to you) (${Object.keys(PAYOUT_WORDS).join('|')})(?: ([0-9a-f]{6}…[0-9a-f]{6}))?`));
  return { kind, status: statusRead('a payout in the list', PAYOUT_WORDS[words], marked), amountXlm, to, tx: tx ?? null };
}
/** The same row where guests are offered USDC: a gift that arrived as USDC says so after its kind, "· Ticket · delivered 0.75 USDC". */
export function deliveredRow(marked, text) {
  const [note, deliveredUsdc] = / · delivered (\d+(?:\.\d{1,7})?) USDC(?= )/.exec(line(text)) ?? ['', null];
  return { ...payoutRow(marked, line(text).replace(note, '')), deliveredUsdc };
}
/**
 * "Refund of 3 XLM: confirmed on Stellar.", or "... on the local simulation.", with the ledger that the sentence names.
 * `ledger` is the one of this run, 'simulation' or 'testnet'. A refund that is said to be on the other is refused, and so is
 * one that names none where the page has a name for it: it says "confirmed." alone only before it knows its ledger.
 */
export function refundLine(marked, text, ledger) {
  const [amountXlm, said] = read('the refund', text, /^Refund of (\d+(?:\.\d+)?) XLM: (.*)$/);
  const [sentence, name] = REFUND_WORDS.map(([status, words, silent]) => [{ status, silent }, new RegExp(`^${words}`).exec(said)]).find(([, match]) => match) ?? [];
  if (!sentence) throw new Error(`the refund is not on screen in the expected words: "${line(text).slice(0, 160)}"`);
  const status = statusRead('the refund', sentence.status, marked);
  return { status, amountXlm, ledger: ledgerSaid('the refund', text, name[1], ledger, sentence.silent) };
}
