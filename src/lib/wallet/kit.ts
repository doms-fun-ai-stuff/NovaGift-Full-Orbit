import {
  StellarWalletsKit,
  WalletNetwork,
  ISupportedWallet,
  FreighterModule,
  FREIGHTER_ID,
  AlbedoModule,
  xBullModule,
  RabetModule,
  LobstrModule,
  HanaModule,
} from '@creit.tech/stellar-wallets-kit';
import { getAddress as freighterAddress, getNetworkDetails, isConnected as freighterConnected } from '@stellar/freighter-api';
import { ENV } from '../../config/env';
import { classifyWalletError, declinedAnswer, WalletProblemError, WALLET_MESSAGES, wrongNetworkProblem } from './walletProblems';
import { SignNotWantedError } from './signNotWanted';

/**
 * Maps our NetworkType to the WalletNetwork enum from stellar-wallets-kit
 * @returns WalletNetwork.TESTNET for "testnet", WalletNetwork.PUBLIC for "mainnet"
 */
function getWalletNetwork(): WalletNetwork {
  return ENV.NETWORK === 'mainnet' ? WalletNetwork.PUBLIC : WalletNetwork.TESTNET;
}

// Initialize kit with all available wallet modules
// Network is driven by VITE_NETWORK env var (defaults to testnet)
// Freighter has been called Varial since 29 October 2026 (stellar.org). Its module's id and API stay as they were,
// and the extension still answers them; only the name and the address people see are the new ones.
export const kit = new StellarWalletsKit({
  network: getWalletNetwork(),
  selectedWalletId: FREIGHTER_ID, // Default to Varial, formerly Freighter
  modules: [
    Object.assign(new FreighterModule(), { productName: 'Varial (formerly Freighter)', productUrl: 'https://varialwallet.com' }),
    new AlbedoModule(),
    new xBullModule(),
    new RabetModule(),
    // We know of no Testnet setting in LOBSTR: it is not offered on Testnet or in the simulation; a browser that remembers it connects again.
    ...(getWalletNetwork() === WalletNetwork.PUBLIC ? [new LobstrModule()] : []),
    new HanaModule(),
  ],
});

/**
 * The kit has one selection for the whole page, and a wallet picked in a list may decline or answer too late. So nothing
 * relies on what is selected: whoever asks names the wallet, and it is selected here, in the same turn as the request.
 */
function ask(walletId: string): StellarWalletsKit {
  kit.setWallet(walletId);
  return kit;
}

const CONNECT_TIMEOUT_MS = 60_000;
// Long enough to read and approve a request; short enough that a blocked wallet window does not hang the page.
const SIGN_TIMEOUT_MS = 120_000;
// Freighter's API waits for the extension to answer; when it is missing, that answer never comes.
const EXTENSION_QUERY_MS = 1500;

/** `promise`'s value, or `fallback` if it takes longer than `ms` or fails. */
function answerWithin<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(resolve, () => resolve(fallback)).finally(() => clearTimeout(timer));
  });
}

/**
 * Whether a failed connection was a "no" in the wallet. The libraries say it in three forms: a bare text (Varial,
 * LOBSTR), an Error (xBull), an answer of its own (Albedo, Rabet: see declinedAnswer). A text and an Error are judged by
 * their words, never by the Error's name; any other object only by what declinedAnswer knows, whatever else it carries.
 */
function declinedToConnect(error: unknown): boolean {
  try {
    const words = error instanceof Error ? error.message : error;
    if (typeof words === 'string') return classifyWalletError(words)?.kind === 'rejected';
    return declinedAnswer(error);
  } catch {
    return false; // An answer that cannot be read says nothing; the page must still hear that connecting failed.
  }
}

export type ConnectOutcome =
  | 'connected'
  | 'cancelled'
  | 'timed_out'
  | 'modal_open_failed'
  | 'no_public_key'
  | 'error';

export interface ConnectResult {
  connected: boolean;
  outcome: ConnectOutcome;
  publicKey: string;
  walletType?: string;
  error?: string;
}

export async function connectWallet(): Promise<ConnectResult> {
  return new Promise((resolve) => {
    let settled = false;

    const settle = (result: ConnectResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (import.meta.env.DEV) {
        console.debug(`[wallet] connect → ${result.outcome}`, result.error ?? '');
      }
      resolve(result);
    };

    // Safety timeout — never hang forever
    const timer = setTimeout(() => {
      settle({ connected: false, outcome: 'timed_out', publicKey: '' });
    }, CONNECT_TIMEOUT_MS);

    kit.openModal({
      onWalletSelected: async (option: ISupportedWallet) => {
        // The list stays open after the page has stopped waiting and said so: a choice made then changes nothing.
        if (settled) return;
        try {
          const publicKey = await ask(option.id).getPublicKey();
          if (publicKey) {
            settle({ connected: true, outcome: 'connected', publicKey, walletType: option.id });
          } else {
            settle({ connected: false, outcome: 'no_public_key', publicKey: '' });
          }
        } catch (error) {
          console.error('Failed to connect wallet:', error);
          const msg = error instanceof Error ? error.message : 'Connection failed';
          settle({ connected: false, outcome: 'error', publicKey: '', error: declinedToConnect(error) ? WALLET_MESSAGES.rejected : msg });
        }
      },
      onClosed: () => {
        // Modal closed without selecting a wallet (cancel / backdrop click)
        settle({ connected: false, outcome: 'cancelled', publicKey: '' });
      },
    }).catch((error: unknown) => {
      console.error('openModal rejected:', error);
      const msg = error instanceof Error ? error.message : 'Failed to open wallet modal';
      settle({ connected: false, outcome: 'modal_open_failed', publicKey: '', error: msg });
    });
  });
}

