import { swapEnabled } from '@/lib/soroswap';
import type { UsdcConversionState } from './useUsdcConversion';

/** This app's Swap page buys Circle's test USDC: where the build has that page, and only on Stellar Testnet (the simulation has no such market). */
export const testUsdcToBuy = (simulated: boolean | undefined): boolean => simulated === false && swapEnabled();

/** Refusals that test USDC would answer: the wallet has no line for it, or too little of it. */
const NEEDS_USDC = new Set(['no_trustline', 'insufficient_usdc']);
/** The refusal on screen offers the way to test USDC itself (then nothing else on the card does). */
export const refusalOffersUsdc = (usdc: UsdcConversionState): boolean => NEEDS_USDC.has(usdc.refusal?.code ?? '') && testUsdcToBuy(usdc.conversion?.simulated);
