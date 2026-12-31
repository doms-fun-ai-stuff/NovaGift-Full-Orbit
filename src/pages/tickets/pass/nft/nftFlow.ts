/**
 * The steps of "Save as NFT", as a pure reducer.
 *
 * Three rules live here. A request that exists is only ever shown in the state the server gave it:
 * no click, signature or timer can produce "saved". A request for another wallet than the one
 * chosen on this page is a conflict, whichever way the page learns of it. And an event that does
 * not belong to the current step is ignored, so a late answer cannot move a sheet the guest has
 * already left.
 */
import {
  isSentenceOnly,
  NFT_LIMITED,
  nothingDone,
  type NftRefusal,
  type NftView,
} from '@/api/ticketNft';
import { usesDevWallet } from '@/lib/wallet/devWalletSession';

export type NftStep =
  | 'loading' // the server has been asked what exists
  | 'error' // it could not be asked
  | 'refused' // this browser may not ask (no live session)
  | 'unavailable' // no request exists and none can be made
  | 'consent'
  | 'wallet' // a wallet is being chosen
  | 'confirm' // the guest sees the address, which is permanent, and has not agreed to it yet
  | 'challenge' // the server is preparing the proof the wallet signs
  | 'sign' // the wallet has it
  | 'request' // the signed proof is on its way to the server
  | 'result' // a request exists: the server's state, as it is
  | 'conflict'; // a request exists for another wallet

/** `type` is how the wallet kit names it; `test` is the development wallet. */
export type ChosenWallet = { address: string; type: string; test: boolean };

export type NftFlow = {
  step: NftStep;
  /** The last view the server sent. While loading again it only keeps the simulation banner up. */
  nft: NftView | null;
  agreed: boolean;
  /** Chosen on this page. Kept until the guest starts over: later views are compared with it. */
  wallet: ChosenWallet | null;
  /** In a conflict: the shortened address of the request that exists. */
  otherWallet: string;
  /** Why the guest is here: after an abandoned wallet step, a refusal or a failed read. */
  notice: string;
  /** While loading: the server's sentence when it turned the read away. The page asks again. */
  busy: string;
  /** The page stopped asking after three minutes. It says nothing about the request itself. */
  timedOut: boolean;
};

export type NftEvent =
  | { type: 'load' }
  | { type: 'view'; nft: NftView }
  | { type: 'loadFailed'; message: string; code?: string }
  | { type: 'agree'; agreed: boolean }
  | { type: 'start' }
  | { type: 'walletChosen'; wallet: ChosenWallet }
  | { type: 'confirmed' }
  | { type: 'challenged' }
  | { type: 'signed' }
  | { type: 'abandoned'; reason?: string }
  | ({ type: 'refused' } & NftRefusal)
  | { type: 'unsure' }
  | { type: 'timeout' };

/** How long the page waits before it reads the status again: at most 15 reads a minute. */
export const ASK_AGAIN_MS = 4_000;
/** The same after a 429: at most 8 reads a minute. The server allows 30 calls from one address. */
export const ASK_LATER_MS = 8_000;
export const askAgainIn = (code?: string): number =>
  code === NFT_LIMITED ? ASK_LATER_MS : ASK_AGAIN_MS;

export const NOTHING_SAVED = 'Nothing was saved.';
/** The last look can be three minutes old: a page in the background does not read, and a read can fail. */
export const STILL_SAVING = 'It was not finished when this page last looked. You can close this and check again later.';
export const UNSURE = 'We could not confirm that your request arrived. You can try again.';
/** The server's own sentence, for when the page is the one to notice the other wallet. */
export const CONFLICT =
  'This keepsake already has a request for another wallet. It cannot be changed.';
/**
 * Only for an answer that came without a sentence. The server's own sentence says when the ledger
 * is a simulation. The page does not know that by itself, so this one does not say it.
 */
