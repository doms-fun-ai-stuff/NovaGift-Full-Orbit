import type { Ledger } from './capture-folder.mjs';

/**
 * Everything in which the judge's journey (judge-journey.ts) differs between the simulation on this computer and Stellar
 * Testnet, in one place. What is not named here is the same on both, the order of the clicks included.
 */
export interface JudgeVariant {
  /** Which ledger it is. On the simulation every caption of a picture says so (capture.ts). */
  ledger: Ledger;
  /** The words that name it: on every recorded page from its first paint to its last frame, beside every video, and in the record. */
  mark: string;
  /**
   * The simulated faucet's 250 USDC for wallets made afterwards, on or off. Null on Testnet, which has no such thing: there
   * the organizer buys test USDC on the app's own Swap page.
   */
  grant: ((on: boolean) => Promise<unknown>) | null;
  /** What the event's 6 XLM have to be quoted at in USDC, where that is not simply the simulation's own rate. */
  quotedUsdc?: number;
  /** Whether each transaction on a page is a link to the public explorer. */
  explorer: boolean;
  /** How many transactions each of the three puts on the ledger. The faucet's own are not among them. */
  transactions: { organizer: number; guest: number; novagift: number };
  /** At most, in milliseconds. account: a new wallet on the ledger; step: one press that needs the ledger; feed: a page that shows by itself what somebody else did. */
  waits: { account: number; step: number; feed: number };
  /** For the whole journey. */
  minutes: number;
}

/**
 * What 6 XLM cost in the simulator's pool (sim-horizon.mjs, "detours"), which holds 1,000,000 XLM and 250,000 USDC and keeps 0.3 %:
 * 6 x 250,000 / ((1,000,000 - 6) x 0.997), rounded up. At the simulation's own rate they cost 1.5.
 */
export const POOL_QUOTE_USDC = 1.5045226;

/** The simulated ledger: its price is made up and does not move, and a wallet starts with 250 USDC until `grant` says no. */
export const simulated = (grant: (on: boolean) => Promise<unknown>, quotedUsdc?: number): JudgeVariant => ({
  ledger: 'simulation',
  mark: 'SIMULATED · local simulation, no real network',
  grant,
  quotedUsdc,
  explorer: false,
  transactions: { organizer: 2, guest: 1, novagift: 2 },
  waits: { account: 45_000, step: 60_000, feed: 60_000 },
  minutes: 10,
});

/**
 * Stellar Testnet: a real ledger with test money. Prices move, so the journey names none; the guard (judge-plan.mjs) holds
 * the most that may be spent, and the least that each swap has to promise. The organizer has three transactions more: the USDC
 * line, the swap into USDC and the swap of a little of it back into XLM.
 */
export const onTestnet: JudgeVariant = {
  ledger: 'testnet',
  mark: 'Stellar Testnet · test money without value',
  grant: null,
  explorer: true,
  transactions: { organizer: 5, guest: 1, novagift: 2 },
  // step: a transaction has three minutes to go through, and the app looks every ten seconds whether it did.
  waits: { account: 120_000, step: 210_000, feed: 120_000 },
  minutes: 30,
};
