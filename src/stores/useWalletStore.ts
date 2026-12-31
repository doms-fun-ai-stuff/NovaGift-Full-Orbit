import { create } from 'zustand';
import {
  connectWallet as kitConnect,
  restoreConnection as kitRestore,
  detectWallet as kitDetect,
  signXdr as kitSignXdr,
  readAddressSilently as kitReadAddressSilently,
  type ConnectResult,
  type RestoreResult,
} from '../lib/wallet/kit';
import { clearSessionToken } from '../lib/session';
import { SignNotWantedError } from '../lib/wallet/signNotWanted';
import { DEV_WALLET_ID, fundIfMissing, getDevKeypair, signWithDevWallet } from '../lib/wallet/devWallet';
import { devWalletActive, devWalletDisconnected, rememberDevDisconnect } from '../lib/wallet/devWalletSession';
import { activeDevKeypair, signWithDevWalletSeam } from '../lib/wallet/devWalletSeam';
import { NETWORK_PASSPHRASE } from '../config/stellar';

/**
 * The dev wallet's account. On the dev server a browser test may have switched it to a second planted account
 * (devWalletSeam.ts); `import.meta.env.DEV` is false in a production build, where that code is left out.
 */
function devPublicKey(): string {
  if (import.meta.env.DEV) return activeDevKeypair().publicKey();
  return getDevKeypair().publicKey();
}

/**
 * The dev wallet as the connected wallet. On the dev server its account is looked for on the ledger in use, and asked for
 * at that ledger's faucet when it is not there; nothing here waits for either.
 */
function devWalletState() {
  const publicKey = devPublicKey();
  if (import.meta.env.DEV) void fundIfMissing(publicKey);
  return { publicKey, connected: true, walletType: DEV_WALLET_ID, isInstalled: true, accountUnconfirmed: false };
}

// localStorage key names (match existing repo usage)
const LS_TYPE = 'wallet_type';
const LS_CONNECTED = 'wallet_connected';
const LS_ADDRESS = 'wallet_address'; // last-seen only

function persistWallet(publicKey: string, walletType: string) {
  localStorage.setItem(LS_TYPE, walletType);
  localStorage.setItem(LS_CONNECTED, 'true');
  localStorage.setItem(LS_ADDRESS, publicKey);
}

function clearWallet() {
  localStorage.removeItem(LS_TYPE);
  localStorage.removeItem(LS_CONNECTED);
  localStorage.removeItem(LS_ADDRESS);
}

interface WalletStore {
  // State
  publicKey: string;
  connected: boolean;
  isInstalled: boolean;
  connecting: boolean;
  walletType: string | undefined;
  /**
   * True while `publicKey` is only the address this browser stored at an earlier visit and the wallet app has not
   * been asked which account it is on now (wallets that cannot be read without opening a window). A stored
   * session is not used for such an account; a sign-in, which the wallet must sign, confirms it.
   */
  accountUnconfirmed: boolean;
  /** True while the stored wallet is being read on page load: who is connected is not known yet. */
  restoring: boolean;
  _initialized: boolean;

  // Actions
  init: () => Promise<void>;
  connect: () => Promise<ConnectResult>;
  restore: () => Promise<RestoreResult>;
  disconnect: () => Promise<void>;
  /** `mayAsk` is asked right before the wallet is: when it says no, the wallet is not asked (SignNotWantedError). */
  signXdr: (xdr: string, publicKey?: string, mayAsk?: () => boolean) => Promise<string>;
  /** The account the wallet uses right now (it can change in the wallet app after sign-in). */
  liveAddress: () => Promise<string>;
  getWalletType: () => string | undefined;
}

