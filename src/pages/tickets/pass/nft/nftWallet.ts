/**
 * A wallet used for one keepsake and for nothing else.
 *
 * The app keeps one wallet per browser in src/stores/useWalletStore and remembers it in
 * localStorage: the one an organizer signs in and pays with. A guest on the same browser must not
 * replace it, so nothing here reads or writes that store. The development wallet and the wallet kit
 * are asked directly. No wallet stays selected in the kit for the next request: whoever asks names
 * the wallet (src/lib/wallet/kit.ts), here the guest's and in the store its own.
 */
import { NETWORK_PASSPHRASE } from '@/config/stellar';
import { DEV_WALLET_ID, getDevKeypair, signWithDevWallet } from '@/lib/wallet/devWallet';
import { usesDevWallet } from '@/lib/wallet/devWalletSession';
import { connectWallet, signXdr } from '@/lib/wallet/kit';
import { classifyWalletError } from '@/lib/wallet/walletProblems';
import type { ChosenWallet } from './nftFlow';

/** Where the kit's chooser remembers which wallets were picked last, to list them first. */
const KIT_RECENT = '@StellarWalletsKit/usedWalletsIds';

/** Returns how to put that list back as it is now. */
function keepRecentWallets(): () => void {
  try {
    const before = localStorage.getItem(KIT_RECENT);
    return () => {
      if (before === null) localStorage.removeItem(KIT_RECENT);
      else localStorage.setItem(KIT_RECENT, before);
    };
  } catch {
    return () => {}; // Storage blocked: the kit could not write its list either.
  }
}

/** What went wrong in the wallet, in plain words. Declining there needs no explanation. */
export function walletReason(error: unknown): string | undefined {
  const known = classifyWalletError(error);
  if (known?.kind === 'rejected') return undefined;
  return known?.message ?? 'Your wallet did not answer.';
}

/**
 * Asks the guest which wallet to use, every time: the address is permanent, and a wallet
 * remembered in this browser may be someone else's. Without a wallet, `reason` may say why.
 */
export async function chooseNftWallet(
  stepAside: () => () => void
): Promise<{ wallet: ChosenWallet | null; reason?: string }> {
  if (usesDevWallet()) {
    const address = getDevKeypair().publicKey();
    return { wallet: { address, type: DEV_WALLET_ID, test: true } };
  }
  const putRecentBack = keepRecentWallets();
  const comeBack = stepAside();
  try {
    const { connected, publicKey, walletType, outcome, error } = await connectWallet();
    if (connected && publicKey && walletType)
      return { wallet: { address: publicKey, type: walletType, test: false } };
    return { wallet: null, reason: outcome === 'cancelled' ? undefined : walletReason(error) };
  } finally {
    comeBack();
    putRecentBack();
  }
}

/** Signs for the network this app is built for; neither the kit nor the caller can name another. */
export async function signWithNftWallet(xdr: string, wallet: ChosenWallet): Promise<string> {
  if (wallet.test) return signWithDevWallet(xdr, NETWORK_PASSPHRASE);
  return signXdr(xdr, wallet.address, wallet.type);
}
