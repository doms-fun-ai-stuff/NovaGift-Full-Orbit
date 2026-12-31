export type JudgeRole = string;
export interface JudgeStep { step: string; role: JudgeRole; account: string; hash: string; at: string; does: string; feeBidStroops?: string; leastUsdcAtomic?: string; leastXlmAtomic?: string; mostUsdcAtomic?: string; answers?: (number | null)[] }
/** One line about what is about to leave, or about a stop: handed to `note` before the request may go. */
export type JudgeNote = { what: string; at: string } & Record<string, unknown>;
export interface JudgeReport {
  planned: string[];
  sent: JudgeStep[];
  sentAgain: { hash: string; step: string; at: string }[];
  faucet: { role: JudgeRole; account: string; asked: number; answers: boolean[] }[];
  faucetTurnedAway: JudgeRole[];
  given: { swapXlm: string; swapBackUsdc: string; leastUsdc: string | null; leastXlmBack: string | null; mostUsdc: string };
  stopped: string | null;
}
export interface JudgePlan {
  stop(reason: string): void;
  stopped(): string | null;
  goOn(press: string): void;
  account(role: JudgeRole): string | null;
  faucet(request: { role: JudgeRole; url: string }): boolean;
  faucetAnswered(answer: { role: JudgeRole; ok: boolean }): void;
  faucetFailedOnce(role: JudgeRole): boolean;
  answered(answer: { hash: string; status: number | null }): void;
  allow(request: { role: JudgeRole; url: string; body: string | null; memos?: string[] }): JudgeStep & { again: boolean };
  report(): JudgeReport;
}
export function untilStopped<T>(plan: Pick<JudgePlan, 'stopped'>, work: () => Promise<T>, options?: { everyMs?: number }): Promise<T>;
export const TESTNET_RPC: string;
export const TESTNET_ROUTER: string;
export const DUE: bigint;
export const GIFT: bigint;
export const SWAP_XLM: string;
export const SWAP_BACK_USDC: string;
export const LEAST_USDC_FOR_THE_RUN: string;
export const LEAST_XLM_BACK: string;
export const MOST_USDC: Readonly<{ testnet: string; sim: string }>;
export const MAX_SWAP_FEE_STROOPS: bigint;
export const STEPS: Readonly<{ testnet: ReadonlyArray<readonly [JudgeRole, string]>; sim: ReadonlyArray<readonly [JudgeRole, string]> }>;
export const TESTNET_RUN: Readonly<{ transactions: number; byTheBrowsers: number; byNovaGift: number; faucet: number; transactionsAtMost: number; byNovaGiftAtMost: number; faucetAtMost: number; feesAtMostXlm: string; feesAtMostAsPlannedXlm: string }>;
export function judgePlan(options: {
  mode: 'sim' | 'testnet'; horizon?: string; issuer?: string; distribution: string; swapXlm?: string; swapBackUsdc?: string;
  leastUsdc?: string | null; leastXlmBack?: string | null; mostUsdc?: string; now?: () => number; note?: (line: JudgeNote) => void; halted?: () => string | null;
}): JudgePlan;
