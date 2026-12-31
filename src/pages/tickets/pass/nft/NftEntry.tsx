import { useEffect, useState } from 'react';
import { isSentenceOnly, nftCall, nftRefusal, nothingDone, type NftView } from '@/api/ticketNft';
import { askAgainIn } from './nftFlow';

export type NftEntryProps = { edition: string; open: () => void };

/** A simulation is never called public. If the server does not say which it is, neither do we. */
function hint({ simulated }: NftView): string {
  if (simulated === undefined) return '';
  return simulated
    ? 'Optional. A simulation: no blockchain is used here.'
    : 'Optional. A public collectible in your own wallet.';
}

/**
 * The way into "Save as NFT" from the keepsake sheet. It asks the server once, and again only when
 * the call was turned away (no room, or too many calls). When it cannot ask, it stays out of the
 * way: the keepsake and its souvenir do not depend on it.
 */
export default function NftEntry({ edition, open }: NftEntryProps) {
  const [nft, setNft] = useState<NftView>();
  useEffect(() => {
    const ctrl = new AbortController();
    const ask = async () => {
      try {
        const answer = await nftCall({ action: 'status', edition }, ctrl.signal);
        if (!ctrl.signal.aborted) setNft(answer.nft);
      } catch (error) {
        if (ctrl.signal.aborted) return;
        const { nft, code } = nftRefusal(error);
        setNft(nft);
        if (nothingDone(code)) timer = window.setTimeout(() => void ask(), askAgainIn(code));
      }
    };
    // Development mounts every effect twice. The timer keeps that to one request.
    let timer = window.setTimeout(() => void ask(), 0);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [edition]);

  if (!nft) return null;
  const exists = nft.state !== 'none';
  // Without the guest's own session and without a request there is no entry, and no word about one.
  if (!exists && isSentenceOnly(nft)) return null;
  // An existing request stays visible even after the organizer switches the feature off.
  if (!exists && (nft.reason === 'not_enabled' || nft.reason === 'misconfigured')) return null;
  if (!exists && !nft.available)
    return nft.message ? <p className="pw-hint">{nft.message}</p> : null;
  const line = hint(nft);
  return (
    <>
      <button type="button" className="pw-btn" onClick={open}>
        {exists ? 'View NFT status' : 'Save as NFT'}
      </button>
      {line && <p className="pw-hint">{line}</p>}
    </>
  );
}
