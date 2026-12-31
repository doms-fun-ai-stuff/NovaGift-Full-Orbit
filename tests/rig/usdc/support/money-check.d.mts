export interface UnmatchedPayment {
  kind: string;
  hash: string;
}
/** An event's balance sheet in the money check's report, in stroops as decimal strings. */
export interface EventSheet {
  id: string;
  identityHolds: boolean;
  sheet: { funded: string; paid: string; reserved: string; available: string; excess: string; refunded: string };
}
export interface MoneyReport {
  result: 'PASS' | 'FAIL' | 'UNSTABLE';
  events: EventSheet[];
  account: { unmatched: UnmatchedPayment[]; fees: string; difference: string };
}
export const DECLARED_UNMATCHED: string;
export function declaredUnmatched(text: string): UnmatchedPayment[] | null;
export function unmatchedProblem(report: unknown, declared: UnmatchedPayment[] | null): string | null;
export function readMoneyReport(text: string, run: { since: number; exitCode: number }): { outcome: 'passed' | 'FAILED'; report: MoneyReport | null; problem: string | null };