export const useWalletStore = create<WalletStore>((set, get) => ({
  publicKey: '',
  connected: false,
  isInstalled: false,
  connecting: false,
  walletType: undefined,
  accountUnconfirmed: false,
  restoring: false,
  _initialized: false,

  init: async () => {
    if (get()._initialized) return;
    set({ _initialized: true });

    if (devWalletActive()) {
      if (devWalletDisconnected()) return; // disconnected on purpose in this tab
      set(devWalletState());
      console.info('[dev-wallet] Using the local testnet dev wallet', get().publicKey);
      return;
    }

    const installed = kitDetect();
    set({ isInstalled: installed });

    const storedType = localStorage.getItem(LS_TYPE) || undefined;
    const storedConnected = localStorage.getItem(LS_CONNECTED) === 'true';

    if (installed && storedType && storedConnected) {
      set({ restoring: true });
      try {
        const result = await kitRestore(storedType, localStorage.getItem(LS_ADDRESS) || undefined);
        if (result.connected && result.publicKey) {
          set({ publicKey: result.publicKey, connected: true, walletType: storedType, accountUnconfirmed: !result.confirmed });
          persistWallet(result.publicKey, storedType);
        }
      } finally {
        set({ restoring: false });
      }
    }

    // Retry for late-loading wallet extensions
    setTimeout(async () => {
      const installed = kitDetect();
      set({ isInstalled: installed });
      if (installed && !get().connected) {
        const storedType = localStorage.getItem(LS_TYPE) || undefined;
        const storedConnected = localStorage.getItem(LS_CONNECTED) === 'true';
        if (storedType && storedConnected) {
          const result = await kitRestore(storedType, localStorage.getItem(LS_ADDRESS) || undefined);
          if (result.connected && result.publicKey) {
            set({ publicKey: result.publicKey, connected: true, walletType: storedType, accountUnconfirmed: !result.confirmed });
            persistWallet(result.publicKey, storedType);
          }
        }
      }
    }, 1500);
  },

  connect: async () => {
    if (get().connecting) {
      return { publicKey: '', connected: false, outcome: 'cancelled' as const };
    }

    if (devWalletActive()) {
      rememberDevDisconnect(false);
      const state = devWalletState();
      set(state);
      return { publicKey: state.publicKey, connected: true, outcome: 'connected' as const, walletType: DEV_WALLET_ID };
    }

    set({ connecting: true });
    try {
      const result = await kitConnect();
      if (result.connected && result.publicKey) {
        set({ publicKey: result.publicKey, connected: true, walletType: result.walletType, accountUnconfirmed: false });
        if (result.walletType) persistWallet(result.publicKey, result.walletType);
      }
      return result;
    } catch (error) {
      set({ connected: false, publicKey: '', walletType: undefined, accountUnconfirmed: false });
      const errorMessage = error instanceof Error ? error.message : 'Unknown connection error';
      return { publicKey: '', connected: false, outcome: 'error' as const, error: errorMessage };
    } finally {
      set({ connecting: false });
    }
  },

  restore: async (): Promise<RestoreResult> => {
    if (devWalletActive()) {
      if (devWalletDisconnected()) return { publicKey: '', connected: false };
      const state = devWalletState();
      set(state);
      return { publicKey: state.publicKey, connected: true };
    }
    const storedType = localStorage.getItem(LS_TYPE) || undefined;
    const storedConnected = localStorage.getItem(LS_CONNECTED) === 'true';
    if (!storedType || !storedConnected) {
      return { publicKey: '', connected: false };
    }
    const result = await kitRestore(storedType, localStorage.getItem(LS_ADDRESS) || undefined);
    if (result.connected && result.publicKey) {
      // An account the wallet confirmed earlier in this tab stays confirmed when the same address is restored.
      const known = get().connected && get().publicKey === result.publicKey && !get().accountUnconfirmed;
      set({ publicKey: result.publicKey, connected: true, walletType: storedType, accountUnconfirmed: !result.confirmed && !known });
      persistWallet(result.publicKey, storedType);
    }
    return result;
  },

  disconnect: async () => {
    if (devWalletActive()) rememberDevDisconnect(true);
    set({ publicKey: '', connected: false, walletType: undefined, accountUnconfirmed: false });
    clearWallet();
    clearSessionToken();
  },

  signXdr: (xdr: string, publicKey?: string, mayAsk?: () => boolean) => {
    if (get().walletType === DEV_WALLET_ID && devWalletActive()) {
      // The page's own answer first, as for every wallet: when it says no, nothing below is reached.
      if (mayAsk && !mayAsk()) return Promise.reject(new SignNotWantedError());
      // Dev server only: a browser test may have asked for this one signature to decline, be late or be lost, and
      // the simulated prompt may ask a person first. The seam asks mayAsk once more right before that prompt.
      if (import.meta.env.DEV) return signWithDevWalletSeam(xdr, NETWORK_PASSPHRASE, { mayAsk, account: publicKey });
      return Promise.resolve(signWithDevWallet(xdr, NETWORK_PASSPHRASE));
    }
    return kitSignXdr(xdr, publicKey, get().walletType, mayAsk);
  },

  liveAddress: async () => {
    const { walletType, publicKey } = get();
    if (walletType === DEV_WALLET_ID && devWalletActive()) {
      // Like a real wallet whose account was changed in the wallet app: the store follows what the wallet uses now.
      const live = devPublicKey();
      if (live !== publicKey) set({ publicKey: live });
      return live;
    }
    if (!walletType) throw new Error('Connect a wallet first.');
    // Wallets that cannot be read silently keep the last known account; signatures are still checked.
    const read = await kitReadAddressSilently(walletType);
    const address = read ?? publicKey;
    if (address !== publicKey) {
      set({ publicKey: address, accountUnconfirmed: false });
      persistWallet(address, walletType);
    } else if (read && get().accountUnconfirmed) {
      set({ accountUnconfirmed: false }); // the wallet itself just named this account
    }
    return address;
  },

  getWalletType: () => {
    return get().walletType;
  },
}));