export const UNAVAILABLE =
  'Save as NFT is not available right now. Your stub and souvenir are safe in NovaPass.';

export const initialFlow: NftFlow = {
  step: 'loading',
  nft: null,
  agreed: false,
  wallet: null,
  otherWallet: '',
  notice: '',
  busy: '',
  timedOut: false,
};

/** Choosing, confirming and signing: nothing has been sent yet that could save anything. */
export const inWalletStep = (step: NftStep): boolean =>
  step === 'wallet' || step === 'confirm' || step === 'challenge' || step === 'sign';

/** The guest's own request is unfinished. A view without the guest's session is not waited for. */
export const isPending = ({ step, nft }: NftFlow): boolean =>
  step === 'result' && nft?.state === 'pending' && !isSentenceOnly(nft);

/** The page reads the status again by itself: a request is pending, or a read was turned away. */
export const asksAgain = (flow: NftFlow): boolean =>
  (isPending(flow) && !flow.timedOut) || flow.busy !== '';

/** Refusals that trying again on this page cannot change. */
const needsOwnLink = (code?: string): boolean =>
  code === 'session_required' || code === 'session_ended';

/** The server is ready for a request and has sent the text the guest agrees to. */
const canAsk = (nft: NftView): boolean =>
  nft.available === true && !!nft.consentVersion && !!nft.consentText?.length;

/** Shows the request the server knows. Only when there is none can the guest be asked. */
function settle(state: NftFlow, nft: NftView, before = ''): NftFlow {
  const notice = isSentenceOnly(nft) ? '' : before;
  if (nft.state === 'none')
    return { ...initialFlow, step: canAsk(nft) ? 'consent' : 'unavailable', nft, notice };
  const { wallet } = state;
  if (wallet && nft.destination && nft.destination !== wallet.address)
    return conflict(state, CONFLICT, nft.destination);
  return { ...initialFlow, step: 'result', nft, wallet };
}

/** Nothing of the other wallet's request is kept, except the shortened address to show. */
function conflict(state: NftFlow, notice: string, otherWallet = ''): NftFlow {
  return {
    ...initialFlow,
    step: 'conflict',
    nft: state.nft,
    notice,
    otherWallet: shortWallet(otherWallet),
  };
}

export function nftFlow(state: NftFlow, event: NftEvent): NftFlow {
  const { step } = state;
  switch (event.type) {
    case 'load':
      return { ...initialFlow, nft: state.nft, wallet: state.wallet };
    case 'view':
      if (step !== 'loading' && step !== 'request' && step !== 'result') return state;
      return settle(state, event.nft, step === 'loading' ? state.notice : '');
    case 'loadFailed':
      if (step !== 'loading' && step !== 'result') return state;
      if (needsOwnLink(event.code))
        return { ...initialFlow, step: 'refused', nft: state.nft, notice: event.message };
      // A repeated check that fails says nothing about the request: keep showing what is known.
      if (step === 'result') return state;
      if (nothingDone(event.code)) {
        // After "Check again" the request goes back on screen. With none known, keep loading.
        const { nft, wallet } = state;
        if (nft && nft.state !== 'none') return { ...initialFlow, step: 'result', nft, wallet };
        return { ...state, busy: event.message };
      }
      return { ...state, step: 'error', notice: event.message, busy: '' };
    case 'agree':
      return step === 'consent' ? { ...state, agreed: event.agreed } : state;
    case 'start':
      return step === 'consent' && state.agreed ? { ...state, step: 'wallet', notice: '' } : state;
    case 'walletChosen':
      return step === 'wallet' ? { ...state, step: 'confirm', wallet: event.wallet } : state;
    case 'confirmed':
      return step === 'confirm' && state.wallet
        ? { ...state, step: 'challenge', notice: '' }
        : state;
    case 'challenged':
      return step === 'challenge' ? { ...state, step: 'sign' } : state;
    case 'signed':
      return step === 'sign' ? { ...state, step: 'request' } : state;
    case 'abandoned':
      return inWalletStep(step) ? backToConsent(state.nft, event.reason) : state;
    case 'refused': {
      if (!inWalletStep(step) && step !== 'request') return state;
      // Nothing was done with the call, so everything the guest chose still stands.
      if (nothingDone(event.code) && state.wallet)
        return { ...state, step: 'confirm', notice: event.message };
      if (event.code === 'destination_conflict')
        return conflict(state, event.message, event.conflictWallet);
      if (needsOwnLink(event.code))
        return { ...initialFlow, step: 'refused', nft: state.nft, notice: event.message };
      if (event.nft && (event.nft.state !== 'none' || !canAsk(event.nft)))
        return settle(state, event.nft, NOTHING_SAVED);
      return backToConsent(event.nft ?? state.nft, event.message);
    }
    case 'unsure':
      // The answer to the request was lost, so it may exist: ask before saying anything about it.
      return step === 'request'
        ? { ...initialFlow, nft: state.nft, wallet: state.wallet, notice: UNSURE }
        : state;
    case 'timeout':
      if (state.busy) return { ...state, step: 'error', notice: state.busy, busy: '' };
      return isPending(state) ? { ...state, timedOut: true } : state;
  }
}

