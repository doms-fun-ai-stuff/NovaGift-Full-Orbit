/**
 * Public settings the forms need before anyone signs in (GET /api/qr/settings,
 * no session, cacheable for 60 seconds). Amounts are stroop strings.
 */
import { API_BASE_URL } from '@/config/stellar';

export type AppSettings = {
  network: 'testnet' | 'simulated' | null;
  /** The smallest payment that can open a brand-new Stellar wallet. */
  newWalletMinAtomic: string | null;
  /** The smallest gift the API accepts. */
  minGiftAtomic: string | null;
  /** Whether guests may choose to receive USDC. */
  usdcPayouts: boolean;
  verifiedNames: boolean;
  usdc: { code: string; issuer: string } | null;
  pointsPerGift: number | null;
  /**
   * Whether a new gift to a wallet (a bound gift) can be made on this server. About creating only: false, or an
   * answer without the field, hides the controls that make one. It says nothing about a gift that exists, whose
   * page, collection, reply, record, sharing and cancelling never read it (the answer is public and cached).
   */
  boundGifts: boolean;
  /** Whether an organizer may fund a Studio event from USDC (server setting STUDIO_USDC_FUNDING; off unless exactly true). */
  studioUsdcFunding: boolean;
};

/** While loading or unreachable: nothing is assumed (no warnings from guessed numbers), and USDC stays hidden. */
export const DEFAULT_SETTINGS: AppSettings = {
  network: null,
  newWalletMinAtomic: null,
  minGiftAtomic: null,
  usdcPayouts: false,
  verifiedNames: false,
  usdc: null,
  pointsPerGift: null,
  boundGifts: false,
  studioUsdcFunding: false,
};

const STROOPS = /^\d+$/;

export async function fetchSettings(signal?: AbortSignal): Promise<AppSettings> {
  const res = await fetch(`${API_BASE_URL}/api/qr/settings`, { headers: { Accept: 'application/json' }, signal });
  if (!res.ok) throw new Error(`Settings are unavailable (${res.status}).`);
  const body = (await res.json()) as Record<string, unknown>;
  const usdc = body.usdc as { code?: unknown; issuer?: unknown } | null | undefined;
  return {
    network: body.network === 'testnet' || body.network === 'simulated' ? body.network : null,
    newWalletMinAtomic: typeof body.newWalletMinAtomic === 'string' && STROOPS.test(body.newWalletMinAtomic) ? body.newWalletMinAtomic : null,
    minGiftAtomic: typeof body.minGiftAtomic === 'string' && STROOPS.test(body.minGiftAtomic) ? body.minGiftAtomic : null,
    usdcPayouts: body.usdcPayouts === true,
    verifiedNames: body.verifiedNames === true,
    usdc: usdc && typeof usdc.code === 'string' && typeof usdc.issuer === 'string' ? { code: usdc.code, issuer: usdc.issuer } : null,
    pointsPerGift: typeof body.pointsPerGift === 'number' && Number.isFinite(body.pointsPerGift) ? body.pointsPerGift : null,
    boundGifts: body.boundGifts === true,
    studioUsdcFunding: body.studioUsdcFunding === true,
  };
}
