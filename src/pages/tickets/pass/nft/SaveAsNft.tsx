// Known limit (accepted for the pilot, which uses the development wallet): wallets that sign in a
// pop-up, such as Albedo, may be blocked by the browser, because signing follows a server call.
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { usesDevWallet } from '@/lib/wallet/devWalletSession';
import { formatInZone } from '../../ticketPresentation';
import {
  inWalletStep,
  isPending,
  ledgerBanner,
  NOTHING_SAVED,
  shortWallet,
  statusLine,
  timeoutLine,
} from './nftFlow';
import { useNftKeepsake } from './useNftKeepsake';

/** A public site that shows what is on Stellar Testnet. Nothing is fetched from it here. */
const EXPLORER = 'https://stellar.expert/explorer/testnet/';

/** The box the guest ticks. These words are this page's own: the server neither sends nor gets them. */
const AGREE = 'I understand this is public, permanent and optional';
const AGREE_SIMULATED =
  'I understand this is a simulation and optional. On a real network it would be public and permanent.';

export type SaveAsNftProps = {
  edition: string;
  timeZone: string;
  close: () => void;
  /** The page's own note. It says that nothing was saved when the sheet is closed in the middle of a wallet step. */
  setMessage: Dispatch<SetStateAction<string>>;
};

export default function SaveAsNft({ edition, timeZone, close, setMessage }: SaveAsNftProps) {
  const root = useRef<HTMLDivElement>(null);

  // Browser wallets are chosen in a list drawn at the end of the page, which a modal dialog covers
  // and blocks. While that list is open this sheet stays in view, but is not modal.
  function stepAside() {
    const dialog = root.current?.closest('dialog');
    if (!dialog) return () => {};
    dialog.close();
    dialog.show();
    return () => {
      if (!dialog.isConnected || !dialog.open) return;
      dialog.close();
      dialog.showModal();
    };
  }

  const { flow, agree, choose, save, cancel, reload } = useNftKeepsake({
    edition,
    stepAside,
    onAbandoned: () => setMessage(NOTHING_SAVED),
  });
  const { step, nft, wallet, otherWallet, notice, timedOut } = flow;

  // The note of an earlier visit would be untrue beside what this one may save.
  useEffect(() => setMessage((said) => (said === NOTHING_SAVED ? '' : said)), [setMessage]);

  // Each step replaces the button that led to it. Keep the keyboard inside the sheet.
  useEffect(() => {
    const at = document.activeElement;
    if (!at || at === document.body) root.current?.focus({ preventScroll: true });
  }, [step]);

  const banner = ledgerBanner(nft);
  const stillSaving = timeoutLine(flow);
  const choosing = step === 'consent' || step === 'request' || inWalletStep(step);
  // Without this guest's own session the server sends no destination and no other detail of the
  // request. Its sentence is then all there is to show.
  const request = step === 'result' && nft?.destination ? nft : null;
  const address = choosing ? wallet?.address : request?.destination;
  const observed = request?.state === 'saved' || request?.state === 'moved';
  const checkedAt = observed ? request?.checkedAt : undefined;
  // The transaction that issued it, as the server recorded it. The server names one only for a
  // request that is saved, moved or lost, and only then is it shown.
  const txHash = observed || request?.state === 'lost' ? request?.txHash : undefined;
  // The stand-in's transactions, and those of a local network, are on no public site.
  const isPublic = request?.ledger === 'testnet' && request.simulated === false;
  const testTag = wallet?.test && wallet.address === address && (
    <span className="pw-nft-tag">Test wallet</span>
  );

  return (
    <div className="pw-nft" ref={root} tabIndex={-1}>
      {banner && <p className="pw-nft-banner">{banner}</p>}
      <div className="pw-nft-status" aria-live="polite">
        {(step === 'consent' || step === 'confirm' || step === 'unavailable') && notice && (
          <p className="pw-nft-notice">{notice}</p>
        )}
        <p>
          {statusLine(flow)} {step === 'confirm' && testTag}
          {checkedAt && (
            <>
              Checked <time dateTime={checkedAt}>{formatInZone(checkedAt, timeZone)}</time>.
            </>
          )}
        </p>
        {step === 'confirm' && <p className="pw-nft-notice">This cannot be changed later.</p>}
        {stillSaving && <p>{stillSaving}</p>}
      </div>
      {choosing && nft?.consentText && (
        <>
          {/* The consent's sentences are those of a real save. On the stand-in nothing of them happens, and it is said. */}
          {nft.simulated && (
            <p className="pw-hint" data-testid="nft-consent-simulated">
              In this simulation nothing is made public. The sentences below say what saving on a real network would
              mean.
            </p>
          )}
          <ul>
            {nft.consentText.map((sentence) => (
              <li key={sentence}>{sentence}</li>
            ))}
          </ul>
        </>
      )}
      {address && step !== 'confirm' && (
        <p>
          Wallet: {shortWallet(address)} {testTag}
        </p>
      )}
      {otherWallet && <p>Wallet: {otherWallet}</p>}
      {request?.editionNumber !== undefined && !isPending(flow) && (
        <p>Edition number: {request.editionNumber}</p>
      )}
      {request?.ledgerLabel && <p>Ledger: {request.ledgerLabel}</p>}
      {request && txHash && (
        <>
          {request.collection && (
            <p data-testid="nft-proof-collection">
              {request.simulated ? 'Simulated collection' : 'Collection'}: {request.collection}
            </p>
          )}
          <p data-testid="nft-proof-tx">
            {request.simulated ? 'Simulated transaction' : 'Transaction'}: {txHash}
          </p>
          {request.simulated && (
            <p className="pw-hint" data-testid="nft-proof-simulated">
              Simulated ledger. This transaction is not on any blockchain.
            </p>
          )}
          {isPublic && (
            <a
              className="pw-link"
              href={EXPLORER + 'tx/' + txHash}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="nft-proof-tx-link"
            >
              See the transaction on stellar.expert, a public website <ArrowUpRight />
            </a>
          )}
          {isPublic && request.collection && (
            <a
              className="pw-link"
              href={EXPLORER + 'contract/' + request.collection}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="nft-proof-collection-link"
            >
              See the collection on stellar.expert, a public website <ArrowUpRight />
            </a>
          )}
        </>
      )}
      {request?.state === 'saved' && request.walletCheck === 'not_checked' && (
        <p className="pw-hint">The wallet type was not checked in this simulation.</p>
      )}
      {/* All three sentences are about the request that a wallet shows. A local copy's throwaway test
          wallet shows none for a keepsake: it signs at once, with its prompt on or off
          (signWithNftWallet). "Choose wallet" takes that wallet on every copy that has it
          (chooseNftWallet), so this is known before a wallet is chosen. */}
      {(step === 'consent' || inWalletStep(step)) && !usesDevWallet() && (
        <p className="pw-hint">
          Your wallet will show a request with three 'Manage data' lines. It only proves this wallet
          is yours. It cannot move funds.
        </p>
      )}
      {step === 'consent' && (
        <>
          <label className="pw-nft-agree">
            <input
              type="checkbox"
              checked={flow.agreed}
              onChange={(e) => agree(e.target.checked)}
            />
            {nft?.simulated ? AGREE_SIMULATED : AGREE}
          </label>
          <div className="pw-actions">
            <button
              type="button"
              className="pw-btn pw-primary"
              disabled={!flow.agreed}
              onClick={() => void choose()}
            >
              Choose wallet
            </button>
            <button type="button" className="pw-btn" onClick={close}>
              Keep the ordinary stub
            </button>
          </div>
        </>
      )}
      {step === 'confirm' && (
        <div className="pw-actions">
          {/* This button appears where "Choose wallet" was. The second click of a double click
              (detail 2 or more) must not confirm a permanent choice the guest has not yet read. */}
          <button
            type="button"
            className="pw-btn pw-primary"
            onClick={(e) => {
              if (e.detail <= 1) void save();
            }}
          >
            Save to this wallet
          </button>
          <button type="button" className="pw-btn" onClick={cancel}>
            Use another wallet
          </button>
        </div>
      )}
      {inWalletStep(step) && step !== 'confirm' && (
        // This button appears where "Save to this wallet" was. The second click of a double click
        // there (detail 2 or more) must not take back the save that the first click began.
        <button
          type="button"
          className="pw-btn"
          onClick={(e) => {
            if (e.detail <= 1) cancel();
          }}
        >
          Cancel
        </button>
      )}
      {(step === 'error' || timedOut) && (
        <button type="button" className="pw-btn" onClick={reload}>
          Check again
        </button>
      )}
    </div>
  );
}
