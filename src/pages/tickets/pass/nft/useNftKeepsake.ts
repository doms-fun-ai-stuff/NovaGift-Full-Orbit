/**
 * Runs the calls behind "Save as NFT" and feeds their answers to the reducer in nftFlow.ts.
 * No address, signature or session is ever logged here. The wallet code (nftWallet.ts) is imported
 * only after the guest has agreed and pressed "Choose wallet", and the server is asked for nothing
 * and the wallet signs nothing before "Save to this wallet".
 */
import { useCallback, useEffect, useReducer, useRef } from 'react';
import { nftCall, nftRefusal, nothingDone } from '@/api/ticketNft';
import { NETWORK_PASSPHRASE } from '@/config/stellar';
import { ApiError } from '@/lib/api/errors';
import { ASK_AGAIN_MS, askAgainIn, asksAgain, initialFlow, inWalletStep, nftFlow } from './nftFlow';

const ASK_LIMIT_MS = 180_000;

/** True when the server may have acted although its answer never arrived in one piece. */
function answerLost(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  if (nothingDone(error.code)) return false;
  const status = error.status ?? 0;
  return error.isNetworkError || status === 408 || (status >= 500 && !nftRefusal(error).nft);
}

export function useNftKeepsake({
  edition,
  stepAside,
  onAbandoned,
}: {
  edition: string;
  /** Makes room for a wallet chooser drawn on the page; returns how to come back. */
  stepAside: () => () => void;
  /** The sheet was closed in the middle of a wallet step. */
  onAbandoned: () => void;
}) {
  const [flow, send] = useReducer(nftFlow, initialFlow);
  // One chain of calls at a time: starting, cancelling or closing voids the one before it.
  const run = useRef<AbortController | null>(null);
  const begin = useCallback(() => {
    run.current?.abort();
    run.current = new AbortController();
    return run.current.signal;
  }, []);

  // When the page may next read the status by itself. It counts from the call and again from its
  // answer, so that leaving and returning to the page, which cancels a read, does not add reads.
  const notBefore = useRef(0);
  const readStatus = useCallback(
    async (signal: AbortSignal) => {
      const pause = (code?: string) => {
        notBefore.current = Date.now() + askAgainIn(code);
      };
      pause();
      try {
        const { nft } = await nftCall({ action: 'status', edition }, signal);
        if (signal.aborted) return;
        pause();
        send({ type: 'view', nft });
      } catch (error) {
        if (signal.aborted) return;
        const { nft, message, code } = nftRefusal(error);
        pause(code);
        if (nft) send({ type: 'view', nft });
        else send({ type: 'loadFailed', message, code });
      }
    },
    [edition]
  );

  // Opening the sheet always starts from the server's answer.
  useEffect(() => {
    const signal = begin();
    // Development mounts every effect twice. The timer keeps that to one request.
    const timer = window.setTimeout(() => void readStatus(signal), 0);
    return () => {
      window.clearTimeout(timer);
      run.current?.abort();
    };
  }, [begin, readStatus]);

  const latest = useRef({ step: flow.step, onAbandoned });
  useEffect(() => {
    latest.current = { step: flow.step, onAbandoned };
  });
  useEffect(
    () => () => {
      const { step, onAbandoned } = latest.current;
      if (inWalletStep(step)) onAbandoned();
    },
    []
  );

  // The server does the work of a pending request with or without this page.
  const polling = asksAgain(flow);
  useEffect(() => {
    if (!polling) return;
    let ctrl: AbortController | undefined;
    let timer: number | undefined;
    const stop = () => {
      window.clearTimeout(timer);
      ctrl?.abort();
    };
    const wait = (least = 0) => {
      const ms = Math.max(least, notBefore.current - Date.now());
      timer = window.setTimeout(() => void check(), ms);
    };
    const check = async () => {
      const current = new AbortController();
      ctrl = current;
      await readStatus(current.signal);
      if (!current.signal.aborted) wait();
    };
    const visibility = () => {
      stop();
      if (!document.hidden) wait();
    };
    if (!document.hidden) wait(ASK_AGAIN_MS);
    const limit = window.setTimeout(() => {
      stop();
      send({ type: 'timeout' });
    }, ASK_LIMIT_MS);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      stop();
      window.clearTimeout(limit);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [polling, readStatus]);

  const reload = () => {
    const signal = begin();
    send({ type: 'load' });
    void readStatus(signal);
  };

  const cancel = () => {
    begin();
    send({ type: 'abandoned' });
  };

  const refuse = (error: unknown) => send({ type: 'refused', ...nftRefusal(error) });

  /** "Choose wallet": only finds out the address. */
  async function choose() {
    if (flow.step !== 'consent' || !flow.agreed) return;
    const signal = begin();
    send({ type: 'start' });
    try {
      const { chooseNftWallet } = await import('./nftWallet');
      if (signal.aborted) return;
      const { wallet, reason } = await chooseNftWallet(stepAside);
      if (signal.aborted) return;
      if (wallet) send({ type: 'walletChosen', wallet });
      else send({ type: 'abandoned', reason });
    } catch (error) {
      if (!signal.aborted) refuse(error);
    }
  }

  /** "Save to this wallet": the proof, its signature and the request, for the address shown. */
  async function save() {
    const { step, wallet, nft: asked } = flow;
    if (step !== 'confirm' || !wallet || !asked?.consentVersion) return;
    const consent = asked.consentVersion;
    const destination = wallet.address;
    const signal = begin();
    let sent = false;
    send({ type: 'confirmed' });
    try {
      const { signWithNftWallet, walletReason } = await import('./nftWallet');
      if (signal.aborted) return;
      const { challenge } = await nftCall({ action: 'challenge', edition, destination }, signal);
      if (signal.aborted) return;
      if (!challenge) throw new Error('Could not prepare the request for your wallet.');
      // The wallet signs for the network this app is built for and no other. A signature for a
      // different network would only be refused later, with a less helpful message.
      if (challenge.networkPassphrase !== NETWORK_PASSPHRASE) {
        send({ type: 'abandoned', reason: 'This page and the keepsake use different networks.' });
        return;
      }
      send({ type: 'challenged' });

      let signedXdr: string;
      try {
        signedXdr = await signWithNftWallet(challenge.xdr, wallet);
      } catch (error) {
        if (!signal.aborted) send({ type: 'abandoned', reason: walletReason(error) });
        return;
      }
      if (signal.aborted) return;
      send({ type: 'signed' });

      // No abort signal from here on: the guest has agreed and signed, and closing the sheet does
      // not take that back. The answer is ignored then, and the next opening asks for the status.
      sent = true;
      const { nft } = await nftCall({
        action: 'request',
        edition,
        destination,
        consent,
        signedXdr,
      });
      if (!signal.aborted) send({ type: 'view', nft });
    } catch (error) {
      if (signal.aborted) return;
      if (sent && answerLost(error)) {
        send({ type: 'unsure' });
        await readStatus(signal);
        return;
      }
      refuse(error);
    }
  }

  return {
    flow,
    agree: (agreed: boolean) => send({ type: 'agree', agreed }),
    choose,
    save,
    cancel,
    reload,
  };
}