/** A clean start: the wallet is forgotten and the consent has to be given again. */
function backToConsent(nft: NftView | null, reason?: string): NftFlow {
  const notice = reason ? reason + ' ' + NOTHING_SAVED : NOTHING_SAVED;
  return { ...initialFlow, step: 'consent', nft, notice };
}

/**
 * A local copy's throwaway test wallet signs a keepsake at once (nftWallet.ts): nobody answers in it.
 * While it is only being chosen nothing is signed yet, so that step has a line of its own.
 */
const TEST_WALLET_OPENS = "Opening this copy's test wallet…";
const TEST_WALLET_SIGNS = "Signing with this copy's test wallet…";

/** The sentence for the current step. Any "saved" wording is the server's own message. */
export function statusLine({ step, nft, notice, wallet }: NftFlow): string {
  switch (step) {
    case 'loading':
      return 'Checking your keepsake…';
    case 'wallet':
      return usesDevWallet() ? TEST_WALLET_OPENS : 'Waiting for your wallet…';
    case 'confirm':
      return 'This keepsake will be sent to ' + shortWallet(wallet?.address ?? '');
    case 'challenge':
      return usesDevWallet() ? TEST_WALLET_SIGNS : 'Preparing the request for your wallet…';
    case 'sign':
      return usesDevWallet() ? TEST_WALLET_SIGNS : 'Waiting for you to answer in your wallet…';
    case 'request':
      return 'Sending your request…';
    case 'error':
    case 'refused':
    case 'conflict':
      return notice;
    case 'unavailable':
      return nft?.message || UNAVAILABLE;
    case 'consent':
    case 'result':
      return nft?.message ?? '';
  }
}

/** After three minutes. A paused request is not being saved: the server's message says that. */
export const timeoutLine = ({ timedOut, nft }: NftFlow): string =>
  timedOut && !nft?.paused ? STILL_SAVING : '';

/** For the guest's own session, in every step from the first answer of the server on. */
export function ledgerBanner(nft: NftView | null): string {
  if (nft?.simulated) return 'Simulation. No blockchain transaction is made.';
  return nft?.ledger === 'local' ? 'Local test network. Not public.' : '';
}

/**
 * The first and last six characters. src/lib/stellarAddress has a similar helper, but it brings in
 * the Stellar SDK, and nothing here may load wallet code before the guest asks for a wallet.
 * (devWalletSession, imported above, loads nothing early: src/lib/walletScope, which the app starts
 * with, has it already.)
 */
export const shortWallet = (address: string): string =>
  address.length > 13 ? address.slice(0, 6) + '…' + address.slice(-6) : address;
