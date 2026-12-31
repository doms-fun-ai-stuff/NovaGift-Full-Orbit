import { Router } from 'express';
import { SIMULATED_PRICES_USD } from './prices.js';
import { quoteDexExactOut } from '../lib/trust-dex.js';
import { parseAssetSymbol } from '../lib/assets.js';
import { env } from '../config/env.js';

const router = Router();

/**
 * Generate a quote using real DEX routing or fallback to mock calculation
 */
async function getSwapQuote(
  from: string,
  to: string,
  amount: string
): Promise<{
  inAmount: string;
  outAmount: string;
  price: string;
  feePct: string;
  oracleMaxNoSlippage: string;
} | null> {
  // Check if AMM/DEX routing is enabled
  const useRealDex = env.ENABLE_AMM;

  if (useRealDex) {
    try {
      // Parse asset symbols to AssetRef format
      const fromAsset = parseAssetSymbol(from);
      const toAsset = parseAssetSymbol(to);

      // Query real DEX for path and pricing
      const dexQuote = await quoteDexExactOut(fromAsset, toAsset, amount);

      if (dexQuote) {
        const feePct = 0.0025; // 0.25% fee estimation
        return {
          inAmount: dexQuote.inAmount,
          outAmount: dexQuote.outAmount,
          price: dexQuote.price.toFixed(6),
          feePct: (feePct * 100).toFixed(2),
          oracleMaxNoSlippage: (Number(amount) * 1.02).toFixed(6),
        };
      }
    } catch (error) {
      console.error('[swap] DEX quote failed, falling back to mock:', error);
    }
  }

  // Legacy preview (the swap feature is disabled unless ENABLE_AMM is set): the simulator's fixed prices.
  const fromPrice = Number(SIMULATED_PRICES_USD[from.toUpperCase()] ?? 0);
  const toPrice = Number(SIMULATED_PRICES_USD[to.toUpperCase()] ?? 0);

  if (!fromPrice || !toPrice) {
    return null; // No route available
  }

  const desiredOut = Number(amount);
  const usdNeeded = desiredOut * toPrice;
  const feePct = 0.0025; // 0.25%
  const inAmount = (usdNeeded / fromPrice) * (1 + feePct);

  return {
    inAmount: inAmount.toFixed(6),
    outAmount: desiredOut.toFixed(6),
    price: (desiredOut / inAmount).toFixed(6),
    feePct: (feePct * 100).toFixed(2),
    oracleMaxNoSlippage: (desiredOut * 1.02).toFixed(6),
  };
}

router.post('/quote', async (req, res) => {
  // XLM-only MVP: Swap feature is disabled
  // TODO: Re-enable when multi-asset support is ready
  if (!env.ENABLE_AMM) {
    return res.status(503).json({
      code: 'FEATURE_DISABLED',
      message:
        'Swap feature is disabled. NovaGift currently supports XLM-only gifts. Multi-asset swaps are planned for future releases.',
    });
  }

  const { from, to, amount, venue } = req.body ?? {};

  // Validate request
  if (!from || !to || !amount || Number.isNaN(Number(amount)) || Number(amount) <= 0) {
    return res.status(400).json({ code: 'INVALID_REQUEST' });
  }

  try {
    const quote = await getSwapQuote(String(from), String(to), String(amount));

    if (!quote) {
      return res.status(400).json({ code: 'NO_ROUTE' });
    }

    res.json({
      venue: (venue ?? 'best').toString().toUpperCase(),
      ...quote,
    });
  } catch (error) {
    console.error('[swap] Quote generation error:', error);
    return res.status(500).json({ code: 'INTERNAL_ERROR' });
  }
});

export default router;
