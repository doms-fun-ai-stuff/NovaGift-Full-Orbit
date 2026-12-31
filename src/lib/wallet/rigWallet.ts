/**
 * The rig's dev wallet, as the one wallet the USDC funding route may ask.
 *
 * A conversion can be signed only by the local rig's dev wallet, on the local simulation or, where the rig switched that on
 * (config/studioUsdcTestnet.ts), on Stellar Testnet (the deposit that follows it is the ordinary one, and any wallet's): usdcConversion.ts asks rigWalletInUse before the choice is offered, before the
 * wallet is asked and in the same turn as the request. The signing itself goes through the wallet store, where the
 * page's own answer (mayAsk) is asked first. In a production build `rigWalletInUse` is always false.
 */
import { useWalletStore } from '@/stores/useWalletStore';
import { DEV_WALLET_ID } from './devWallet';
import { devWalletActive } from './devWalletSession';

/** True only while the connected wallet is the local rig's dev wallet (dev server, VITE_DEV_WALLET=true, test network). */
export function rigWalletInUse(): boolean {
  const { walletType, connected } = useWalletStore.getState();
  return connected === true && walletType === DEV_WALLET_ID && devWalletActive();
}

/** Thrown before any wallet is asked: the wallet in use is not the rig's dev wallet. */
export class RigWalletOnlyError extends Error {
  constructor() {
    super("Paying from USDC works only with the throwaway test wallet in this computer's own browser, so your wallet was not asked.");
    this.name = 'RigWalletOnlyError';
  }
}
