export interface QuoteTerms { receiveXlm: string; estimateUsdc: string; maxUsdc: string; feeXlm: string; depositFeeXlm: string }
export interface Receipt { page: string; of: 'conversion' | 'deposit' | 'gift'; tx: string; amountXlm: string | null; spentUsdc: string | null; feeXlm: string | null; to: string | null }
export interface WindowTerms { kind: 'conversion' | 'payment'; amountXlm: string; maxUsdc: string | null; feeXlm: string; from: string; to: string | null; memo: string | null }
export function amount(what: string, text: string, code: 'XLM' | 'USDC', about?: boolean): string;
export function wholeHash(where: string, text: string): string;
export function quoteTerms(rows: { receive: string; estimate: string; max: string; fee: string; depositFee: string }): QuoteTerms;
export function conversionReceipt(rows: { received: string; spent: string; fee: string; tx: string }): Receipt;
/** `ledger`: the one that the sentence names, for a notice that names one. */
export interface DepositReceipt extends Receipt { ledger: 'simulation' | 'testnet' | null }
export function depositReceipt(text: string, ledger: 'simulation' | 'testnet'): DepositReceipt;
export function usdcRecord(text: string): { spentUsdc: string; boughtXlm: string; depositedXlm: string; conversionTx: string; depositTx: string };
export function giftReceipt(page: string, text: string): Receipt;
export function walletWindow(words: { kind: 'conversion' | 'payment'; summary: string; destination: string; memo: string; fee: string; account: string }): WindowTerms;
export function depositRow(text: string): { amountXlm: string; ledger: number; tx: string };
export interface PayoutRow { kind: string; status: string; amountXlm: string; to: string; tx: string | null }
export function payoutRow(marked: string, text: string): PayoutRow;
export function deliveredRow(marked: string, text: string): PayoutRow & { deliveredUsdc: string | null };
export interface RefundLine { status: string; amountXlm: string; ledger: 'simulation' | 'testnet' | null }
export function refundLine(marked: string, text: string, ledger: 'simulation' | 'testnet'): RefundLine;