/**
 * Freighter signs for whichever network it is set to, so refuse before asking it
 * to sign when that is not ours. Other wallets cannot be asked beforehand. The kit
 * passes our network (Testnet) on to them, except to LOBSTR, which is told neither
 * the network nor the account. An unreadable network (older Freighter, site not
 * yet allowed) is left to the wallet's own prompt. A signature for another network
 * is refused after signing, before anything is sent (signature.ts).
 */
async function assertWalletNetwork(walletId: string): Promise<void> {
  if (walletId !== FREIGHTER_ID) return;
  const details = await answerWithin(getNetworkDetails(), EXTENSION_QUERY_MS, null);
  if (details?.networkPassphrase && details.networkPassphrase !== getWalletNetwork()) {
    throw new WalletProblemError(wrongNetworkProblem(details.network));
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new WalletProblemError({ kind: 'no_answer', message: WALLET_MESSAGES.no_answer })),
      ms,
    );
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export async function signXdr(xdr: string, publicKey?: string, walletType?: string, mayAsk: () => boolean = () => true): Promise<string> {
  if (!walletType) throw new Error('No wallet connected');
  await assertWalletNetwork(walletType);
  const publicKeys = publicKey ? [publicKey] : [await ask(walletType).getPublicKey()];
  // The last moment before the wallet's own window: the caller may have gone meanwhile (review P2).
  if (!mayAsk()) throw new SignNotWantedError();

  const result = await withTimeout(
    ask(walletType).signTx({
      xdr,
      publicKeys,
      network: getWalletNetwork(),
    }),
    SIGN_TIMEOUT_MS,
  );
  return result.result;
}

/**
 * The account the wallet is using right now, read without opening any wallet
 * window. Only Freighter can answer silently; for other wallets (null) a later
 * account switch is caught when the signature is checked before submitting.
 */
export async function readAddressSilently(walletType: string): Promise<string | null> {
  if (walletType !== FREIGHTER_ID) return null;
  const result = await answerWithin(freighterAddress(), EXTENSION_QUERY_MS, null);
  return result && !result.error && result.address ? result.address : null;
}

// Wallets that answer through a browser extension. xBull opens its web wallet in a
// pop-up unless its extension is installed; Albedo always uses a pop-up.
const EXTENSION_WALLETS = new Set([FREIGHTER_ID, 'rabet', 'hana', 'lobstr']);

/**
 * True when a signature request will not need a new pop-up window. Pop-ups opened
 * outside a click are blocked, so such wallets sign in only from a button press.
 */
export function signsWithoutPopup(walletType: string | undefined): boolean {
  if (!walletType) return false;
  if (walletType === 'xbull') return typeof window !== 'undefined' && 'xBullSDK' in window;
  return EXTENSION_WALLETS.has(walletType);
}

/** True when the Freighter extension answers in this browser. */
export async function isFreighterInstalled(): Promise<boolean> {
  const result = await answerWithin(freighterConnected(), EXTENSION_QUERY_MS, null);
  return result?.isConnected === true;
}

export function detectWallet(): boolean {
  // Check if we're in a browser environment
  return typeof window !== 'undefined';
}

export interface RestoreResult {
  publicKey: string;
  connected: boolean;
  /**
   * True when the wallet app itself named this account just now (Freighter, read silently). False when the
   * account is only the last one this browser saw: the wallet may be on another account by now, so nothing
   * private is requested for it until the wallet has signed in (see lib/session).
   */
  confirmed?: boolean;
  error?: string;
}

/**
 * Restores a wallet session on page load without opening any wallet window:
 * a blocked pop-up (xBull's web wallet) would otherwise hang, and an unprompted
 * one is confusing. Freighter is read silently; other wallets resume with the
 * last address they reported, and every signature still goes through the wallet.
 */
export async function restoreConnection(walletType?: string, lastAddress?: string): Promise<RestoreResult> {
  if (!walletType) {
    return { publicKey: '', connected: false };
  }

  try {
    kit.setWallet(walletType); // throws for a remembered wallet that is not offered here

    const confirmed = walletType === FREIGHTER_ID;
    const publicKey = confirmed ? await readAddressSilently(walletType) : lastAddress;
    if (publicKey) {
      return { publicKey, connected: true, confirmed };
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error('Failed to restore wallet connection:', msg);
    return { publicKey: '', connected: false, error: msg };
  }

  return { publicKey: '', connected: false };
}
